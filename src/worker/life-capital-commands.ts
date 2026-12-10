import {stageLifeCapital,type Batch,type Staged} from "../shared/life-capital-projection";
import {applyLifeCapital,readLifeCapitalReceipt,readLifeCapitalMonth,type LedgerDb} from "./life-capital-ledger";
type Command=Readonly<{contract_version:1;command_id:string;operation:"project_month";payload:Batch}>;
type Prepared=Readonly<{status:"queued";command:Command;digest:string}>;
type Evidence=Readonly<{source:Staged["source"];month:string;revision:number;sourceRevision:number;digest:string;currentRevision:number;visibility:"current"|"superseded"}>;
export type CommandResult =
 | Readonly<{status:"applied"|"duplicate";commandId:string;evidence:Evidence}>
 | Readonly<{status:"conflict"|"rejected"|"retryable_failure";commandId:string|null;code:string}>;
const object=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
const validId=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(x);
const errorCode=(e:unknown)=>e instanceof Error?e.message:"";
const invalid=new Set(["INVALID_COMMAND","INVALID_BATCH","INVALID_METRICS","INVALID_METRIC"]);
const fail=(status:"conflict"|"rejected"|"retryable_failure",commandId:string|null,code:string):CommandResult=>Object.freeze({status,commandId,code});
function commandId(input:unknown){return object(input)&&validId(input.command_id)?input.command_id:null}
/** Pure, in-memory validation; queued does not mean durable receipt or external queue acceptance. */
export async function prepareLifeCapitalCommand(input:unknown,asOfMonth:string):Promise<Prepared>{
 if(!object(input)||Object.keys(input).length!==4||!["contract_version","command_id","operation","payload"].every(k=>Object.prototype.hasOwnProperty.call(input,k))||
 input.contract_version!==1||input.operation!=="project_month"||!validId(input.command_id)||!object(input.payload)||input.payload.batchId!==input.command_id)
 throw Error("INVALID_COMMAND");
 const b=input.payload;
 if(typeof b.expectedRevision!=="number"||!Number.isSafeInteger(b.expectedRevision)||b.expectedRevision<0)throw Error("INVALID_BATCH");
 // Synthetic prior solely to reuse LC-D1 canonical validation/digest. Never passed to the DB.
 const syntheticPrior:Staged|null=b.expectedRevision===0?null:{source:b.source as Staged["source"],month:b.month as string,revision:b.expectedRevision,sourceRevision:0,batchId:"",digest:"",metrics:[]};
 const p=(await stageLifeCapital(b,asOfMonth,syntheticPrior)).projection;
 const payload:Batch=Object.freeze({version:1,source:p.source,month:p.month,sourceRevision:p.sourceRevision,batchId:p.batchId,expectedRevision:p.revision-1,metrics:p.metrics});
 return Object.freeze({status:"queued",command:Object.freeze({contract_version:1,command_id:p.batchId,operation:"project_month",payload}),digest:p.digest});
}
async function confirm(db:LedgerDb,owner:string,asOfMonth:string,prepared:Prepared,status:"applied"|"duplicate"):Promise<CommandResult>{
 const {command,digest}=prepared, id=command.command_id;
 const receipt=await readLifeCapitalReceipt(db,owner,asOfMonth,id);
 if(!receipt)return fail("retryable_failure",id,"RECEIPT_NOT_FOUND");
 if(receipt.digest!==digest||receipt.source!==command.payload.source||receipt.month!==command.payload.month||
 receipt.revision!==command.payload.expectedRevision+1||receipt.sourceRevision!==command.payload.sourceRevision)
 return fail("conflict",id,"BATCH_CONFLICT");
 const month=await readLifeCapitalMonth(db,owner,asOfMonth,receipt.month);
 const slot=month.find(s=>s.source===receipt.source);
 if(!slot||slot.revision===null||slot.sourceRevision===null||slot.revision<receipt.revision||slot.sourceRevision<receipt.sourceRevision)
 return fail("retryable_failure",id,"READBACK_MISMATCH");
 if(slot.revision===receipt.revision&&(slot.sourceRevision!==receipt.sourceRevision||JSON.stringify(slot.metrics)!==JSON.stringify(receipt.metrics)))
 return fail("retryable_failure",id,"READBACK_MISMATCH");
 if(slot.revision>receipt.revision&&slot.sourceRevision<=receipt.sourceRevision)
 return fail("retryable_failure",id,"READBACK_MISMATCH");
 return Object.freeze({status,commandId:id,evidence:Object.freeze({source:receipt.source,month:receipt.month,revision:receipt.revision,sourceRevision:receipt.sourceRevision,digest:receipt.digest,currentRevision:slot.revision,visibility:slot.revision===receipt.revision?"current":"superseded"})});
}
async function preflight(input:unknown,asOfMonth:string):Promise<Prepared|CommandResult>{
 try{return await prepareLifeCapitalCommand(input,asOfMonth)}
 catch(e){return invalid.has(errorCode(e))?fail("rejected",commandId(input),"INVALID_REQUEST"):fail("retryable_failure",commandId(input),"VALIDATION_UNAVAILABLE")}
}
/** Read-only recovery. No receipt is not proof of failure; never creates a fresh command ID. */
export async function reconcileLifeCapitalCommand(db:LedgerDb,owner:string,asOfMonth:string,input:unknown):Promise<CommandResult>{
 const p=await preflight(input,asOfMonth);
 if(p.status!=="queued")return p;
 try{return await confirm(db,owner,asOfMonth,p,"duplicate")}
 catch{return fail("retryable_failure",p.command.command_id,"READBACK_UNAVAILABLE")}
}
/** Local candidate, no external transport. Owner supplied by trusted context, not command. */
export async function processLifeCapitalCommand(db:LedgerDb,owner:string,asOfMonth:string,input:unknown):Promise<CommandResult>{
 const p=await preflight(input,asOfMonth);
 if(p.status!=="queued")return p;
 const id=p.command.command_id;
 let status:"applied"|"duplicate";
 try{
  const applied=await applyLifeCapital(db,owner,asOfMonth,p.command.payload);
  status=applied.status==="applied"?"applied":"duplicate";
 }catch(e){
  // Unknown ACK or race: first attempt authoritative readback. Never turn an unknown failure into success.
  const recovery=await reconcileLifeCapitalCommand(db,owner,asOfMonth,p.command);
  if(recovery.status!=="retryable_failure"||recovery.code!=="RECEIPT_NOT_FOUND")return recovery;
  const code=errorCode(e);
  if(code==="STALE_REVISION"||code==="STALE_SOURCE")return fail("conflict",id,code);
  if(code==="INVALID_OVERTIME")return fail("rejected",id,code);
  return fail("retryable_failure",id,"OUTCOME_UNKNOWN");
 }
 try{return await confirm(db,owner,asOfMonth,p,status)}
 catch{return fail("retryable_failure",id,"READBACK_UNAVAILABLE")}
}

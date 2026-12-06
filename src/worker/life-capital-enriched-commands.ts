import {verifySourceProjection,type SourceProjection} from "../shared/life-capital-source-adapters";
import {applyProvenance,readProvenanceReceipt,readCurrentProvenance,replayProvenance,requireAcceptedCompact,registerAcceptedProjection,type ProvenanceOperation} from "./life-capital-provenance-ledger";
import type {LedgerDb} from "./life-capital-ledger";
type Command=Readonly<{contract_version:2;command_id:string;operation:"project_enriched_month";payload:SourceProjection;mutation:ProvenanceOperation|null}>;
type Evidence=Readonly<{batchId:string;digest:string;projectionDigest:string;evidenceDigest:string;revision:number;currentRevision:number;visibility:"current"|"superseded"}>;
export type EnrichedResult=Readonly<{status:"applied"|"duplicate";evidence:Evidence}>|Readonly<{status:"conflict"|"rejected"|"retryable_failure";code:string}>;
const fail=(status:"conflict"|"rejected"|"retryable_failure",code:string):EnrichedResult=>Object.freeze({status,code});
const record=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const code=(e:unknown)=>e instanceof Error?e.message:"";
const conflict=new Set(["STALE_REVISION","STALE_SOURCE","BATCH_CONFLICT","STALE_CLASSIFICATION","CLASSIFICATION_OVERRIDE","CANCELLATION_OVERRIDE","COVERAGE_DOWNGRADE","CORRECTION_SOURCE_CHANGED","AMOUNT_CORRECTION_CONFLICT","STALE_AMOUNT_TARGET","EXPLICIT_AMOUNT_CORRECTION_REQUIRED"]);
const rejected=new Set(["INVALID_CONTEXT","INVALID_CANCELLATION_TARGET","INVALID_CANCELLATION","WRONG_CLASSIFICATION_TARGET","UNAUTHORIZED_CLASSIFICATION","UNAUTHORIZED_CANCELLATION","LEGACY_PROVENANCE_UNAVAILABLE","PROVENANCE_TOO_LARGE","INVALID_CLASSIFICATION","INVALID_CLASSIFICATION_SCOPE","INVALID_AMOUNT_CORRECTION","AMOUNT_RECONCILIATION_MISMATCH","COMPACT_TOO_LARGE"]);
function parseCommand(input:unknown){
 if(!record(input)||!exact(input,["contract_version","command_id","operation","payload","mutation"])||input.contract_version!==2||input.operation!=="project_enriched_month"||typeof input.command_id!=="string"||!/^lc4_[a-f0-9]{64}$/.test(input.command_id)||!record(input.payload)||!exact(input.payload,["batch","projectionDigest","evidenceDigest","sourceAsOf","definitions","rows"])||!record(input.payload.batch)||input.payload.batch.batchId!==input.command_id||!(input.mutation===null||record(input.mutation)))throw Error("INVALID_COMMAND");

 const mutation=input.mutation===null?null:JSON.parse(JSON.stringify(input.mutation)) as ProvenanceOperation;
 // Snapshot untrusted caller-owned payload before the first await.
 const payload=JSON.parse(JSON.stringify(input.payload)) as SourceProjection;
 return {payload,mutation};
}
export async function prepareEnrichedCommand(input:unknown,asOf:string,now:string):Promise<Command>{
 const parsed=parseCommand(input),p=await verifySourceProjection(parsed.payload,asOf,now);
 return Object.freeze({contract_version:2,command_id:p.batch.batchId,operation:"project_enriched_month",payload:p,mutation:parsed.mutation});
}
async function confirm(db:LedgerDb,owner:string,asOf:string,now:string,c:Command,status:"applied"|"duplicate",accepted=false):Promise<EnrichedResult>{
 const receipt=await readProvenanceReceipt(db,owner,asOf,now,c.command_id);
 if(!receipt)return fail("retryable_failure","RECEIPT_NOT_FOUND");
 try{replayProvenance(receipt,c.payload,c.mutation??undefined)}catch{return fail("conflict","BATCH_CONFLICT")}
 const latest=await readCurrentProvenance(db,owner,asOf,now,receipt.numeric.source,receipt.numeric.month);
 if(!latest||latest.numeric.revision<receipt.numeric.revision||latest.numeric.sourceRevision<receipt.numeric.sourceRevision)return fail("retryable_failure","READBACK_MISMATCH");
 if(latest.numeric.revision===receipt.numeric.revision&&(latest.numeric.batchId!==receipt.numeric.batchId||latest.digest!==receipt.digest||latest.numeric.digest!==receipt.numeric.digest))return fail("retryable_failure","READBACK_MISMATCH");
 if(latest.numeric.revision>receipt.numeric.revision&&latest.numeric.sourceRevision<=receipt.numeric.sourceRevision)return fail("retryable_failure","READBACK_MISMATCH");
 if(accepted){await requireAcceptedCompact(db,owner,receipt);if(latest.numeric.batchId!==receipt.numeric.batchId)await requireAcceptedCompact(db,owner,latest)}
 return Object.freeze({status,evidence:Object.freeze({batchId:receipt.numeric.batchId,digest:receipt.digest,projectionDigest:receipt.numeric.digest,evidenceDigest:receipt.body.projection.evidenceDigest,revision:receipt.numeric.revision,currentRevision:latest.numeric.revision,visibility:latest.numeric.revision===receipt.numeric.revision?"current":"superseded"})});
}
/** Trusted local owner and clock only; no HTTP/Sheet route or authority grant. */
export async function reconcileEnrichedCommand(db:LedgerDb,owner:string,asOf:string,now:string,input:unknown,accepted=false):Promise<EnrichedResult>{
 let c:Command;try{c=await prepareEnrichedCommand(input,asOf,now)}catch{return fail("rejected","INVALID_REQUEST")}
 try{return await confirm(db,owner,asOf,now,c,"duplicate",accepted)}catch{return fail("retryable_failure","READBACK_UNAVAILABLE")}
}
export async function processEnrichedCommand(db:LedgerDb,owner:string,asOf:string,now:string,input:unknown,accepted=false):Promise<EnrichedResult>{
 if(accepted)return processAcceptedCommand(db,owner,asOf,now,input);
 let c:Command;try{c=await prepareEnrichedCommand(input,asOf,now)}catch{return fail("rejected","INVALID_REQUEST")}
 let status:"applied"|"duplicate";
 try{const result=await applyProvenance(db,owner,asOf,now,c.payload,c.mutation??undefined,accepted);status=result.status==="applied"?"applied":"duplicate"}
 catch(e){
  let recovered:EnrichedResult;try{recovered=await confirm(db,owner,asOf,now,c,"duplicate",accepted)}catch{return fail("retryable_failure","READBACK_UNAVAILABLE")}
  if(recovered.status!=="retryable_failure"||recovered.code!=="RECEIPT_NOT_FOUND")return recovered;
  const k=code(e);return conflict.has(k)?fail("conflict",k):rejected.has(k)?fail("rejected",k):fail("retryable_failure","OUTCOME_UNKNOWN");
 }
 try{return await confirm(db,owner,asOf,now,c,status,accepted)}catch{return fail("retryable_failure","READBACK_UNAVAILABLE")}
}

/** Explicit compact-enabled local path; no live route or authorization grant. */
export async function processAcceptedCommand(db:LedgerDb,owner:string,asOf:string,now:string,input:unknown):Promise<EnrichedResult>{
 let parsed:ReturnType<typeof parseCommand>;
 try{parsed=parseCommand(input)}catch{return fail("rejected","INVALID_REQUEST")}
 try{
  const r=await registerAcceptedProjection(db,owner,asOf,now,parsed.payload,parsed.mutation??undefined);
  const receipt=r.receipt;
  return Object.freeze({status:r.status==="applied"?"applied":"duplicate",evidence:Object.freeze({batchId:receipt.numeric.batchId,digest:receipt.digest,projectionDigest:receipt.numeric.digest,evidenceDigest:receipt.body.projection.evidenceDigest,revision:receipt.numeric.revision,currentRevision:r.currentRevision,visibility:r.currentRevision===receipt.numeric.revision?"current":"superseded"})});
 }catch(e){
  const k=code(e);
  if(k==="INVALID_REQUEST")return fail("rejected",k);
  // Independent recovery only on uncertain/failing paths, not after a known successful insert.
  const recovered=await reconcileEnrichedCommand(db,owner,asOf,now,{contract_version:2,command_id:parsed.payload.batch.batchId,operation:"project_enriched_month",payload:parsed.payload,mutation:parsed.mutation},true);
  if(recovered.status!=="retryable_failure"||recovered.code!=="RECEIPT_NOT_FOUND")return recovered;
  return conflict.has(k)?fail("conflict",k):rejected.has(k)?fail("rejected",k):fail("retryable_failure","OUTCOME_UNKNOWN");
 }
}
export const reconcileAcceptedCommand=(db:LedgerDb,owner:string,asOf:string,now:string,input:unknown)=>reconcileEnrichedCommand(db,owner,asOf,now,input,true);

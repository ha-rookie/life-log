import {extractHousehold,extractAttendance} from "../shared/life-capital-master-extractor";
import {extractCountMaster,type CountSource} from "../shared/life-capital-count-extractor";
import type {Source} from "../shared/life-capital-projection";
import type {SourceProjection} from "../shared/life-capital-source-adapters";
import {inspectAcceptedProjection,validateProvenanceContext,type ProvenanceOperation} from "./life-capital-provenance-ledger";
import {processAcceptedCommand,reconcileAcceptedCommand,type EnrichedResult} from "./life-capital-enriched-commands";
import type {LedgerDb} from "./life-capital-ledger";
type HouseholdArgs=Parameters<typeof extractHousehold>;
type AttendanceArgs=Parameters<typeof extractAttendance>;
type CountArgs=Parameters<typeof extractCountMaster>;
type Common={mutation?:ProvenanceOperation};
export type MonthlyImportInput=Common&(
 {source:"household";detail:HouseholdArgs[0];monthly:HouseholdArgs[1];decisions:HouseholdArgs[2];context:HouseholdArgs[3]}|
 {source:"attendance";table:AttendanceArgs[0];context:AttendanceArgs[1];regime:string;confirmedNoWork:boolean}|
 {source:CountSource;tables:CountArgs[1];decisions:CountArgs[2];context:CountArgs[3]}
);
export type ImportConfirmation=Readonly<{owner:string;source:Source;month:string;commandId:string;expectedRevision:number}>;
const invalid=(code:string):EnrichedResult=>Object.freeze({status:"rejected",code});
const safeCode=(e:unknown)=>e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"IMPORT_UNAVAILABLE";
const exact=(v:unknown,w:object)=>typeof v==="object"&&v!==null&&Object.keys(v).length===Object.keys(w).length&&Object.entries(w).every(([k,x])=>Object.prototype.hasOwnProperty.call(v,k)&&(v as Record<string,unknown>)[k]===x);
function scoped(rows:readonly (readonly unknown[])[],index:number,month:string,day:boolean){
 if(!Array.isArray(rows)||rows.some(r=>!Array.isArray(r)||typeof r[index]!=="string"||(day?(r[index] as string).length!==10||(r[index] as string).slice(0,7)!==month:r[index]!==month)))throw Error("MASTER_MONTH_MISMATCH");
}
/** Local synthetic/trusted caller only. No serializable session, raw IDs, connector or write on preview. */
export async function beginMonthlyImport(db:LedgerDb,owner:string,asOf:string,now:string,input:MonthlyImportInput){
 try{
  validateProvenanceContext(owner,asOf,now);
  const {projection:p,mutation,summary}=await prepareMonthlyImport(input,asOf,now);
  const diff=await inspectAcceptedProjection(db,owner,asOf,now,p,mutation??undefined);
  const command=Object.freeze({contract_version:2,command_id:p.batch.batchId,operation:"project_enriched_month",payload:p,mutation});
  const required=Object.freeze({owner,source:p.batch.source,month:p.batch.month,commandId:command.command_id,expectedRevision:p.batch.expectedRevision});
  const preview=Object.freeze({source:p.batch.source,month:p.batch.month,commandId:command.command_id,sourceAsOf:p.sourceAsOf,...summary,diff});
  let busy=false,lastClock=now,approved=false;
  const run=async(approval:ImportConfirmation,at:string,write:boolean):Promise<EnrichedResult>=>{
   if(!exact(approval,required))return invalid("CONFIRMATION_MISMATCH");
   if(busy)return Object.freeze({status:"retryable_failure",code:"IMPORT_BUSY"});
   try{validateProvenanceContext(owner,asOf,at);if(at<lastClock)return invalid("STALE_CLOCK")}catch{return invalid("INVALID_CONTEXT")}
   if(!write&&!approved)return invalid("CONFIRMATION_REQUIRED");
   busy=true;lastClock=at;if(write)approved=true;
   try{return write?await processAcceptedCommand(db,owner,asOf,at,command):await reconcileAcceptedCommand(db,owner,asOf,at,command)}
   finally{busy=false}
  };
  return Object.freeze({status:diff.duplicate?"duplicate" as const:"ready" as const,preview,
   confirm:(approval:ImportConfirmation,at=now)=>run(approval,at,true),
   reconcile:(approval:ImportConfirmation,at=now)=>run(approval,at,false)});
 }catch(e){return Object.freeze({status:"blocked" as const,code:safeCode(e)})}
}

/** Trusted source-side extraction. Only normalized projection and aggregate summary leave this boundary. */
export async function prepareMonthlyImport(input:MonthlyImportInput,asOf:string,now:string){
  const a=structuredClone(input),c=a.context;
  if(!c||typeof c.month!=="string"||c.month>=asOf)throw Error("INVALID_PERIOD");
  let p:SourceProjection,inputRows=0,groupedOrDuplicateRows=0,referenceRows=0,reconciliation:unknown=null;
  if(a.source==="household"){
   scoped(a.detail.rows,1,c.month,true);scoped(a.monthly.rows,0,c.month,false);
   const ids=new Set(a.detail.rows.map(r=>r[9]));
   if(a.decisions.some(d=>!ids.has(d.id)))throw Error("UNUSED_MASTER_DECISION");
   const r=await extractHousehold(a.detail,a.monthly,a.decisions,a.context,asOf,now);p=r.projection;reconciliation=r.reconciliation;
   inputRows=a.detail.rows.length+a.monthly.rows.length;referenceRows=a.monthly.rows.length;groupedOrDuplicateRows=a.detail.rows.length-p.rows.length;
  }else if(a.source==="attendance"){
   scoped(a.table.rows,2,c.month,false);
   if(typeof a.confirmedNoWork!=="boolean")throw Error("INVALID_MASTER_DECISION");
   p=await extractAttendance(a.table,a.context,asOf,now,a.regime,a.confirmedNoWork);inputRows=a.table.rows.length;
  }else{
   const r=await extractCountMaster(a.source,a.tables,a.decisions,a.context,asOf,now);p=r.projection;reconciliation=r.reconciliation;
   inputRows=Object.values(a.tables).reduce((n,t)=>n+t.rows.length,0);
   referenceRows=a.decisions.filter(d=>d.table==="returns"||d.table==="groups"||d.kind==="refund_record").length;
   groupedOrDuplicateRows=inputRows-referenceRows-p.rows.length;
  }
  const mutation=a.mutation??null;

 const counts={confirmed:0,excluded:0,pending:0};for(const r of p.rows)counts[r.status]++;
 return Object.freeze({projection:p,mutation,summary:Object.freeze({requestedCoverage:c.coverage,inputRows,groupedOrDuplicateRows,referenceRows,counts:Object.freeze(counts),reconciliation})});
}

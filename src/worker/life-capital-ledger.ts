import { LC_REGISTRY, stageLifeCapital, type Source, type Metric, type Staged } from "../shared/life-capital-projection";

type Statement = {bind(...args:unknown[]):Statement;first<T>():Promise<T|null>;all<T>():Promise<{results:T[]}>;run():Promise<unknown>};
export type LedgerDb = {prepare(sql:string):Statement};
type Row={batch_id:string;source:Source;local_month:string;revision:number;source_revision:number;digest:string;metrics_json:string};
const columns="batch_id,source,local_month,revision,source_revision,digest,metrics_json";
const own=(x:object,k:string)=>Object.prototype.hasOwnProperty.call(x,k);
const monthOK=(s:unknown):s is string=>typeof s==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(s);
const sources=Object.keys(LC_REGISTRY) as Source[];
function boundary(owner:string,asOfMonth:string){
 if(typeof owner!=="string"||!owner||owner.length>256||/\s/.test(owner)||!monthOK(asOfMonth))throw Error("INVALID_CONTEXT");
}
function context(input:unknown,asOfMonth:string){
 if(typeof input!=="object"||input===null||Array.isArray(input))throw Error("INVALID_BATCH");
 const x=input as Record<string,unknown>;
 if(typeof x.source!=="string"||!own(LC_REGISTRY,x.source)||!monthOK(x.month)||x.month>=asOfMonth||
 typeof x.batchId!=="string"||!(/^[A-Za-z0-9_-]{8,80}$/).test(x.batchId))throw Error("INVALID_BATCH");
 return {source:x.source as Source,month:x.month,batchId:x.batchId};
}
async function decode(row:Row,asOfMonth:string):Promise<Staged>{
 if(!Number.isSafeInteger(row.revision)||row.revision<1||!Number.isSafeInteger(row.source_revision)||row.source_revision<1||
 typeof row.digest!=="string"||!/^[a-f0-9]{64}$/.test(row.digest)||typeof row.metrics_json!=="string"||row.metrics_json.length>2048)throw Error("CORRUPT_RECEIPT");
 const metrics=JSON.parse(row.metrics_json) as Metric[];
 if(!Array.isArray(metrics))throw Error("CORRUPT_RECEIPT");
 const p:Staged=Object.freeze({batchId:row.batch_id,source:row.source,month:row.local_month,revision:row.revision,sourceRevision:row.source_revision,digest:row.digest,metrics:Object.freeze(metrics.map(m=>Object.freeze(m)))});
 // Recompute the original canonical digest and validate every field before using persisted data.
 await stageLifeCapital({version:1,source:p.source,month:p.month,sourceRevision:p.sourceRevision,batchId:p.batchId,expectedRevision:p.revision-1,metrics:p.metrics},asOfMonth,p);
 return p;
}
export async function readLifeCapitalReceipt(db:LedgerDb,owner:string,asOfMonth:string,batchId:string):Promise<Staged|null>{
 boundary(owner,asOfMonth);
 if(typeof batchId!=="string"||!(/^[A-Za-z0-9_-]{8,80}$/).test(batchId))throw Error("INVALID_BATCH");
 const row=await db.prepare("SELECT "+columns+" FROM life_capital_ledger WHERE owner_id=? AND batch_id=?").bind(owner,batchId).first<Row>();
 return row?decode(row,asOfMonth):null;
}
async function currentProjection(db:LedgerDb,owner:string,asOfMonth:string,source:Source,month:string){
 const row=await db.prepare("SELECT "+columns+" FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1").bind(owner,source,month).first<Row>();
 return row?decode(row,asOfMonth):null;
}
async function replay(input:unknown,asOfMonth:string,receipt:Staged){
 const c=context(input,asOfMonth);
 if(c.source!==receipt.source||c.month!==receipt.month)throw Error("BATCH_CONFLICT");
 await stageLifeCapital(input,asOfMonth,receipt);
 return {status:"replay" as const,receipt};
}
function attendanceBounds(p:Staged){
 if(p.source!=="attendance")return;
 const work=p.metrics.find(m=>m.metric==="work_minutes")!,overtime=p.metrics.find(m=>m.metric==="overtime_minutes")!;
 if(work.coverage==="complete"&&work.value!==null&&overtime.value!==null&&overtime.value>work.value)throw Error("INVALID_OVERTIME");
}
/** Local candidate only. A future authenticated adapter must supply the trusted owner and clock. */
export async function applyLifeCapital(db:LedgerDb,owner:string,asOfMonth:string,input:unknown):Promise<{status:"applied"|"replay";receipt:Staged}>{
 boundary(owner,asOfMonth);
 const c=context(input,asOfMonth);
 const prior=await readLifeCapitalReceipt(db,owner,asOfMonth,c.batchId);
 if(prior)return replay(input,asOfMonth,prior);
 const current=await currentProjection(db,owner,asOfMonth,c.source,c.month);
 let p:Staged;
 try{
  p=(await stageLifeCapital(input,asOfMonth,current)).projection;
 }catch(e){
  const raced=await readLifeCapitalReceipt(db,owner,asOfMonth,c.batchId);
  if(raced)return replay(input,asOfMonth,raced);
  throw e;
 }
 if(current?.batchId===p.batchId)return replay(input,asOfMonth,current);
 attendanceBounds(p);
 // One atomic write: conditional CAS plus owner/batch and owner/source/month/revision uniqueness.
 // Ledger row is the projection AND receipt, so no partial two-table commit is possible.
 const result=await db.prepare("INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json) "+
 "SELECT ?,?,?,?,?,?,?,? WHERE COALESCE((SELECT MAX(revision) FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=?),0)=? "+
 "AND COALESCE((SELECT MAX(source_revision) FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=?),0)<? ON CONFLICT DO NOTHING")
 .bind(owner,p.batchId,p.source,p.month,p.revision,p.sourceRevision,p.digest,JSON.stringify(p.metrics),
 owner,p.source,p.month,p.revision-1,owner,p.source,p.month,p.sourceRevision).run() as {success?:boolean;meta?:{changes?:number}};
 if(result.success===false)throw Error("WRITE_FAILED");
 const receipt=await readLifeCapitalReceipt(db,owner,asOfMonth,p.batchId);
 if(!receipt)throw Error("STALE_REVISION");
 const checked=await replay(input,asOfMonth,receipt);
 if(result.meta?.changes===1)return {status:"applied",receipt:checked.receipt};
 if(result.meta?.changes===0)return checked;
 throw Error("WRITE_OUTCOME_UNKNOWN");
}
export type MonthlySlot=Readonly<{source:Source;revision:number|null;sourceRevision:number|null;metrics:readonly Metric[]}>;
export async function readLifeCapitalMonth(db:LedgerDb,owner:string,asOfMonth:string,month:string):Promise<readonly MonthlySlot[]>{
 boundary(owner,asOfMonth);
 if(!monthOK(month)||month>=asOfMonth)throw Error("INVALID_MONTH");
 // At most nine rows, latest revision per source, single consistent SQL statement.
 const r=await db.prepare("SELECT "+columns+" FROM life_capital_ledger l WHERE l.owner_id=? AND l.local_month=? "+
 "AND l.revision=(SELECT MAX(n.revision) FROM life_capital_ledger n WHERE n.owner_id=l.owner_id AND n.source=l.source AND n.local_month=l.local_month) LIMIT 10").bind(owner,month).all<Row>();
 if(r.results.length>sources.length)throw Error("INVALID_MONTH_STATE");
 const seen=new Map<Source,Staged>();
 for(const row of r.results){
  const p=await decode(row,asOfMonth);
  if(p.month!==month||seen.has(p.source))throw Error("INVALID_MONTH_STATE");
  seen.set(p.source,p);
 }
 return Object.freeze(sources.map(source=>{
  const p=seen.get(source);
  const registry:Readonly<Record<string,Metric["unit"]>>=LC_REGISTRY[source];
  return Object.freeze({source,revision:p?.revision??null,sourceRevision:p?.sourceRevision??null,
   metrics:p?.metrics??Object.freeze(Object.entries(registry).map(([metric,unit])=>Object.freeze({metric,unit,coverage:"unknown" as const,value:null})))});
 }));
}

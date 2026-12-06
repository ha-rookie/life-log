import {encodeAcceptedCompact} from "../shared/life-capital-accepted-compact";
import {verifySourceProjection,stageRowClassificationCorrection,stageRowCancellation,type CancellationRequest,type SourceProjection,type NormalizedRow} from "../shared/life-capital-source-adapters";
import {isAmountCorrection,isAmountChange,stageAmountCorrection,verifyAmountChangeProjection,verifyAmountTransition,type AmountChange,type AmountCorrectionRequest} from "../shared/life-capital-amount-correction";
import {isMonth,SOURCES} from "../shared/life-capital-analysis";
import type {Source,Staged} from "../shared/life-capital-projection";
import type {LedgerDb} from "./life-capital-ledger";
export type ProvenanceOperation=Parameters<typeof stageRowClassificationCorrection>[1]|CancellationRequest|AmountCorrectionRequest;
type Correction=ProvenanceOperation;
type Change=ReturnType<typeof stageRowClassificationCorrection>|ReturnType<typeof stageRowCancellation>|AmountChange;
const cancellation=(c:Correction):c is CancellationRequest=>"operation" in c&&c.operation==="cancel";
const cancelledChange=(c:Change):c is ReturnType<typeof stageRowCancellation>=>"operation" in c&&c.operation==="cancel";
type Body=Readonly<{version:1;previousBatch:string|null;projection:SourceProjection;change:Change|null}>;
export type ProvenanceReceipt=Readonly<{body:Body;digest:string;numeric:Staged}>;
type Row={batch_id:string;source:Source;local_month:string;revision:number;source_revision:number;digest:string;metrics_json:string;provenance_json:string|null};
const columns="batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json";
const MAX_BYTES=131072;
const json=(x:unknown)=>JSON.stringify(x);
const equal=(a:unknown,b:unknown)=>json(a)===json(b);
const idOK=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(v);
const digestOK=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const rowKey=(r:NormalizedRow)=>r.metric+":"+r.key;
function boundary(owner:string,asOf:string,now:string){
 if(typeof owner!=="string"||!owner||owner.length>256||/\s/.test(owner)||!isMonth(asOf)||typeof now!=="string"||!/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(now)||
 !Number.isFinite(Date.parse(now))||new Date(now).toISOString()!==now||new Date(Date.parse(now)+9*3600000).toISOString().slice(0,7)!==asOf)throw Error("INVALID_CONTEXT");
}
async function sha(body:Body){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(json(body)))),b=>b.toString(16).padStart(2,"0")).join("")}
const bytes=(s:string)=>new TextEncoder().encode(s).byteLength;
async function decode(row:Row,asOf:string,now:string):Promise<ProvenanceReceipt>{
 if(row.provenance_json===null)throw Error("LEGACY_PROVENANCE_UNAVAILABLE");
 if(typeof row.provenance_json!=="string"||bytes(row.provenance_json)>MAX_BYTES)throw Error("CORRUPT_PROVENANCE");
 const envelope=JSON.parse(row.provenance_json) as {body:Body;digest:string};
 if(!envelope||!envelope.body||envelope.body.version!==1||!digestOK(envelope.digest)||await sha(envelope.body)!==envelope.digest)throw Error("CORRUPT_PROVENANCE");
 const p=await verifySourceProjection(envelope.body.projection,asOf,now),b=p.batch;
 if(row.batch_id!==b.batchId||row.source!==b.source||row.local_month!==b.month||row.revision!==b.expectedRevision+1||row.source_revision!==b.sourceRevision||row.digest!==p.projectionDigest||row.metrics_json!==json(b.metrics))throw Error("NUMERIC_PROVENANCE_MISMATCH");
 if((row.revision===1?envelope.body.previousBatch!==null:!idOK(envelope.body.previousBatch))||envelope.body.previousBatch===row.batch_id)throw Error("CORRUPT_PROVENANCE");
 let change:Change|null=null;
 if(envelope.body.change!==null){
  const c=envelope.body.change;
  if(!c?.before||!c?.after||row.revision===1)throw Error("CORRUPT_CORRECTION");
  if(isAmountChange(c)){
   change=stageAmountCorrection(c.before,c.request);verifyAmountChangeProjection(change,p);
  }else if(cancelledChange(c)){
   if(!c.before.classification)throw Error("CORRUPT_CORRECTION");
   const t=c.after.cancellation;if(!t)throw Error("CORRUPT_CORRECTION");
   change=stageRowCancellation(c.before,{operation:"cancel",source:b.source,month:b.month,key:c.before.key,metric:c.before.metric,expectedProjectionRevision:row.revision-1,expectedRevision:c.before.classification.revision,reasonCode:t.reasonCode,authority:t.authority});
  }else{
   const a=c.after.classification;if(!a||!c.before.classification)throw Error("CORRUPT_CORRECTION");
   change=stageRowClassificationCorrection(c.before,{key:c.before.key,metric:c.before.metric,expectedRevision:c.before.classification.revision,primary:a.primary,tags:a.tags,ruleVersion:a.ruleVersion,reasonCode:a.reasonCode});
  }
  if(!equal(change,c)||!p.rows.some(r=>equal(r,change!.after)))throw Error("CORRUPT_CORRECTION");
 }
 const body:Body=Object.freeze({version:1,previousBatch:envelope.body.previousBatch,projection:p,change});
 if(!equal(body,envelope.body)||json({body,digest:envelope.digest})!==row.provenance_json)throw Error("NONCANONICAL_PROVENANCE");
 const numeric:Staged=Object.freeze({source:b.source,month:b.month,revision:row.revision,sourceRevision:b.sourceRevision,batchId:b.batchId,digest:p.projectionDigest,metrics:b.metrics});
 return Object.freeze({body,digest:envelope.digest,numeric});
}
async function byBatch(db:LedgerDb,owner:string,id:string){return db.prepare("SELECT "+columns+" FROM life_capital_ledger WHERE owner_id=? AND batch_id=?").bind(owner,id).first<Row>()}
async function latest(db:LedgerDb,owner:string,source:Source,month:string){return db.prepare("SELECT "+columns+" FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1").bind(owner,source,month).first<Row>()}
export async function readProvenanceReceipt(db:LedgerDb,owner:string,asOf:string,now:string,batchId:string):Promise<ProvenanceReceipt|null>{
 boundary(owner,asOf,now);if(!idOK(batchId))throw Error("INVALID_BATCH");
 const row=await byBatch(db,owner,batchId);return row?decode(row,asOf,now):null;
}
/** A single selected latest row. Legacy numeric-only history is explicitly unavailable. */
export async function readCurrentProvenance(db:LedgerDb,owner:string,asOf:string,now:string,source:Source,month:string):Promise<ProvenanceReceipt|null>{
 boundary(owner,asOf,now);if(!SOURCES.includes(source)||!isMonth(month)||month>=asOf)throw Error("INVALID_PERIOD");
 const row=await latest(db,owner,source,month);return row?decode(row,asOf,now):null;
}
function transition(p:SourceProjection,prior:ProvenanceReceipt|null,correction?:Correction):Change|null{
 const old=prior?.body.projection;
 if(p.batch.expectedRevision!==(prior?.numeric.revision??0))throw Error("STALE_REVISION");
 if(old&&(p.batch.sourceRevision<=old.batch.sourceRevision||p.sourceAsOf<old.sourceAsOf))throw Error("STALE_SOURCE");
 if(old&&old.batch.metrics.some(m=>m.coverage==="complete"&&p.batch.metrics.find(n=>n.metric===m.metric)?.coverage!=="complete"))throw Error("COVERAGE_DOWNGRADE");
 if(correction!==undefined){
  if(!old||!prior||!equal(p.definitions,old.definitions))throw Error("CORRECTION_SOURCE_CHANGED");
  if(isAmountCorrection(correction)){
   const row=old.rows.find(r=>r.key===correction.key&&r.metric===correction.metric);if(!row)throw Error("STALE_AMOUNT_TARGET");
   const change=stageAmountCorrection(row,correction);verifyAmountTransition(old,p,change,prior.digest);return change;
  }
  if(p.sourceAsOf!==old.sourceAsOf)throw Error("CORRECTION_SOURCE_CHANGED");
  const before=old.rows.find(r=>r.key===correction.key&&r.metric===correction.metric);
  if(!before)throw Error("WRONG_CLASSIFICATION_TARGET");
  if(cancellation(correction)){
   if(correction.source!==p.batch.source||correction.month!==p.batch.month||correction.expectedProjectionRevision!==prior!.numeric.revision)throw Error("INVALID_CANCELLATION_TARGET");
   const change=stageRowCancellation(before,correction);
   const wanted=old.rows.map(r=>rowKey(r)===rowKey(before)?change.after:r);
   if(!equal(wanted,p.rows))throw Error("CORRECTION_SOURCE_CHANGED");
   return change;
  }
  const change=stageRowClassificationCorrection(before,correction);
  const wanted=old.rows.map(r=>rowKey(r)===rowKey(before)?change.after:r);
  if(!equal(wanted,p.rows)||!equal(old.batch.metrics,p.batch.metrics))throw Error("CORRECTION_SOURCE_CHANGED");
  return change;
 }
 const next=new Map(p.rows.map(r=>[rowKey(r),r]));
 const prev=new Map((old?.rows??[]).map(r=>[rowKey(r),r]));
 if(p.batch.source==="household")for(const r of prev.values()){
  const n=next.get(rowKey(r));if(r.status==="confirmed"&&n?.status==="confirmed"&&r.value!==n.value)throw Error("EXPLICIT_AMOUNT_CORRECTION_REQUIRED");
 }
 for(const r of prev.values())if(r.classification&&!equal(r.classification,next.get(rowKey(r))?.classification))throw Error("CLASSIFICATION_OVERRIDE");
 for(const r of prev.values())if(r.cancellation&&!equal(r,next.get(rowKey(r))))throw Error("CANCELLATION_OVERRIDE");
 for(const r of p.rows)if(r.cancellation&&!equal(r,prev.get(rowKey(r))))throw Error("UNAUTHORIZED_CANCELLATION");
 for(const r of p.rows)if(r.classification&&!prev.get(rowKey(r))?.classification&&(r.classification.revision!==1||r.classification.evidence!=="source_rule"))throw Error("UNAUTHORIZED_CLASSIFICATION");
 return null;
}
export function replayProvenance(receipt:ProvenanceReceipt,p:SourceProjection,correction?:Correction){
 if(!equal(receipt.body.projection,p))throw Error("BATCH_CONFLICT");
 if(correction===undefined){if(receipt.body.change!==null)throw Error("BATCH_CONFLICT")}
 else{
  if(!receipt.body.change)throw Error("BATCH_CONFLICT");
  if(isAmountCorrection(correction)){
   const check=stageAmountCorrection(receipt.body.change.before,correction);verifyAmountChangeProjection(check,p);if(!equal(check,receipt.body.change))throw Error("BATCH_CONFLICT");
  }else if(cancellation(correction)){
   if(correction.source!==p.batch.source||correction.month!==p.batch.month||correction.expectedProjectionRevision!==p.batch.expectedRevision)throw Error("BATCH_CONFLICT");
   const check=stageRowCancellation(receipt.body.change.before,correction);if(!equal(check,receipt.body.change))throw Error("BATCH_CONFLICT");
  }else{
   const check=stageRowClassificationCorrection(receipt.body.change.before,correction);if(!equal(check,receipt.body.change))throw Error("BATCH_CONFLICT");
  }
 }
 return Object.freeze({status:"replay" as const,receipt});
}
/** Exact compact readback of the same immutable receipt, no implicit backfill. */
export async function requireAcceptedCompact(db:LedgerDb,owner:string,receipt:ProvenanceReceipt){
 const row=await db.prepare("SELECT accepted_receipt_digest,compact_json FROM life_capital_ledger WHERE owner_id=? AND batch_id=?").bind(owner,receipt.numeric.batchId).first<{accepted_receipt_digest:string|null;compact_json:string|null}>();
 if(!row||row.compact_json===null)throw Error("ACCEPTED_COMPACT_UNAVAILABLE");
 if(row.accepted_receipt_digest!==receipt.digest||row.compact_json!==await encodeAcceptedCompact(owner,receipt.body.projection,receipt.digest))throw Error("COMPACT_BINDING_MISMATCH");
}
/** Trusted synthetic caller only. One conditional INSERT; no separate metadata write. */
export async function applyProvenance(db:LedgerDb,owner:string,asOf:string,now:string,input:SourceProjection,correction?:Correction,accepted=false):Promise<Readonly<{status:"applied"|"replay";receipt:ProvenanceReceipt}>>{
 boundary(owner,asOf,now);
 const p=await verifySourceProjection(input,asOf,now),b=p.batch;
 const checkedReplay=async(receipt:ProvenanceReceipt)=>{const result=replayProvenance(receipt,p,correction);if(accepted)await requireAcceptedCompact(db,owner,receipt);return result};
 const existing=await readProvenanceReceipt(db,owner,asOf,now,b.batchId);if(existing)return checkedReplay(existing);
 const prior=await readCurrentProvenance(db,owner,asOf,now,b.source,b.month);
 let change:Change|null;
 try{change=transition(p,prior,correction)}
 catch(e){const raced=await readProvenanceReceipt(db,owner,asOf,now,b.batchId);if(raced)return checkedReplay(raced);throw e}
 const body:Body=Object.freeze({version:1,previousBatch:prior?.numeric.batchId??null,projection:p,change});
 const receiptDigest=await sha(body),stored=json({body,digest:receiptDigest});
 const compact=accepted?await encodeAcceptedCompact(owner,p,receiptDigest):null;
 const priorDigest=isAmountCorrection(correction)?correction.expectedReceiptDigest:null;
 if(bytes(stored)>MAX_BYTES)throw Error("PROVENANCE_TOO_LARGE");
 const result=await db.prepare("INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json"+(accepted?",accepted_receipt_digest,compact_json":"")+") "+
 "SELECT ?,?,?,?,?,?,?,?,?"+(accepted?",?,?":"")+" WHERE COALESCE((SELECT MAX(revision) FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=?),0)=? "+
 "AND COALESCE((SELECT MAX(source_revision) FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=?),0)<? "+
 "AND (SELECT batch_id FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1) IS ? AND (? IS NULL OR (SELECT json_extract(provenance_json,'$.digest') FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1)=?) ON CONFLICT DO NOTHING")
 .bind(owner,b.batchId,b.source,b.month,b.expectedRevision+1,b.sourceRevision,p.projectionDigest,json(b.metrics),stored,...(accepted?[receiptDigest,compact]:[]),
 owner,b.source,b.month,b.expectedRevision,owner,b.source,b.month,b.sourceRevision,owner,b.source,b.month,body.previousBatch,priorDigest,owner,b.source,b.month,priorDigest).run() as {success?:boolean;meta?:{changes?:number}};
 if(result.success===false)throw Error("WRITE_FAILED");
 const receipt=await readProvenanceReceipt(db,owner,asOf,now,b.batchId);
 if(!receipt)throw Error("STALE_REVISION");
 const confirmed=await checkedReplay(receipt);
 if(result.meta?.changes===1)return Object.freeze({status:"applied",receipt:confirmed.receipt});
 if(result.meta?.changes===0)return confirmed;
 throw Error("WRITE_OUTCOME_UNKNOWN");
}

// Shared exact persisted-row verifier for bounded read snapshots; no authority or route grant.
export {decode as decodeProvenanceRow,boundary as validateProvenanceContext};
export type ProvenanceRow=Row;

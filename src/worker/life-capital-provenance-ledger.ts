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
 const result=await writeProvenanceRow(db,owner,p,body,receiptDigest,stored,compact,priorDigest,accepted);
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

/** Shared conditional write; only internal verified canonical packages reach this function. */
async function writeProvenanceRow(db:LedgerDb,owner:string,p:SourceProjection,body:Body,receiptDigest:string,stored:string,compact:string|null,priorDigest:string|null,accepted:boolean){
 const b=p.batch;
 return await db.prepare("INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json"+(accepted?",accepted_receipt_digest,compact_json":"")+") "+
 "SELECT ?,?,?,?,?,?,?,?,?"+(accepted?",?,?":"")+" WHERE COALESCE((SELECT MAX(revision) FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=?),0)=? "+
 "AND COALESCE((SELECT MAX(source_revision) FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=?),0)<? "+
 "AND (SELECT batch_id FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1) IS ? AND (? IS NULL OR (SELECT json_extract(provenance_json,'$.digest') FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1)=?) ON CONFLICT DO NOTHING")
 .bind(owner,b.batchId,b.source,b.month,b.expectedRevision+1,b.sourceRevision,p.projectionDigest,json(b.metrics),stored,...(accepted?[receiptDigest,compact]:[]),
 owner,b.source,b.month,b.expectedRevision,owner,b.source,b.month,b.sourceRevision,owner,b.source,b.month,body.previousBatch,priorDigest,owner,b.source,b.month,priorDigest).run() as {success?:boolean;meta?:{changes?:number}};
}
type AcceptedRow=Row&{accepted_receipt_digest:string|null;compact_json:string|null;is_latest:number};
async function acceptedSnapshot(db:LedgerDb,owner:string,b:Pick<SourceProjection["batch"],"source"|"month"|"batchId">){
 const sql="WITH current_row AS (SELECT batch_id FROM life_capital_ledger WHERE owner_id=? AND source=? AND local_month=? ORDER BY revision DESC LIMIT 1) SELECT "+columns+",accepted_receipt_digest,compact_json,CASE WHEN batch_id=(SELECT batch_id FROM current_row) THEN 1 ELSE 0 END AS is_latest FROM life_capital_ledger WHERE owner_id=? AND (batch_id=? OR batch_id=(SELECT batch_id FROM current_row)) LIMIT 3";
 const result=await db.prepare(sql).bind(owner,b.source,b.month,owner,b.batchId).all<AcceptedRow>();
 if(result.results.length>2)throw Error("READBACK_MISMATCH");
 let target:AcceptedRow|null=null,latestRow:AcceptedRow|null=null;
 for(const r of result.results){
  if(r.source!==b.source||r.local_month!==b.month||!(r.is_latest===0||r.is_latest===1))throw Error("READBACK_MISMATCH");
  if(r.batch_id===b.batchId){if(target)throw Error("READBACK_MISMATCH");target=r}
  else if(r.is_latest!==1)throw Error("READBACK_MISMATCH");
  if(r.is_latest===1){if(latestRow)throw Error("READBACK_MISMATCH");latestRow=r}
 }
 if(target&&!latestRow)throw Error("READBACK_MISMATCH");
 return {target,latest:latestRow};
}
async function decodeAccepted(row:AcceptedRow,owner:string,asOf:string,now:string,required=true){
 const receipt=await decode(row,asOf,now);
 if(row.compact_json===null){
  if(required||row.accepted_receipt_digest!==null)throw Error("ACCEPTED_COMPACT_UNAVAILABLE");
 }else if(row.accepted_receipt_digest!==receipt.digest||row.compact_json!==await encodeAcceptedCompact(owner,receipt.body.projection,receipt.digest))throw Error("COMPACT_BINDING_MISMATCH");
 return receipt;
}
function currentRevision(receipt:ProvenanceReceipt,current:ProvenanceReceipt){
 const a=receipt.numeric,b=current.numeric;
 if(a.source!==b.source||a.month!==b.month||b.revision<a.revision||b.sourceRevision<a.sourceRevision||
 (b.revision===a.revision&&(b.batchId!==a.batchId||b.digest!==a.digest||current.digest!==receipt.digest))||
 (b.revision>a.revision&&b.sourceRevision<=a.sourceRevision))throw Error("READBACK_MISMATCH");
 return b.revision;
}
async function independentReplay(s:Awaited<ReturnType<typeof acceptedSnapshot>>,p:SourceProjection,owner:string,asOf:string,now:string,correction?:Correction){
 if(!s.target||!s.latest)throw Error("RECEIPT_NOT_FOUND");
 const receipt=await decodeAccepted(s.target,owner,asOf,now);
 replayProvenance(receipt,p,correction);
 const latestReceipt=s.latest===s.target?receipt:await decodeAccepted(s.latest,owner,asOf,now);
 return Object.freeze({status:"replay" as const,receipt,currentRevision:currentRevision(receipt,latestReceipt)});
}
/** Read-only preview validates the same transition and exposes only aggregate differences. */
export async function inspectAcceptedProjection(db:LedgerDb,owner:string,asOf:string,now:string,input:SourceProjection,correction?:Correction){
 boundary(owner,asOf,now);
 const p=await verifySourceProjection(input,asOf,now),s=await acceptedSnapshot(db,owner,p.batch);
 let prior:ProvenanceReceipt|null=null,duplicate=false,revision=0,expectedReceiptDigest:string;
 if(s.target){
  const r=await independentReplay(s,p,owner,asOf,now,correction);duplicate=true;revision=r.currentRevision;expectedReceiptDigest=r.receipt.digest;
  if(r.receipt.body.previousBatch){
   prior=await readProvenanceReceipt(db,owner,asOf,now,r.receipt.body.previousBatch);
   if(!prior||prior.numeric.source!==p.batch.source||prior.numeric.month!==p.batch.month||prior.numeric.revision!==p.batch.expectedRevision)throw Error("READBACK_MISMATCH");
  }
 }else{
  prior=s.latest?await decodeAccepted(s.latest,owner,asOf,now,false):null;
  revision=prior?.numeric.revision??0;
  const change=transition(p,prior,correction);
  expectedReceiptDigest=await sha({version:1,previousBatch:prior?.numeric.batchId??null,projection:p,change});
 }
 const previous=prior?.body.projection,old=new Map((previous?.rows??[]).map(r=>[rowKey(r),r])),next=new Map(p.rows.map(r=>[rowKey(r),r]));
 let added=0,changed=0,unchanged=0,removed=0;
 for(const [key,r] of next){const was=old.get(key);if(!was)added++;else if(equal(was,r))unchanged++;else changed++}
 for(const [key,r] of old)if(!next.has(key)){removed++;if(r.status==="confirmed"&&!duplicate)throw Error("SOURCE_REMOVAL_REQUIRES_RECONCILIATION")}
 const metrics=p.batch.metrics.map(m=>{
  const before=previous?.batch.metrics.find(v=>v.metric===m.metric),oldDefinition=previous?.definitions.find(v=>v.metric===m.metric),definition=p.definitions.find(v=>v.metric===m.metric);
  return Object.freeze({metric:m.metric,unit:m.unit,before:before?.value??null,beforeCoverage:before?.coverage??"absent",after:m.value,coverage:m.coverage,
   delta:before?.coverage==="complete"&&m.coverage==="complete"&&before.value!==null&&m.value!==null&&equal(oldDefinition,definition)?m.value-before.value:null});
 });
 return Object.freeze({duplicate,currentRevision:revision,expectedReceiptDigest,priorReceiptDigest:prior?.digest??null,expectedRevision:p.batch.expectedRevision,sourceRevision:p.batch.sourceRevision,added,changed,removed,unchanged,metrics:Object.freeze(metrics)});
}
/** Single-invocation acceptance. Input is verified here; no public prepared flag. */
export async function registerAcceptedProjection(db:LedgerDb,owner:string,asOf:string,now:string,input:SourceProjection,correction?:Correction){
 boundary(owner,asOf,now);
 let p:SourceProjection;
 try{p=await verifySourceProjection(input,asOf,now)}catch{throw Error("INVALID_REQUEST")}
 const b=p.batch,s=await acceptedSnapshot(db,owner,p.batch);
 if(s.target)return independentReplay(s,p,owner,asOf,now,correction);
 const prior=s.latest?await decodeAccepted(s.latest,owner,asOf,now,false):null;
 const change=transition(p,prior,correction);
 const body:Body=Object.freeze({version:1,previousBatch:prior?.numeric.batchId??null,projection:p,change});
 const receiptDigest=await sha(body),stored=json({body,digest:receiptDigest});
 if(bytes(stored)>MAX_BYTES)throw Error("PROVENANCE_TOO_LARGE");
 const compact=await encodeAcceptedCompact(owner,p,receiptDigest),priorDigest=isAmountCorrection(correction)?correction.expectedReceiptDigest:null;
 const result=await writeProvenanceRow(db,owner,p,body,receiptDigest,stored,compact,priorDigest,true);
 if(result.success===false)throw Error("WRITE_FAILED");
 const post=await acceptedSnapshot(db,owner,p.batch);
 if(!post.target||!post.latest)throw Error("STALE_REVISION");
 if(result.meta?.changes===0)return independentReplay(post,p,owner,asOf,now,correction);
 if(result.meta?.changes!==1)throw Error("WRITE_OUTCOME_UNKNOWN");
 const row=post.target;
 if(row.batch_id!==b.batchId||row.source!==b.source||row.local_month!==b.month||row.revision!==b.expectedRevision+1||row.source_revision!==b.sourceRevision||
 row.digest!==p.projectionDigest||row.metrics_json!==json(b.metrics)||row.provenance_json!==stored||row.accepted_receipt_digest!==receiptDigest||row.compact_json!==compact)throw Error("READBACK_MISMATCH");
 const numeric:Staged=Object.freeze({source:b.source,month:b.month,revision:row.revision,sourceRevision:b.sourceRevision,batchId:b.batchId,digest:p.projectionDigest,metrics:b.metrics});
 const receipt:ProvenanceReceipt=Object.freeze({body,digest:receiptDigest,numeric});
 const latestReceipt=post.latest===row?receipt:await decodeAccepted(post.latest,owner,asOf,now);
 return Object.freeze({status:"applied" as const,receipt,currentRevision:currentRevision(receipt,latestReceipt)});
}

/** Portable read-only locator; trusted owner and clock are supplied separately. */
export type AcceptedReceiptLocator=Readonly<{version:1;source:Source;month:string;batchId:string;receiptDigest:string}>;
export type AcceptedReceiptLookup=Readonly<{status:"verified";source:Source;month:string;batchId:string;receiptDigest:string;revision:number;currentRevision:number;visibility:"current"|"superseded"}>|Readonly<{status:"not_found"|"mismatch"|"unavailable"|"rejected";code:string}>;
export async function lookupAcceptedReceipt(db:LedgerDb,owner:string,asOf:string,now:string,input:unknown):Promise<AcceptedReceiptLookup>{
 let locator:AcceptedReceiptLocator;
 try{
  boundary(owner,asOf,now);
  if(typeof input!=="object"||input===null||Array.isArray(input))throw Error("INVALID_RECEIPT_LOCATOR");
  const v=input as Record<string,unknown>,keys=["version","source","month","batchId","receiptDigest"];
  if(Object.keys(v).length!==keys.length||!keys.every(k=>Object.prototype.hasOwnProperty.call(v,k))||
   v.version!==1||typeof v.source!=="string"||!SOURCES.includes(v.source as Source)||!isMonth(v.month)||v.month>=asOf||
   typeof v.batchId!=="string"||!/^lc4_[a-f0-9]{64}$/.test(v.batchId)||!digestOK(v.receiptDigest))throw Error("INVALID_RECEIPT_LOCATOR");
  locator=Object.freeze({version:1,source:v.source as Source,month:v.month,batchId:v.batchId,receiptDigest:v.receiptDigest});
 }catch{return Object.freeze({status:"rejected",code:"INVALID_RECEIPT_LOCATOR"})}
 try{
  const s=await acceptedSnapshot(db,owner,locator);
  if(!s.target)return Object.freeze({status:"not_found",code:"RECEIPT_NOT_FOUND"});
  if(!s.latest)throw Error("READBACK_MISMATCH");
  const receipt=await decodeAccepted(s.target,owner,asOf,now);
  if(receipt.digest!==locator.receiptDigest)return Object.freeze({status:"mismatch",code:"RECEIPT_DIGEST_MISMATCH"});
  const latest=s.latest===s.target?receipt:await decodeAccepted(s.latest,owner,asOf,now);
  const current=currentRevision(receipt,latest);
  return Object.freeze({status:"verified",source:locator.source,month:locator.month,batchId:locator.batchId,receiptDigest:receipt.digest,revision:receipt.numeric.revision,currentRevision:current,visibility:current===receipt.numeric.revision?"current":"superseded"});
 }catch{return Object.freeze({status:"unavailable",code:"RECEIPT_READBACK_UNAVAILABLE"})}
}

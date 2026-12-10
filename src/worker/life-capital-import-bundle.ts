import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS,ATTENDANCE_HEADERS} from "../shared/life-capital-master-extractor";
import {COUNT_HEADERS} from "../shared/life-capital-count-extractor";
import {verifySourceProjection,type SourceProjection} from "../shared/life-capital-source-adapters";
import type {Source} from "../shared/life-capital-projection";
import {normalizeMasterValues} from "../shared/life-capital-master-values";
import {prepareMonthlyImport,type MonthlyImportInput} from "./life-capital-monthly-import";
import {inspectAcceptedProjection,validateProvenanceContext,type ProvenanceOperation,type AcceptedReceiptLocator} from "./life-capital-provenance-ledger";
import {processAcceptedCommand,reconcileAcceptedCommand,type EnrichedResult} from "./life-capital-enriched-commands";
import type {LedgerDb} from "./life-capital-ledger";
export const IMPORT_BUNDLE_MAX_BYTES=262144;
export const IMPORT_SOURCE_MAX_BYTES=2097152;
const HEADER_VERSION="lc4-master-v1";
type Summary=Awaited<ReturnType<typeof prepareMonthlyImport>>["summary"];
type Body=Readonly<{version:1;headerVersion:typeof HEADER_VERSION;headerDigest:string;projection:SourceProjection;mutation:ProvenanceOperation|null;summary:Summary}>;
const record=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const json=(v:unknown)=>JSON.stringify(v);
const bytes=(s:string)=>new TextEncoder().encode(s).byteLength;
async function digest(v:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(json(v)))),b=>b.toString(16).padStart(2,"0")).join("")}
function headers(source:Source){
 return source==="household"?[HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS]:source==="attendance"?[ATTENDANCE_HEADERS]:COUNT_HEADERS[source];
}
function safeCode(e:unknown){return e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"IMPORT_UNAVAILABLE"}
function parseBounded(raw:string,limit:number){
 if(typeof raw!=="string"||raw.length>limit||bytes(raw)>limit)throw Error("IMPORT_TOO_LARGE");
 try{return JSON.parse(raw) as unknown}catch{throw Error("INVALID_IMPORT_JSON")}
}
/** Reconstruct only the exact aggregate summary, not raw source rows or asserted credentials. */
function checkedSummary(v:unknown,p:SourceProjection):Summary{
 if(!exact(v,["requestedCoverage","inputRows","groupedOrDuplicateRows","referenceRows","counts","reconciliation"])||
 !(v.requestedCoverage==="complete"||v.requestedCoverage==="partial"||v.requestedCoverage==="unknown")||
 !p.definitions.every(d=>d.coverage===v.requestedCoverage)||!integer(v.inputRows)||v.inputRows>20000||
 !integer(v.groupedOrDuplicateRows)||!integer(v.referenceRows)||!exact(v.counts,["confirmed","excluded","pending"]))throw Error("INVALID_IMPORT_SUMMARY");
 const counts={confirmed:0,excluded:0,pending:0};for(const r of p.rows)counts[r.status]++;
 if(!Object.entries(counts).every(([k,n])=>record(v.counts)&&v.counts[k]===n))throw Error("INVALID_IMPORT_SUMMARY");
 const source=p.batch.source,r=v.reconciliation;
 let reconciliation:unknown=null;
 if(source==="attendance"){
  if(r!==null||v.inputRows>1||v.referenceRows!==0||v.groupedOrDuplicateRows!==0)throw Error("INVALID_IMPORT_SUMMARY");
 }else{
  if(v.inputRows!==p.rows.length+v.groupedOrDuplicateRows+v.referenceRows)throw Error("INVALID_IMPORT_SUMMARY");
  if(source==="household"){
   if(v.referenceRows>1||!exact(r,["observed","expected","difference","pending"])||!integer(r.observed)||!(r.expected===null||integer(r.expected))||r.pending!==counts.pending||
    r.difference!==(r.expected===null?null:r.observed-r.expected)||r.observed!==p.rows.filter(x=>x.status==="confirmed").reduce((n,x)=>n+x.value!,0)||
    (v.requestedCoverage==="complete"&&(counts.pending!==0||r.expected!==r.observed)))throw Error("INVALID_IMPORT_SUMMARY");
   reconciliation=Object.freeze({observed:r.observed,expected:r.expected,difference:r.difference,pending:r.pending});
  }else{
   if(!exact(r,["confirmed","pending","excluded","expected"])||r.confirmed!==counts.confirmed||r.pending!==counts.pending||r.excluded!==counts.excluded||
    !(r.expected===null||integer(r.expected))||(v.requestedCoverage==="complete"&&(counts.pending!==0||r.expected!==counts.confirmed)))throw Error("INVALID_IMPORT_SUMMARY");
   reconciliation=Object.freeze({confirmed:counts.confirmed,pending:counts.pending,excluded:counts.excluded,expected:r.expected});
  }
 }
 return Object.freeze({requestedCoverage:v.requestedCoverage,inputRows:v.inputRows,groupedOrDuplicateRows:v.groupedOrDuplicateRows,referenceRows:v.referenceRows,counts:Object.freeze(counts),reconciliation});
}
function checkedMutation(v:unknown,p:SourceProjection):ProvenanceOperation|null{
 if(v===null)return null;
 if(!record(v))throw Error("INVALID_IMPORT_MUTATION");
 const amount=v.operation==="correct_amount",cancel=v.operation==="cancel";
 const keys=amount?["operation","source","month","key","metric","expectedProjectionRevision","expectedReceiptDigest","expectedClassificationRevision","oldYen","newYen","sourceAsOf","observedTotalYen","expectedTotalYen","reasonCode","authority"]:
 cancel?["operation","source","month","key","metric","expectedProjectionRevision","expectedRevision","reasonCode","authority"]:["key","metric","expectedRevision","primary","tags","ruleVersion","reasonCode"];
 const code=(x:unknown)=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(x);
 if(!exact(v,keys)||!code(v.key)||!code(v.metric)||!code(v.reasonCode)||!p.rows.some(r=>r.key===v.key&&r.metric===v.metric))throw Error("INVALID_IMPORT_MUTATION");
 if(amount||cancel){
  if(v.source!==p.batch.source||v.month!==p.batch.month||v.expectedProjectionRevision!==p.batch.expectedRevision||v.authority!=="owner_confirmed")throw Error("INVALID_IMPORT_MUTATION");
  if(amount&&(!hex(v.expectedReceiptDigest)||!(v.expectedClassificationRevision===null||integer(v.expectedClassificationRevision))||![v.oldYen,v.newYen,v.observedTotalYen,v.expectedTotalYen].every(integer)||v.sourceAsOf!==p.sourceAsOf))throw Error("INVALID_IMPORT_MUTATION");
  if(cancel&&!integer(v.expectedRevision))throw Error("INVALID_IMPORT_MUTATION");
 }else if(!integer(v.expectedRevision)||!code(v.primary)||!code(v.ruleVersion)||!Array.isArray(v.tags)||v.tags.length>20||!v.tags.every(code))throw Error("INVALID_IMPORT_MUTATION");
 return Object.freeze(Object.fromEntries(keys.map(k=>[k,v[k]]))) as ProvenanceOperation;
}
async function encode(body:Body){const raw=json({body,digest:await digest(body)});if(bytes(raw)>IMPORT_BUNDLE_MAX_BYTES)throw Error("IMPORT_TOO_LARGE");return raw}
/** Trusted source caller maps real identifiers to opaque keys before export. Hash is not origin proof. */
export async function createImportBundle(input:MonthlyImportInput,asOf:string,now:string){
 const {projection,summary,mutation}=await prepareMonthlyImport(input,asOf,now);
 const body:Body={version:1,headerVersion:HEADER_VERSION,headerDigest:await digest(headers(projection.batch.source)),projection,mutation:checkedMutation(mutation,projection),summary:checkedSummary(summary,projection)};
 return encode(body);
}
export async function createImportBundleFromJson(raw:string,asOf:string,now:string){
 const input=parseBounded(raw,IMPORT_SOURCE_MAX_BYTES);
 if(!record(input))throw Error("INVALID_IMPORT_JSON");
 return createImportBundle(input as unknown as MonthlyImportInput,asOf,now);
}
async function decode(raw:string,asOf:string,now:string){
 const v=parseBounded(raw,IMPORT_BUNDLE_MAX_BYTES);
 if(!exact(v,["body","digest"])||!hex(v.digest)||!exact(v.body,["version","headerVersion","headerDigest","projection","mutation","summary"]))throw Error("INVALID_IMPORT_BUNDLE");
 const b=v.body;
 if(b.version!==1||b.headerVersion!==HEADER_VERSION||!hex(b.headerDigest)||!(b.mutation===null||record(b.mutation))||
 !exact(b.projection,["batch","projectionDigest","evidenceDigest","sourceAsOf","definitions","rows"]))throw Error("INVALID_IMPORT_BUNDLE");
 const p=await verifySourceProjection(b.projection as unknown as SourceProjection,asOf,now);
 if(await digest(headers(p.batch.source))!==b.headerDigest)throw Error("IMPORT_HEADER_MISMATCH");
 const body:Body={version:1,headerVersion:HEADER_VERSION,headerDigest:b.headerDigest,projection:p,mutation:checkedMutation(b.mutation,p),summary:checkedSummary(b.summary,p)};
 if(await encode(body)!==raw)throw Error("IMPORT_DIGEST_MISMATCH");
 return {body,digest:v.digest};
}
type Basis=Readonly<{version:1;owner:string;source:Source;month:string;bundleDigest:string;commandId:string;expectedRevision:number;priorReceiptDigest:string|null;previewDigest:string}>;
export type ImportBasis=Readonly<{body:Basis;digest:string}>;
async function open(db:LedgerDb,owner:string,asOf:string,now:string,raw:string){
 validateProvenanceContext(owner,asOf,now);
 const bundle=await decode(raw,asOf,now),p=bundle.body.projection;
 const diff=await inspectAcceptedProjection(db,owner,asOf,now,p,bundle.body.mutation??undefined);
 // Duplicate/current revision are live receipt state, not the originally confirmed change.
 const stable={priorReceiptDigest:diff.priorReceiptDigest,expectedRevision:diff.expectedRevision,sourceRevision:diff.sourceRevision,added:diff.added,changed:diff.changed,removed:diff.removed,unchanged:diff.unchanged,metrics:diff.metrics};
 const preview=Object.freeze({source:p.batch.source,month:p.batch.month,commandId:p.batch.batchId,sourceAsOf:p.sourceAsOf,...bundle.body.summary,diff});
 const body:Basis={version:1,owner,source:p.batch.source,month:p.batch.month,bundleDigest:bundle.digest,commandId:p.batch.batchId,expectedRevision:p.batch.expectedRevision,priorReceiptDigest:diff.priorReceiptDigest,previewDigest:await digest([bundle.digest,stable])};
 const basis=Object.freeze({body:Object.freeze(body),digest:await digest(body)});
 const command=Object.freeze({contract_version:2,command_id:p.batch.batchId,operation:"project_enriched_month",payload:p,mutation:bundle.body.mutation});
 const receiptLocator:AcceptedReceiptLocator=Object.freeze({version:1,source:p.batch.source,month:p.batch.month,batchId:p.batch.batchId,receiptDigest:diff.expectedReceiptDigest});
 return {basis,preview,command,receiptLocator};
}
export async function previewImportBundle(db:LedgerDb,owner:string,asOf:string,now:string,raw:string){
 try{const s=await open(db,owner,asOf,now,raw);return Object.freeze({status:s.preview.diff.duplicate?"duplicate" as const:"ready" as const,preview:s.preview,basis:s.basis,receiptLocator:s.receiptLocator})}
 catch(e){return Object.freeze({status:"blocked" as const,code:safeCode(e)})}
}
/** Explicit trusted local action. A saved basis is not an authorization token. */
export async function executeImportBundle(db:LedgerDb,owner:string,asOf:string,now:string,raw:string,basisJson:string,acceptDigest:string,operation:"confirm"|"receipt"):Promise<EnrichedResult>{
 try{
  if(operation!=="confirm"&&operation!=="receipt")throw Error("INVALID_IMPORT_OPERATION");
  const supplied=parseBounded(basisJson,8192);
  if(!exact(supplied,["body","digest"])||!hex(supplied.digest)||!exact(supplied.body,["version","owner","source","month","bundleDigest","commandId","expectedRevision","priorReceiptDigest","previewDigest"])||
   supplied.digest!==acceptDigest||supplied.body.owner!==owner||await digest(supplied.body)!==supplied.digest)throw Error("CONFIRMATION_MISMATCH");
  const s=await open(db,owner,asOf,now,raw);
  if(json(s.basis)!==json(supplied))throw Error("CONFIRMATION_MISMATCH");
  return operation==="confirm"?await processAcceptedCommand(db,owner,asOf,now,s.command):await reconcileAcceptedCommand(db,owner,asOf,now,s.command);
 }catch(e){const code=safeCode(e);return Object.freeze({status:code==="STALE_REVISION"||code==="STALE_SOURCE"||code==="BATCH_CONFLICT"?"conflict" as const:"rejected" as const,code})}
}

/** Bounded explicit source-side values; no DB or connector write. */
export async function createImportBundleFromValuesJson(raw:string,asOf:string,now:string){
 return createImportBundle(normalizeMasterValues(parseBounded(raw,IMPORT_SOURCE_MAX_BYTES)),asOf,now);
}

/** Existing canonical decoder, exposed only for local bundle export validation. */
export async function validateImportBundle(raw:string,asOf:string,now:string){await decode(raw,asOf,now)}

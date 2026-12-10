import {LC_REGISTRY,stageLifeCapital,type Batch,type Metric,type Source,type Staged} from "./life-capital-projection";
import {DOMAINS,SOURCES,checkedAdd,isMonth,allocateLifeCapital,compareLifeCapital,type MonthSlot,type Series,type Definition} from "./life-capital-analysis";
type Domain=typeof DOMAINS[number];
type Coverage=Metric["coverage"];
type Status="confirmed"|"excluded"|"pending";
type Classification=Readonly<{revision:number;primary:Domain;tags:readonly string[];ruleVersion:string;evidence:"source_rule"|"owner_confirmed";reasonCode:string}>;
type Tombstone=Readonly<{classificationRevision:number;reasonCode:string;authority:"owner_confirmed"}>;
export type NormalizedRow=Readonly<{key:string;metric:string;status:Status;value:number|null;classification?:Classification;cancellation?:Tombstone}>;
export type CancellationRequest=Readonly<{operation:"cancel";source:Source;month:string;key:string;metric:string;expectedProjectionRevision:number;expectedRevision:number;reasonCode:string;authority:"owner_confirmed"}>;
type MetricEvidence=Readonly<{metric:string;coverage:Coverage;definitionVersion:string;regime?:string}>;
export type MasterObservation=Readonly<{source:Source;month:string;sourceRevision:number;expectedRevision:number;sourceAsOf:string;metrics:readonly MetricEvidence[];rows:readonly NormalizedRow[]}>;
export type SourceProjection=Readonly<{batch:Batch;projectionDigest:string;evidenceDigest:string;sourceAsOf:string;definitions:readonly MetricEvidence[];rows:readonly NormalizedRow[]}>;
const code=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const instant=(v:unknown):v is string=>typeof v==="string"&&/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const exact=(v:object,required:readonly string[],optional:readonly string[]=[])=>required.every(k=>Object.prototype.hasOwnProperty.call(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
function closedAt(month:string){const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y,m,1)-9*3600000).toISOString()}
function openedAt(month:string){const [y,m]=month.split("-").map(Number);return new Date(Date.UTC(y,m-1,1)-9*3600000).toISOString()}
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
async function hash(value:unknown){const bytes=new TextEncoder().encode(JSON.stringify(value));return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("")}
function classify(c:Classification):Classification{
 if(!c||typeof c!=="object"||!exact(c,["revision","primary","tags","ruleVersion","evidence","reasonCode"])||!integer(c.revision)||c.revision<1||!DOMAINS.includes(c.primary)||
 !Array.isArray(c.tags)||c.tags.length>20||!c.tags.every(code)||!code(c.ruleVersion)||!code(c.reasonCode)||!["source_rule","owner_confirmed"].includes(c.evidence))throw Error("INVALID_CLASSIFICATION");
 return Object.freeze({revision:c.revision,primary:c.primary,tags:Object.freeze([...new Set(c.tags)].sort(cmp)),ruleVersion:c.ruleVersion,evidence:c.evidence,reasonCode:c.reasonCode});
}
/** Pure staged owner correction; actual owner authorization/persistence is not provided by this module. */
export function stageClassificationCorrection(current:Classification,request:Readonly<{expectedRevision:number;primary:Domain;tags:readonly string[];ruleVersion:string;reasonCode:string}>){
 const before=classify(current);
 if(!request||typeof request!=="object"||!exact(request,["expectedRevision","primary","tags","ruleVersion","reasonCode"])||request.expectedRevision!==before.revision||before.revision===Number.MAX_SAFE_INTEGER)throw Error("STALE_CLASSIFICATION");
 const after=classify({revision:before.revision+1,primary:request.primary,tags:request.tags,ruleVersion:request.ruleVersion,reasonCode:request.reasonCode,evidence:"owner_confirmed"});
 return Object.freeze({before,after});
}
function normalizeRow(r:NormalizedRow,registry:Readonly<Record<string,Metric["unit"]>>):NormalizedRow{
 if(!r||typeof r!=="object"||!exact(r,["key","metric","status","value"],["classification","cancellation"])||!code(r.key)||!Object.prototype.hasOwnProperty.call(registry,r.metric)||
 !["confirmed","excluded","pending"].includes(r.status)||(r.status==="confirmed"?!integer(r.value):r.value!==null))throw Error("INVALID_SOURCE_ROW");
 if(r.status==="confirmed"&&registry[r.metric]==="count"&&r.value!==1)throw Error("COUNT_NOT_EVENT");
 if(r.classification!==undefined&&(r.status!=="confirmed"||registry[r.metric]==="count"||r.metric==="overtime_minutes"))throw Error("INVALID_CLASSIFICATION_SCOPE");
 const t=r.cancellation;
 if(t!==undefined&&(r.status!=="excluded"||r.classification!==undefined||registry[r.metric]==="count"||r.metric==="overtime_minutes"||!t||!exact(t,["classificationRevision","reasonCode","authority"])||!integer(t.classificationRevision)||t.classificationRevision<1||!code(t.reasonCode)||t.authority!=="owner_confirmed"))throw Error("INVALID_CANCELLATION");
 return Object.freeze({key:r.key,metric:r.metric,status:r.status,value:r.value,...(r.classification===undefined?{}:{classification:classify(r.classification)}),...(t===undefined?{}:{cancellation:Object.freeze({classificationRevision:t.classificationRevision,reasonCode:t.reasonCode,authority:t.authority})})});
}
/** Explicit event identity and immutable before/after; no raw amount or key changes. */
export function stageRowClassificationCorrection(row:NormalizedRow,request:Readonly<{key:string;metric:string;expectedRevision:number;primary:Domain;tags:readonly string[];ruleVersion:string;reasonCode:string}>){
 if(!row.classification||row.status!=="confirmed"||!code(row.key)||!integer(row.value)||!request||!exact(request,["key","metric","expectedRevision","primary","tags","ruleVersion","reasonCode"])||request.key!==row.key||request.metric!==row.metric)throw Error("WRONG_CLASSIFICATION_TARGET");
 const {expectedRevision,primary,tags,ruleVersion,reasonCode}=request;
 const change=stageClassificationCorrection(row.classification,{expectedRevision,primary,tags,ruleVersion,reasonCode});
 const before=Object.freeze({key:row.key,metric:row.metric,status:row.status,value:row.value,classification:change.before});
 const after=Object.freeze({...before,classification:change.after});
 return Object.freeze({before,after});
}
/** Pure explicit cancellation; caller must establish trusted owner authority and source/month CAS. */
export function stageRowCancellation(row:NormalizedRow,request:CancellationRequest){
 if(!request||!exact(request,["operation","source","month","key","metric","expectedProjectionRevision","expectedRevision","reasonCode","authority"])||request.operation!=="cancel"||!SOURCES.includes(request.source)||!isMonth(request.month)||!integer(request.expectedProjectionRevision)||request.expectedProjectionRevision<1||request.authority!=="owner_confirmed"||!code(request.reasonCode)||!row.classification||row.status!=="confirmed"||row.key!==request.key||row.metric!==request.metric||row.classification.revision!==request.expectedRevision)throw Error("INVALID_CANCELLATION_TARGET");
 const before=normalizeRow(row,LC_REGISTRY[request.source]);
 const after=normalizeRow({key:before.key,metric:before.metric,status:"excluded",value:null,cancellation:{classificationRevision:request.expectedRevision,reasonCode:request.reasonCode,authority:request.authority}},LC_REGISTRY[request.source]);
 return Object.freeze({operation:"cancel" as const,before,after});
}
function definition(d:MetricEvidence,source:Source,registry:Readonly<Record<string,Metric["unit"]>>):MetricEvidence{
 if(!d||typeof d!=="object"||!exact(d,["metric","coverage","definitionVersion"],["regime"])||!Object.prototype.hasOwnProperty.call(registry,d.metric)||
 !["complete","partial","unknown"].includes(d.coverage)||!code(d.definitionVersion)||(d.regime!==undefined&&(source!=="attendance"||d.metric!=="overtime_minutes"||!code(d.regime))))throw Error("INVALID_DEFINITION");
 return Object.freeze({metric:d.metric,coverage:d.coverage,definitionVersion:d.definitionVersion,...(d.regime===undefined?{}:{regime:d.regime})});
}
/** Only synthetic normalized observations. trustedNow is server/test context, not input. */
export async function projectMasterObservation(input:MasterObservation,asOfMonth:string,trustedNow:string):Promise<SourceProjection>{
 if(!input||typeof input!=="object"||!exact(input,["source","month","sourceRevision","expectedRevision","sourceAsOf","metrics","rows"])||!SOURCES.includes(input.source)||!isMonth(input.month)||
 !isMonth(asOfMonth)||input.month>=asOfMonth||!instant(trustedNow)||!instant(input.sourceAsOf)||input.sourceAsOf>trustedNow||
 !integer(input.sourceRevision)||input.sourceRevision===0||!integer(input.expectedRevision)||input.expectedRevision===Number.MAX_SAFE_INTEGER||
 !Array.isArray(input.rows)||input.rows.length>10000||!Array.isArray(input.metrics))throw Error("INVALID_OBSERVATION");
 const registry:Readonly<Record<string,Metric["unit"]>>=LC_REGISTRY[input.source],keys=Object.keys(registry);
 const defs=new Map<string,MetricEvidence>();
 for(const raw of input.metrics){const d=definition(raw,input.source,registry);if(defs.has(d.metric))throw Error("DUPLICATE_DEFINITION");defs.set(d.metric,d)}
 if(defs.size!==keys.length)throw Error("MISSING_DEFINITION");
 const seen=new Map<string,NormalizedRow>();
 for(const raw of input.rows){
  const r=normalizeRow(raw,registry),k=r.metric+":"+r.key,prior=seen.get(k);
  if(prior&&JSON.stringify(prior)!==JSON.stringify(r))throw Error("SOURCE_CONFLICT");seen.set(k,r);
 }
 const rows=Object.freeze([...seen.values()].sort((a,b)=>cmp(a.metric,b.metric)||cmp(a.key,b.key)));
 if(rows.some(r=>r.status==="confirmed")&&input.sourceAsOf<openedAt(input.month))throw Error("PREMATURE_OBSERVATION");
 const definitions=Object.freeze(keys.map(metric=>defs.get(metric)!));
 const metrics:Metric[]=definitions.map(d=>{
  const relevant=rows.filter(r=>r.metric===d.metric),confirmed=relevant.filter(r=>r.status==="confirmed"),pending=relevant.some(r=>r.status==="pending");
  if(input.source==="attendance"&&relevant.length>1)throw Error("MULTIPLE_ATTENDANCE_ROWS");
  if(d.coverage==="unknown"&&confirmed.length)throw Error("CONTRADICTORY_COVERAGE");
  if(d.coverage==="complete"&&input.sourceAsOf<closedAt(input.month))throw Error("PREMATURE_COMPLETE");
  let coverage=d.coverage;
  if(pending&&coverage==="complete")coverage="partial";
  if(input.source==="attendance"&&confirmed.length===0)coverage="unknown";
  let sum=0;for(const r of confirmed)sum=checkedAdd(sum,r.value!);
  if(coverage==="partial"&&sum===0)coverage="unknown";
  return Object.freeze({metric:d.metric,unit:registry[d.metric],coverage,value:coverage==="unknown"?null:sum});
 });
 if(input.source==="attendance"){
  const w=metrics.find(m=>m.metric==="work_minutes")!,o=metrics.find(m=>m.metric==="overtime_minutes")!;
  if(w.coverage==="complete"&&w.value!==null&&o.value!==null&&o.value>w.value)throw Error("INVALID_OVERTIME");
 }
 const evidenceDigest=await hash([1,input.source,input.month,input.sourceRevision,input.expectedRevision,input.sourceAsOf,definitions,rows]);
 // Bind complete evidence into identity; numeric V1 digest also binds batchId. Not a provenance receipt.
 const batch:Batch=Object.freeze({version:1,source:input.source,month:input.month,sourceRevision:input.sourceRevision,expectedRevision:input.expectedRevision,batchId:"lc4_"+evidenceDigest,metrics:Object.freeze(metrics)});
 const current:Staged|null=batch.expectedRevision===0?null:{source:batch.source,month:batch.month,revision:batch.expectedRevision,sourceRevision:0,batchId:"",digest:"",metrics:[]};
 const result=await stageLifeCapital(batch,asOfMonth,current);
 return Object.freeze({batch,projectionDigest:result.projection.digest,evidenceDigest,sourceAsOf:input.sourceAsOf,definitions,rows});
}
export async function verifySourceProjection(p:SourceProjection,asOfMonth:string,trustedNow:string){
 const b=p.batch;
 const checked=await projectMasterObservation({source:b.source,month:b.month,sourceRevision:b.sourceRevision,expectedRevision:b.expectedRevision,sourceAsOf:p.sourceAsOf,metrics:p.definitions,rows:p.rows},asOfMonth,trustedNow);
 if(checked.evidenceDigest!==p.evidenceDigest||checked.projectionDigest!==p.projectionDigest||JSON.stringify(checked.batch)!==JSON.stringify(b))throw Error("EVIDENCE_MISMATCH");
 return checked;
}
/** Definition only for matching numeric revision and verified evidence in all included months. */
export async function periodDefinition(series:Series,slots:readonly MonthSlot[],evidence:readonly SourceProjection[],asOfMonth:string,trustedNow:string):Promise<Definition|undefined>{
 if(series.state!=="complete"||series.eligible<1)return undefined;
 let result:Definition|undefined;
 for(const month of series.months.filter(m=>m.state!=="outside")){
  const matches=slots.filter(s=>s.source===series.source&&s.month===month.month);
  const candidates=evidence.filter(p=>p.batch.source===series.source&&p.batch.month===month.month);
  if(matches.length!==1||candidates.length!==1)return undefined;
  const slot=matches[0],p=await verifySourceProjection(candidates[0],asOfMonth,trustedNow);
  if(slot.revision!==p.batch.expectedRevision+1||slot.sourceRevision!==p.batch.sourceRevision||JSON.stringify(slot.metrics)!==JSON.stringify(p.batch.metrics))return undefined;
  const m=p.batch.metrics.find(x=>x.metric===series.metric),d=p.definitions.find(x=>x.metric===series.metric);
  if(!m||m.coverage!=="complete"||m.value!==month.value||!d||(series.metric==="overtime_minutes"&&!d.regime))return undefined;
  const next={id:d.definitionVersion,...(d.regime?{regime:d.regime}:{})};
  if(result&&JSON.stringify(result)!==JSON.stringify(next))return undefined;result=next;
 }
 return result;
}
export async function compareWithEvidence(now:Series,prior:Series,slots:readonly MonthSlot[],evidence:readonly SourceProjection[],asOfMonth:string,trustedNow:string){
 const a=await periodDefinition(now,slots,evidence,asOfMonth,trustedNow),b=await periodDefinition(prior,slots,evidence,asOfMonth,trustedNow);
 return compareLifeCapital(now,prior,a,b);
}
export async function allocationFromEvidence(input:SourceProjection,asOfMonth:string,trustedNow:string){
 const p=await verifySourceProjection(input,asOfMonth,trustedNow);
 const metric=p.batch.metrics.find(m=>m.metric==="outflow_yen"||m.metric==="work_minutes");
 if(!metric||metric.coverage!=="complete"||metric.value===null)return null;
 const rows=p.rows.filter(r=>r.metric===metric.metric&&r.status==="confirmed");
 if(rows.some(r=>!r.classification))return null;
 return allocateLifeCapital({unit:metric.unit==="yen"?"yen":"minutes",total:metric.value,complete:true,rows:rows.map(r=>({key:r.key,primary:r.classification!.primary,value:r.value!,tags:r.classification!.tags,ruleVersion:r.classification!.ruleVersion,evidence:"confirmed"}))});
}

// Synthetic source-specific field contract: extractor must establish stable key and status first.
// Exact actual spreadsheet column mapping and upstream source authority are separate adoption work.
const EVENT_RULES={
 amazon:{metric:"orders",confirmed:"confirmed_order",excluded:["canceled"],pending:["unreconciled"]},
 rakuten:{metric:"orders",confirmed:"confirmed_order",excluded:["canceled"],pending:["unreconciled"]},
 travel:{metric:"travel_segments",confirmed:"utilized",excluded:["planned","canceled"],pending:["unverified"]},
 dining:{metric:"visits",confirmed:"confirmed_food_visit",excluded:["reservation","non_food"],pending:["unverified"]},
 uber:{metric:"orders",confirmed:"fulfilled",excluded:["canceled","refund_record"],pending:["unreconciled"]},
 kobo:{metric:"books",confirmed:"purchased_item",excluded:["canceled","group_summary"],pending:["unreconciled"]},
 golf:{metric:"rounds",confirmed:"played",excluded:["planned","canceled"],pending:["unverified"]}
} as const;
function minutes(clock:unknown,decimal:unknown):number{
 if(typeof clock!=="string"||!/^\d{1,5}:[0-5]\d$/.test(clock))throw Error("INVALID_WORK_TIME");
 const [h,m]=clock.split(":").map(Number),n=h*60+m;
 if(!integer(n)||n>31*24*60)throw Error("INVALID_WORK_TIME");
 // The original H:mm is authoritative; rounded decimal hours only corroborate it.
 if(decimal!==undefined&&(typeof decimal!=="number"||!Number.isFinite(decimal)||Math.abs(decimal-n/60)>0.005000001))throw Error("WORK_TIME_MISMATCH");
 return n;
}
export function normalizeMasterEvent(source:Source,input:unknown):NormalizedRow{
 if(typeof input!=="object"||input===null||Array.isArray(input))throw Error("INVALID_MASTER_EVENT");
 const r=input as Record<string,unknown>;
 if(!code(r.key)||typeof r.kind!=="string")throw Error("INVALID_MASTER_EVENT");
 if(source==="household"){
  if(!exact(r,["key","kind"],["yen","classification"]))throw Error("INVALID_MASTER_EVENT");
  if(r.kind==="reconciled_outflow"&&integer(r.yen))return normalizeRow({key:r.key,metric:"outflow_yen",status:"confirmed",value:r.yen,...(r.classification===undefined?{}:{classification:r.classification as Classification})},LC_REGISTRY.household);
  if(r.yen!==undefined||r.classification!==undefined)throw Error("INVALID_MASTER_EVENT");
  if(["transfer","atm_withdrawal","forecast","settlement_duplicate"].includes(r.kind))return {key:r.key,metric:"outflow_yen",status:"excluded",value:null};
  if(r.kind==="unreconciled")return {key:r.key,metric:"outflow_yen",status:"pending",value:null};
  throw Error("INVALID_MASTER_EVENT");
 }
 if(source==="attendance"){
  if(!exact(r,["key","kind","metric"],["clock","decimal","classification"])||(r.metric!=="work_minutes"&&r.metric!=="overtime_minutes"))throw Error("INVALID_MASTER_EVENT");
  if(r.kind==="confirmed_month"||r.kind==="confirmed_no_work"){
   const value=r.kind==="confirmed_no_work"?0:minutes(r.clock,r.decimal);
   if(r.kind==="confirmed_no_work"&&(r.clock!==undefined||r.decimal!==undefined))throw Error("INVALID_MASTER_EVENT");
   return normalizeRow({key:r.key,metric:r.metric,status:"confirmed",value,...(r.classification===undefined?{}:{classification:r.classification as Classification})},LC_REGISTRY.attendance);
  }
  if(r.kind==="unverified"&&r.clock===undefined&&r.decimal===undefined&&r.classification===undefined)return {key:r.key,metric:r.metric,status:"pending",value:null};
  throw Error("INVALID_MASTER_EVENT");
 }
 if(!Object.prototype.hasOwnProperty.call(EVENT_RULES,source)||!exact(r,["key","kind"]))throw Error("INVALID_MASTER_EVENT");
 const rule=EVENT_RULES[source as keyof typeof EVENT_RULES];
 if(r.kind===rule.confirmed)return {key:r.key,metric:rule.metric,status:"confirmed",value:1};
 if((rule.excluded as readonly string[]).includes(r.kind))return {key:r.key,metric:rule.metric,status:"excluded",value:null};
 if((rule.pending as readonly string[]).includes(r.kind))return {key:r.key,metric:rule.metric,status:"pending",value:null};
 throw Error("INVALID_MASTER_EVENT");
}

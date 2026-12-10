import {allocateLifeCapital,DOMAINS,isMonth,SOURCES,type Definition} from "./life-capital-analysis";
import {LC_REGISTRY,type Source,type Metric} from "./life-capital-projection";
import type {SourceProjection} from "./life-capital-source-adapters";
import type {VerifiedSlot,VerifiedAllocation} from "./life-capital-verified-model";
export const COMPACT_MAX_BYTES=2048;
export type CompactBinding=Readonly<{owner:string;batchId:string;source:Source;month:string;revision:number;sourceRevision:number;numericDigest:string;receiptDigest:string;metricsJson:string}>;
type Body=Readonly<Omit<CompactBinding,"metricsJson">&{version:1;metrics:readonly Metric[];sourceAsOf:string;definitions:Readonly<Record<string,Definition>>;allocation:VerifiedAllocation|null}>;
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const int=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const code=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const json=(v:unknown)=>JSON.stringify(v);
const sha=async(body:Body)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(json(body)))),b=>b.toString(16).padStart(2,"0")).join("");
export function compactBytes(s:string){return new TextEncoder().encode(s).byteLength}
/** Only callers that already verified the canonical source projection may call this. */
export function slotFromVerifiedProjection(p:SourceProjection):Extract<VerifiedSlot,{state:"verified"}>{
 const b=p.batch,definitions=Object.freeze(Object.fromEntries(p.definitions.map(d=>[d.metric,Object.freeze({id:d.definitionVersion,...(d.regime?{regime:d.regime}:{})})])));
 const metric=b.metrics.find(m=>m.metric==="outflow_yen"||m.metric==="work_minutes");
 let allocation:VerifiedAllocation|null=null;
 if(metric&&metric.coverage==="complete"&&metric.value!==null){
  const rows=p.rows.filter(r=>r.metric===metric.metric&&r.status==="confirmed");
  if(rows.every(r=>r.classification!==undefined))allocation=allocateLifeCapital({unit:metric.unit==="yen"?"yen":"minutes",total:metric.value,complete:true,rows:rows.map(r=>({key:r.key,primary:r.classification!.primary,value:r.value!,tags:r.classification!.tags,ruleVersion:r.classification!.ruleVersion,evidence:"confirmed"}))});
 }
 return Object.freeze({source:b.source,month:b.month,revision:b.expectedRevision+1,sourceRevision:b.sourceRevision,state:"verified",metrics:b.metrics,sourceAsOf:p.sourceAsOf,definitions,allocation});
}
export async function encodeAcceptedCompact(owner:string,p:SourceProjection,receiptDigest:string){
 const slot=slotFromVerifiedProjection(p);
 const body:Body={version:1,owner,batchId:p.batch.batchId,source:slot.source,month:slot.month,revision:slot.revision,sourceRevision:slot.sourceRevision,numericDigest:p.projectionDigest,receiptDigest,metrics:slot.metrics,sourceAsOf:slot.sourceAsOf,definitions:slot.definitions,allocation:slot.allocation};
 const stored=json({body,digest:await sha(body)});
 if(compactBytes(stored)>COMPACT_MAX_BYTES)throw Error("COMPACT_TOO_LARGE");
 return stored;
}
export async function decodeAcceptedCompact(stored:string,b:CompactBinding,asOf:string,now:string):Promise<Extract<VerifiedSlot,{state:"verified"}>>{
 if(typeof stored!=="string"||compactBytes(stored)>COMPACT_MAX_BYTES)throw Error("CORRUPT_COMPACT");
 const envelope:unknown=JSON.parse(stored);
 if(!exact(envelope,["body","digest"])||!hex(envelope.digest)||!exact(envelope.body,["version","owner","batchId","source","month","revision","sourceRevision","numericDigest","receiptDigest","metrics","sourceAsOf","definitions","allocation"]))throw Error("CORRUPT_COMPACT");
 const x=envelope.body;
 if(x.version!==1||x.owner!==b.owner||x.batchId!==b.batchId||x.source!==b.source||x.month!==b.month||x.revision!==b.revision||x.sourceRevision!==b.sourceRevision||x.numericDigest!==b.numericDigest||x.receiptDigest!==b.receiptDigest||
 !code(b.batchId)||!hex(b.numericDigest)||!hex(b.receiptDigest)||!SOURCES.includes(b.source)||!isMonth(b.month)||b.month>=asOf||!int(b.revision)||b.revision<1||!int(b.sourceRevision)||b.sourceRevision<1||
 typeof x.sourceAsOf!=="string"||!Number.isFinite(Date.parse(x.sourceAsOf))||new Date(x.sourceAsOf).toISOString()!==x.sourceAsOf||x.sourceAsOf>now)throw Error("COMPACT_BINDING_MISMATCH");
 const registry:Readonly<Record<string,Metric["unit"]>>=LC_REGISTRY[b.source],keys=Object.keys(registry);
 if(!Array.isArray(x.metrics)||x.metrics.length!==keys.length||!exact(x.definitions,keys))throw Error("CORRUPT_COMPACT");
 const definitions:Record<string,Definition>={},metrics:Metric[]=[];
 for(let i=0;i<keys.length;i++){
  const k=keys[i],m:unknown=x.metrics[i],d:unknown=x.definitions[k];
  if(!exact(m,["metric","unit","coverage","value"])||m.metric!==k||m.unit!==registry[k]||!(m.coverage==="complete"||m.coverage==="partial"||m.coverage==="unknown")||(m.coverage==="unknown"?m.value!==null:!int(m.value)||m.coverage==="partial"&&m.value===0))throw Error("CORRUPT_COMPACT");
  if(!exact(d,["id"])&&!exact(d,["id","regime"]))throw Error("CORRUPT_COMPACT");
  if(!code(d.id)||("regime" in d&&(k!=="overtime_minutes"||!code(d.regime))))throw Error("CORRUPT_COMPACT");
  definitions[k]=Object.freeze({id:d.id,...(typeof d.regime==="string"?{regime:d.regime}:{})});
  metrics.push(Object.freeze({metric:k,unit:registry[k],coverage:m.coverage,value:m.value as number|null}));
 }
 if(json(metrics)!==b.metricsJson)throw Error("COMPACT_BINDING_MISMATCH");
 if(b.source==="attendance"&&metrics[0].coverage==="complete"&&metrics[0].value!==null&&metrics[1].value!==null&&metrics[1].value>metrics[0].value)throw Error("CORRUPT_COMPACT");
 let allocation:VerifiedAllocation|null=null;
 if(x.allocation!==null){
  const a=x.allocation,m=metrics.find(m=>m.metric==="outflow_yen"||m.metric==="work_minutes");
  if(!exact(a,["unit","total","totals"])||!m||m.coverage!=="complete"||!int(a.total)||a.total!==m.value||a.unit!==(m.unit==="yen"?"yen":"minutes")||!exact(a.totals,DOMAINS))throw Error("CORRUPT_COMPACT");
  const totals={work:0,home:0,hobby:0,foundation:0,unclassified:0};let sum=0;
  for(const k of DOMAINS){const v=a.totals[k];if(!int(v)||!int(sum+v))throw Error("CORRUPT_COMPACT");totals[k]=v;sum+=v}
  if(sum!==a.total)throw Error("CORRUPT_COMPACT");
  allocation=Object.freeze({unit:a.unit as "yen"|"minutes",total:sum,totals:Object.freeze(totals)});
 }
 const body:Body={version:1,owner:b.owner,batchId:b.batchId,source:b.source,month:b.month,revision:b.revision,sourceRevision:b.sourceRevision,numericDigest:b.numericDigest,receiptDigest:b.receiptDigest,metrics:Object.freeze(metrics),sourceAsOf:x.sourceAsOf,definitions:Object.freeze(definitions),allocation};
 if(await sha(body)!==envelope.digest||json({body,digest:envelope.digest})!==stored)throw Error("CORRUPT_COMPACT");
 return Object.freeze({source:b.source,month:b.month,revision:b.revision,sourceRevision:b.sourceRevision,state:"verified",metrics:body.metrics,sourceAsOf:body.sourceAsOf,definitions:body.definitions,allocation});
}

export const LC_REGISTRY = {
 household: {outflow_yen:"yen"},
 amazon: {orders:"count"},
 rakuten: {orders:"count"},
 travel: {travel_segments:"count"},
 dining: {visits:"count"},
 uber: {orders:"count"},
 kobo: {books:"count"},
 attendance: {work_minutes:"minutes",overtime_minutes:"minutes"},
 golf: {rounds:"count"},
} as const;
export type Source = keyof typeof LC_REGISTRY;
type Coverage = "complete"|"partial"|"unknown";
type Unit = "yen"|"count"|"minutes";
export type Metric = Readonly<{metric:string;unit:Unit;coverage:Coverage;value:number|null}>;
export type Batch = Readonly<{version:1;source:Source;month:string;sourceRevision:number;batchId:string;expectedRevision:number;metrics:readonly Metric[]}>;
export type Staged = Readonly<{source:Source;month:string;revision:number;sourceRevision:number;batchId:string;digest:string;metrics:readonly Metric[]}>;
const own=(x:object,k:string)=>Object.prototype.hasOwnProperty.call(x,k);
const record=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
function exact(x:Record<string,unknown>,keys:readonly string[]):boolean{
 return Object.keys(x).length===keys.length&&keys.every(k=>own(x,k));
}
const monthOK=(x:unknown):x is string=>typeof x==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(x);
const integer=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
function normalize(input:unknown,asOfMonth:string):Batch {
 if(!monthOK(asOfMonth)||!record(input)||!exact(input,["version","source","month","sourceRevision","batchId","expectedRevision","metrics"])||
 input.version!==1||typeof input.source!=="string"||!own(LC_REGISTRY,input.source)||!monthOK(input.month)||input.month>=asOfMonth||
 !integer(input.sourceRevision)||input.sourceRevision===0||!integer(input.expectedRevision)||input.expectedRevision>=Number.MAX_SAFE_INTEGER||
 typeof input.batchId!=="string"||!(/^[A-Za-z0-9_-]{8,80}$/).test(input.batchId)||!Array.isArray(input.metrics))throw Error("INVALID_BATCH");
 const source=input.source as Source;
 const registry:Readonly<Record<string,Unit>>=LC_REGISTRY[source];
 const keys=Object.keys(registry), seen=new Map<string,Metric>();
 if(input.metrics.length!==keys.length)throw Error("INVALID_METRICS");
 for(const m of input.metrics){
  if(!record(m)||!exact(m,["metric","unit","coverage","value"])||typeof m.metric!=="string"||!own(registry,m.metric)||seen.has(m.metric)||
  m.unit!==registry[m.metric]||!(m.coverage==="complete"||m.coverage==="partial"||m.coverage==="unknown")||
  (m.coverage==="unknown"?m.value!==null:(!integer(m.value)||(m.coverage==="partial"&&m.value===0))))throw Error("INVALID_METRIC");
  seen.set(m.metric,Object.freeze({metric:m.metric,unit:registry[m.metric],coverage:m.coverage,value:m.value as number|null}));
 }
 const metrics=Object.freeze(keys.map(k=>seen.get(k)!));
 return Object.freeze({version:1,source,month:input.month,sourceRevision:input.sourceRevision,batchId:input.batchId,expectedRevision:input.expectedRevision,metrics});
}
async function digest(b:Batch):Promise<string>{
 const bytes=new TextEncoder().encode(JSON.stringify([b.version,b.source,b.month,b.sourceRevision,b.batchId,b.expectedRevision,b.metrics.map(m=>[m.metric,m.unit,m.coverage,m.value])]));
 const hash=await crypto.subtle.digest("SHA-256",bytes);
 return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
}
/** Offline plan only. Current must be loaded from a trusted owner-scoped store by a future adapter. */
export async function stageLifeCapital(input:unknown,asOfMonth:string,current:Staged|null):Promise<Readonly<{status:"staged"|"replay";projection:Staged}>>{
 const b=normalize(input,asOfMonth);
 const hash=await digest(b);
 if(current&&(current.source!==b.source||current.month!==b.month))throw Error("WRONG_PROJECTION");
 if(current?.batchId===b.batchId){
  if(current.digest!==hash)throw Error("BATCH_CONFLICT");
  return Object.freeze({status:"replay",projection:current});
 }
 if(b.expectedRevision!==(current?.revision??0))throw Error("STALE_REVISION");
 if(current&&b.sourceRevision<=current.sourceRevision)throw Error("STALE_SOURCE");
 return Object.freeze({status:"staged",projection:Object.freeze({source:b.source,month:b.month,revision:b.expectedRevision+1,sourceRevision:b.sourceRevision,batchId:b.batchId,digest:hash,metrics:b.metrics})});
}

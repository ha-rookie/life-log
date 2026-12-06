/** Standalone localhost synthetic Worker, only launched by the local CPU harness. No app route or remote binding. */
import {LC_REGISTRY,type Source} from "../../src/shared/life-capital-projection";
import {projectMasterObservation,type MasterObservation,type NormalizedRow} from "../../src/shared/life-capital-source-adapters";
import {applyProvenance} from "../../src/worker/life-capital-provenance-ledger";
import {beginDenseRead} from "../../src/worker/life-capital-dense-read";
import {readVerifiedLifeCapitalPeriod} from "../../src/worker/life-capital-verified-read";
import type {LedgerDb} from "../../src/worker/life-capital-ledger";
const asOf="2026-12",now="2026-12-03T00:00:00.000Z",year=2025,month="2025-12";
const sources=Object.keys(LC_REGISTRY) as Source[];
const sparse="synthetic_cpu_sparse",dense="synthetic_cpu_dense";
type Shape="single"|"monthly"|"annual"|"manifest"|"near_cap_page"|"finalize";
const shapes:readonly Shape[]=["single","monthly","annual","manifest","near_cap_page","finalize"];
let prepared:Awaited<ReturnType<typeof beginDenseRead>>|null=null,preparedShape:Shape|null=null,queries=0;
function observation(source:Source,m:string,count:number):MasterObservation{
 const metrics=Object.keys(LC_REGISTRY[source]).map(metric=>({metric,coverage:"complete" as const,definitionVersion:"v1",...(metric==="overtime_minutes"?{regime:"ordinary"}:{})}));
 const rows:NormalizedRow[]=metrics.flatMap(({metric})=>Array.from({length:source==="attendance"?1:count},(_,i)=>({key:"synthetic_"+String(i).padStart(6,"0")+"_"+("x".repeat(32))+"_"+metric,metric,status:"confirmed" as const,value:metric==="outflow_yen"?1200:metric==="work_minutes"?9600:metric==="overtime_minutes"?600:1,...(metric==="outflow_yen"||metric==="work_minutes"?{classification:{revision:1,primary:"work" as const,tags:[],ruleVersion:"v1",evidence:"source_rule" as const,reasonCode:"synthetic"}}:{})})));
 return {source,month:m,sourceRevision:1,expectedRevision:0,sourceAsOf:now,metrics,rows};
}
async function seed(db:LedgerDb,kind:string,m:number){
 if(!["sparse","dense"].includes(kind)||!Number.isInteger(m)||m<1||m>12)throw Error("INVALID_SEED");
 const owner=kind==="sparse"?sparse:dense;
 await db.prepare("INSERT OR IGNORE INTO owners(id,created_at) VALUES (?,?)").bind(owner,"2026-01-01").run();
 for(const source of sources){
  const n=kind==="sparse"?1:source==="attendance"?1:source==="golf"&&m===12?1000:160;
  const p=await projectMasterObservation(observation(source,year+"-"+String(m).padStart(2,"0"),n),asOf,now);
  await applyProvenance(db,owner,asOf,now,p);
 }
 return {ready:true};
}
async function prepare(db:LedgerDb,shape:Shape){
 prepared=null;preparedShape=shape;
 if(shape==="near_cap_page")prepared=await beginDenseRead(db,dense,asOf,now,{year,month,source:"golf"});
 if(shape==="finalize"){
  prepared=await beginDenseRead(db,sparse,asOf,now,{year,month,source:"golf"});
  for(let i=0;i<prepared.totalPages;i++)await prepared.readNext(i);
 }
 return {ready:true};
}
async function exercise(db:LedgerDb,shape:Shape){
 if(preparedShape!==shape)throw Error("PREPARE_REQUIRED");
 let result:unknown,provenanceBytes=0,selectedRows=0;
 if(shape==="single"||shape==="monthly"||shape==="annual"){
  const m=await readVerifiedLifeCapitalPeriod(db,sparse,asOf,now,shape==="single"?{year,month,source:"golf"}:shape==="monthly"?{year,month}:{year});
  provenanceBytes=m.evidence.provenanceBytes;selectedRows=m.evidence.selectedRows;result=m;
 }else if(shape==="manifest"){
  const s=await beginDenseRead(db,dense,asOf,now,{year});provenanceBytes=s.provenanceBytes;selectedRows=s.eligibleSlots;result={generation:s.generation,pages:s.totalPages};
 }else if(shape==="near_cap_page"){
  if(!prepared)throw Error("PREPARE_REQUIRED");const p=await prepared.readNext(0);provenanceBytes=p.provenanceBytes;selectedRows=p.selectedRows;result=p;
  if(provenanceBytes<90000||provenanceBytes>131072)throw Error("NOT_NEAR_CAP");
 }else{
  if(!prepared)throw Error("PREPARE_REQUIRED");const m=await prepared.finalize();provenanceBytes=m.evidence.provenanceBytes;selectedRows=m.evidence.selectedRows;result=m;
 }
 prepared=null;preparedShape=null;
 return {shape,outcome:"verified_local_d1",queries,selectedRows,provenanceBytes,payloadBytes:new TextEncoder().encode(JSON.stringify(result)).byteLength};
}
export default {async fetch(request:Request,env:{DB:LedgerDb}){
 try{
  const url=new URL(request.url),shape=url.searchParams.get("shape") as Shape;
  const db:LedgerDb={prepare(sql){queries++;return env.DB.prepare(sql)}};
  if(url.pathname==="/ready")return Response.json({ready:true});
  if(url.pathname==="/seed")return Response.json(await seed(db,url.searchParams.get("kind")??"",Number(url.searchParams.get("month"))));
  if(!shapes.includes(shape))return Response.json({error:"INVALID_SHAPE"},{status:400});
  if(url.pathname==="/prepare")return Response.json(await prepare(db,shape));
  if(url.pathname==="/profile"){queries=0;return Response.json(await exercise(db,shape))}
  return Response.json({error:"INVALID_PATH"},{status:404});
 }catch{return Response.json({error:"SYNTHETIC_FIXTURE_FAILED"},{status:500})}
}};

import {LC_REGISTRY,type Source,type Batch} from "../shared/life-capital-projection";
import {prepareSourceHandoffFromJson,exportHandoffBundle,HANDOFF_MAX_BYTES} from "./life-capital-source-handoff";

export const MONTH_SESSION_MAX_BYTES=16*1024*1024;
type Package=Awaited<ReturnType<typeof prepareSourceHandoffFromJson>>;
type Carry={version:1;ownerScope:string;packages:{source:Source;package:Package}[]};
type State="prepared"|"unavailable"|"blocked";
type Coverage="complete"|"partial"|"unknown";
type Result={source:Source;status:State;coverage:Coverage;commandId:string|null;code:string|null};
const sources=Object.keys(LC_REGISTRY) as Source[];
const rec=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const safe=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const monthOK=(v:unknown):v is string=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
const sourceOK=(v:unknown):v is Source=>typeof v==="string"&&Object.prototype.hasOwnProperty.call(LC_REGISTRY,v);
function fail(code:string):never{throw Error(code)}
const bytes=(v:string)=>new TextEncoder().encode(v).byteLength;
function parse(raw:string,limit=MONTH_SESSION_MAX_BYTES):unknown{
 if(typeof raw!=="string"||raw.length>limit||bytes(raw)>limit)fail("MONTH_SESSION_TOO_LARGE");
 try{return JSON.parse(raw)}catch{return fail("INVALID_MONTH_SESSION_JSON")}
}
function sanitizedCode(e:unknown){
 return e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"SOURCE_PREPARATION_BLOCKED";
}
const anchorOK=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
function checkMap(raw:unknown,owner:string,source:Source){
 if(!exact(raw,["version","ownerScope","source","entries"])||raw.version!==1||raw.ownerScope!==owner||raw.source!==source||!Array.isArray(raw.entries)||raw.entries.length>20000)fail("PRIOR_MAP_SCOPE_MISMATCH");
 const identities=new Set<string>(),keys=new Set<string>();
 for(const e of raw.entries){
  if(!exact(e,["basis","anchor","occurrence","key"])||!(e.basis==="native_id"||e.basis==="reviewed_reference")||!anchorOK(e.anchor)||!anchorOK(e.occurrence)||typeof e.key!=="string"||!/^id_[0-9a-f]{32}$/.test(e.key)||e.key===e.anchor||e.key===e.occurrence)fail("INVALID_PRIOR_MAP");
  const id=JSON.stringify([e.basis,e.anchor,e.occurrence]);
  if(identities.has(id)||keys.has(e.key))fail("PRIOR_MAP_CONFLICT");
  identities.add(id);keys.add(e.key);
 }
}
async function checkedPackage(raw:unknown,owner:string,source:Source,month:string,asOf:string,now:string):Promise<Package>{
 if(!exact(raw,["version","report","identityMap","bundle"])||raw.version!==1||!rec(raw.report)||raw.report.source!==source||!monthOK(raw.report.month)||raw.report.month>month)fail("PRIOR_PACKAGE_SCOPE_MISMATCH");
 checkMap(raw.identityMap,owner,source);
 const serialized=JSON.stringify(raw);
 if(bytes(serialized)>HANDOFF_MAX_BYTES)fail("PRIOR_PACKAGE_TOO_LARGE");
 await exportHandoffBundle(serialized,asOf,now);
 // Source evidence and prior map remain trusted private inputs, not authenticated history.
 return raw as unknown as Package;
}
async function carryFrom(raw:unknown,owner:string,month:string,asOf:string,now:string){
 const packages=new Map<Source,Package>();
 if(raw===null)return packages;
 let seed:unknown=raw;
 if(exact(raw,["version","ownerScope","month","report","carryForward"])){
  if(raw.version!==1||raw.ownerScope!==owner||!monthOK(raw.month)||raw.month>month)fail("PRIOR_SESSION_SCOPE_MISMATCH");
  seed=raw.carryForward;
 }
 if(!exact(seed,["version","ownerScope","packages"])||seed.version!==1||seed.ownerScope!==owner||!Array.isArray(seed.packages)||seed.packages.length>sources.length)fail("INVALID_PRIOR_SESSION");
 for(const p of seed.packages){
  if(!exact(p,["source","package"])||!sourceOK(p.source)||packages.has(p.source))fail("INVALID_PRIOR_SOURCE");
  packages.set(p.source,await checkedPackage(p.package,owner,p.source,month,asOf,now));
 }
 return packages;
}
function coverage(p:Package):Coverage{
 const batch=JSON.parse(p.bundle).body.projection.batch as Batch;
 if(batch.metrics.every(m=>m.coverage==="complete"))return "complete";
 return batch.metrics.some(m=>m.coverage!=="unknown")?"partial":"unknown";
}
/** Prepare independent source bundles without registering data. Carry-forward is private and is not a receipt. */
export async function prepareMonthSessionFromJson(raw:string,priorRaw:string|null,asOf:string,now:string,journalMode=false){
 const v=parse(raw);
 if(!exact(v,["version","ownerScope","month","sources"])||v.version!==1||!safe(v.ownerScope)||!monthOK(v.month)||v.month>=asOf||!Array.isArray(v.sources)||v.sources.length!==sources.length)fail("INVALID_MONTH_SESSION");
 const owner=v.ownerScope,month=v.month,requests=new Map<Source,unknown>();
 for(const s of v.sources){
  if(!exact(s,["source","request"])||!sourceOK(s.source)||requests.has(s.source))fail("INVALID_MONTH_SOURCE");
  requests.set(s.source,s.request);
 }
 const packages=await carryFrom(priorRaw===null?null:parse(priorRaw),owner,journalMode?asOf:month,asOf,now);
 const report:Result[]=[];
 for(const source of sources){
  const request=requests.get(source),previous=packages.get(source);
  if(request===null){report.push({source,status:"unavailable",coverage:"unknown",commandId:null,code:"SOURCE_UNAVAILABLE"});continue}
  try{
   if(!exact(request,["version","mode","snapshot","context","tables","allowNewIdentities","independent","attendance","mutation"])||!rec(request.context)||request.context.month!==month)fail("INVALID_MONTH_SOURCE_REQUEST");
   if(!previous&&request.context.expectedRevision!==0)fail("PRIOR_PACKAGE_REQUIRED");
   const identityMap=previous?.identityMap??{version:1,ownerScope:owner,source,entries:[]};
   const input=JSON.stringify({...request,ownerScope:owner,source,identityMap});
   const prepared=await prepareSourceHandoffFromJson(input,asOf,now);
   // Only the successful current package replaces the prior package.
   packages.set(source,prepared);
   report.push({source,status:"prepared",coverage:coverage(prepared),commandId:prepared.report.commandId,code:null});
  }catch(e){report.push({source,status:"blocked",coverage:"unknown",commandId:null,code:sanitizedCode(e)})}
 }
 const carryForward:Carry={version:1,ownerScope:owner,packages:sources.flatMap(source=>{const p=packages.get(source);return p?[{source,package:p}]:[]})};
 const result={version:1,ownerScope:owner,month,report,carryForward};
 if(bytes(JSON.stringify(result))>MONTH_SESSION_MAX_BYTES)fail("MONTH_SESSION_TOO_LARGE");
 return result;
}
/** Export only a current, prepared command; retained prior packages are never implicitly exported. */
export async function exportMonthSessionBundle(raw:string,source:string,asOf:string,now:string,journalMode=false){
 const s=parse(raw);
 if(!sourceOK(source)||!exact(s,["version","ownerScope","month","report","carryForward"])||s.version!==1||!safe(s.ownerScope)||!monthOK(s.month)||s.month>=asOf||!Array.isArray(s.report)||s.report.length!==sources.length)fail("INVALID_MONTH_SESSION");
 const report=new Map<Source,Record<string,unknown>>();
 for(const r of s.report){
  if(!exact(r,["source","status","coverage","commandId","code"])||!sourceOK(r.source)||report.has(r.source)||!(r.status==="prepared"||r.status==="unavailable"||r.status==="blocked")||!(r.coverage==="complete"||r.coverage==="partial"||r.coverage==="unknown")||
  (r.status==="prepared"?(!safe(r.commandId)||r.code!==null):(r.commandId!==null||r.coverage!=="unknown"||!safe(r.code))))fail("INVALID_MONTH_REPORT");
  report.set(r.source,r);
 }
 const entry=report.get(source);
 if(!entry||entry.status!=="prepared")fail("MONTH_SOURCE_NOT_PREPARED");
 const packages=await carryFrom(s.carryForward,s.ownerScope,journalMode?asOf:s.month,asOf,now),p=packages.get(source);
 if(!p||p.report.month!==s.month||p.report.commandId!==entry.commandId||coverage(p)!==entry.coverage)fail("MONTH_COMMAND_MISMATCH");
 return exportHandoffBundle(JSON.stringify(p),asOf,now);
}

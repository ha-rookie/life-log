/** Local first-household preparation. Only the canonical bundle leaves this browser. */
import {HANDOFF_MAX_BYTES,prepareSourceHandoffFromJson,exportHandoffBundle} from "../worker/life-capital-source-handoff";
const MONTH="2026-07",DB="life-log-private-household-v1",STORE="handoff";
export const FIRST_PRIVATE_MAX_BYTES=HANDOFF_MAX_BYTES;
type Key="package"|"receipt";
const bytes=(v:string)=>new TextEncoder().encode(v);
const fail=(code:string):never=>{throw Error(code)};
const record=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
function parse(raw:string):unknown{
 if(typeof raw!=="string"||raw.length>HANDOFF_MAX_BYTES||bytes(raw).length>HANDOFF_MAX_BYTES)fail("FIRST_PRIVATE_TOO_LARGE");
 return JSON.parse(raw);
}
async function digest(raw:string){
 return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes(raw))),b=>b.toString(16).padStart(2,"0")).join("");
}
function asOf(now:string){
 const m=new Date(Date.parse(now)+9*3600000).toISOString().slice(0,7);
 if(m<=MONTH)fail("FIRST_MONTH_NOT_CLOSED");return m;
}
export async function restoreBrowserPackage(raw:string,now=new Date().toISOString()){
 const p=parse(raw);
 if(!record(p)||Object.keys(p).length!==2||typeof p.package!=="string"||typeof p.digest!=="string"||await digest(p.package)!==p.digest)fail("PRIVATE_ARTIFACT_CORRUPT");
 const v=parse(p.package as string);
 if(!record(v)||!record(v.report)||v.report.source!=="household"||v.report.month!==MONTH||
 v.report.requestedCoverage!=="complete"||v.report.scopeComplete!==true||!Array.isArray(v.report.metrics)||
 !v.report.metrics.length||!v.report.metrics.every(m=>record(m)&&m.coverage==="complete"&&m.reconciled===true)||
 !record(v.identityMap)||v.identityMap.source!=="household"||!Array.isArray(v.identityMap.entries))fail("FIRST_SCOPE_ONLY");
 const bundle=await exportHandoffBundle(p.package as string,asOf(now),now);
 const b=JSON.parse(bundle),batch=b.body.projection.batch,summary=b.body.summary;
 if(batch.source!=="household"||batch.month!==MONTH||batch.expectedRevision!==0||batch.sourceRevision!==1||
 b.body.mutation!==null||summary.requestedCoverage!=="complete"||summary.counts.pending!==0||
 summary.reconciliation.difference!==0)fail("FIRST_SCOPE_ONLY");
 return {raw,bundle};
}
export async function prepareBrowserPackage(raw:string,now=new Date().toISOString()){
 const v=parse(raw);
 if(!record(v)||v.source!=="household"||!record(v.context)||v.context.month!==MONTH||
 v.context.expectedRevision!==0||v.context.sourceRevision!==1||v.context.coverage!=="complete"||v.mutation!==null)fail("FIRST_SCOPE_ONLY");
 const p=await prepareSourceHandoffFromJson(raw,asOf(now),now);
 const pkg=JSON.stringify(p);
 return restoreBrowserPackage(JSON.stringify({package:pkg,digest:await digest(pkg)}),now);
}
function openDb():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  const q=indexedDB.open(DB,1);
  q.onupgradeneeded=()=>{q.result.createObjectStore(STORE)};
  q.onerror=()=>reject(Error("PRIVATE_STORAGE_UNAVAILABLE"));
  q.onblocked=()=>reject(Error("PRIVATE_STORAGE_UNAVAILABLE"));
  q.onsuccess=()=>{q.result.onversionchange=()=>q.result.close();resolve(q.result)};
 });
}
export async function getBrowserRecord(key:Key):Promise<string|null>{
 const db=await openDb();
 try{return await new Promise<string|null>((resolve,reject)=>{
  const tx=db.transaction(STORE,"readonly"),q=tx.objectStore(STORE).get(key);
  tx.oncomplete=()=>resolve(typeof q.result==="string"?q.result:null);
  tx.onabort=()=>reject(Error("PRIVATE_STORAGE_UNAVAILABLE"));
  tx.onerror=()=>reject(Error("PRIVATE_STORAGE_UNAVAILABLE"));
 })}finally{db.close()}
}
/** Same-origin atomic exclusive add. Do not overwrite a different saved package/locator. */
export async function retainBrowserRecord(key:Key,raw:string){
 const db=await openDb();
 try{await new Promise<void>((resolve,reject)=>{
  const tx=db.transaction(STORE,"readwrite"),store=tx.objectStore(STORE),q=store.get(key);
  let conflict=false;
  q.onsuccess=()=>{
   if(q.result===undefined)store.add(raw,key);
   else if(q.result!==raw){conflict=true;tx.abort()}
  };
  tx.oncomplete=()=>resolve();
  tx.onabort=()=>reject(Error(conflict?"FIRST_PRIVATE_EXISTS":"PRIVATE_STORAGE_UNAVAILABLE"));
  tx.onerror=()=>reject(Error("PRIVATE_STORAGE_UNAVAILABLE"));
 })}finally{db.close()}
 if(await getBrowserRecord(key)!==raw)fail("PRIVATE_READBACK_MISMATCH");
}

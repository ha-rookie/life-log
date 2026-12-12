import {initialDailyWindow} from "./ai-sheet-snapshot";
import {operationalSlot,type OperationalClaimRequest,type OperationalRecord,type OperationalIntent,type OperationalCoordinationPort} from "./ai-sync-scheduled";
type Cell=Record<string,unknown>;
type Sql={exec<T extends Cell=Cell>(sql:string,...args:unknown[]):{toArray():T[]}};
export type CoordinationStorage={sql:Sql;transactionSync<T>(fn:()=>T):T;sync():Promise<void>};
type State={storage:CoordinationStorage};
type Stub={fetch(input:Request):Promise<Response>};
const CAP=10000,ENDPOINT="https://health-coordination.internal/";
const OPAQUE=/^[A-Za-z0-9_-]{8,80}$/,HEX=/^[a-f0-9]{64}$/;
const exact=(v:unknown,ks:readonly string[]):v is Cell=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const opaque=(v:unknown):v is string=>typeof v==="string"&&OPAQUE.test(v);
const digest=(v:unknown):v is string=>typeof v==="string"&&HEX.test(v);
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
function slot(v:unknown,scope:string):v is string{
 if(typeof v!=="string"||!v.startsWith("a2-ops-v1:"+scope+":"))return false;
 const day=v.slice(-10),ms=Date.parse(day+"T00:00:00.000Z");
 try{return Number.isFinite(ms)&&operationalSlot(scope,ms)===v}catch{return false}
}
function intent(v:unknown,r:{scopeKey:string;slot:string;generationId:string}):v is OperationalIntent{
 if(!exact(v,["generationId","digest","from","to","generatedAtUtc","prior"])||v.generationId!==r.generationId||!digest(v.digest)||typeof v.generatedAtUtc!=="string")return false;
 const ms=Date.parse(v.generatedAtUtc);
 try{const range=initialDailyWindow(ms);
  return new Date(ms).toISOString()===v.generatedAtUtc&&operationalSlot(r.scopeKey,ms)===r.slot&&v.from===range.from&&v.to===range.to&&
   (v.prior===null||exact(v.prior,["generation","digest"])&&opaque(v.prior.generation)&&digest(v.prior.digest)&&v.prior.generation!==r.generationId);
 }catch{return false}
}
function record(v:unknown):v is OperationalRecord{
 if(!exact(v,["scopeKey","slot","generationId","attempt","version","fence","phase","intent"])||!opaque(v.scopeKey)||!slot(v.slot,v.scopeKey)||!opaque(v.generationId)||!opaque(v.fence)||!integer(v.attempt,1,3)||!integer(v.version,1,Number.MAX_SAFE_INTEGER-1))return false;
 if(v.phase==="claimed"||v.phase==="definitive-no-submit")return v.intent===null;
 return (v.phase==="submit-possible"||v.phase==="verified")&&intent(v.intent,{scopeKey:v.scopeKey,slot:v.slot,generationId:v.generationId});
}
function claimRequest(v:unknown):v is OperationalClaimRequest{
 return exact(v,["scopeKey","slot","mode","generationId","maxAttempts"])&&opaque(v.scopeKey)&&slot(v.slot,v.scopeKey)&&integer(v.maxAttempts,1,3)&&
  (v.mode==="publish"&&opaque(v.generationId)||v.mode==="reconcile"&&v.generationId===null);
}
function canonical(v:OperationalRecord){
 const i=v.intent;
 return JSON.stringify({scopeKey:v.scopeKey,slot:v.slot,generationId:v.generationId,attempt:v.attempt,version:v.version,fence:v.fence,phase:v.phase,intent:i?{generationId:i.generationId,digest:i.digest,from:i.from,to:i.to,generatedAtUtc:i.generatedAtUtc,prior:i.prior?{generation:i.prior.generation,digest:i.prior.digest}:null}:null});
}
function same(a:OperationalRecord,b:OperationalRecord){return canonical(a)===canonical(b)}
function readState(sql:Sql){
 const rows=sql.exec("SELECT scope,ceiling,record_json FROM coord_state WHERE id=1").toArray();
 if(rows.length!==1)throw Error("UNINITIALIZED");
 const s=rows[0];if(!opaque(s.scope)||!integer(s.ceiling,1,3)||!(s.record_json===null||typeof s.record_json==="string"))throw Error("CORRUPT");
 let current:OperationalRecord|null=null;
 if(s.record_json!==null){
  const v:unknown=JSON.parse(s.record_json);if(!record(v)||v.scopeKey!==s.scope||v.attempt>s.ceiling||canonical(v)!==s.record_json)throw Error("CORRUPT");
  if(sql.exec("SELECT generation FROM coord_generations WHERE generation=?",v.generationId).toArray().length!==1)throw Error("CORRUPT");
  current=v;
 }
 const count=sql.exec("SELECT COUNT(*) AS n FROM coord_generations").toArray()[0]?.n;
 if(!integer(count,0,CAP)||!current&&count!==0||current&&count<1)throw Error("CORRUPT");
 return {scope:s.scope,ceiling:s.ceiling,current,count};
}
function transitionAllowed(a:OperationalRecord,b:OperationalRecord){
 if(a.scopeKey!==b.scopeKey||a.slot!==b.slot||a.generationId!==b.generationId||a.attempt!==b.attempt||a.fence!==b.fence||b.version!==a.version+1)return false;
 if(a.phase==="claimed")return b.phase==="submit-possible"&&b.intent!==null||b.phase==="definitive-no-submit"&&b.intent===null;
 return a.phase==="submit-possible"&&b.phase==="verified"&&same({...a,phase:b.phase,version:b.version},b);
}
/** Explicit local fixture initialization only. No production route calls this helper. */
export function initializeCoordination(sql:Sql,scope:string,ceiling:number){
 if(!opaque(scope)||!integer(ceiling,1,3))throw Error("SEED_SCOPE");
  if(sql.exec("SELECT name FROM sqlite_schema WHERE name IN ('coord_state','coord_generations')").toArray().length)throw Error("ALREADY_INITIALIZED");
  sql.exec("CREATE TABLE coord_state(id INTEGER PRIMARY KEY CHECK(id=1),scope TEXT NOT NULL,ceiling INTEGER NOT NULL CHECK(ceiling BETWEEN 1 AND 3),record_json TEXT)");
  sql.exec("CREATE TABLE coord_generations(generation TEXT PRIMARY KEY NOT NULL)");
  sql.exec("INSERT INTO coord_state VALUES(1,?,?,NULL)",scope,ceiling);
}
export async function seedSyntheticCoordination(storage:CoordinationStorage,scope:string,ceiling:number){
 if(!scope.startsWith("synthetic_"))throw Error("SEED_SCOPE");
 storage.transactionSync(()=>initializeCoordination(storage.sql,scope,ceiling));await storage.sync();
}
function claimLocal(sql:Sql,s:ReturnType<typeof readState>,v:OperationalClaimRequest,drained:boolean):OperationalRecord|null{
 if(v.scopeKey!==s.scope||v.maxAttempts!==s.ceiling)return null;
 if(v.mode==="reconcile")return drained&&s.current?.phase==="submit-possible"&&s.current.slot<=v.slot?s.current:null;
     const r=s.current;
     if(v.scopeKey!==s.scope||v.maxAttempts!==s.ceiling||v.mode!=="publish"||!v.generationId)return null;
     if(r&&(r.phase==="claimed"||r.phase==="submit-possible"||r.slot>v.slot||r.slot===v.slot&&(r.phase!=="definitive-no-submit"||r.attempt>=s.ceiling)))return null;
     if(s.count>=CAP||sql.exec("SELECT generation FROM coord_generations WHERE generation=?",v.generationId).toArray().length)return null;
     const next:OperationalRecord={scopeKey:s.scope,slot:v.slot,generationId:v.generationId,attempt:r?.slot===v.slot?r.attempt+1:1,version:(r?.version??0)+1,fence:crypto.randomUUID(),phase:"claimed",intent:null};
     if(!record(next))throw Error("STATE_LIMIT");
     sql.exec("INSERT INTO coord_generations VALUES(?)",next.generationId);
     sql.exec("UPDATE coord_state SET record_json=? WHERE id=1",canonical(next));return next;

}
function transitionLocal(sql:Sql,s:ReturnType<typeof readState>,expected:OperationalRecord,next:OperationalRecord):boolean{
    const v={expected,next};
    if(!s.current||!same(s.current,v.expected)||!transitionAllowed(s.current,v.next))return false;
    sql.exec("UPDATE coord_state SET record_json=? WHERE id=1",canonical(v.next));return true;

}
/** Same durable CAS for the single DO's own orchestration; no stub round-trip. */
export function localCoordinationPort(storage:CoordinationStorage,scope:string,drained=false):OperationalCoordinationPort{
 return {
  async claim(v){
   if(v.scopeKey!==scope||!claimRequest(v))throw Error("SCOPE");
   const r=storage.transactionSync(()=>claimLocal(storage.sql,readState(storage.sql),v,drained));
   await storage.sync();return r;
  },
  async transition(expected,next){
   if(expected.scopeKey!==scope||next.scopeKey!==scope||!record(expected)||!record(next))return false;
   const r=storage.transactionSync(()=>transitionLocal(storage.sql,readState(storage.sql),expected,next));
   await storage.sync();return r;
  }
 };
}
/** Only the dedicated runtime may use this after a trusted drain and while stopped. */
export function localCoordinationRecord(storage:CoordinationStorage,scope:string){
 const s=readState(storage.sql);if(s.scope!==scope)throw Error("SCOPE");return s.current;
}
/** Unregistered SQLite DO class. The production Worker does not import or bind it. */
export class AiSyncCoordination{
 constructor(protected readonly state:State){}
 async fetch(req:Request):Promise<Response>{
  const u=new URL(req.url);
  if(req.method!=="POST"||u.origin!=="https://health-coordination.internal"||u.search||!["/claim","/transition"].includes(u.pathname)||req.headers.get("Content-Type")!=="application/json")return new Response(null,{status:403});
  try{
   const raw=await req.text();if(new TextEncoder().encode(raw).length>8192)return new Response(null,{status:413});
   const value:unknown=JSON.parse(raw),storage=this.state.storage;
   if(u.pathname==="/claim"&&!claimRequest(value)||u.pathname==="/transition"&&(!exact(value,["expected","next"])||!record(value.expected)||!record(value.next)))return new Response(null,{status:400});
   const out=storage.transactionSync(()=>{
    const sql=storage.sql,s=readState(sql);
    if(u.pathname==="/claim"){
     return claimLocal(sql,s,value as OperationalClaimRequest,false);
    }
    const v=value as {expected:OperationalRecord;next:OperationalRecord};
    return transitionLocal(sql,s,v.expected,v.next);
   });
   await storage.sync();return Response.json(out);
  }catch{return new Response(null,{status:503})}
 }
}
export function coordinationPort(stub:Stub,scopeKey:string):OperationalCoordinationPort{
 if(!opaque(scopeKey))throw Error("SCOPE");
 async function call(path:string,v:unknown){
  const r=await stub.fetch(new Request(ENDPOINT+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(v)}));
  if(!r.ok)throw Error("COORDINATION_UNAVAILABLE");return r.json() as Promise<unknown>;
 }
 return {
  async claim(v){if(v.scopeKey!==scopeKey||!claimRequest(v))throw Error("SCOPE");const r=await call("claim",v);if(r===null)return null;
   if(!record(r)||r.scopeKey!==scopeKey||r.slot!==v.slot||r.generationId!==v.generationId||r.attempt>v.maxAttempts||r.phase!=="claimed")throw Error("INVALID_CLAIM");return r;},
  async transition(expected,next){if(expected.scopeKey!==scopeKey||next.scopeKey!==scopeKey||!record(expected)||!record(next)||!transitionAllowed(expected,next))return false;const r=await call("transition",{expected,next});if(typeof r!=="boolean")throw Error("INVALID_TRANSITION");return r;}
 };
}

import {initializeCoordination,localCoordinationPort,localCoordinationRecord,type CoordinationStorage} from "./ai-sync-coordination";
import {initialDailyWindow,INITIAL_DAILY_PROFILE,HEADERS,type Layout,type Tab} from "./ai-sheet-snapshot";
import {runHealthReadGoogle} from "./ai-health-read-google";
import {syncHealthInbox,type HealthSheetLayout,type ResultsControl} from "./ai-health-inbox";
import {GOOGLE_DRIVE_FILE_SCOPE,GOOGLE_SPREADSHEETS_SCOPE,type ServiceIdentity,type GoogleScope} from "./ai-google-auth";
import {healthScopeAllowed,type HealthDb,type HealthScope} from "./ai-health-commands";
import type {AiReadDb} from "./ai-read-model";
const DAY=86400000,POLL=900000,HEX=/^[a-f0-9]{64}$/;
const INTERNAL="https://health-runtime.internal";
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
export type RuntimeStorage=CoordinationStorage&{setAlarm(at:number):Promise<void>;deleteAlarm():Promise<void>};
type State={storage:RuntimeStorage;id:{toString():string}};
type Config={objectId:string;scopeKey:string;workbook:string;pauseCutoffMs:number;clientEmail:string;googleScope:GoogleScope;readLayout:Layout;commandLayout:HealthSheetLayout};
export type RuntimeEnv={HEALTH_RUNTIME_ENABLED?:string;HEALTH_RUNTIME_CONFIG?:string;HEALTH_SERVICE_PRIVATE_KEY?:string;DB?:AiReadDb&HealthDb};
type Job={id:string;kind:"read"|"commands";started:number;resultsDigest:string|null};
type Row={fingerprint:string;enabled:number;read_due:number;command_due:number;job_json:string|null;last_outcome:string};
type Bound=ReturnType<ReturnType<HealthDb["prepare"]>["bind"]>;
function budgetedDb(db:AiReadDb&HealthDb,charge:()=>void):AiReadDb&HealthDb{
 const originals=new WeakMap<object,Bound>();
 const wrap=(stmt:Bound):Bound=>{
  const w:Bound={first<T>(){charge();return stmt.first<T>()},all<T>(){charge();return stmt.all<T>()},run(){charge();return stmt.run()}};
  originals.set(w,stmt);return w;
 };
 const facade={prepare(sql:string){return {bind(...args:unknown[]){return wrap((db as HealthDb).prepare(sql).bind(...args))}}},async batch(stmts:Bound[]){
  const actual=stmts.map(s=>{const raw=originals.get(s);if(!raw)throw Error("DB_SCOPE");return raw});charge();return (db as HealthDb).batch(actual);
 }};
 return facade as unknown as AiReadDb&HealthDb;
}
type RunnerResult={status:"sheet_copy_verified"|"already"|"rejected"|"unknown";reason?:string};
const exact=(v:unknown,ks:readonly string[]):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const int=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const hash=async(v:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(v)))),b=>b.toString(16).padStart(2,"0")).join("");
const clock=(n:unknown):n is number=>int(n,Date.UTC(2020,0,1),Date.UTC(2100,0,1)-1);
const dailyAfter=(n:number)=>Math.floor((n+3*3600000)/DAY)*DAY-3*3600000+DAY; // 06:00 JST
const pollAfter=(n:number)=>Math.floor(n/POLL)*POLL+POLL;
function config(raw:string|undefined,id:string,now:number):Config{
 if(!raw||raw.length>16000||!clock(now))throw Error("CONFIG");
 const v:unknown=JSON.parse(raw);
 if(!exact(v,["objectId","scopeKey","workbook","pauseCutoffMs","clientEmail","googleScope","readLayout","commandLayout"])||v.objectId!==id||!HEX.test(id)||typeof v.scopeKey!=="string"||!/^[A-Za-z0-9_-]{8,80}$/.test(v.scopeKey)||typeof v.workbook!=="string"||! /^[A-Za-z0-9_-]{20,128}$/.test(v.workbook)||!int(v.pauseCutoffMs,0,now)||typeof v.clientEmail!=="string"||! /^[a-z0-9][a-z0-9_.-]*@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(v.clientEmail)||(v.googleScope!==GOOGLE_DRIVE_FILE_SCOPE&&v.googleScope!==GOOGLE_SPREADSHEETS_SCOPE))throw Error("CONFIG");
 const ids=new Set<number>(),readLayout={} as Layout;
 const tabs=Object.keys(HEADERS) as Tab[];
 if(!exact(v.readLayout,tabs))throw Error("LAYOUT");
 for(const t of tabs){
  const p=v.readLayout[t];
  if(!exact(p,["sheetId","rowCapacity","columnCapacity"])||!int(p.sheetId,0,2147483647)||ids.has(p.sheetId)||!int(p.rowCapacity,2,10001)||!int(p.columnCapacity,HEADERS[t].length,18278))throw Error("LAYOUT");
  ids.add(p.sheetId);readLayout[t]={sheetId:p.sheetId,rowCapacity:p.rowCapacity,columnCapacity:p.columnCapacity};
 }
 const c=v.commandLayout;
 if(!exact(c,["commandsId","resultsId","resultsRows"])||!int(c.commandsId,0,2147483647)||!int(c.resultsId,0,2147483647)||c.commandsId===c.resultsId||ids.has(c.commandsId)||ids.has(c.resultsId)||!int(c.resultsRows,2,501))throw Error("LAYOUT");
 return {objectId:id,scopeKey:v.scopeKey,workbook:v.workbook,pauseCutoffMs:v.pauseCutoffMs,clientEmail:v.clientEmail,googleScope:v.googleScope,readLayout,commandLayout:{commandsId:c.commandsId,resultsId:c.resultsId,resultsRows:c.resultsRows}};
}
function decodeJob(raw:string|null):Job|null{
 if(raw===null)return null;const v:unknown=JSON.parse(raw);
 if(!exact(v,["id","kind","started","resultsDigest"])||typeof v.id!=="string"||!/^[a-f0-9-]{36}$/.test(v.id)||(v.kind!=="read"&&v.kind!=="commands")||!clock(v.started)||!(v.resultsDigest===null||typeof v.resultsDigest==="string"&&HEX.test(v.resultsDigest))||v.kind==="read"&&v.resultsDigest!==null)throw Error("JOB");
 return v as Job;
}
/** Dedicated class for a future private binding. Not exported by the deployed Worker.
 * The trusted binding controller must prove namespace continuity and actual drain before recovery.
 * Internal control requests are never forwarded from the public application. */
export class AiHealthRuntime{
 private busy=false;
 private runningAlarm=false;
 constructor(protected readonly state:State,protected readonly env:RuntimeEnv){}
 protected now(){return Date.now()}
 protected async identity(c:Config):Promise<ServiceIdentity>{
  const pem=this.env.HEALTH_SERVICE_PRIVATE_KEY;
  if(!pem||pem.length>16384||!/^-----BEGIN PRIVATE KEY-----\s+[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----\s*$/.test(pem))throw Error("IDENTITY");
  const data=Uint8Array.from(atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"")),x=>x.charCodeAt(0));
  const privateKey=await crypto.subtle.importKey("pkcs8",data,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  return {clientEmail:c.clientEmail,privateKey,scope:c.googleScope};
 }
 protected transport:Fetcher=(url,init)=>fetch(url,init);
 private get storage(){return this.state.storage}
 private row(fingerprint:string):Row{
  const rows=this.storage.sql.exec<Row>("SELECT fingerprint,enabled,read_due,command_due,job_json,last_outcome FROM health_runtime WHERE id=1").toArray();
  const r=rows[0];
  if(rows.length!==1||!r||r.fingerprint!==fingerprint||!int(r.enabled,0,1)||!clock(r.read_due)||!clock(r.command_due)||!(r.job_json===null||typeof r.job_json==="string")||typeof r.last_outcome!=="string")throw Error("RUNTIME_STATE");
  decodeJob(r.job_json);return r;
 }
 private async context(){
  const now=this.now(),c=config(this.env.HEALTH_RUNTIME_CONFIG,this.state.id.toString(),now);
  const fingerprint=await hash(c);
  return {c,fingerprint,now};
 }
 private scope(c:Config,now:number):HealthScope{
  const s={enabled:this.env.HEALTH_RUNTIME_ENABLED==="true",owner:"owner",spreadsheetId:c.workbook,pauseCutoffMs:c.pauseCutoffMs,requireStaged:true};
  if(!healthScopeAllowed(s,c.workbook,now)||!this.env.DB)throw Error("DISABLED");
  return s;
 }
 private async schedule(fingerprint:string){
  const r=this.row(fingerprint);
  if(r.enabled!==1||r.job_json!==null||this.env.HEALTH_RUNTIME_ENABLED!=="true"){await this.storage.deleteAlarm();return}
  await this.storage.setAlarm(Math.max(this.now()+1000,Math.min(r.read_due,r.command_due)));
  if(this.row(fingerprint).enabled!==1||this.env.HEALTH_RUNTIME_ENABLED!=="true")await this.storage.deleteAlarm();
 }
 private async initialize(c:Config,fingerprint:string,now:number){
  this.scope(c,now); // trust actual env gate, never a request-supplied identity.
  this.storage.transactionSync(()=>{
   const sql=this.storage.sql;
   if(sql.exec("SELECT name FROM sqlite_schema WHERE name IN ('health_runtime','coord_state','coord_generations')").toArray().length)throw Error("ALREADY_INITIALIZED");
   initializeCoordination(sql,c.scopeKey,3);
   sql.exec("CREATE TABLE health_runtime(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),read_due INTEGER NOT NULL,command_due INTEGER NOT NULL,job_json TEXT,last_outcome TEXT NOT NULL)");
   sql.exec("INSERT INTO health_runtime VALUES(1,?,0,?,?,NULL,'initialized')",fingerprint,now,now);
  });await this.storage.sync();
 }
 private async persistIntent(fingerprint:string,job:Job,digest:string){
  if(job.kind!=="commands"||!HEX.test(digest))throw Error("INTENT");
  this.storage.transactionSync(()=>{
   const r=this.row(fingerprint),current=decodeJob(r.job_json);
   if(r.enabled!==1||!current||current.id!==job.id||current.resultsDigest!==null||this.env.HEALTH_RUNTIME_ENABLED!=="true")throw Error("INTENT_CONFLICT");
   this.storage.sql.exec("UPDATE health_runtime SET job_json=? WHERE id=1",JSON.stringify({...current,resultsDigest:digest}));
  });await this.storage.sync();
 }
 private fetcher(fingerprint:string,job:Job,recovery:boolean,charge:()=>void):Fetcher{
  return async(url,init)=>{
   const r=this.row(fingerprint),current=decodeJob(r.job_json);
   if(!current||current.id!==job.id||this.env.HEALTH_RUNTIME_ENABLED!=="true")throw Error("RUNTIME_STOPPED");
   if(!recovery&&r.enabled!==1)throw Error("RUNTIME_STOPPED");
   if(recovery&&url.endsWith(":batchUpdate"))throw Error("RECOVERY_WRITE_DENIED");
   charge();return this.transport(url,init);
  };
 }
 private budget(fingerprint:string,job:Job,recovery:boolean){
  let calls=0;const charge=()=>{if(++calls>50)throw Error("RUNTIME_SUBREQUEST_BUDGET")};
  return {db:budgetedDb(this.env.DB!,charge),fetcher:this.fetcher(fingerprint,job,recovery,charge)};
 }
 protected async read(c:Config,scope:HealthScope,job:Job,fingerprint:string,now:number,recovery:boolean):Promise<RunnerResult>{
  const {db,fetcher}=this.budget(fingerprint,job,recovery),identity=await this.identity(c);
  return runHealthReadGoogle({db,trustedOwner:"owner",options:{...initialDailyWindow(now),generatedAtUtc:new Date(now).toISOString(),generationId:job.id},profile:INITIAL_DAILY_PROFILE,spreadsheetId:c.workbook,layout:c.readLayout,identity,trustedNowMs:now,cpuPolicy:"platform-durable-object"},scope,{scopeKey:c.scopeKey,owner:"owner",spreadsheetId:c.workbook,scheduledAtMs:now},localCoordinationPort(this.storage,c.scopeKey,recovery),fetcher,recovery?"reconcile":"publish");
 }
 protected async commands(c:Config,scope:HealthScope,job:Job,fingerprint:string,now:number,recovery:boolean):Promise<RunnerResult>{
  const control:ResultsControl={beforePublish:d=>this.persistIntent(fingerprint,job,d),...(recovery&&job.resultsDigest?{reconcileDigest:job.resultsDigest}:{})};
  if(recovery&&!job.resultsDigest)throw Error("NO_RESULTS_INTENT");
  const {db,fetcher}=this.budget(fingerprint,job,recovery);
  return syncHealthInbox(db,scope,c.commandLayout,await this.identity(c),fetcher,now,control);
 }
 private async finish(fingerprint:string,job:Job,outcome:string,now:number){
  this.storage.transactionSync(()=>{
   const r=this.row(fingerprint);if(decodeJob(r.job_json)?.id!==job.id)throw Error("JOB_CONFLICT");
   this.storage.sql.exec("UPDATE health_runtime SET read_due=?,command_due=?,job_json=NULL,last_outcome=? WHERE id=1",job.kind==="read"?dailyAfter(now):r.read_due,job.kind==="commands"?pollAfter(now):r.command_due,outcome);
  });await this.storage.sync();await this.schedule(fingerprint);
 }
 private async hold(fingerprint:string,outcome:string){
  this.storage.transactionSync(()=>{this.row(fingerprint);this.storage.sql.exec("UPDATE health_runtime SET enabled=0,last_outcome=? WHERE id=1",outcome)});
  await this.storage.sync();await this.storage.deleteAlarm();
 }
 /** At-least-once alarm delivery; active durable jobs are never taken over. */
 async alarm(){
  if(this.busy)return;
  this.busy=true;this.runningAlarm=true;let fingerprint:string|undefined;
  try{
   const x=await this.context(),{c,now}=x;fingerprint=x.fingerprint;
   const r=this.row(fingerprint);
   if(r.job_json!==null){await this.hold(fingerprint,"interrupted");return}
   if(r.enabled!==1||this.env.HEALTH_RUNTIME_ENABLED!=="true"){await this.storage.deleteAlarm();return}
   const scope=this.scope(c,now);
   if(r.read_due>now&&r.command_due>now){await this.schedule(fingerprint);return}
   const job:Job={id:crypto.randomUUID(),kind:r.read_due<=now?"read":"commands",started:now,resultsDigest:null};
   this.storage.transactionSync(()=>{
    const current=this.row(fingerprint!);if(current.enabled!==1||current.job_json!==null)throw Error("BUSY");
    this.storage.sql.exec("UPDATE health_runtime SET job_json=?,last_outcome='running' WHERE id=1",JSON.stringify(job));
   });await this.storage.sync();
   // A crash leaves a durable job. Watchdog delivery can only stop, never repeat it.
   await this.storage.setAlarm(now+POLL);
   const result=await (job.kind==="read"?this.read(c,scope,job,fingerprint,now,false):this.commands(c,scope,job,fingerprint,now,false));
   const persisted=decodeJob(this.row(fingerprint).job_json),coord=localCoordinationRecord(this.storage,c.scopeKey);
   if(!persisted||persisted.id!==job.id)throw Error("JOB_CONFLICT");
   if(result.status==="unknown"||coord?.phase==="claimed"||coord?.phase==="submit-possible"||job.kind==="commands"&&persisted.resultsDigest!==null&&result.status!=="sheet_copy_verified"){
    await this.hold(fingerprint,"unresolved");return;
   }
   if(job.kind==="read"&&result.status==="sheet_copy_verified"&&(coord?.generationId!==job.id||coord.phase!=="verified")||job.kind==="commands"&&result.status==="sheet_copy_verified"&&persisted.resultsDigest===null){await this.hold(fingerprint,"unresolved");return}
   await this.finish(fingerprint,job,result.status,this.now());
  }catch{if(fingerprint){try{await this.hold(fingerprint,"runtime_error")}catch{await this.storage.deleteAlarm()}}else await this.storage.deleteAlarm()}
  finally{this.runningAlarm=false;this.busy=false}
 }
 private async recover(c:Config,fingerprint:string,job:Job,now:number){
  const scope=this.scope(c,now),port=localCoordinationPort(this.storage,c.scopeKey,true);
  const coord=localCoordinationRecord(this.storage,c.scopeKey);
  if(job.kind==="read"){
   if(coord?.generationId===job.id){
    if(coord.phase==="submit-possible"){
     if((await this.read(c,scope,job,fingerprint,now,true)).status!=="sheet_copy_verified")return false;
    }else if(coord.phase==="claimed"){
     // With externally verified drain, persisted claimed means no Google submit hook committed.
     if(!await port.transition(coord,{...coord,version:coord.version+1,phase:"definitive-no-submit",intent:null}))return false;
    }
   }else if(coord?.phase==="claimed"||coord?.phase==="submit-possible")return false;
  }else{
   if(coord?.phase==="claimed"||coord?.phase==="submit-possible")return false;
   if(job.resultsDigest&&(await this.commands(c,scope,job,fingerprint,now,true)).status!=="sheet_copy_verified")return false;
   // No Results intent means no POST. Any D1 commit is recoverable via its existing receipt.
  }
  await this.finish(fingerprint,job,"reconciled",this.now());return true;
 }
 async fetch(req:Request):Promise<Response>{
  const u=new URL(req.url);
  if(u.origin!==INTERNAL||u.search||req.method!=="POST"||req.headers.get("Content-Type")!=="application/json"||!["/initialize","/start","/stop","/status","/recover"].includes(u.pathname))return new Response(null,{status:403});
  if(this.busy&&u.pathname!=="/status"&&!(u.pathname==="/stop"&&this.runningAlarm))return new Response(null,{status:409});
  const exclusive=u.pathname!=="/stop"&&u.pathname!=="/status";
  if(exclusive)this.busy=true;
  try{
   const raw=await req.text();if(raw.length>2048)return new Response(null,{status:413});
   const v:unknown=JSON.parse(raw),{c,fingerprint,now}=await this.context();
   if(u.pathname==="/initialize"){
    if(!exact(v,["confirmation"])||v.confirmation!=="INITIALIZE FIXED HEALTH TARGET")return new Response(null,{status:400});
    await this.initialize(c,fingerprint,now);return Response.json({status:"initialized"});
   }
   const r=this.row(fingerprint),job=decodeJob(r.job_json);
   if(u.pathname==="/status"){
    if(!exact(v,[]))return new Response(null,{status:400});
    return Response.json({enabled:r.enabled===1,job:job?{id:job.id,kind:job.kind,started:job.started,possibleResultsWrite:job.resultsDigest!==null}:null,lastOutcome:r.last_outcome,nextRead:r.read_due,nextCommands:r.command_due,cpuSampleMs:null,cpuEvidence:"platform-enforced-unmeasured"});
   }
   if(u.pathname==="/stop"){
    if(!exact(v,["confirmation"])||v.confirmation!=="STOP HEALTH SYNC")return new Response(null,{status:400});
    await this.hold(fingerprint,"stopped");return Response.json({status:"stopped",inFlight:job!==null});
   }
   if(u.pathname==="/start"){
    if(!exact(v,["confirmation"])||v.confirmation!=="START FIXED HEALTH SYNC"||job)return new Response(null,{status:409});
    this.scope(c,now);await this.identity(c);
    this.storage.transactionSync(()=>{const s=this.row(fingerprint);if(s.job_json!==null)throw Error("BUSY");this.storage.sql.exec("UPDATE health_runtime SET enabled=1,last_outcome='scheduled' WHERE id=1")});
    await this.storage.sync();await this.schedule(fingerprint);return Response.json({status:"scheduled"});
   }
   if(!exact(v,["confirmation","jobId"])||v.confirmation!=="DRAIN VERIFIED; READBACK ONLY"||!job||job.id!==v.jobId||r.enabled!==0)return new Response(null,{status:409});
   // The trusted control plane must separately establish real writer drain.
   // This exact job-bound grant never authorizes a retry or a new write.
   return await this.recover(c,fingerprint,job,now)?Response.json({status:"reconciled",enabled:false}):new Response(null,{status:409});
  }catch{return new Response(null,{status:503})}
  finally{if(exclusive)this.busy=false}
 }
}

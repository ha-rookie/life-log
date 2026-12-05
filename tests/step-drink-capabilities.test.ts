import {describe,it,expect,beforeAll,afterAll} from "vitest";
import {getPlatformProxy} from "wrangler";
// Node test runner only; no Node dependency in the Worker runtime.
type ProcessCpu={user:number;system:number};
const cpuUsage=(previous?:ProcessCpu)=>(globalThis as unknown as {process:{cpuUsage(previous?:ProcessCpu):ProcessCpu}}).process.cpuUsage(previous);
import initial from "../migrations/0001_initial.sql?raw";
import auth from "../migrations/0002_owner_auth.sql?raw";
import passkey from "../migrations/0003_owner_passkey.sql?raw";
import details from "../migrations/0004_drink_details.sql?raw";
import eclear from "../migrations/0005_eclear_enrichment_audit.sql?raw";
import csv from "../migrations/0006_csv_target_audit_v3.sql?raw";
import stepDDL from "../migrations/0007_step_image_receipts.sql?raw";
import batchDDL from "../migrations/0008_drink_day_batches.sql?raw";
import amendDDL from "../migrations/0009_drink_day_amendments.sql?raw";
import {createHandler,type Env} from "../src/worker/index";
import type {ImportDb,Statement} from "../src/worker/import";
import {kinds} from "../src/shared/drink-measures";
interface S extends Statement{bind(...v:unknown[]):S;run():Promise<unknown>}
interface DB extends ImportDb{prepare(s:string):S}
type Meter={calls:number;statements:number;rowsRead:number;rowsWritten:number;metaStatements:number;firstStatements:number};
const newMeter=():Meter=>({calls:0,statements:0,rowsRead:0,rowsWritten:0,metaStatements:0,firstStatements:0});
// Instrument actual synthetic D1 calls without re-running statements or altering
// first()/batch() semantics. first() exposes no metadata; report coverage explicitly.
function meteredDb(db:DB,m:Meter):DB{
 const originals=new WeakMap<object,S>();
 function observe(v:unknown){
  const meta=(v as {meta?:{rows_read?:number;rows_written?:number}}|null)?.meta;
  if(typeof meta?.rows_read==="number"&&typeof meta?.rows_written==="number"){
   m.rowsRead+=meta.rows_read;m.rowsWritten+=meta.rows_written;m.metaStatements++;
  }
 }
 function wrap(s:S):S{
  const p=new Proxy(s,{get(target,key){
   if(key==="bind")return (...args:unknown[])=>wrap(target.bind(...args));
   if(key==="first")return async (...args:[])=>{m.calls++;m.statements++;m.firstStatements++;return target.first(...args);};
   if(key==="all"||key==="run")return async()=>{m.calls++;m.statements++;const v=await target[key]();observe(v);return v;};
   const v=Reflect.get(target,key);return typeof v==="function"?v.bind(target):v;
  }});originals.set(p,s);return p;
 }
 return {prepare:(sql:string)=>wrap(db.prepare(sql)),batch:async(stmts:Statement[])=>{
  m.calls++;m.statements+=stmts.length;const result=await db.batch(stmts.map(s=>originals.get(s)??s));result.forEach(observe);return result;
 }};
}
type Sample=Meter&{route:string;status:number;wallMs:number;nodeCpuMs:number;caseName:string};
const samples:Sample[]=[];
const origin="https://synthetic-uat.invalid",raw="d".repeat(64),legacy="e".repeat(64);
const flags:Partial<Env>={STEP_DRINK_REMOTE_TARGET:"uat",STEP_DRINK_REMOTE_ORIGIN:origin,STEP_IMAGE_REMOTE_READ_ENABLED:"true",STEP_IMAGE_REMOTE_WRITE_ENABLED:"true",DRINK_DAY_REMOTE_READ_ENABLED:"true",DRINK_DAY_REMOTE_WRITE_ENABLED:"true",STEP_IMAGE_REVIEW_KEY:"synthetic-step-only-000000000000000001",DRINK_DAY_REVIEW_KEY:"synthetic-drink-only-00000000000000001"};
const stopped:Partial<Env>={...flags,STEP_IMAGE_REMOTE_WRITE_ENABLED:"false",DRINK_DAY_REMOTE_WRITE_ENABLED:"false",STEP_IMAGE_REVIEW_KEY:undefined,DRINK_DAY_REVIEW_KEY:undefined};
const day="2025-01-02",step={version:1,source:"screenshot_transcription",confirmedDate:true,confirmedSource:true,rows:Array.from({length:7},(_,i)=>({date:"2025-01-"+String(i+1).padStart(2,"0"),steps:i===0?0:8765}))};
const drink={version:1,day,state:"drank",additional:true,rows:kinds.map(kind=>({kind,cups:kind==="highball"?null:2,volumeMl:null,abvPct:null})).sort((a,b)=>a.kind.localeCompare(b.kind))};
const intent=(path:string)=>path.includes("steps-image")?"step-image-v1":path.includes("drink-day-amend")?"drink-day-amend-v1":"drink-day-v1";
const caps="/api/step-drink-capabilities",month="/api/mvp/record-month?month=2025-01",history="/api/mvp/drinks?from=2025-01-01&to=2025-01-02";
describe("#372 remote-ready synthetic HTTPS and isolated D1",()=>{
 let proxy:Awaited<ReturnType<typeof getPlatformProxy<{DB:DB}>>>,db:DB;
 const handler=createHandler(async()=>"owner");
 const migrate=async(sql:string)=>{for(const s of sql.split("\n").filter(x=>!x.trimStart().startsWith("--")).join("\n").split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(s).run();};
 const req=async(path:string,payload?:unknown,config:Partial<Env>=flags,headers:Record<string,string>={},host=origin,token=raw,caseName="regression")=>{
 const m=newMeter(),start=performance.now(),cpu=cpuUsage();
 const res=await handler.fetch(new Request(host+path,{method:payload===undefined?"GET":"POST",headers:{Cookie:"__Host-life_log_session="+token,"Sec-Fetch-Site":"same-origin",...(payload===undefined?{}:{Origin:host,"Content-Type":"application/json","X-Life-Log-Intent":intent(path)}),...headers},...(payload===undefined?{}:{body:JSON.stringify(payload)})}),{DB:meteredDb(db,m) as unknown as Env["DB"],PASSWORD_ONLY_UAT:"true",ASSETS:{fetch:async()=>new Response("private")},...config});
 const delta=cpuUsage(cpu);samples.push({...m,route:path.split("?")[0],status:res.status,wallMs:performance.now()-start,nodeCpuMs:(delta.user+delta.system)/1000,caseName});return res;
 };
 const json=async(res:Response)=>{expect(res.status).toBe(200);return res.json();};
 const confirm=async(prefix:string,candidate:unknown,caseName="fresh-write")=>{const p=await json(await req(prefix+"/preview",{candidate},flags,{},origin,raw,caseName)) as {operationId:string;reviewToken:string};const payload={candidate,operationId:p.operationId,reviewToken:p.reviewToken,confirmed:true};const value=await json(await req(prefix+"/confirm",payload,flags,{},origin,raw,caseName));return {p,payload,value};};
 beforeAll(async()=>{
  proxy=await getPlatformProxy<{DB:DB}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=proxy.env.DB;
  for(const ddl of [initial,auth,passkey,details,eclear,csv])await migrate(ddl);
  await db.prepare("INSERT INTO owners VALUES('owner','2025-01-01'),('other','2025-01-01')").run();
  const now=Math.floor(Date.now()/1000);
  for(const token of [raw,legacy]){
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,"0")).join("");
   await db.prepare("INSERT INTO owner_sessions VALUES(?,?,?,?)").bind(hash,"owner",now+3600,now).run();
   if(token===raw)await db.prepare("INSERT INTO owner_passkey_sessions VALUES(?)").bind(hash).run();
  }
 },100000);
 afterAll(async()=>{await proxy?.dispose();},60000);
 it("preserves old schema by default, fails closed if C2 explicitly enabled; then exercises independent gates, write stop and receipts",async()=>{
  expect(await json(await req(caps,undefined,{}))).toEqual({version:1,stepRead:false,stepWrite:false,drinkRead:false,drinkWrite:false});
  expect((await req(month,undefined,{})).status).toBe(200);
  expect((await req(month)).status).toBe(503);
  expect((await req("/api/steps-image/preview",{candidate:step},{})).status).toBe(403);
  for(const ddl of [stepDDL,batchDDL,amendDDL])await migrate(ddl);
  expect(await json(await req(caps))).toEqual({version:1,stepRead:true,stepWrite:true,drinkRead:true,drinkWrite:true});
  expect(await json(await req(caps,undefined,{...flags,DRINK_DAY_REMOTE_READ_ENABLED:undefined,DRINK_DAY_REMOTE_WRITE_ENABLED:undefined}))).toMatchObject({stepWrite:true,drinkRead:false,drinkWrite:false});
  expect(await json(await req(caps,undefined,{...flags,STEP_IMAGE_REMOTE_READ_ENABLED:undefined,STEP_IMAGE_REMOTE_WRITE_ENABLED:undefined}))).toMatchObject({stepRead:false,stepWrite:false,drinkWrite:true});
  const path="/api/steps-image/preview",body={candidate:step};
  for(const h of [{Origin:"https://other.invalid"},{"Sec-Fetch-Site":"cross-site"},{"X-Life-Log-Intent":"manual-write-v1"},{"Content-Type":"text/plain"}] as Record<string,string>[])expect((await req(path,body,flags,h)).status).toBe(403);
  expect((await req(path,body,flags,{"X-Forwarded-Host":"synthetic-uat.invalid","X-Forwarded-Proto":"https"},"https://other.invalid")).status).toBe(403);
  expect((await req(path,body,{...flags,STEP_DRINK_REMOTE_TARGET:"production"})).status).toBe(403);
  expect((await req(path,body,{...flags,PASSWORD_ONLY_UAT:"false"})).status).toBe(403);
  expect((await req(path,body,flags,{},origin,legacy)).status).toBe(403);
  expect((await req(path,body,flags,{},origin,"f".repeat(64))).status).toBe(403);
  expect((await req(path,undefined)).status).toBe(403);
  expect((await req("/api/steps-image/unknown",{})).status).toBe(403);
  const a=await confirm("/api/steps-image",step,"7-step-rows");
  expect(a.value).toMatchObject({status:"confirmed",inserted:7});
  const b=await confirm("/api/drink-day",drink,"10-drink-kinds");
  expect(b.value).toMatchObject({status:"confirmed",day,rows:drink.rows});
  const amend={targetId:b.p.operationId,day,expectedRevision:0,action:"replace",reason:"synthetic correction",replacement:{state:"drank",rows:[{kind:"beer",cups:3,volumeMl:null,abvPct:null}]},coverage:null};
  const c=await confirm("/api/drink-day-amend",amend,"fresh-amend");
  expect(c.value).toMatchObject({status:"confirmed",revision:1});
  expect(await json(await req(caps,undefined,stopped))).toMatchObject({stepRead:true,stepWrite:false,drinkRead:true,drinkWrite:false});
  for(const [prefix,x] of [["/api/steps-image",a],["/api/drink-day",b],["/api/drink-day-amend",c]] as const){
   expect((await req(prefix+"/confirm",x.payload,stopped)).status).toBe(403);
   expect(await json(await req(prefix+"/receipt",{operationId:x.p.operationId},stopped,{},origin,raw,"stopped-receipt"))).toEqual(x.value);
   expect((await req(prefix+"/receipt",{operationId:x.p.operationId},stopped,{},origin,legacy)).status).toBe(403);
  }
  expect((await req(path,body,stopped)).status).toBe(403);
  expect(await json(await req("/api/drink-day-amend/inspect",{day},stopped))).toMatchObject({day,targets:[{revision:1}]});
  const read=await json(await req(history,undefined,stopped));
  expect(read).toMatchObject({dateOnly:[{rows:[{kind:"beer",cups:3}],projection:{revision:1}}]});
  expect(await json(await req(month,undefined,stopped))).toMatchObject({version:1});
  expect((await req(history,undefined,{...stopped,STEP_DRINK_REMOTE_ORIGIN:"https://wrong.invalid"})).status).toBe(503);
  expect((await req(history,undefined,stopped,{},origin,legacy)).status).toBe(403);
  // C2 read policy must not change the pre-existing timed manual write gate.
  const existingManual={...stopped,MANUAL_REMOTE_WRITE_ENABLED:"true",MANUAL_REMOTE_TARGET:"uat",MANUAL_REMOTE_ORIGIN:origin};
  const invalidManual=await req("/api/mvp/drinks",{},existingManual,{"X-Life-Log-Intent":"manual-write-v1"},origin,legacy);
  expect(invalidManual.status).toBe(422);expect(await invalidManual.json()).toMatchObject({error:"KEY"});
  expect((await req("/api/mvp/drinks",{},stopped,{"X-Life-Log-Intent":"manual-write-v1"},origin,legacy)).status).toBe(403);
  expect((await req("/manifest.webmanifest",undefined,flags)).status).toBe(403);
  expect((await req("/api/private-share/session",{},flags)).status).toBe(403);
  expect(await db.prepare("SELECT count(*) n FROM drink_day_batches").first()).toEqual({n:1});
  expect(await db.prepare("SELECT count(*) n FROM drink_day_amendments").first()).toEqual({n:1});
  expect(await db.prepare("SELECT count(*) n FROM step_image_receipts").first()).toEqual({n:1});
  // Synthetic local proxy wall time only, never claim actual Worker CPU or billed D1 rows.
  const end=new Date(Date.now()+9*3600000-86400000).toISOString().slice(0,10);
  for(let i=0;i<366;i+=30){const statements:S[]=[];for(let j=i;j<Math.min(i+30,366);j++){const date=new Date(Date.parse(end+"T00:00:00Z")-j*86400000).toISOString().slice(0,10);statements.push(db.prepare("INSERT INTO lifestyle_days(owner_id,local_day,drinking_presence,drink_cups,source_id,source_row_key) VALUES('owner',?,1,2,'csv:synthetic',?)").bind(date,date));}await db.batch(statements);}
  for(const n of [30,90,366]){
   const from=new Date(Date.parse(end+"T00:00:00Z")-(n-1)*86400000).toISOString().slice(0,10),samples:number[]=[];
   for(let i=0;i<5;i++){const start=performance.now(),res=await req("/api/mvp/export?from="+from+"&to="+end,undefined,stopped,{},origin,raw,"export-"+n+"d");expect(res.status).toBe(200);await res.text();samples.push(performance.now()-start);}
   samples.sort((a,b)=>a-b);console.log("STEP_C2_SYNTHETIC_WALL_MS",JSON.stringify({days:n,p50:samples[2],p95:samples[4],max:samples[4],samples:5,notWorkerCpu:true}));
  }
  // Local-only additional route coverage; no mutation by these reads/receipts.
  for(const [route,payload] of [
   [caps,undefined],[month,undefined],[history,undefined],
   ["/api/mvp/metrics?asOf="+end,undefined],["/api/mvp/lag?asOf="+end,undefined],
   ["/api/mvp/compare?aFrom=2025-01-01&aTo=2025-01-02&bFrom=2025-01-03&bTo=2025-01-04",undefined],
   ["/api/drink-day-amend/inspect",{day}],
   ["/api/steps-image/receipt",{operationId:a.p.operationId}],
   ["/api/drink-day/receipt",{operationId:b.p.operationId}],
   ["/api/drink-day-amend/receipt",{operationId:c.p.operationId}]
  ] as const){
   for(let k=0;k<5;k++){const res=await req(route,payload,stopped,{},origin,raw,"read-repeat");expect(res.status,"synthetic profile "+route).toBe(200);await res.json();}
  }
  const groups=new Map<string,Sample[]>();
  for(const x of samples){if(x.status!==200||x.caseName==="regression")continue;const k=x.route+" "+x.caseName;groups.set(k,[...(groups.get(k)??[]),x]);}
  for(const [name,group] of groups){
   const stat=(values:number[])=>{const a=[...values].sort((x,y)=>x-y);return {p50:a[Math.ceil(a.length/2)-1],max:a.at(-1)};};
   const max=(f:(s:Sample)=>number)=>Math.max(...group.map(f));
   expect(group.every(x=>x.calls>0&&x.statements>=x.calls)).toBe(true);
   console.log("STEP_C2_ROUTE_LOAD",JSON.stringify({name,n:group.length,wallMs:stat(group.map(x=>x.wallMs)),nodeProcessCpuMs:stat(group.map(x=>x.nodeCpuMs)),calls:max(x=>x.calls),statements:max(x=>x.statements),firstWithoutMeta:max(x=>x.firstStatements),metaStatements:max(x=>x.metaStatements),rowsReadPartial:max(x=>x.rowsRead),rowsWrittenPartial:max(x=>x.rowsWritten),notBillableCpu:true,partialD1Meta:true}));
  }
 },120000);
});

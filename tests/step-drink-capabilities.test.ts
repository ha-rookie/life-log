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
import {queries,digest} from "../src/worker/drink-day-batch";
import {readC2Snapshot} from "../src/worker/drink-day-effective";
import {decodeDateBatches} from "../src/worker/drink-day-read";
import {replayEvents,sourceFingerprint} from "../src/worker/drink-day-amend";
import {periodDateOverlays} from "../src/worker/mvp-features";
import {groupDateBatches,resolveDateEvidence,validDateItem,type DateBatch} from "../src/shared/drink-day-evidence";
type OriginalRow=Parameters<typeof decodeDateBatches>[0][number];
type AuditEvent=Parameters<typeof replayEvents>[1][number];
type SnapshotRow={local_day:string;timed:string;daily:string;events:string};
// Frozen acb500c reference, only symbol names changed; no runtime switch.
async function baselineDecode(results:OriginalRow[]):Promise<DateBatch[]>{
 if(!Array.isArray(results))throw Error("RESULT");
 if(results.length>10000)throw Error("TOO_MANY");
 const map=new Map<string,{head:OriginalRow;batch:DateBatch}>();
 for(const r of results){let item=map.get(r.operation_id);if(!item){item={head:r,batch:{operationId:r.operation_id,day:r.local_day,revision:r.revision,state:r.state,recordedAt:r.recorded_at,rows:[]}};map.set(r.operation_id,item);}
 if(r.kind!==null){const row={kind:r.kind,cups:r.cups,volumeMl:r.volume_ml,abvPct:r.abv_pct};if(!validDateItem(row))throw Error("ROW");item.batch.rows.push(row);}}
 for(const {head,batch} of map.values()){
 const candidate={version:1,day:batch.day,state:batch.state,additional:true,rows:batch.rows};
 const raw=JSON.stringify(candidate),hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw))),b=>b.toString(16).padStart(2,"0")).join("");
 if(raw!==head.candidate_json||hash!==head.request_digest||batch.rows.length!==head.expected_rows||!Number.isSafeInteger(batch.revision)||batch.revision<1||!Number.isFinite(Date.parse(batch.recordedAt))||!["drank","none","non_alcohol_only"].includes(batch.state)||batch.state==="none"&&batch.rows.length!==0||batch.state!=="none"&&!batch.rows.length)throw Error("RECEIPT");
 }
 return [...map.values()].map(x=>x.batch);
}
async function baselineProject(originals:DateBatch[],results:SnapshotRow[]):Promise<DateBatch[]>{
 if(results.length>366)throw Error("CAP");
 const result=new Map(originals.map(b=>[b.operationId,b]));
 for(const s of results){
  const rows=JSON.parse(s.events) as unknown[][],t=JSON.parse(s.timed),l=JSON.parse(s.daily);
  if(!Array.isArray(rows)||!Array.isArray(t)||!Array.isArray(l)||rows.length>100||t.length>50||l.length>50)throw Error("CAP");
  const es=rows.map(r=>Object.fromEntries(["operation_id","target_id","local_day","revision","action","reason","request_json","request_digest","before_json","after_json","source_digest","recorded_at","receipt_digest"].map((k,i)=>[k,r[i]])) as AuditEvent);
  const bs=originals.filter(b=>b.day===s.local_day);
  if(es.some(e=>!bs.some(b=>b.operationId===e.target_id)))throw Error("ORPHAN");
  const fp=await sourceFingerprint(s);
  for(const b of bs){const chain=es.filter(e=>e.target_id===b.operationId);if(!chain.length)continue;
   const {current,revision}=await replayEvents(b,chain),valid=current.sourceDigest!==null&&current.sourceDigest===fp;
   result.set(b.operationId,{...b,state:current.state,rows:current.rows,projection:{active:current.active,revision,coverage:valid?current.coverage:"unresolved",sourceChanged:current.sourceDigest!==null&&!valid,original:{state:b.state,rows:b.rows},events:chain.map(e=>({operationId:e.operation_id,revision:e.revision,action:e.action,reason:e.reason,recordedAt:e.recorded_at,before:e.before_json,after:e.after_json,sourceDigest:e.source_digest}))}});
  }
 }
 return [...result.values()];
}


interface S extends Statement{bind(...v:unknown[]):S;run():Promise<unknown>}
interface DB extends ImportDb{prepare(s:string):S}
type Meter={calls:number;statements:number;rowsRead:number;rowsWritten:number;metaStatements:number;firstStatements:number;d1AwaitMs:number;d1BatchAwaitMs:number};
const newMeter=():Meter=>({calls:0,statements:0,rowsRead:0,rowsWritten:0,metaStatements:0,firstStatements:0,d1AwaitMs:0,d1BatchAwaitMs:0});
// Local measurement adapter, first() replaced by singleton all() to expose meta; never production or billed totals. No query executed twice.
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
   if(key==="first")return async (...args:[])=>{m.calls++;m.statements++;m.firstStatements++;
    // Explicit measurement-only adapter: every measured first() is a singleton
    // SELECT. One all() (no rerun) gives metadata and equivalent first/null.
    // Reject multirow shape rather than silently overcount or truncate.
    if(args.length)throw Error("UNSUPPORTED_FIRST_COLUMN");
    const start=performance.now();const v=await target.all();m.d1AwaitMs+=performance.now()-start;if(v.results.length>1)throw Error("NON_SINGLETON_FIRST");
    observe(v);return v.results[0]??null;
   };
   if(key==="all"||key==="run")return async()=>{m.calls++;m.statements++;const start=performance.now();const v=await target[key]();m.d1AwaitMs+=performance.now()-start;observe(v);return v;};
   const v=Reflect.get(target,key);return typeof v==="function"?v.bind(target):v;
  }});originals.set(p,s);return p;
 }
 return {prepare:(sql:string)=>wrap(db.prepare(sql)),batch:async(stmts:Statement[])=>{
  m.calls++;m.statements+=stmts.length;const start=performance.now();const result=await db.batch(stmts.map(s=>originals.get(s)??s));const elapsed=performance.now()-start;m.d1AwaitMs+=elapsed;m.d1BatchAwaitMs+=elapsed;result.forEach(observe);return result;
 }};
}
type Sample=Meter&{route:string;status:number;wallMs:number;nodeCpuMs:number;caseName:string};
const samples:Sample[]=[];
const origin="https://synthetic-uat.invalid",raw="d".repeat(64),legacy="e".repeat(64);
const flags:Partial<Env>={STEP_DRINK_REMOTE_TARGET:"uat",STEP_DRINK_REMOTE_ORIGIN:origin,STEP_IMAGE_REMOTE_READ_ENABLED:"true",STEP_IMAGE_REMOTE_WRITE_ENABLED:"true",DRINK_DAY_REMOTE_READ_ENABLED:"true",DRINK_DAY_REMOTE_WRITE_ENABLED:"true",DRINK_DAY_REMOTE_ANALYTICS_ENABLED:"true",STEP_IMAGE_REVIEW_KEY:"synthetic-step-only-000000000000000001",DRINK_DAY_REVIEW_KEY:"synthetic-drink-only-00000000000000001"};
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
  expect(await json(await req(caps,undefined,{}))).toEqual({version:1,stepRead:false,stepWrite:false,drinkRead:false,drinkWrite:false,analyticsAvailable:true,exportMaxDays:366,auditStepRead:false,auditDrinkRead:false});
  expect((await req(month,undefined,{})).status).toBe(200);
  expect((await req(month)).status).toBe(503);
  expect((await req("/api/steps-image/preview",{candidate:step},{})).status).toBe(403);
  for(const ddl of [stepDDL,batchDDL,amendDDL])await migrate(ddl);
  expect(await json(await req(caps))).toEqual({version:1,stepRead:true,stepWrite:true,drinkRead:true,drinkWrite:true,analyticsAvailable:true,exportMaxDays:366,auditStepRead:true,auditDrinkRead:true});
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
  expect(samples.find(x=>x.route==="/api/steps-image/confirm"&&x.caseName==="7-step-rows")?.statements).toBe(33);
  const b=await confirm("/api/drink-day",drink,"10-drink-kinds");
  expect(b.value).toMatchObject({status:"confirmed",day,rows:drink.rows});
  expect(samples.find(x=>x.route==="/api/drink-day/confirm"&&x.caseName==="10-drink-kinds")?.statements).toBe(16);
  const amend={targetId:b.p.operationId,day,expectedRevision:0,action:"replace",reason:"synthetic correction",replacement:{state:"drank",rows:[{kind:"beer",cups:3,volumeMl:null,abvPct:null}]},coverage:null};
  const c=await confirm("/api/drink-day-amend",amend,"fresh-amend");
  expect(c.value).toMatchObject({status:"confirmed",revision:1});
  expect(await json(await req(caps,undefined,stopped))).toMatchObject({stepRead:true,stepWrite:false,drinkRead:true,drinkWrite:false});
  for(const [prefix,x] of [["/api/steps-image",a],["/api/drink-day",b],["/api/drink-day-amend",c]] as const){
   expect((await req(prefix+"/confirm",x.payload,stopped)).status).toBe(403);
   expect(await json(await req(prefix+"/receipt",{operationId:x.p.operationId},stopped,{},origin,raw,"stopped-receipt"))).toEqual(x.value);
   expect((await req(prefix+"/receipt",{operationId:x.p.operationId},stopped,{},origin,legacy)).status).toBe(403);
  }
  const daily={...stopped,DRINK_DAY_REMOTE_ANALYTICS_ENABLED:undefined};
  expect(await json(await req(caps,undefined,daily))).toMatchObject({analyticsAvailable:false,exportMaxDays:30,auditStepRead:true,auditDrinkRead:true});
  for(const path of ["/api/mvp/metrics","/api/mvp/lag","/api/mvp/compare","/api/mvp/experiments/evidence","/api/mvp/export?from=2025-01-01&to=2025-02-01"]){
   const res=await req(path,undefined,daily);expect(res.status).toBe(503);expect(await res.json()).toEqual({error:"ANALYTICS_DEFERRED"});
   expect(samples.at(-1)!.statements).toBeLessThanOrEqual(3); // session checks only
  }
  expect((await req("/api/mvp/export?from=2025-01-01&to=bad",undefined,daily)).status).toBe(400);
  expect((await req("/api/mvp/experiments",undefined,daily)).status).toBe(200);
  const short="/api/mvp/export?from=2025-01-01&to=2025-01-30";
  expect(await (await req(short,undefined,daily)).text()).toBe(await (await req(short,undefined,stopped)).text());
  expect((await req(history,undefined,daily)).status).toBe(200);
  expect((await req(month,undefined,daily)).status).toBe(200);
  const audit="/api/step-drink-audit/";
  for(const [kind,op] of [["step",a.p.operationId],["drink",b.p.operationId]] as const){
   const url=audit+"operation?kind="+kind+"&operationId="+op;
   const res=await req(url,undefined,daily);expect(res.status).toBe(200);expect(res.headers.get("Cache-Control")).toBe("private, no-store");
   const data=await res.json() as {header:Record<string,unknown>;rows:unknown[];events:unknown[]};
   expect(data.header).toMatchObject({operation_id:op,request_digest:expect.stringMatching(/^[a-f0-9]{64}$/),review_digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
   expect(data.rows).toHaveLength(kind==="step"?7:10);
   expect(data.events).toHaveLength(kind==="step"?0:1);
   expect((await req(url,undefined,daily,{},origin,legacy)).status).toBe(403);
   expect((await req(url,undefined,daily,{"Sec-Fetch-Site":"cross-site"})).status).toBe(403);
   expect((await req(url,undefined,{})).status).toBe(403);
   expect((await req(url+"&owner=other",undefined,daily)).status).toBe(400);
   expect((await req(url+"&kind="+kind,undefined,daily)).status).toBe(400);
  }
  // Exact stored field equality, including raw before/after JSON and digests.
  const withoutOwner=(x:Record<string,unknown>)=>Object.fromEntries(Object.entries(x).filter(([k])=>!["owner_id","operation_id"].includes(k)));
  const stepUrl=audit+"operation?kind=step&operationId="+a.p.operationId;
  const drinkUrl=audit+"operation?kind=drink&operationId="+b.p.operationId;
  const stepRaw=await json(await req(stepUrl,undefined,daily)),drinkRaw=await json(await req(drinkUrl,undefined,daily));
  const head=async(table:string,op:string)=>{const x=await db.prepare("SELECT * FROM "+table+" WHERE owner_id=? AND operation_id=?").bind("owner",op).first<Record<string,unknown>>();return {...withoutOwner(x!),operation_id:op};};
  expect(stepRaw.header).toEqual(await head("step_image_receipts",a.p.operationId));
  expect(drinkRaw.header).toEqual(await head("drink_day_batches",b.p.operationId));
  for(const [table,op,order,actual] of [["step_image_receipt_rows",a.p.operationId,"local_day",stepRaw.rows],["drink_day_batch_rows",b.p.operationId,"kind",drinkRaw.rows]] as const){
   const rows=(await db.prepare("SELECT * FROM "+table+" WHERE owner_id=? AND operation_id=? ORDER BY "+order).bind("owner",op).all<Record<string,unknown>>()).results;
   expect(actual).toEqual(rows.map(withoutOwner));
  }
  const storedEvents=(await db.prepare("SELECT * FROM drink_day_amendments WHERE owner_id=? AND target_id=? ORDER BY revision").bind("owner",b.p.operationId).all<Record<string,unknown>>()).results;
  expect(drinkRaw.events).toEqual(storedEvents.map(x=>({...withoutOwner(x),operation_id:x.operation_id})));
  for(const [url,table,op,field] of [[stepUrl,"step_image_receipts",a.p.operationId,"request_digest"],[drinkUrl,"drink_day_amendments",c.p.operationId,"receipt_digest"]] as const){
   const saved=await db.prepare("SELECT "+field+" value FROM "+table+" WHERE owner_id=? AND operation_id=?").bind("owner",op).first<{value:string}>();
   await db.prepare("UPDATE "+table+" SET "+field+"=? WHERE owner_id=? AND operation_id=?").bind("0".repeat(64),"owner",op).run();
   expect((await req(url,undefined,daily)).status).toBe(503);
   await db.prepare("UPDATE "+table+" SET "+field+"=? WHERE owner_id=? AND operation_id=?").bind(saved!.value,"owner",op).run();
  }
  expect((await req(stepUrl,undefined,daily,{},"https://wrong.invalid")).status).toBe(403);
  expect((await req("/api/mvp/metrics",undefined,{...daily,DRINK_DAY_REMOTE_ANALYTICS_ENABLED:"TRUE"})).status).toBe(503);
  const otherOp="d3720000-0000-4000-8000-000000009999";
  await db.prepare("INSERT INTO step_image_receipts SELECT ?,?,contract_version,request_digest,review_digest,confirmed_at,expected_rows,inserted,skipped FROM step_image_receipts WHERE owner_id=? AND operation_id=?").bind("other",otherOp,"owner",a.p.operationId).run();
  expect((await req(audit+"operation?kind=step&operationId="+otherOp,undefined,daily)).status).toBe(404);
  await db.prepare("DELETE FROM step_image_receipts WHERE owner_id=? AND operation_id=?").bind("other",otherOp).run();
  const rawHash=await digest(raw);
  const oldSession=await db.prepare("SELECT * FROM owner_passkey_sessions WHERE session_hash=?").bind(rawHash).first();
  expect(oldSession).not.toBeNull();
  await db.prepare("DELETE FROM owner_passkey_sessions WHERE session_hash=?").bind(rawHash).run();
  expect((await req(stepUrl,undefined,daily)).status).toBe(403);
  await db.prepare("INSERT INTO owner_passkey_sessions VALUES(?)").bind(rawHash).run();
  const stepIndex=await json(await req(audit+"index?kind=step&from="+step.rows[0].date+"&to="+step.rows[0].date,undefined,daily));
  expect(stepIndex.items).toEqual([{day:step.rows[0].date,operationId:a.p.operationId}]);
  expect(stepIndex.next).toBeNull();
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
  // Seed valid original records plus three immutable events/day on the same
  // 366-day fixture. Digests use the exact canonical payload; no runtime bypass.
  const hash=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
  const at=(n:number)=>new Date(Date.parse(end+"T00:00:00Z")-n*86400000).toISOString().slice(0,10);
  const idAt=(n:number,j:number)=>"d3720000-0000-4000-8000-"+String(n*4+j).padStart(12,"0");
  const rows=[{kind:"beer",cups:2,volumeMl:null,abvPct:null},{kind:"highball",cups:null,volumeMl:null,abvPct:null}];
  for(let i=0;i<366;i+=10){
   const statements:S[]=[];
   for(let n=i;n<Math.min(i+10,366);n++){
    const date=at(n),op=idAt(n,0),recorded=date+"T21:00:00+09:00",raw=JSON.stringify({version:1,day:date,state:"drank",additional:true,rows});
    const fingerprint=await hash(JSON.stringify(["[]",JSON.stringify([["csv:synthetic",date,1,2]])]));
    statements.push(db.prepare("INSERT INTO drink_day_batches VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind("owner",op,date,1,"drank","manual:drink-day",recorded,await hash(raw),await hash("synthetic review fixture"),raw,2));
    for(const row of rows)statements.push(db.prepare("INSERT INTO drink_day_batch_rows VALUES(?,?,?,?,?,?)").bind("owner",op,row.kind,row.cups,row.volumeMl,row.abvPct));
    let before:{state:string;rows:typeof rows;active:boolean;coverage:string;sourceDigest:string|null}={state:"drank",rows,active:true,coverage:"unresolved",sourceDigest:null};
    for(let rev=1;rev<=3;rev++){
     const action=rev===1?"replace":"coverage",coverage=rev===1?null:rev===2?"included":"additional",replacement=rev===1?{state:"drank",rows:[{...rows[0],cups:3},rows[1]]}:null;
     const reason="synthetic dense correction "+rev,request=JSON.stringify({targetId:op,day:date,expectedRevision:rev-1,action,reason,replacement,coverage});
     const after=replacement?{...replacement,active:true,coverage:"unresolved",sourceDigest:null}:{...before,coverage:coverage!,sourceDigest:fingerprint};
     const fields=[idAt(n,rev),op,date,rev,action,reason,request,await hash(request),JSON.stringify(before),JSON.stringify(after),fingerprint,recorded];
     statements.push(db.prepare("INSERT INTO drink_day_amendments VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("owner",...fields,await hash(JSON.stringify(fields))));before=after;
    }
   }
   await db.batch(statements);
  }
  const ex="d372ffff-0000-4000-8000-000000000001";
  await db.batch([db.prepare("INSERT INTO behavior_hypotheses VALUES(?,?,?,?,?,?,?,?)").bind("h:"+ex,"owner","synthetic evidence",null,null,null,"active",end+"T21:00:00+09:00"),db.prepare("INSERT INTO behavior_experiments VALUES(?,?,?,?,?,?,?,?,?)").bind(ex,"owner","h:"+ex,at(89),end,"synthetic only",null,null,null)]);
  // Compare the old and new join plans on the same fixture, no timing
  // comparison across runners needed. Canonical JSON/order must stay identical.
  const oldItems=queries[3].replace("FROM drink_day_batches b CROSS JOIN drink_day_batch_rows r","FROM drink_day_batch_rows r JOIN drink_day_batches b");
  expect(oldItems).not.toBe(queries[3]);
  for(const date of [at(0),at(365),"2024-01-01"]){
   const before=await db.prepare(oldItems).bind("owner",date).all();
   const after=await db.prepare(queries[3]).bind("owner",date).all();
   expect(after.results).toEqual(before.results);
   const readRows=(v:unknown)=>(v as {meta:{rows_read:number}}).meta.rows_read;
   expect(readRows(after)).toBeLessThanOrEqual(readRows(before));
   console.log("STEP_C2_JOIN_PLAN",JSON.stringify({caseName:date==="2024-01-01"?"missing-day":"dense-day",oldRead:readRows(before),newRead:readRows(after),oldPlan:(await db.prepare("EXPLAIN QUERY PLAN "+oldItems).bind("owner",date).all()).results,newPlan:(await db.prepare("EXPLAIN QUERY PLAN "+queries[3]).bind("owner",date).all()).results}));
  }
  expect(await digest("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  // Deliberate mutation of isolated synthetic event only: all consumers fail
  // closed; restore exact original hash before measuring.
  const tampered=idAt(0,3);
  const originalHash=await db.prepare("SELECT receipt_digest FROM drink_day_amendments WHERE owner_id=? AND operation_id=?").bind("owner",tampered).first<{receipt_digest:string}>();
  expect(originalHash).not.toBeNull();
  await db.prepare("UPDATE drink_day_amendments SET receipt_digest=? WHERE owner_id=? AND operation_id=?").bind("0".repeat(64),"owner",tampered).run();
  expect((await req("/api/mvp/drinks?from="+at(0)+"&to="+end,undefined,stopped)).status).toBe(503);
  expect((await req("/api/mvp/export?from="+at(0)+"&to="+end,undefined,stopped)).status).toBe(503);
  expect((await req("/api/mvp/experiments/evidence?id="+ex,undefined,stopped)).status).toBe(503);
  await db.prepare("UPDATE drink_day_amendments SET receipt_digest=? WHERE owner_id=? AND operation_id=?").bind(originalHash!.receipt_digest,"owner",tampered).run();
  // Capture once from actual isolated D1. Baseline and candidate use the
  // exact same immutable rows, alternating execution order on one runner.
  for(const n of [30,90,366]){
   let captured:unknown[]=[];
   const capture={prepare:(sql:string)=>db.prepare(sql),batch:async(stmts:unknown[])=>{captured=await db.batch(stmts as Statement[]);return captured;}};
   const initial=await readC2Snapshot(capture,"owner",at(n-1),end);
   const raw=captured as [{results:OriginalRow[]},{results:SnapshotRow[]}];
   const frozen={prepare:(sql:string)=>db.prepare(sql),batch:async()=>captured};
   const before=async()=>baselineProject(await baselineDecode(raw[0].results),raw[1].results);
   const after=async()=>(await readC2Snapshot(frozen,"owner",at(n-1),end)).dateOnly;
   const reference=await before();expect(JSON.stringify(initial.dateOnly)).toBe(JSON.stringify(reference));
   expect(reference).toHaveLength(n);
   const times:{before:number[];after:number[];beforeCpu:number[];afterCpu:number[]}={before:[],after:[],beforeCpu:[],afterCpu:[]};
   for(let i=0;i<6;i++)for(const variant of (i%2?["after","before"]:["before","after"]) as ("before"|"after")[]){
    const start=performance.now(),cpu=cpuUsage();const out=await (variant==="before"?before():after());const delta=cpuUsage(cpu);
    times[variant].push(performance.now()-start);times[variant==="before"?"beforeCpu":"afterCpu"].push((delta.user+delta.system)/1000);
    expect(JSON.stringify(out)).toBe(JSON.stringify(reference));
   }
   const stats=(v:number[])=>{const a=[...v].sort((a,b)=>a-b);return {median:(a[2]+a[3])/2,max:a[5]};};
   console.log("STEP_C2_CONTRACT_A_AB",JSON.stringify({days:n,events:n*3,iterations:6,outputEqual:true,wallBefore:stats(times.before),wallAfter:stats(times.after),nodeCpuBefore:stats(times.beforeCpu),nodeCpuAfter:stats(times.afterCpu),notBillableCpu:true,capturedSnapshot:true}));
   // Mixed timed and daily evidence, stable arithmetic/order, NULL and 0.
   const drinks=[{observed_at:at(0)+"T20:00:00+09:00",alcohol:1,cups:2},{observed_at:at(0)+"T21:00:00+09:00",alcohol:1,cups:3},{observed_at:at(1)+"T20:00:00+09:00",alcohol:0,cups:1}] as Parameters<typeof periodDateOverlays>[1];
   const lifestyles=[{local_day:at(0),drinking_presence:1},{local_day:at(1),drinking_presence:0},{local_day:at(2),drinking_presence:null}] as Parameters<typeof periodDateOverlays>[2];
   const legacyOverlays=[...groupDateBatches(reference)].map(([day,batches])=>({day,e:resolveDateEvidence(batches,drinks.filter(x=>x.alcohol===1&&new Date(Date.parse(x.observed_at)+9*3600000).toISOString().slice(0,10)===day).reduce((n,x)=>n+x.cups,0),lifestyles.filter(x=>x.local_day===day))}));
   expect(periodDateOverlays(reference,drinks,lifestyles)).toEqual(legacyOverlays);
   // Corruption must still fail even in last day of bounded parallel group.
   const bad=structuredClone(raw),lastOp=bad[0].results.at(-1)!.operation_id;
   // The join repeats the same header for every kind. Corrupt the actual
   // logical original, not just its non-head duplicate in the fake rowset.
   for(const row of bad[0].results)if(row.operation_id===lastOp)row.request_digest="0".repeat(64);
   const corrupt={prepare:(sql:string)=>db.prepare(sql),batch:async()=>bad};
   await expect(readC2Snapshot(corrupt,"owner",at(n-1),end)).rejects.toThrow("RECEIPT");
  }
  const daily2={...stopped,DRINK_DAY_REMOTE_ANALYTICS_ENABLED:"false"};
  const indexPath="/api/step-drink-audit/index?kind=drink&from="+at(29)+"&to="+end;
  const first=await json(await req(indexPath,undefined,daily2));expect(first.items).toHaveLength(20);expect(first.next).toEqual(first.items.at(-1));
  const second=await json(await req(indexPath+"&afterDay="+first.next.day+"&afterId="+first.next.operationId,undefined,daily2));expect(second.items).toHaveLength(10);expect(second.next).toBeNull();
  expect(new Set([...first.items,...second.items].map((x:{operationId:string})=>x.operationId)).size).toBe(30);
  const auditOp="/api/step-drink-audit/operation?kind=drink&operationId="+first.items[0].operationId;
  const auditData=await json(await req(auditOp,undefined,daily2));expect(auditData.events).toHaveLength(3);expect(auditData.rows.some((x:{cups:number|null})=>x.cups===null)).toBe(true);
  expect((await req(indexPath+"&afterDay="+first.next.day,undefined,daily2)).status).toBe(400);
  expect((await req(indexPath+"&afterDay="+first.next.day+"&afterId=bad",undefined,daily2)).status).toBe(400);
  const rawHash2=await digest(raw);
  await db.prepare("DELETE FROM owner_passkey_sessions WHERE session_hash=?").bind(rawHash2).run();
  expect((await req(indexPath+"&afterDay="+first.next.day+"&afterId="+first.next.operationId,undefined,daily2)).status).toBe(403);
  await db.prepare("INSERT INTO owner_passkey_sessions VALUES(?)").bind(rawHash2).run();
  const auditTarget=first.items[0].operationId;
  const auditHash=await db.prepare("SELECT request_digest FROM drink_day_batches WHERE owner_id=? AND operation_id=?").bind("owner",auditTarget).first<{request_digest:string}>();
  await db.prepare("UPDATE drink_day_batches SET request_digest=? WHERE owner_id=? AND operation_id=?").bind("0".repeat(64),"owner",auditTarget).run();
  expect((await req(auditOp,undefined,daily2)).status).toBe(503);
  await db.prepare("UPDATE drink_day_batches SET request_digest=? WHERE owner_id=? AND operation_id=?").bind(auditHash!.request_digest,"owner",auditTarget).run();
  const dense=await json(await req("/api/mvp/drinks?from="+at(29)+"&to="+end,undefined,stopped,{},origin,raw,"dense-30d"));
  expect(dense.dateOnly).toHaveLength(30);
  expect(dense.dateOnly.every((b:{projection:{events:unknown[];coverage:string};rows:{cups:number|null}[]})=>b.projection.events.length===3&&b.projection.coverage==="additional"&&b.rows.some(x=>x.cups===null))).toBe(true);
  for(let i=0;i<5;i++){const ev=await json(await req("/api/mvp/experiments/evidence?id="+ex,undefined,stopped,{},origin,raw,"dense-90+90d"));expect(ev.status).toBe("finished");expect(ev.before).toBeTruthy();expect(ev.during).toBeTruthy();}
  for(const n of [30,90,366]){
   const from=at(n-1),samples:number[]=[];
   for(let i=0;i<5;i++){const start=performance.now(),res=await req("/api/mvp/export?from="+from+"&to="+end,undefined,stopped,{},origin,raw,"export-"+n+"d");expect(res.status).toBe(200);const text=await res.text();expect(text.split("\n").filter(x=>x.startsWith('"drink_day_amendment",'))).toHaveLength(n*3);samples.push(performance.now()-start);}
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
   console.log("STEP_C2_ROUTE_LOAD",JSON.stringify({name,n:group.length,wallMs:stat(group.map(x=>x.wallMs)),nodeProcessCpuMs:stat(group.map(x=>x.nodeCpuMs)),d1AwaitMs:stat(group.map(x=>x.d1AwaitMs)),d1BatchAwaitMs:stat(group.map(x=>x.d1BatchAwaitMs)),d1AwaitMayOverlap:true,calls:max(x=>x.calls),statements:max(x=>x.statements),firstViaAll:max(x=>x.firstStatements),metaStatements:max(x=>x.metaStatements),missingMetaStatements:max(x=>x.statements-x.metaStatements),rowsRead:max(x=>x.rowsRead),rowsWritten:max(x=>x.rowsWritten),notBillableCpu:true,measurementAdapter:"singleton-all"}));
  }
 },240000);
});

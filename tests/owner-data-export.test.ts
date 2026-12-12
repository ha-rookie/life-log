import {beforeAll,afterAll,describe,it,expect,vi} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import drinks from "../migrations/0004_drink_details.sql?raw";
import enrichment from "../migrations/0005_eclear_enrichment_audit.sql?raw";
import targetAudit from "../migrations/0006_csv_target_audit_v3.sql?raw";
import stepReceipts from "../migrations/0007_step_image_receipts.sql?raw";
import batches from "../migrations/0008_drink_day_batches.sql?raw";
import amendments from "../migrations/0009_drink_day_amendments.sql?raw";
import ledger from "../migrations/0010_life_capital_ledger.sql?raw";
import compact from "../migrations/0011_life_capital_accepted_compact.sql?raw";
import optional from "../migrations/0012_drink_day_optional_details.sql?raw";
import personal from "../migrations/0013_life_capital_personal_records.sql?raw";
import {handleOwnerArchive,type ArchiveDb} from "../src/worker/owner-data-export";
const site="https://life-log-uat.example.test";
const call=(db:ArchiveDb,opts:{query?:string;method?:string;site?:string;intent?:string;origin?:string;owner?:string;passkey?:boolean}={})=>
 handleOwnerArchive(new Request(site+"/api/mvp/export?"+(opts.query??"format=archive"),{
 method:opts.method??"GET",headers:{"Sec-Fetch-Site":opts.site??"same-origin","X-Life-Log-Intent":opts.intent??"owner-export-v1",...(opts.origin?{Origin:opts.origin}:{})}}),db,opts.owner??"owner",opts.passkey??true);
type DB={prepare(sql:string):{bind(...args:unknown[]):{run():Promise<unknown>}};batch(statements:unknown[]):Promise<unknown[]>};
const expected=["body_measurements","activity_daily","lifestyle_days","outings","drink_entries","analysis_periods","behavior_hypotheses","behavior_experiments","drink_day_batches","drink_day_batch_rows","drink_day_amendments","drink_day_optional_details","drink_day_optional_receipts","life_capital_ledger","life_capital_personal_records","life_capital_personal_receipts","import_jobs","import_row_audit","import_job_target_manifest","import_target_audit","eclear_enrichment_jobs","eclear_enrichment_row_audit","eclear_enrichment_cell_audit","step_image_receipts","step_image_receipt_rows"];
describe("owner migration archive on isolated D1",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:DB}>>>,db:DB;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:DB}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  const clean=(s:string)=>s.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
  for(const raw of [initial,drinks,enrichment,targetAudit,stepReceipts,batches,amendments,ledger,compact,optional,personal]){
   const [head,...triggers]=raw.split("-- next-statement");
   for(const q of clean(head).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).bind().run();
   for(const t of triggers)await db.prepare(clean(t).trim()).bind().run();
  }
  for(const owner of ["owner","other"]){
   await db.prepare("INSERT INTO owners(id,created_at) VALUES(?,?)").bind(owner,"synthetic").run();
   await db.prepare("INSERT INTO body_measurements(id,owner_id,measured_at,weight_kg,body_fat_pct,source_id,source_row_key,source_kind) VALUES(?,?,?,?,?,?,?,?)").bind(owner+"-body",owner,"2020-01-01T08:00:00+09:00",owner==="owner"?70:99,0,"manual:weight","row","measured").run();
   await db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES(?,?,?,?,?,?)").bind(owner+"-steps",owner,"2019-01-01",0,"manual:steps","row").run();
   await db.prepare("INSERT INTO drink_day_optional_details(owner_id,local_day,revision,hangover,plan_json,memo) VALUES(?,?,?,?,?,?)").bind(owner,"2026-01-01",1,0,'{"plannedCups":1}',owner+"-memo").run();
   await db.prepare("INSERT INTO life_capital_personal_records(owner_id,kind,period,record_id,revision,value_json,updated_at) VALUES(?,?,?,?,?,?,?)").bind(owner,"activity_day","2026-01-01","fishing",1,'{"state":"unknown"}',"2026-01-02").run();
   await db.prepare("INSERT INTO import_jobs(id,owner_id,source_type,source_id,file_sha256,status,started_at) VALUES(?,?,?,?,?,?,?)").bind(owner+"-job",owner,"csv","source","a".repeat(64),"confirmed","2020-01-01").run();
   await db.prepare("INSERT INTO import_row_audit(id,import_job_id,source_row_number,source_row_key,result) VALUES(?,?,?,?,?)").bind(owner+"-audit",owner+"-job",2,"row","inserted").run();
  }
  await db.prepare("INSERT INTO drink_day_batches(owner_id,operation_id,local_day,revision,state,source_id,recorded_at,request_digest,review_digest,candidate_json,expected_rows) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind("owner","batch","2026-01-01",1,"none","manual:drink-day","2026-01-02","a".repeat(64),"b".repeat(64),'{"state":"none"}',0).run();
  await db.prepare("INSERT INTO drink_day_amendments(owner_id,operation_id,target_id,local_day,revision,action,reason,request_json,request_digest,before_json,after_json,source_digest,recorded_at,receipt_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind("owner","amend","batch","2026-01-01",1,"retract","synthetic","{}","a".repeat(64),"{}","{}","b".repeat(64),"2026-01-03","c".repeat(64)).run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 it("returns every fixed table, exact counts, raw null/zero and corrections without other owner/auth data",async()=>{
  const response=await call(db);expect(response.status).toBe(200);expect(response.headers.get("Content-Disposition")).toContain("attachment");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const data=await response.json();expect(data.format).toBe("life-log-owner-archive-v1");expect(data.complete).toBe(true);
  expect(Object.keys(data.tables)).toEqual(expected);
  expect(data.totalRows).toBe(Object.values(data.tables).reduce<number>((sum,t)=>sum+(t as {count:number}).count,0));
  for(const t of Object.values(data.tables) as {count:number;rows:unknown[]}[])expect(t.count).toBe(t.rows.length);
  expect(data.tables.body_measurements.rows).toEqual([expect.objectContaining({id:"owner-body",weight_kg:70,body_fat_pct:0,bmi:null})]);
  expect(data.tables.activity_daily.rows[0].steps).toBe(0);
  expect(data.tables.drink_day_optional_details.rows[0]).toMatchObject({hangover:0,memo:"owner-memo"});
  expect(data.tables.drink_day_amendments.rows[0]).toMatchObject({target_id:"batch",action:"retract",reason:"synthetic"});
  expect(data.tables.life_capital_personal_records.rows[0].value_json).toBe('{"state":"unknown"}');
  expect(data.tables.import_row_audit.rows).toEqual([expect.objectContaining({id:"owner-audit"})]);
  expect(data.tables.import_jobs.rows[0]).not.toHaveProperty("file_sha256");expect(data.tables.drink_day_amendments.rows[0]).not.toHaveProperty("receipt_digest");
  for(const marker of ["other-body","other-memo","other-audit"])expect(JSON.stringify(data)).not.toContain(marker);
 });
 it("paged read on real isolated D1 preserves owner scope and exact counts",async()=>{
  const m=await (await call(db,{query:"format=archive-manifest"})).json();
  expect(m.counts.body_measurements).toBe(1);expect(m.counts.import_row_audit).toBe(1);
  const body=await (await call(db,{query:"format=archive-page&table=body_measurements"})).json();
  expect(body.rows).toEqual([expect.objectContaining({id:"owner-body"})]);expect(body.next).toBeNull();
  const audit=await (await call(db,{query:"format=archive-page&table=import_row_audit"})).json();
  expect(audit.rows).toEqual([expect.objectContaining({id:"owner-audit"})]);expect(audit.next).toBeNull();
 });
});
describe("paged archive",()=>{
 it("returns all 5,201 owner rows in bounded pages with counts and no cursor leakage",async()=>{
  const prepare=(sql:string)=>({bind:(...args:unknown[])=>({sql,args})});
  const db={prepare,batch:async(statements:unknown[])=>statements.map(s=>{
   const {sql,args}=s as {sql:string;args:unknown[]};expect(args[0]).toBe("owner");
   const activity=sql.includes(" FROM activity_daily ");
   if(sql.startsWith("SELECT COUNT"))return {results:[{n:activity?5201:0}]};
   expect(sql).toContain("ORDER BY rowid LIMIT 101");
   const fields=sql.split(",CAST(rowid")[0].slice(7).split(",");
   const from=args.length===1?1:Number(args[1])+1;
   return {results:activity?Array.from({length:Math.max(0,Math.min(101,5202-from))},(_,i)=>({...Object.fromEntries(fields.map(k=>[k,k==="id"?String(from+i):null])),__archive_cursor:String(from+i)})):[]};
  })};
  const manifest=await (await call(db,{query:"format=archive-manifest"})).json();
  expect(Object.keys(manifest.counts)).toEqual(expected);expect(manifest.counts.activity_daily).toBe(5201);
  let after:string|null=null,total=0;
  do{
   const p=await (await call(db,{query:"format=archive-page&table=activity_daily"+(after===null?"":"&after="+after)})).json();
   expect(p.rows.length).toBeLessThanOrEqual(100);expect(p.rows[0]).not.toHaveProperty("__archive_cursor");total+=p.rows.length;after=p.next;
  }while(after!==null);
  expect(total).toBe(5201);
  for(const query of ["format=archive-page&table=owners","format=archive-page&table=activity_daily&after=1e3","format=archive-page&table=activity_daily&after=9223372036854775808","format=archive-page&table=activity_daily&table=activity_daily","format=archive-manifest&x=1"])expect((await call(db,{query})).status).toBe(400);
  expect((await call(db,{query:"format=archive-manifest",passkey:false})).status).toBe(403);
 });
});
describe("archive fails closed",()=>{
 const noRead=()=>({prepare:vi.fn(()=>{throw Error("must not read")}),batch:vi.fn()});
 it("rejects invalid authorization, origin, intent, query, and method without export reads",async()=>{
  const db=noRead();
  for(const opt of [{passkey:false},{owner:"other"},{site:"cross-site"},{intent:""},{origin:"https://evil.invalid"}])expect((await call(db,opt)).status).toBe(403);
  for(const query of ["format=archive&format=archive","format=archive&owner=other","format=no",""])expect((await call(db,{query})).status).toBe(400);
  expect((await call(db,{method:"POST"})).status).toBe(405);expect(db.prepare).not.toHaveBeenCalled();expect(db.batch).not.toHaveBeenCalled();
 });
 it("never returns an attachment on missing batch, missing table, incomplete result or row limit",async()=>{
  const prepare=vi.fn((sql:string)=>({bind:(owner:unknown)=>({sql,owner})}));
  const incomplete=await call({prepare,batch:async()=>[]}),unavailable=await call({prepare});
  const error=await call({prepare,batch:async()=>{throw Error("synthetic internal data")}});
  const limited=await call({prepare,batch:async()=>expected.map((_,i)=>({results:i===0?Array(5001).fill({}):[]}))});
  for(const response of [incomplete,unavailable,error,limited]){
   expect(response.ok).toBe(false);expect(response.headers.get("Content-Disposition")).toBeNull();expect(await response.text()).not.toContain("synthetic internal data");
  }
  expect(limited.status).toBe(422);
 });
 it("rejects total-row and UTF-8 size limits and unexpected projection fields",async()=>{
  type Query={sql:string;owner:unknown};
  const prepare=(sql:string)=>({bind:(owner:unknown)=>({sql,owner})});
  const row=(sql:string,value:unknown=null)=>Object.fromEntries(sql.split(" FROM ")[0].slice(7).split(",").map(k=>[k,value]));
  const make=(kind:"total"|"bytes"|"projection")=>({prepare,batch:async(statements:unknown[])=>statements.map((q,i)=>{
   const {sql,owner}=q as Query;expect(owner).toBe("owner");expect(sql.startsWith("SELECT ")).toBe(true);
   return {results:kind==="total"&&i<5?Array(4001).fill(row(sql)):kind==="bytes"&&i===0?[{...row(sql),id:"界".repeat(3*1024*1024)}]:kind==="projection"&&i===0?[{...row(sql),unexpected:"synthetic"}]:[]};
  })});
  for(const [kind,status] of [["total",422],["bytes",422],["projection",503]] as const){
   const response=await call(make(kind));expect(response.status).toBe(status);expect(response.headers.get("Content-Disposition")).toBeNull();
  }
 });
});

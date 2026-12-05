import {beforeAll,afterAll,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import auth from "../migrations/0002_owner_auth.sql?raw";
import passkey from "../migrations/0003_owner_passkey.sql?raw";
import details from "../migrations/0004_drink_details.sql?raw";
import eclear from "../migrations/0005_eclear_enrichment_audit.sql?raw";
import csv from "../migrations/0006_csv_target_audit_v3.sql?raw";
import {createHandler,type Env} from "../src/worker/index";
import type {ImportDb,Statement} from "../src/worker/import";
interface S extends Statement {bind(...v:unknown[]):S;run():Promise<unknown>}
interface DB extends ImportDb {prepare(s:string):S}
const origin="https://candidate.invalid",raw="d".repeat(64),key="synthetic-candidate-test-only-000000000001";
const pathMonth="/api/mvp/record-month?month=2025-01";
describe("release candidate old-schema compatibility and disabled remote gates",()=>{
 let proxy:Awaited<ReturnType<typeof getPlatformProxy<{DB:DB}>>>,db:DB;
 const handler=createHandler(async()=>null);
 beforeAll(async()=>{
  proxy=await getPlatformProxy<{DB:DB}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=proxy.env.DB;
  for(const ddl of [initial,auth,passkey,details,eclear,csv])for(const s of ddl.split("\n").filter(x=>!x.trimStart().startsWith("--")).join("\n").split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(s).run();
  await db.prepare("INSERT INTO owners VALUES('owner','2025-01-01')").run();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw))),x=>x.toString(16).padStart(2,"0")).join("");
  const now=Math.floor(Date.now()/1000);
  await db.prepare("INSERT INTO owner_sessions VALUES(?,?,?,?)").bind(hash,"owner",now+600,now).run();
  await db.prepare("INSERT INTO owner_passkey_sessions VALUES(?)").bind(hash).run();
  await db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES('old-step','owner','2025-01-02',0,'fit','old-step')").run();
  await db.prepare("INSERT INTO drink_entries(id,owner_id,observed_at,drink_kind,alcohol,cups,source_id,source_row_key) VALUES('old-drink','owner','2025-01-02T20:00:00+09:00','highball',1,3,'manual:drink','old-drink')").run();
 },100000);
 afterAll(async()=>{await proxy?.dispose();},60000);
 const request=(path:string,opts:{method?:string;intent?:string;authenticated?:boolean;flags?:Partial<Env>}={})=>{
  const method=opts.method??"GET";
  return handler.fetch(new Request(origin+path,{method,headers:{...(opts.authenticated===false?{}:{Cookie:"__Host-life_log_session="+raw}),...(method==="POST"?{Origin:origin,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json","X-Life-Log-Intent":opts.intent??""}:{})},...(method==="POST"?{body:"{}"}:{})}),{DB:db as unknown as Env["DB"],PASSWORD_ONLY_UAT:"true",ASSETS:{fetch:async()=>new Response("private")},...opts.flags});
 };
 it("existing 0001–0006 schema serves calendar and existing APIs without new tables",async()=>{
  const tables=await db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'drink_day_%' OR name LIKE 'step_image_%'").all<{name:string}>();expect(tables.results).toEqual([]);
  const res=await request(pathMonth);expect(res.status).toBe(200);expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  const month=await res.json() as {days:unknown[]};expect(month.days[1]).toMatchObject({day:"2025-01-02",steps:{value:0,source:"fit"},drinks:{state:"recorded",cups:3}});
  const history=await request("/api/mvp/drinks?from=2025-01-01&to=2025-01-02");expect(history.status).toBe(200);const h=await history.json();expect(h).toMatchObject({entries:[{cups:3,observedAt:"2025-01-02T20:00:00+09:00"}]});expect(h).not.toHaveProperty("dateOnly");
  const out=await request("/api/mvp/export?from=2025-01-01&to=2025-01-02");expect(out.status).toBe(200);expect(await out.text()).not.toContain("drink_day_");
  for(const p of ["/api/dashboard","/api/mvp/metrics","/api/mvp/lag"])expect((await request(p)).status).toBe(200);
 });
 it("remote default and forged local opt-ins cannot expose new mutations, receipts or private PWA",async()=>{
  const flags={STEP_IMAGE_LOCAL_ONLY:"true",STEP_IMAGE_REVIEW_KEY:key,DRINK_DAY_LOCAL_ONLY:"true",DRINK_DAY_REVIEW_KEY:key,PRIVATE_SHARE_LOCAL_ONLY:"true"};
  for(const f of [{},flags]){
   for(const [path,intent] of [["/api/steps-image/preview","step-image-v1"],["/api/steps-image/confirm","step-image-v1"],["/api/steps-image/receipt","step-image-v1"],["/api/drink-day/preview","drink-day-v1"],["/api/drink-day/confirm","drink-day-v1"],["/api/drink-day/receipt","drink-day-v1"],["/api/drink-day-amend/inspect","drink-day-amend-v1"],["/api/drink-day-amend/preview","drink-day-amend-v1"],["/api/drink-day-amend/confirm","drink-day-amend-v1"],["/api/drink-day-amend/receipt","drink-day-amend-v1"],["/api/private-share/session","private-share-v1"]])expect((await request(path,{method:"POST",intent,flags:f})).status).toBe(403);
   for(const p of ["/manifest.webmanifest","/share-sw.js"])expect((await request(p,{flags:f})).status).toBe(403);
   expect((await request(pathMonth,{flags:f})).status).toBe(200);
   expect((await request("/api/step-drink-audit/index?kind=step&from=2025-01-01&to=2025-01-02",{flags:f})).status).toBe(403);
  }
  expect(await db.prepare("SELECT cups FROM drink_entries WHERE id='old-drink'").first()).toEqual({cups:3});
 });
 it("anonymous calendar, receipts and private share assets remain denied",async()=>{
  expect((await request(pathMonth,{authenticated:false})).status).toBe(403);
  expect((await request("/api/drink-day/receipt",{authenticated:false,method:"POST",intent:"drink-day-v1"})).status).toBe(403);
  expect((await request("/manifest.webmanifest",{authenticated:false})).status).toBe(403);
 });
});

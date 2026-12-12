import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import auth from "../migrations/0002_owner_auth.sql?raw";
import passkey from "../migrations/0003_owner_passkey.sql?raw";
import ledger from "../migrations/0014_ai_health_commands.sql?raw";
import {COMMAND_HEADERS,type HealthDb,type HealthScope} from "../src/worker/ai-health-commands";
import {stageHealthInbox,pendingHealthInbox,confirmHealthInbox} from "../src/worker/ai-health-inbox";
import {handleHealthOwner,HEALTH_OWNER_PREFIX,type HealthOwnerConfig} from "../src/worker/ai-health-owner-route";
const now=Date.parse("2026-12-12T03:00:00.000Z"),day="2026-12-11",book="synthetic_workbook_identifier";
const origin="https://life-log-uat.example.test",scope:HealthScope={enabled:true,owner:"owner",spreadsheetId:book,pauseCutoffMs:now-86400000,requireStaged:true};
const config:HealthOwnerConfig={read:"true",write:"true",passkey:true,target:"uat",origin,workbookId:book,pauseCutoff:new Date(scope.pauseCutoffMs).toISOString()};
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const cmd=(n:number,steps=100)=>["ai-sheets-v1",id(n),new Date(now-1000).toISOString(),"create","manual_steps",null,null,JSON.stringify({local_day:day,steps}),"chatgpt_sheets"];
const matrix=(...rows:unknown[][])=>[[...COMMAND_HEADERS],...rows];
describe("health Sheets inbox and owner access boundary",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:HealthDb}>>>,db:HealthDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:HealthDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  for(const raw of [initial,auth,passkey,ledger]){
   const clean=raw.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
   for(const q of clean.split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).bind().run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES('owner','synthetic')").bind().run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{for(const t of ["sync_health_inbox","sync_health_approvals","sync_command_ledger","activity_daily"])await db.prepare("DELETE FROM "+t).bind().run()});
 const stage=(...rows:unknown[][])=>stageHealthInbox(db,scope,book,matrix(...rows),now);
 const count=async(t:string)=>(await db.prepare("SELECT COUNT(*) AS n FROM "+t).bind().first<{n:number}>())!.n;
 it("stages without mutating, blocks changed/deleted/duplicate rows, retains stable digest",async()=>{
  const a=cmd(1),b=cmd(2),c=cmd(3);
  expect(await stage(a,b,c)).toMatchObject({stagedCandidates:3});
  expect(await count("activity_daily")).toBe(0);
  const before=await pendingHealthInbox(db,scope,now);
  expect(before.pending).toHaveLength(3);expect(before.pending[0].review.ready).toBe(true);
  expect(await stage(cmd(1,200),b,b)).toMatchObject({blocked:3});
  expect((await pendingHealthInbox(db,scope,now)).pending).toEqual([]);
  expect((await confirmHealthInbox(db,scope,"",id(1),before.pending[0].digest,now)).status).toBe("conflict");
  expect(await count("activity_daily")).toBe(0);
 });
 it("rejects invalid headers, wrong workbook, stale requests and oversized batches",async()=>{
  await expect(stageHealthInbox(db,scope,"wrong",matrix(cmd(1)),now)).rejects.toThrow("COMMANDS_LAYOUT");
  await expect(stageHealthInbox(db,scope,book,[["wrong"],cmd(1)],now)).rejects.toThrow("COMMANDS_LAYOUT");
  const stale=cmd(1);stale[2]=new Date(now-86400001).toISOString();
  expect(await stage(stale)).toMatchObject({invalid:1});
  expect(await stage(...Array.from({length:12},(_,i)=>cmd(i+1)))).toMatchObject({stagedCandidates:10,deferred:2});
  expect(await count("sync_health_inbox")).toBe(10);
  expect(await count("activity_daily")).toBe(0);
 });
 it("owner route fails closed without active owner authentication",async()=>{
  await stage(cmd(1));
  const request=new Request(origin+HEALTH_OWNER_PREFIX+"inbox",{headers:{"Sec-Fetch-Site":"same-origin","X-Life-Log-Intent":"ai-health-owner-v1"}});
  expect((await handleHealthOwner(request,db,"owner",config,now)).status).toBe(403);
  expect((await handleHealthOwner(request,db,"other",config,now)).status).toBe(403);
  expect((await handleHealthOwner(request,db,"owner",{...config,read:"false"},now)).status).toBe(403);
  expect(await count("sync_command_ledger")).toBe(0);
 });
});

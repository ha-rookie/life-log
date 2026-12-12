import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import auth from "../migrations/0002_owner_auth.sql?raw";
import passkey from "../migrations/0003_owner_passkey.sql?raw";
import drinkDetails from "../migrations/0004_drink_details.sql?raw";
import ledger from "../migrations/0014_ai_health_commands.sql?raw";
import {applyHealthCommand,approveHealthCommand,decodeHealthCommand,healthCommandDigest,readHealthReceipt,COMMAND_HEADERS,type HealthDb,type HealthScope} from "../src/worker/ai-health-commands";
import {projectAiReadSnapshot,type AiReadDb} from "../src/worker/ai-read-model";
const now=Date.parse("2026-12-12T03:00:00.000Z"),sec=Math.floor(now/1000),day="2026-12-11",stamp="2026-12-11T08:30:00+09:00";
const session="a".repeat(64),book="synthetic_workbook_identifier",scope:HealthScope={enabled:true,owner:"owner",spreadsheetId:book,pauseCutoffMs:now-86400000};
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const command=(n:number,kind:"weight"|"steps",p:unknown,operation="create",target:string|null=null,expected:string|null=null):unknown[]=>["ai-sheets-v1",id(n),new Date(now-1000).toISOString(),operation,"manual_"+kind,target,expected,JSON.stringify(p),"chatgpt_sheets"];
describe("health command core: real local D1",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:HealthDb}>>>,db:HealthDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:HealthDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  for(const raw of [initial,auth,passkey,drinkDetails,ledger]){
   const clean=raw.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
   for(const q of clean.split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(q).bind().run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES('owner','synthetic'),('other','synthetic')").bind().run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{
  for(const table of ["sync_health_approvals","sync_command_ledger","owner_passkey_sessions","owner_sessions","body_measurements","activity_daily","lifestyle_days"])await db.prepare("DELETE FROM "+table).bind().run();
  await db.prepare("INSERT INTO owner_sessions(token_hash,owner_id,expires_at,created_at) VALUES(?,'owner',?,?)").bind(session,sec+3600,sec).run();
  await db.prepare("INSERT INTO owner_passkey_sessions(token_hash) VALUES(?)").bind(session).run();
 });
 const digest=async(c:unknown[])=>healthCommandDigest(decodeHealthCommand(COMMAND_HEADERS,c,now)!);
 const approve=async(c:unknown[],s=session)=>approveHealthCommand(db,scope,book,COMMAND_HEADERS,c,s,await digest(c),now);
 const apply=(c:unknown[],clock=now,connection=db)=>applyHealthCommand(connection,scope,book,COMMAND_HEADERS,c,clock);
 const n=async(t:string)=>(await db.prepare("SELECT COUNT(*) AS n FROM "+t).bind().first<{n:number}>())!.n;
 const snapshot=()=>projectAiReadSnapshot(db as unknown as AiReadDb,"owner",{from:day,to:day,generatedAtUtc:new Date(now).toISOString(),generationId:"synthetic_generation"});
 it("strict input, trusted scope, explicit passkey approval and zero steps",async()=>{
  const c=command(1,"steps",{local_day:day,steps:0});
  expect(decodeHealthCommand(COMMAND_HEADERS,command(2,"steps",{local_day:day,steps:null}),now)).toBeNull();
  expect(decodeHealthCommand(COMMAND_HEADERS,command(2,"weight",{measured_at_jst:"2026-12-11",weight_kg:70}),now)).toBeNull();
  expect(decodeHealthCommand(COMMAND_HEADERS,command(2,"steps",{local_day:"2026-12-13",steps:1}),now)).toBeNull();
  expect(decodeHealthCommand(COMMAND_HEADERS,command(2,"steps",{local_day:day,steps:1,owner:"other"}),now)).toBeNull();
  expect(decodeHealthCommand(COMMAND_HEADERS,[...c.slice(0,7),"=IMPORTDATA()",c[8]],now)).toBeNull();
  expect((await applyHealthCommand(db,{...scope,enabled:false},book,COMMAND_HEADERS,c,now)).status).toBe("rejected");
  expect((await applyHealthCommand(db,scope,"wrong",COMMAND_HEADERS,c,now)).status).toBe("rejected");
  expect(await approve(c,"b".repeat(64))).toBe(false);
  expect(await approveHealthCommand(db,scope,book,COMMAND_HEADERS,c,session,"b".repeat(64),now)).toBe(false);
  expect((await apply(c)).status).not.toBe("applied");expect(await n("activity_daily")).toBe(0);
  expect(await approve(c)).toBe(true);
  const result=await apply(c);expect(result.status).toBe("applied");
  expect(await apply(c)).toMatchObject({status:"duplicate",receipt:(result as Extract<typeof result,{status:"applied"|"duplicate"}>).receipt});
  expect((await snapshot()).rows.Read_Steps[0]).toMatchObject({steps:0,source_type:"manual",value_state:"present"});
  expect(await n("sync_command_ledger")).toBe(1);expect(await n("sync_health_approvals")).toBe(0);
  expect(await readHealthReceipt(db,session,id(1),await digest(c),now)).toMatchObject({command_id:id(1)});
  expect(await readHealthReceipt(db,"b".repeat(64),id(1),await digest(c),now)).toBeNull();
  expect((await apply(command(1,"steps",{local_day:day,steps:5}))).status).toBe("conflict");
 });
 it("weight create and exact B1 revision correction; stale command and ECLEAR cannot overwrite",async()=>{
  const c=command(1,"weight",{measured_at_jst:stamp,weight_kg:70});
  expect(await approve(c)).toBe(true);expect((await apply(c)).status).toBe("applied");
  const w=(await snapshot()).rows.Read_Weight[0];
  const fix=command(2,"weight",{measured_at_jst:stamp,weight_kg:71},"correct",w.record_key,w.revision);
  const stale=command(3,"weight",{measured_at_jst:stamp,weight_kg:72},"correct",w.record_key,w.revision);
  expect(await approve(fix)).toBe(true);expect(await approve(stale)).toBe(true);
  expect((await apply(fix)).status).toBe("applied");expect((await apply(stale)).status).toBe("conflict");
  const current=(await snapshot()).rows.Read_Weight[0];expect(current.weight_kg).toBe(71);
  const other=command(4,"weight",{measured_at_jst:stamp,weight_kg:73},"correct",current.record_key,current.revision);
  expect(await approve(other)).toBe(true);
  await db.prepare("INSERT INTO body_measurements(id,owner_id,measured_at,weight_kg,source_id,source_row_key,source_kind) VALUES('eclear-test','owner',?,69,'eclear','r','measured')").bind(stamp).run();
  expect((await apply(other)).status).not.toBe("applied");
  expect((await db.prepare("SELECT weight_kg AS kg FROM body_measurements WHERE source_id='manual:weight'").bind().first<{kg:number}>())?.kg).toBe(71);
  expect(await n("sync_command_ledger")).toBe(2);
 });
 it("step CAS, concurrent commands, Fit priority and revoked/expired approval",async()=>{
  const c=command(1,"steps",{local_day:day,steps:100});expect(await approve(c)).toBe(true);
  const results=await Promise.all([apply(c),apply(c)]);expect(results.every(r=>["applied","duplicate"].includes(r.status))).toBe(true);
  expect(await n("activity_daily")).toBe(1);
  const s=(await snapshot()).rows.Read_Steps[0];
  const a=command(2,"steps",{local_day:day,steps:200},"correct",s.record_key,s.revision),b=command(3,"steps",{local_day:day,steps:300},"correct",s.record_key,s.revision);
  expect(await approve(a)).toBe(true);expect(await approve(b)).toBe(true);
  const fixes=await Promise.all([apply(a),apply(b)]);expect(fixes.filter(r=>r.status==="applied")).toHaveLength(1);expect(await n("sync_command_ledger")).toBe(2);
  const fresh=(await snapshot()).rows.Read_Steps[0],p=command(4,"steps",{local_day:day,steps:400},"correct",fresh.record_key,fresh.revision);
  expect(await approve(p)).toBe(true);
  await db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES('fit-test','owner',?,999,'google-fit','r')").bind(day).run();
  expect((await apply(p)).status).not.toBe("applied");
  const weight=command(5,"weight",{measured_at_jst:stamp,weight_kg:70});expect(await approve(weight)).toBe(true);
  expect((await apply(weight,now+301000)).status).not.toBe("applied");
  expect(await approve(weight)).toBe(true);
  await db.prepare("DELETE FROM owner_passkey_sessions").bind().run();
  expect((await apply(weight)).status).not.toBe("applied");expect(await n("body_measurements")).toBe(0);
 });
 it("ambiguous commit recovers receipt, rollback cannot leave false success, pause cutoff rejects backlog",async()=>{
  const c=command(1,"weight",{measured_at_jst:stamp,weight_kg:70});expect(await approve(c)).toBe(true);
  const lost:HealthDb={prepare:db.prepare.bind(db),async batch(stmts){await db.batch(stmts);throw Error("lost acknowledgement")}};
  expect((await apply(c,now,lost)).status).toBe("duplicate");expect(await n("body_measurements")).toBe(1);
  const next=command(2,"weight",{measured_at_jst:stamp,weight_kg:71});expect(await approve(next)).toBe(true);
  const failed:HealthDb={prepare:db.prepare.bind(db),async batch(stmts){return db.batch([...stmts,db.prepare("INSERT INTO sync_command_ledger(owner_id,command_id,payload_digest,record_key,committed_at,accepted) VALUES('owner','bad',?,'x','x',0)").bind("a".repeat(64))])}};
  expect((await apply(next,now,failed)).status).not.toBe("applied");expect(await n("body_measurements")).toBe(1);expect(await n("sync_command_ledger")).toBe(1);
  expect((await applyHealthCommand(db,{...scope,pauseCutoffMs:now},book,COMMAND_HEADERS,next,now)).status).toBe("rejected");
 });
});

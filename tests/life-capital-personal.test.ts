import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import adoption from "../migrations/0010_life_capital_ledger.sql?raw";
import compact from "../migrations/0011_life_capital_accepted_compact.sql?raw";
import personal from "../migrations/0013_life_capital_personal_records.sql?raw";
import {handlePersonalCapital,PERSONAL_PREFIX,type PersonalDb,type PersonalConfig} from "../src/worker/life-capital-personal";
import {hoursToMinutes,normalizeCommand,type Command} from "../src/shared/life-capital-personal";
import {applyProvenance} from "../src/worker/life-capital-provenance-ledger";
import type {LedgerDb} from "../src/worker/life-capital-ledger";
import {projectMasterObservation,type MasterObservation} from "../src/shared/life-capital-source-adapters";
const origin="https://life-log-uat.example.test",now=Date.parse("2026-12-12T03:00:00Z"),day="2026-11-20";
const config:PersonalConfig={read:"true",write:"true",passkey:true,target:"uat",origin};
const id="11111111-1111-4111-8111-111111111111";
const op=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const command=(n:number,kind:Command["kind"],period:string,id:string,expectedRevision:number,value:Command["value"],expectedLabelRevision:number|null=null):Command=>({operationId:op(n),kind,period,id,expectedRevision,expectedLabelRevision,value});
const mark=(state:"present"|"absent"|"unknown")=>({state,exchange:null,memo:null});
const venue={name:"Synthetic venue",icon:"🍽️",domain:"unclassified" as const,category:"bar" as const,order:0,active:true};
describe("personal life capital",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:PersonalDb}>>>,db:PersonalDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:PersonalDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  const clean=(s:string)=>s.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
  for(const raw of [initial,adoption,compact,personal]){
   const [head,...triggers]=raw.split("-- next-statement");
   for(const q of clean(head).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).bind().run();
   for(const t of triggers)await db.prepare(clean(t).trim()).bind().run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES('owner','synthetic'),('other','synthetic')").bind().run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{for(const t of ["life_capital_personal_receipts","life_capital_personal_records","life_capital_ledger"])await db.prepare("DELETE FROM "+t).bind().run()});
 const call=(path:string,body?:unknown,c=config,owner="owner",base=origin,requestOrigin=origin,metadata="same-origin")=>handlePersonalCapital(new Request(base+PERSONAL_PREFIX+path,{method:body===undefined?"GET":"POST",headers:{"Content-Type":"application/json","Origin":requestOrigin,"Sec-Fetch-Site":metadata,"X-Life-Log-Intent":"personal-capital-v1"},...(body===undefined?{}:{body:JSON.stringify(body)})}),db,owner,c,()=>now);
 const save=(c:Command)=>call("save",c);
 const snapshot=async(d=day)=>await (await call("day?day="+d)).json();
 it("preserves stable labels, one-tap presence, explicit absence, and unknown tombstones",async()=>{
  const first=await snapshot();expect(first.labels.find((l:{id:string})=>l.id==="fishing")).toMatchObject({revision:0,value:{name:"釣り",active:true}});
  const c=command(1,"activity_day",day,"fishing",0,mark("present"),0);
  const r=await save(c);expect(r.status).toBe(200);const saved=await r.json();
  expect(await (await save(c)).json()).toEqual(saved);
  expect((await save({...c,value:mark("absent")})).status).toBe(409);
  expect((await save(command(2,"activity_day",day,"fishing",0,mark("absent"),0))).status).toBe(409);
  expect((await save(command(3,"activity_day",day,"fishing",1,mark("absent"),0))).status).toBe(200);
  expect((await save(command(4,"activity_day",day,"fishing",2,mark("unknown"),0))).status).toBe(200);
  expect((await snapshot()).records).toEqual([expect.objectContaining({id:"fishing",revision:3,value:{state:"unknown",exchange:null,memo:null,domain:null}})]);
  expect(await (await call("receipt?operationId="+op(1),undefined,{...config,write:"false"})).json()).toEqual(saved);
  expect((await call("save",command(5,"activity_day",day,"fishing",3,mark("present"),0),{...config,write:"false"})).status).toBe(403);
  const sum=await (await call("summary?month=2026-11")).json();
  expect(sum.totals).toEqual([{month:"2026-11",observed:0,present:0}]);expect(sum.counts[0]).toMatchObject({present:0,absent:0});
 });
 it("keeps daily domain at recording, master disable and multiple venue visits distinct",async()=>{
  expect((await save(command(1,"activity_day",day,"golf",0,mark("present"),0))).status).toBe(200);
  expect((await save(command(2,"activity_label","","golf",0,{name:"Synthetic golf",icon:"⛳",domain:"work",category:null,order:0,active:false}))).status).toBe(200);
  expect((await save(command(3,"activity_day",day,"golf",1,mark("present"),0))).status).toBe(409);
  expect((await save(command(4,"activity_day","2026-11-21","golf",0,mark("present"),1))).status).toBe(409);
  expect((await snapshot()).records[0].value.domain).toBe("hobby");
  expect((await save(command(5,"venue_label","",id,0,venue))).status).toBe(200);
  expect((await save(command(6,"venue_day",day,id,0,{state:"present",exchange:"friends",memo:"Synthetic private memo"},1))).status).toBe(200);
  const second="22222222-2222-4222-8222-222222222222";
  expect((await save(command(7,"venue_label","",second,0,{...venue,name:"Synthetic venue 2"}))).status).toBe(200);
  expect((await save(command(8,"venue_day",day,second,0,{state:"present",exchange:"friends",memo:null},1))).status).toBe(200);
  const r=await call("summary?month=2026-11");expect(r.status).toBe(200);const s=await r.json();
  expect(s.totals).toEqual([{month:"2026-11",observed:1,present:1}]);expect(s.domains).toEqual([{month:"2026-11",group:"hobby",days:1}]);expect(s.exchanges).toEqual([{month:"2026-11",group:"friends",days:1}]);
  expect(s.counts.filter((x:{kind:string})=>x.kind==="venue_day")).toHaveLength(2);
  expect(JSON.stringify(s)).not.toContain("Synthetic private memo");
 });
 it("keeps manual work and verified attendance separate, zero/null and closed-month boundaries",async()=>{
  expect(hoursToMinutes("7:30")).toBe(450);expect(hoursToMinutes("7.25")).toBe(435);expect(hoursToMinutes("7.333")).toBeUndefined();expect(hoursToMinutes("")).toBeNull();
  expect((await save(command(1,"work_month","2026-12","work",0,{total:60,overtime:0,status:"confirmed"}))).status).toBe(400);
  expect((await save(command(2,"work_month","2026-11","work",0,{total:60,overtime:61,status:"confirmed"}))).status).toBe(400);
  expect((await save(command(3,"work_month","2026-11","work",0,{total:0,overtime:null,status:"confirmed"}))).status).toBe(200);
  expect((await save(command(4,"work_month","2026-12","work",0,{total:null,overtime:null,status:"unknown"}))).status).toBe(200);
  const observation:MasterObservation={source:"attendance",month:"2026-11",sourceRevision:1,expectedRevision:0,sourceAsOf:"2026-12-01T00:00:00.000Z",
   metrics:[{metric:"work_minutes",coverage:"complete",definitionVersion:"v1"},{metric:"overtime_minutes",coverage:"complete",definitionVersion:"v1",regime:"ordinary"}],
   rows:[{key:"synthetic_"+"x".repeat(32)+"_work",metric:"work_minutes",status:"confirmed",value:9600},{key:"synthetic_"+"x".repeat(32)+"_overtime",metric:"overtime_minutes",status:"confirmed",value:600}]};
  const p=await projectMasterObservation(observation,"2026-12",new Date(now).toISOString());
  await applyProvenance(db as unknown as LedgerDb,"owner","2026-12",new Date(now).toISOString(),p,undefined,true);
  const w=await (await call("work?month=2026-11")).json();
  expect(w.manual.value).toEqual({total:0,overtime:null,status:"confirmed"});expect(w.attendance).toMatchObject({state:"ready",model:{slots:[{source:"attendance",month:"2026-11",state:"verified",metrics:expect.arrayContaining([expect.objectContaining({metric:"work_minutes",value:9600})])}]}});
  const y=await (await call("summary?year=2026")).json();expect(y.months).toHaveLength(12);expect(y.months.at(-1)).toEqual({month:"2026-12",eligible:12});expect(y.work).toHaveLength(2);
  expect((await call("summary?year=2027")).status).toBe(400);expect((await call("day?day=2026-02-30")).status).toBe(400);
 });
 it("protects owner, session, exact origin, same origin, and competing saves",async()=>{
  const c=command(1,"activity_day",day,"walk",0,mark("present"),0);
  for(const r of [await call("save",c,{...config,read:"false"}),await call("save",c,{...config,passkey:false}),await call("save",c,config,"other"),await call("save",c,config,"owner",origin,"https://evil.example"),await call("save",c,config,"owner",origin,origin,"cross-site"),await call("save",c,config,"owner","https://other.example",origin)])expect(r.status).toBe(403);
  expect(normalizeCommand({...c,owner:"other"})).toBeNull();
  expect((await save(command(8,"activity_day","2026-12-13","walk",0,mark("present"),0))).status).toBe(400);
  const pair=await Promise.all([save(c),save(command(2,"activity_day",day,"walk",0,mark("absent"),0))]);
  expect(pair.map(r=>r.status).sort()).toEqual([200,409]);expect((await snapshot()).records).toHaveLength(1);
  await db.prepare("INSERT INTO life_capital_personal_records(owner_id,kind,period,record_id,revision,value_json,updated_at) VALUES(?,?,?,?,?,?,?)").bind("other","activity_day",day,"darts",1,JSON.stringify({state:"present",exchange:null,memo:null,domain:"hobby"}),"synthetic").run();
  expect((await snapshot()).records.map((x:{id:string})=>x.id)).toEqual(["walk"]);
 });
});

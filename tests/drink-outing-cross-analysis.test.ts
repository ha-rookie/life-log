import {describe,it,expect,beforeAll,afterAll} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import m4 from "../migrations/0004_drink_details.sql?raw";
import m8 from "../migrations/0008_drink_day_batches.sql?raw";
import m9 from "../migrations/0009_drink_day_amendments.sql?raw";
import m12 from "../migrations/0012_drink_day_optional_details.sql?raw";
import {buildCrossAnalysis,type LifeRow,type OptionalRow} from "../src/shared/drink-outing-cross-analysis";
import type {DateBatch} from "../src/shared/drink-day-evidence";
import type {MetricDrinkRow} from "../src/shared/analysis-metrics";
import {drinkStatus} from "../src/worker/record-month";
import {handleDrinkOutingAnalysis} from "../src/worker/drink-outing-cross-analysis";
const from="2026-01-28",to="2026-02-03",now=Date.parse("2026-02-04T10:00:00+09:00");
const day=(i:number)=>new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10);
const life=(d:string,p:0|1,c:number|null):LifeRow=>({local_day:d,drinking_presence:p,drink_cups:c,source_id:"csv:lifestyle"});
const timed=(d:string,volume:number|null=250):MetricDrinkRow=>({observed_at:d+"T20:00:00+09:00",drink_kind:"highball",drink_variant:null,source_id:"manual:drink",alcohol:1,cups:2,volume_ml:volume,abv_pct:5});
const optional=(d:string,plan:unknown=null,impact:number|null=null):OptionalRow=>({local_day:d,plan_json:plan?JSON.stringify(plan):null,mood_before:null,mood_after:null,control_rating:null,hangover:null,next_day_impact:impact});
const batch=(d:string,coverage:"included"|"additional"|"unresolved",cups:number|null=1):DateBatch=>({operationId:"synthetic",day:d,revision:1,state:"drank",recordedAt:"2026-02-04T00:00:00Z",rows:[{kind:"highball",cups,volumeMl:250,abvPct:5}],projection:{active:true,revision:1,coverage,sourceChanged:false,original:{state:"drank",rows:[]},events:[]}});
const empty={bodies:[],steps:[],lifestyles:[],drinks:[],dateOnly:[],optional:[],outings:[]};
describe("cross analysis observed-only",()=>{
 it("distinguishes explicit zero, missing, unknown grams, CSV aggregate, conflicting and additional evidence",()=>{
  const r=buildCrossAnalysis({...empty,lifestyles:[life(day(0),0,0),life(day(1),1,3),life(day(2),1,2),life(day(3),0,0)],drinks:[timed(day(3)),timed(day(4),null)],dateOnly:[batch(day(1),"included"),batch(day(2),"additional"),batch(day(5),"additional",null)]},from,to,drinkStatus);
  expect(r.drinking).toMatchObject({yes:4,no:1,unknown:1,conflict:1,cups:{observed:4,partial:1,missing:1,conflict:1},enteredGrams:{observed:1,partial:4,missing:1,conflict:1}});
 });
 it("keeps timing/unit separate and never weights a day by event count",()=>{
  const r=buildCrossAnalysis({...empty,drinks:[timed(day(0)),timed(day(1))],optional:[optional(day(0),{unit:"cups",quantity:1,timing:"retrospective"}),optional(day(1),{unit:"g",quantity:5,timing:"unknown"})],outings:[{local_day:day(0),enjoyment:5},{local_day:day(0),enjoyment:3},{local_day:day(1),enjoyment:5},{local_day:day(1),enjoyment:null}]},from,to,drinkStatus);
  expect(r.plan.groups).toMatchObject([{unit:"cups",timing:"unknown",observed:0},{unit:"cups",timing:"retrospective",observed:1,median:null},{unit:"g",timing:"unknown",observed:1,median:null},{unit:"g",timing:"retrospective",observed:0}]);
  expect(r.outings).toMatchObject({recordedEvents:4,ratedEvents:3,missingRatings:1,allRatedDays:1,partialRatingDays:1,ratingVolume:{lowerThan4VsAtLeast4:{cups:{qualified:false,right:{observed:1,median:null}}}}});
 });
 it("classifies prospective declarations against known timed evidence, not actual drinking start",()=>{
  const plan=(d:string,unit="cups")=>({unit,quantity:1,timing:"prospective",recordedAt:d+"T10:00:00.000Z"});
  const opts=Array.from({length:7},(_,i)=>optional(day(i),plan(day(i),i===6?"g":"cups")));
  const early={...timed(day(1)),observed_at:day(1)+"T18:00:00+09:00"},equal={...timed(day(2)),observed_at:day(2)+"T19:00:00+09:00"};
  const drinks=[timed(day(0)),early,equal,timed(day(3)),timed(day(4)),timed(day(6))];
  const dateOnly=[batch(day(3),"additional"),{...batch(day(6),"unresolved"),projection:{...batch(day(6),"unresolved").projection!,active:false}}];
  const r=buildCrossAnalysis({...empty,drinks,optional:opts,dateOnly,lifestyles:[life(day(4),1,2)]},from,to,drinkStatus);
  expect(r.version).toBe(2);
  expect(r.plan.groups.every(g=>g.eligible===0)).toBe(true);
  expect(r.plan.prospectiveGroups).toMatchObject([{unit:"cups",precedence:"before_known_timed",eligible:1,observed:1,median:null},{unit:"cups",precedence:"not_before_known_timed",eligible:2,observed:2},{unit:"cups",precedence:"unknown",eligible:3},{unit:"g",precedence:"before_known_timed",eligible:1},{unit:"g",precedence:"not_before_known_timed",eligible:0},{unit:"g",precedence:"unknown",eligible:0}]);
  expect(r.plan.prospectiveGroups.reduce((n,g)=>n+g.eligible,0)+r.plan.unrecordedDays).toBe(7);
  const late=buildCrossAnalysis({...empty,drinks:[...drinks,{...timed(day(0)),observed_at:day(0)+"T17:00:00+09:00"}],optional:opts,dateOnly,lifestyles:[life(day(4),1,2)]},from,to,drinkStatus);
  expect(late.plan.prospectiveGroups[0].eligible).toBe(0);expect(late.plan.prospectiveGroups[1].eligible).toBe(3);
  const uncertain=buildCrossAnalysis({...empty,drinks:[timed(day(0)),timed(day(1)),{...timed(day(2)),observed_at:day(2)+"T20:00:00"}],optional:[optional(day(0),{...plan(day(0)),recordedAt:"invalid"}),optional(day(1),plan(day(1))),optional(day(2),plan(day(2)))],lifestyles:[life(day(1),0,0)]},from,to,drinkStatus);
  expect(uncertain.plan.prospectiveGroups[2]).toMatchObject({eligible:3,conflict:1});
 });
 it("suppresses prospective medians below five observed pairs",()=>{
  const input={...empty,drinks:Array.from({length:5},(_,i)=>timed(day(i))),optional:Array.from({length:5},(_,i)=>optional(day(i),{unit:"cups",quantity:1,timing:"prospective",recordedAt:day(i)+"T10:00:00.000Z"}))};
  expect(buildCrossAnalysis(input,from,to,drinkStatus).plan.prospectiveGroups[0]).toMatchObject({observed:5,median:1});
  expect(buildCrossAnalysis({...input,drinks:input.drinks.slice(0,4)},from,to,drinkStatus).plan.prospectiveGroups[0]).toMatchObject({observed:4,median:null});
 });
 it("uses strict next completed JST day across month and excludes today",()=>{
  const r=buildCrossAnalysis({...empty,lifestyles:[life(day(3),0,0),life(day(5),0,0),life(day(6),0,0)],steps:[{local_day:day(4),steps:0,source_id:"fit"},{local_day:day(4),steps:999,source_id:"manual:steps"},{local_day:day(7),steps:100,source_id:"fit"}],optional:[optional(day(3),null,0)]},from,to,drinkStatus);
  expect(r.outcomes.find(x=>x.metric==="nextSteps")).toMatchObject({outside:1,right:{eligible:2,observed:1,missing:1,median:null}});
  expect(r.outcomes.find(x=>x.metric==="impact")).toMatchObject({right:{eligible:3,observed:1,missing:2}});
 });
 it("requires five pairs per group, supports 90 days and preserves source priority",()=>{
  const start="2025-11-06",end="2026-02-03";
  const dates=Array.from({length:90},(_,i)=>new Date(Date.parse(start)+i*86400000).toISOString().slice(0,10));
  const r=buildCrossAnalysis({...empty,drinks:dates.slice(0,10).map(d=>timed(d)),lifestyles:dates.slice(10,20).map(d=>life(d,0,0)),outings:dates.slice(0,10).map((d,i)=>({local_day:d,enjoyment:i<5?3:5})),steps:dates.flatMap(d=>[{local_day:d,steps:0,source_id:"fit"},{local_day:d,steps:9000,source_id:"manual:steps"}])},start,end,drinkStatus);
  expect(r.days).toBe(90);expect(r.outings.ratingVolume.lowerThan4VsAtLeast4.cups).toMatchObject({qualified:true,left:{observed:5,median:2},right:{observed:5,median:2}});
  expect(r.outcomes.find(x=>x.metric==="nextSteps")).toMatchObject({qualified:true,left:{median:0},right:{median:0}});
 });
});
type Db=Parameters<typeof handleDrinkOutingAnalysis>[1];
type RunDb={prepare(sql:string):{bind(...args:unknown[]):{all<T>():Promise<{results:T[]}>};run():Promise<unknown>};batch(stmts:unknown[]):Promise<unknown[]>};
describe("cross analysis local snapshot",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:RunDb}>>>,db:RunDb;
 beforeAll(async()=>{platform=await getPlatformProxy<{DB:RunDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  for(const raw of [initial,m4,m8,m9,m12])for(const q of raw.split("\n").filter(x=>!x.trimStart().startsWith("--")).join("\n").split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(q).run();
  await db.prepare("INSERT INTO owners VALUES('owner','synthetic'),('other','synthetic')").run();
  await db.prepare("INSERT INTO drink_day_optional_details(owner_id,local_day,revision,hangover,memo) VALUES('owner','2026-01-28',1,0,'SYNTHETIC PRIVATE MEMO'),('other','2026-01-28',1,3,'OTHER PRIVATE')").run();
  await db.prepare("INSERT INTO outings(id,owner_id,local_day,category,enjoyment,source_id,source_row_key) VALUES('SECRET-ID','owner','2026-01-28','bar',4,'manual:outing','private-key'),('other-id','other','2026-01-28','bar',1,'manual:outing','other-key'),('import-id','owner','2026-01-28','bar',1,'csv:outing','import-key')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 const call=(base="http://127.0.0.1:8787",owner="owner",local="true",c2=true,passkey=true,days="7",target:Db=db)=>handleDrinkOutingAnalysis(new Request(base+"/api/drink-outing-analysis?days="+days,{headers:{"Sec-Fetch-Site":"same-origin","X-Life-Log-Intent":"drink-outing-analysis-v1"}}),target,owner,local,c2,passkey,now);
 it("reads only owner manual events and aggregate data, no memo/id; rejects disabled or remote",async()=>{
  const response=await call();expect(response.status).toBe(200);const r=await response.json();expect(r).toMatchObject({days:7,from,to,outings:{recordedEvents:1,ratedEvents:1}});expect(JSON.stringify(r)).not.toMatch(/SYNTHETIC PRIVATE|OTHER PRIVATE|SECRET-ID|private-key|memo/);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect((await call("https://example.invalid")).status).toBe(403);expect((await call(undefined,"other")).status).toBe(403);expect((await call(undefined,undefined,"false")).status).toBe(403);expect((await call(undefined,undefined,undefined,true,false)).status).toBe(403);expect((await call(undefined,undefined,undefined,false)).status).toBe(503);expect((await call(undefined,undefined,undefined,true,true,"8")).status).toBe(400);
  expect((await call(undefined,undefined,undefined,true,true,"7",{prepare:db.prepare.bind(db)})).status).toBe(503);
 });

 it("reads aggregate analysis on the exact protected UAT only with optional read and C2 analytics",async()=>{
  const origin="https://life-log-uat.example.test",remote={target:"uat",origin,read:"true",write:"false",passkey:true};
  const request=(config=remote,base=origin,c2=true,passkey=true)=>handleDrinkOutingAnalysis(new Request(base+"/api/drink-outing-analysis?days=7",{headers:{"Sec-Fetch-Site":"same-origin","X-Life-Log-Intent":"drink-outing-analysis-v1"}}),db,"owner",undefined,c2,passkey,now,config);
  const r=await request();expect(r.status).toBe(200);expect(await r.json()).toMatchObject({days:7,outings:{recordedEvents:1,ratedEvents:1}});
  expect((await request({...remote,read:"false"})).status).toBe(403);
  expect((await request({...remote,passkey:false})).status).toBe(403);
  expect((await request(remote,"https://other.example.test")).status).toBe(403);
  expect((await request(remote,origin,false)).status).toBe(503);
  expect((await request(remote,origin,true,false)).status).toBe(403);
 });
});

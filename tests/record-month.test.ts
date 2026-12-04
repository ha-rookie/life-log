import {beforeAll,afterAll,describe,it,expect,vi} from "vitest";
import {getPlatformProxy} from "wrangler";
import schema from "../migrations/0001_initial.sql?raw";
import {handleRecordMonth,type MonthDb} from "../src/worker/record-month";
import {createHandler,type Env} from "../src/worker/index";
type Statement={bind(...v:unknown[]):Statement;run():Promise<unknown>;all<T>():Promise<{results:T[]}>};type DB={prepare(s:string):Statement;batch(s:Statement[]):Promise<unknown[]>};
const url="http://127.0.0.1:8787/api/mvp/record-month",now=Date.parse("2026-03-01T03:00:00Z");
describe("owner monthly read status on synthetic D1",()=>{
 let proxy:Awaited<ReturnType<typeof getPlatformProxy<{DB:DB}>>>,db:DB;
 beforeAll(async()=>{proxy=await getPlatformProxy<{DB:DB}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=proxy.env.DB;for(const s of schema.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n").split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(s).run();await db.prepare("INSERT INTO owners VALUES('owner','2026-01-01'),('other','2026-01-01')").run();},100000);
 afterAll(async()=>{await proxy?.dispose();},60000);
 it("validates exact month, future coverage and auth before data reads",async()=>{const fake={prepare:vi.fn(),batch:vi.fn()} as unknown as MonthDb;for(const suffix of ["","?month=2026-13","?month=2026-02&month=2026-03","?month=2026-02&other=x"])expect((await handleRecordMonth(new Request(url+suffix),fake,"owner",now)).status).toBe(400);expect((await handleRecordMonth(new Request(url+"?month=2026-02",{method:"POST"}),fake,"owner",now)).status).toBe(405);expect((await handleRecordMonth(new Request(url+"?month=2026-02"),fake,"other",now)).status).toBe(403);expect(await (await handleRecordMonth(new Request(url+"?month=2026-04"),fake,"owner",now)).json()).toEqual({version:1,month:"2026-04",through:null,days:[]});expect(fake.prepare).not.toHaveBeenCalled();
 const unauthorized=createHandler(async()=>null);expect((await unauthorized.fetch(new Request(url+"?month=2026-02"),{DB:fake as unknown as Env["DB"]} as Env)).status).toBe(403);});
 it("preserves source priority, explicit zero, missing and nonadditive drinking evidence",async()=>{
 const add=(id:string,day:string,n:number,source:string,owner="owner")=>db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES(?,?,?,?,?,?)").bind(id,owner,day,n,source,id).run();
 await add("s","2026-02-01",0,"screenshot:steps");await add("m","2026-02-02",200,"manual:steps");await add("f","2026-02-02",500,"fit");await add("s2","2026-02-02",1000,"screenshot:steps");await add("other","2026-02-03",999,"fit","other");
 const lifestyle="INSERT INTO lifestyle_days(owner_id,local_day,drinking_presence,drink_cups,lunch_kind,source_id,source_row_key) VALUES('owner',?,?,?,?,?,?)";
 await db.prepare(lifestyle).bind("2026-02-01",0,0,"home","csv:lifestyle","l1").run();await db.prepare(lifestyle).bind("2026-02-02",1,null,null,"csv:lifestyle","l2").run();await db.prepare(lifestyle).bind("2026-02-04",1,3,null,"csv:lifestyle","l4").run();await db.prepare(lifestyle).bind("2026-02-05",0,0,null,"csv:lifestyle","l5").run();
 const drink="INSERT INTO drink_entries(id,owner_id,observed_at,drink_kind,alcohol,cups,source_id,source_row_key) VALUES(?,'owner',?,'highball',1,2,'manual:drink',?)";
 await db.prepare(drink).bind("d4","2026-02-04T23:00:00+09:00","d4").run();await db.prepare(drink).bind("d5","2026-02-05T00:00:00+09:00","d5").run();
 const res=await handleRecordMonth(new Request(url+"?month=2026-02"),db,"owner",now);expect(res.status).toBe(200);const data=await res.json() as any;expect(data.days).toHaveLength(28);expect(data.days[0]).toMatchObject({steps:{value:0,source:"screenshot:steps"},drinks:{state:"none",cups:0},meals:{lunch:"home",dinner:null}});expect(data.days[1]).toMatchObject({steps:{value:500,source:"fit"},drinks:{state:"unknown-cups",cups:null}});expect(data.days[2]).toMatchObject({steps:null,weight:null,drinks:{state:"unobserved",cups:null}});expect(data.days[3].drinks).toMatchObject({state:"recorded",cups:3,timedCups:2,dailyCups:3});expect(data.days[4].drinks).toMatchObject({state:"conflict",cups:null});
 const current=await handleRecordMonth(new Request(url+"?month=2026-03"),db,"owner",now);expect(await current.json()).toMatchObject({through:"2026-03-01",days:[{day:"2026-03-01"}]});
 });
});
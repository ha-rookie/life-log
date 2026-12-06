import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import adoption from "../migrations/0010_life_capital_ledger.sql?raw";
import {COUNT_HEADERS,extractCountMaster,type CountSource} from "../src/shared/life-capital-count-extractor";
import {LC_REGISTRY,type Source} from "../src/shared/life-capital-projection";
import {projectMasterObservation,type MasterObservation} from "../src/shared/life-capital-source-adapters";
import {verifiedSeries,verifiedDefinition,verifiedAllocation} from "../src/shared/life-capital-verified-model";
import {applyLifeCapital,type LedgerDb} from "../src/worker/life-capital-ledger";
import {applyProvenance} from "../src/worker/life-capital-provenance-ledger";
import {readVerifiedLifeCapitalPeriod,VERIFIED_PROVENANCE_BUDGET} from "../src/worker/life-capital-verified-read";
const owner="owner",other="other",asOf="2026-12",now="2026-12-02T00:00:00.000Z",month="2026-11",date="2026-11-05";
const ctx={month,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete" as const,definitionVersion:"v1",expectedCount:1};
type CellMap=Record<number,unknown>;
function table(header:readonly string[],data:CellMap[]){
 return {header,rows:data.map(v=>Array.from({length:header.length},(_,i)=>v[i]??null))};
}
const decision=(table:string,row:number,key:string,kind:string)=>({table,row,key,kind});
describe("LC4 seven count master extractors",()=>{
 it("Amazon official precedence, line grouping, mail supplement and return reference",async()=>{
  const h=COUNT_HEADERS.amazon;
  const tables={official:table(h.official,[{0:date,1:"order-a",2:"asin-a",4:2},{0:date,1:"order-a",2:"asin-b",4:1}]),mail:table(h.mail,[{0:date,2:"order-a"},{0:date,2:"order-b"}]),returns:table(h.returns,[{1:"2026-12-01",2:"order-a"}])};
  const d=[decision("official",0,"opaque_aa","confirmed_order"),decision("official",1,"opaque_aa","confirmed_order"),decision("mail",0,"opaque_aa","confirmed_order"),decision("mail",1,"opaque_bb","confirmed_order"),decision("returns",0,"opaque_aa","return_reference")];
  const r=await extractCountMaster("amazon",tables,d,{...ctx,expectedCount:2},asOf,now);
  expect(r.projection.batch.metrics[0].value).toBe(2);expect(JSON.stringify(r.projection)).not.toContain("order-a");
  await expect(extractCountMaster("amazon",tables,d,ctx,asOf,now)).rejects.toThrow("COUNT_NOT_RECONCILED");
  await expect(extractCountMaster("amazon",tables,d.map((v,i)=>i===2?{...v,kind:"canceled"}:v),{...ctx,expectedCount:2},asOf,now)).rejects.toThrow("ORDER_STATUS_CONFLICT");
 });
 it("Rakuten group orders and reject identity/coverage/header mismatch",async()=>{
  const h=COUNT_HEADERS.rakuten.mail,tables={mail:table(h,[{0:date,1:"raw-order"},{0:date,1:"raw-order"}])};
  const d=[decision("mail",0,"opaque_aa","confirmed_order"),decision("mail",1,"opaque_aa","confirmed_order")];
  expect((await extractCountMaster("rakuten",tables,d,ctx,asOf,now)).projection.batch.metrics[0].value).toBe(1);
  await expect(extractCountMaster("rakuten",tables,[d[0],{...d[1],key:"opaque_bb"}],ctx,asOf,now)).rejects.toThrow("ORDER_IDENTITY_CONFLICT");
  await expect(extractCountMaster("rakuten",{mail:{...tables.mail,header:h.slice(1)}},d,ctx,asOf,now)).rejects.toThrow("INVALID_MASTER_HEADER_OR_SHAPE");
  const pending=d.map(x=>({...x,kind:"unreconciled"}));
  await expect(extractCountMaster("rakuten",tables,pending,ctx,asOf,now)).rejects.toThrow("COUNT_NOT_RECONCILED");
  expect((await extractCountMaster("rakuten",tables,pending,{...ctx,coverage:"partial",expectedCount:null},asOf,now)).projection.batch.metrics[0]).toMatchObject({coverage:"unknown",value:null});
 });
 it("travel counts distinct utilized segments not a booking or a plan",async()=>{
  const tables={segments:table(COUNT_HEADERS.travel.segments,[{0:date,2:"rail",3:"a",6:"b",19:"booking"},{0:date,2:"rail",3:"b",6:"c",19:"booking"},{0:date,2:"rail",3:"c",6:"d"}])};
  const d=[decision("segments",0,"opaque_aa","utilized"),decision("segments",1,"opaque_bb","utilized"),decision("segments",2,"opaque_cc","planned")];
  expect((await extractCountMaster("travel",tables,d,{...ctx,expectedCount:2},asOf,now)).projection.batch.metrics[0].value).toBe(2);
  await expect(extractCountMaster("travel",tables,[d[0],{...d[1],key:d[0].key},d[2]],ctx,asOf,now)).rejects.toThrow("SEGMENT_IDENTITY_CONFLICT");
 });
 it("food filtered view deduplicates actual visit, excludes reservation",async()=>{
  const h=COUNT_HEADERS.dining,v={0:date,1:2026,2:11,3:"synthetic-store"};
  const tables={food:table(h.food,[v]),all:table(h.all,[v,{...v,3:"reserved"}])};
  const d=[decision("food",0,"opaque_aa","confirmed_food_visit"),decision("all",0,"opaque_aa","confirmed_food_visit"),decision("all",1,"opaque_bb","reservation")];
  const p=await extractCountMaster("dining",tables,d,ctx,asOf,now);
  expect(p.projection.batch.metrics[0].value).toBe(1);expect(JSON.stringify(p.projection)).not.toContain("synthetic-store");
 });
 it("Uber refund links to fulfilled order, not another order",async()=>{
  const h=COUNT_HEADERS.uber.orders,tables={orders:table(h,[{0:date,1:2026,2:11,3:"synthetic-shop",9:"mail-1"},{0:date,1:2026,2:11,3:"synthetic-shop",9:"mail-2"}])};
  const d=[decision("orders",0,"opaque_aa","fulfilled"),decision("orders",1,"opaque_aa","refund_record")];
  expect((await extractCountMaster("uber",tables,d,ctx,asOf,now)).projection.batch.metrics[0].value).toBe(1);
  await expect(extractCountMaster("uber",tables,[d[0],{...d[1],key:"opaque_bb"}],ctx,asOf,now)).rejects.toThrow("UNLINKED_REFUND");
 });
 it("Kobo item multiplicity reconciles to groups, not a double sum",async()=>{
  const h=COUNT_HEADERS.kobo,book={0:date,1:2026,4:"synthetic-book",8:"raw-order"};
  const tables={items:table(h.items,[book,book]),groups:table(h.groups,[{0:date,1:"raw-order",2:2,3:1,4:1}])};
  const d=[decision("items",0,"opaque_aa","purchased_item"),decision("items",1,"opaque_bb","purchased_item"),decision("groups",0,"group_001","group_summary")];
  expect((await extractCountMaster("kobo",tables,d,{...ctx,expectedCount:2},asOf,now)).projection.batch.metrics[0].value).toBe(2);
  await expect(extractCountMaster("kobo",tables,[d[0],{...d[1],key:d[0].key},d[2]],ctx,asOf,now)).rejects.toThrow("KOBO_COUNT_MISMATCH");
 });
 it("golf same-day distinct rounds, explicit zero and missing evidence",async()=>{
  const h=COUNT_HEADERS.golf.rounds,tables={rounds:table(h,[{0:date,1:"synthetic-course",2:90},{0:date,1:"synthetic-course",2:91}])};
  const d=[decision("rounds",0,"opaque_aa","played"),decision("rounds",1,"opaque_bb","played")];
  expect((await extractCountMaster("golf",tables,d,{...ctx,expectedCount:2},asOf,now)).projection.batch.metrics[0].value).toBe(2);
  await expect(extractCountMaster("golf",tables,d.slice(0,1),ctx,asOf,now)).rejects.toThrow("UNMAPPED_MASTER_ROW");
  const empty={rounds:table(h,[])};
  expect((await extractCountMaster("golf",empty,[],{...ctx,expectedCount:0},asOf,now)).projection.batch.metrics[0].value).toBe(0);
  expect((await extractCountMaster("golf",empty,[],{...ctx,coverage:"unknown",expectedCount:null},asOf,now)).projection.batch.metrics[0].value).toBeNull();
 });
});
const sources=Object.keys(LC_REGISTRY) as Source[];
function observation(source:Source,m:string,revision=1):MasterObservation{
 const metrics=Object.keys(LC_REGISTRY[source]).map(metric=>({metric,coverage:"complete" as const,definitionVersion:"v1",...(metric==="overtime_minutes"?{regime:"ordinary"}:{})}));
 return {source,month:m,sourceRevision:revision,expectedRevision:revision-1,sourceAsOf:now,metrics,rows:metrics.map(({metric})=>({key:"synthetic_"+metric,metric,status:"confirmed" as const,value:metric==="outflow_yen"?1200:metric==="work_minutes"?9600:metric==="overtime_minutes"?600:1,...(metric==="outflow_yen"||metric==="work_minutes"?{classification:{revision:1,primary:"work" as const,tags:[],ruleVersion:"v1",evidence:"source_rule" as const,reasonCode:"synthetic"}}:{})}))};
}
describe("LC4 actual local D1 bounded verified read",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:LedgerDb}>>>|undefined,db:LedgerDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:LedgerDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  const clean=(s:string)=>s.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
  for(const q of clean(initial).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  const [head,trigger]=adoption.split("-- next-statement");
  for(const q of clean(head).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  await db.prepare(clean(trigger).trim()).run();
  await db.prepare("INSERT INTO owners(id,created_at) VALUES ('owner','2026-01-01'),('other','2026-01-01')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{await db.prepare("DELETE FROM life_capital_ledger").run()});
 const seed=async(source:Source,m:string,revision=1,who=owner)=>applyProvenance(db,who,asOf,now,await projectMasterObservation(observation(source,m,revision),asOf,now));
 it("latest verified exact receipt, legacy separate, owner isolated, definitions and allocation",async()=>{
  await seed("household",month);await seed("household",month,2);await seed("golf",month,1,other);
  const p=await projectMasterObservation(observation("amazon",month),asOf,now);
  await applyLifeCapital(db,owner,asOf,{...p.batch,batchId:"legacy001"});
  const model=await readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month});
  expect(model.slots).toHaveLength(2);
  expect(model.slots.find(s=>s.source==="amazon")).toMatchObject({state:"legacy_numeric_only"});
  expect(model.slots.find(s=>s.source==="household")).toMatchObject({state:"verified",revision:2});
  expect(verifiedSeries(model).find(s=>s.source==="amazon")?.value).toBeNull();
  expect(verifiedDefinition(model,"household","outflow_yen",month)).toEqual({id:"v1"});
  expect(verifiedAllocation(model,"household",month)?.total).toBe(1200);
  expect(JSON.stringify(model)).not.toContain("synthetic_outflow_yen");
  expect((await readVerifiedLifeCapitalPeriod(db,other,asOf,now,{year:2026,month})).slots.map(s=>s.source)).toEqual(["golf"]);
  expect((await readVerifiedLifeCapitalPeriod(db,owner,"2026-01","2026-01-02T00:00:00.000Z",{year:2026})).evidence.queryCount).toBe(0);
  await db.prepare("UPDATE life_capital_ledger SET metrics_json='[]' WHERE owner_id=? AND source='household' AND revision=2").bind(owner).run();
  await expect(readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month})).rejects.toThrow("NUMERIC_PROVENANCE_MISMATCH");
 });
 it("rejects oversized annual envelope before decoding, narrower valid read succeeds",async()=>{
  await seed("golf",month);
  const huge=JSON.stringify({synthetic:"a".repeat(125000)});
  for(let i=1;i<=9;i++)await db.prepare("INSERT INTO life_capital_ledger(owner_id,batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json) VALUES (?,?,?,?,?,?,?,?,?)").bind(owner,"oversize"+i,"amazon","2026-"+String(i).padStart(2,"0"),1,1,"a".repeat(64),"[]",huge).run();
  expect(huge.length*9).toBeGreaterThan(VERIFIED_PROVENANCE_BUDGET);
  await expect(readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026})).rejects.toThrow("PROVENANCE_BUDGET_EXCEEDED");
  expect((await readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,source:"golf"})).slots).toHaveLength(1);
 });
 it("measures actual isolated D1 wall/rows/query/bytes on four selected shapes, not Worker CPU",async()=>{
  for(let i=1;i<=12;i++)for(const source of sources)await seed(source,"2025-"+String(i).padStart(2,"0"));
  await seed("golf","2025-12",2);
  const selections=[{year:2025,month:"2025-12",source:"golf" as const},{year:2025,month:"2025-12"},{year:2025,source:"golf" as const},{year:2025}];
  const result=[];
  for(const [i,selection] of selections.entries()){
   let queries=0;const measured:LedgerDb={prepare(sql){queries++;return db.prepare(sql)}};
   const wall:number[]=[];let payloadBytes=0,provenanceBytes=0,selectedRows=0;
   for(let run=0;run<20;run++){
    const start=performance.now();const model=await readVerifiedLifeCapitalPeriod(measured,owner,asOf,now,selection);wall.push(performance.now()-start);
    selectedRows=model.evidence.selectedRows;provenanceBytes=model.evidence.provenanceBytes;payloadBytes=new TextEncoder().encode(JSON.stringify(model)).byteLength;
    expect(selectedRows).toBe([1,9,12,108][i]);expect(provenanceBytes).toBeLessThanOrEqual(VERIFIED_PROVENANCE_BUDGET);
   }
   expect(queries).toBe(20);wall.sort((a,b)=>a-b);
   result.push({selection,samples:20,queriesPerRead:1,selectedRows,provenanceBytes,payloadBytes,wallMs:{p50:wall[9],p95:wall[18],max:wall[19]}});
  }
  console.log("LC4_LOCAL_D1_WALL_PROFILE "+JSON.stringify({measure:"Node-to-isolated-Workerd-D1 wall; not Worker CPU",result}));
 },120000);
});

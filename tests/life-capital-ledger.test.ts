import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import schema from "./fixtures/life-capital-ledger.sql?raw";
import {applyLifeCapital,readLifeCapitalMonth,readLifeCapitalReceipt,type LedgerDb} from "../src/worker/life-capital-ledger";
const asOf="2026-06",month="2026-05",owner="owner",other="other";
const base={version:1,source:"amazon",month,sourceRevision:1,batchId:"synthetic01",expectedRevision:0,metrics:[{metric:"orders",unit:"count",coverage:"partial",value:3}]};
const next={...base,batchId:"synthetic02",sourceRevision:2,expectedRevision:1,metrics:[{...base.metrics[0],value:4}]};
describe("LC-D2 actual ephemeral D1",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:LedgerDb}>>>|undefined;
 let db:LedgerDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:LedgerDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});
  db=platform.env.DB;
  for(const raw of [initial,schema]){
   const sql=raw.split("\n").filter(s=>!s.trimStart().startsWith("--")).join("\n");
   for(const q of sql.split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES ('owner','2026-01-01'),('other','2026-01-01')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{await db.prepare("DELETE FROM life_capital_ledger").run()});
 const apply=(b:unknown=base,who=owner)=>applyLifeCapital(db,who,asOf,b);
 const view=(who=owner)=>readLifeCapitalMonth(db,who,asOf,month);
 const count=async()=> (await db.prepare("SELECT COUNT(*) AS n FROM life_capital_ledger").first<{n:number}>())!.n;
 it("persists original receipts, historical replay and current revision",async()=>{
  const a=await apply();expect(a.status).toBe("applied");
  expect(await readLifeCapitalReceipt(db,owner,asOf,base.batchId)).toEqual(a.receipt);
  expect((await apply(next)).status).toBe("applied");
  expect(await apply()).toEqual({status:"replay",receipt:a.receipt});
  expect(await count()).toBe(2);
  expect((await view()).find(x=>x.source==="amazon")).toMatchObject({revision:2,metrics:next.metrics});
  await expect(apply({...base,metrics:[{...base.metrics[0],value:99}]})).rejects.toThrow("BATCH_CONFLICT");
  await expect(apply({...base,source:"rakuten"})).rejects.toThrow("BATCH_CONFLICT");
  expect(await count()).toBe(2);
 });
 it("concurrent CAS: one wins, stale write cannot change aggregate",async()=>{
  await apply();
  const competitor={...next,batchId:"synthetic03",metrics:[{...next.metrics[0],value:8}]};
  const results=await Promise.allSettled([apply(next),apply(competitor)]);
  expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
  expect(results.filter(x=>x.status==="rejected")).toHaveLength(1);
  expect(await count()).toBe(2);
  const current=(await view()).find(x=>x.source==="amazon")!;
  expect(current.revision).toBe(2);
  expect([4,8]).toContain(current.metrics[0].value);
  await expect(apply({...next,batchId:"synthetic04",expectedRevision:2})).rejects.toThrow("STALE_SOURCE");
  expect(await count()).toBe(2);
 });
 it("concurrent identical batch yields one applied and one replay",async()=>{
  const results=await Promise.all([apply(),apply()]);
  expect(results.map(r=>r.status).sort()).toEqual(["applied","replay"]);
  expect(results[0].receipt).toEqual(results[1].receipt);
  expect(await count()).toBe(1);
 });
 it("keeps owner, absent/unknown/zero and separate source units",async()=>{
  await apply();
  expect(await readLifeCapitalReceipt(db,other,asOf,base.batchId)).toBeNull();
  expect((await view(other)).every(s=>s.revision===null&&s.metrics.every(m=>m.value===null))).toBe(true);
  await apply({...base,metrics:[{...base.metrics[0],coverage:"complete",value:0}]},other);
  await apply({...base,batchId:"synthetic05",source:"household",metrics:[{metric:"outflow_yen",unit:"yen",coverage:"complete",value:1000}]});
  await apply({...base,batchId:"synthetic06",source:"kobo",metrics:[{metric:"books",unit:"count",coverage:"unknown",value:null}]});
  const v=await view();expect(v).toHaveLength(9);
  expect(v.find(s=>s.source==="household")?.metrics[0].value).toBe(1000);
  expect(v.find(s=>s.source==="kobo")).toMatchObject({revision:1,metrics:[{coverage:"unknown",value:null}]});
  expect(v.find(s=>s.source==="golf")).toMatchObject({revision:null,metrics:[{coverage:"unknown",value:null}]});
  expect((await view(other)).find(s=>s.source==="amazon")?.metrics[0].value).toBe(0);
 });
 it("failed storage leaves no receipt or projection; retry succeeds",async()=>{
  await expect(apply(base,"missing-owner")).rejects.toThrow();
  expect(await count()).toBe(0);
  expect((await view()).every(s=>s.revision===null)).toBe(true);
  expect((await apply()).status).toBe("applied");
 });
 it("rejects impossible overtime and fails closed on corrupted receipt",async()=>{
  await expect(apply({...base,source:"attendance",metrics:[{metric:"work_minutes",unit:"minutes",coverage:"complete",value:60},{metric:"overtime_minutes",unit:"minutes",coverage:"complete",value:90}]})).rejects.toThrow("INVALID_OVERTIME");
  expect(await count()).toBe(0);
  await apply();
  await db.prepare("UPDATE life_capital_ledger SET digest=? WHERE owner_id=? AND batch_id=?").bind("a".repeat(64),owner,base.batchId).run();
  await expect(readLifeCapitalReceipt(db,owner,asOf,base.batchId)).rejects.toThrow();
  await expect(view()).rejects.toThrow();
 });
});

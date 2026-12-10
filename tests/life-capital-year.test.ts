import {beforeAll,afterAll,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import schema from "./fixtures/life-capital-ledger.sql?raw";
import {applyLifeCapital,type LedgerDb} from "../src/worker/life-capital-ledger";
import {readLifeCapitalYear} from "../src/worker/life-capital-year";
import {aggregateLifeCapital} from "../src/shared/life-capital-analysis";
describe("LC4 bounded local D1 year read",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:LedgerDb}>>>|undefined,db:LedgerDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:LedgerDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  for(const raw of [initial,schema])for(const q of raw.split("\n").filter(s=>!s.trimStart().startsWith("--")).join("\n").split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  await db.prepare("INSERT INTO owners(id,created_at) VALUES ('owner','2026-01-01'),('other','2026-01-01')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 it("reads latest revision, one query, owner isolation, no current month and fails closed on corruption",async()=>{
  const b={version:1,source:"golf",month:"2026-01",sourceRevision:1,batchId:"synthetic01",expectedRevision:0,metrics:[{metric:"rounds",unit:"count",coverage:"complete",value:1}]};
  await applyLifeCapital(db,"owner","2026-03",b);
  await applyLifeCapital(db,"owner","2026-03",{...b,sourceRevision:2,expectedRevision:1,batchId:"synthetic02",metrics:[{...b.metrics[0],value:2}]});
  await applyLifeCapital(db,"other","2026-03",b);
  await applyLifeCapital(db,"owner","2026-04",{...b,month:"2026-03",batchId:"synthetic03"});
  let queries=0;const counted:LedgerDb={prepare(sql){queries++;return db.prepare(sql)}};
  const rows=await readLifeCapitalYear(counted,"owner","2026-03",2026);
  expect(queries).toBe(1);expect(rows).toHaveLength(1);expect(rows[0].revision).toBe(2);
  expect(aggregateLifeCapital(2026,"2026-03",rows).find(s=>s.source==="golf")?.value).toBe(2);
  expect((await readLifeCapitalYear(db,"other","2026-03",2026))[0].revision).toBe(1);
  await db.prepare("UPDATE life_capital_ledger SET digest=? WHERE owner_id=? AND batch_id=?").bind("a".repeat(64),"owner","synthetic02").run();
  await expect(readLifeCapitalYear(db,"owner","2026-03",2026)).rejects.toThrow();
 });
});

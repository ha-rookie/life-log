import {beforeAll,afterAll,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import schema from "./fixtures/life-capital-ledger.sql?raw";
import {projectMasterObservation,verifySourceProjection,type MasterObservation} from "../src/shared/life-capital-source-adapters";
import {processLifeCapitalCommand,reconcileLifeCapitalCommand} from "../src/worker/life-capital-commands";
import {readLifeCapitalReceipt,type LedgerDb} from "../src/worker/life-capital-ledger";
import {readLifeCapitalYear} from "../src/worker/life-capital-year";
import {aggregateLifeCapital} from "../src/shared/life-capital-analysis";
describe("LC4 normalized master to actual ephemeral local D1 numeric receipt",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:LedgerDb}>>>|undefined,db:LedgerDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:LedgerDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  for(const raw of [initial,schema])for(const q of raw.split("\n").filter(s=>!s.trimStart().startsWith("--")).join("\n").split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  await db.prepare("INSERT INTO owners(id,created_at) VALUES ('owner','2026-01-01'),('other','2026-01-01')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 it("reuses existing command CAS, readback, evidence-bound identity and annual projection",async()=>{
  const asOf="2026-12",now="2026-12-02T00:00:00.000Z",owner="owner";
  const a:MasterObservation={source:"amazon",month:"2026-11",sourceRevision:1,expectedRevision:0,sourceAsOf:now,metrics:[{metric:"orders",coverage:"complete",definitionVersion:"v1"}],rows:[{key:"order1",metric:"orders",status:"confirmed",value:1},{key:"order1",metric:"orders",status:"confirmed",value:1}]};
  const p=await projectMasterObservation(a,asOf,now);
  const command={contract_version:1,command_id:p.batch.batchId,operation:"project_month",payload:p.batch};
  expect((await processLifeCapitalCommand(db,owner,asOf,command))).toMatchObject({status:"applied",evidence:{digest:p.projectionDigest,revision:1}});
  expect((await reconcileLifeCapitalCommand(db,owner,asOf,command))).toMatchObject({status:"duplicate"});
  expect((await processLifeCapitalCommand(db,owner,asOf,command))).toMatchObject({status:"duplicate"});
  const receipt=await readLifeCapitalReceipt(db,owner,asOf,p.batch.batchId);
  expect(receipt?.digest).toBe((await verifySourceProjection(p,asOf,now)).projectionDigest);
  expect(await readLifeCapitalReceipt(db,"other",asOf,p.batch.batchId)).toBeNull();
  const rows=await readLifeCapitalYear(db,owner,asOf,2026);
  expect(aggregateLifeCapital(2026,asOf,rows).find(s=>s.source==="amazon")).toMatchObject({value:1,eligible:11,complete:1,state:"partial"});
  const newer=await projectMasterObservation({...a,sourceRevision:2,expectedRevision:1,metrics:[{...a.metrics[0],definitionVersion:"v2"}]},asOf,now);
  expect(newer.batch.batchId).not.toBe(p.batch.batchId);
  expect(await processLifeCapitalCommand(db,owner,asOf,{...command,command_id:newer.batch.batchId,payload:newer.batch})).toMatchObject({status:"applied",evidence:{revision:2}});
  expect(await reconcileLifeCapitalCommand(db,owner,asOf,command)).toMatchObject({status:"duplicate",evidence:{visibility:"superseded"}});
  expect((await readLifeCapitalYear(db,owner,asOf,2026))[0].revision).toBe(2);
 });
});

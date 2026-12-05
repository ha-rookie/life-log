import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import schema from "./fixtures/life-capital-ledger.sql?raw";
import {prepareLifeCapitalCommand,processLifeCapitalCommand,reconcileLifeCapitalCommand} from "../src/worker/life-capital-commands";
import {readLifeCapitalMonth,type LedgerDb} from "../src/worker/life-capital-ledger";
const owner="owner",other="other",asOf="2026-06",month="2026-05";
const payload={version:1,source:"amazon",month,sourceRevision:1,batchId:"synthetic01",expectedRevision:0,metrics:[{metric:"orders",unit:"count",coverage:"partial",value:3}]};
const command={contract_version:1,command_id:payload.batchId,operation:"project_month",payload};
const next={...command,command_id:"synthetic02",payload:{...payload,batchId:"synthetic02",sourceRevision:2,expectedRevision:1,metrics:[{...payload.metrics[0],value:4}]}};
describe("LC-D3 transport-neutral commands with actual ephemeral local D1",()=>{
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
 const process=(c:unknown=command,who=owner)=>processLifeCapitalCommand(db,who,asOf,c);
 const reconcile=(c:unknown=command,who=owner)=>reconcileLifeCapitalCommand(db,who,asOf,c);
 const count=async()=> (await db.prepare("SELECT COUNT(*) AS n FROM life_capital_ledger").first<{n:number}>())!.n;
 it("queued is validation only; applied requires receipt and monthly readback",async()=>{
  const q=await prepareLifeCapitalCommand(command,asOf);
  expect(q.status).toBe("queued");expect(Object.isFrozen(q.command.payload.metrics[0])).toBe(true);
  expect(await count()).toBe(0);
  expect(await reconcile()).toMatchObject({status:"retryable_failure",code:"RECEIPT_NOT_FOUND"});
  const r=await process(q.command);
  expect(r).toMatchObject({status:"applied",commandId:payload.batchId,evidence:{digest:q.digest,revision:1,currentRevision:1,visibility:"current"}});
  expect(JSON.stringify(r)).not.toContain('"metrics"');expect(await count()).toBe(1);
 });
 it("lost response after commit, reconcile and retry exact command without extra effect",async()=>{
  const fakeDeliver=async()=>{await process();throw Error("SYNTHETIC_ACK_LOST")};
  await expect(fakeDeliver()).rejects.toThrow("SYNTHETIC_ACK_LOST");
  const a=await reconcile(),b=await process();
  expect(a).toEqual(b);expect(a.status).toBe("duplicate");expect(await count()).toBe(1);
 });
 it("readback unavailable is not success even when commit happened; recovery reads only",async()=>{
  const faulty:LedgerDb={prepare(sql){if(sql.includes("FROM life_capital_ledger l WHERE"))throw Error("SYNTHETIC_READ_LOSS");return db.prepare(sql)}};
  expect(await processLifeCapitalCommand(faulty,owner,asOf,command)).toMatchObject({status:"retryable_failure",code:"READBACK_UNAVAILABLE"});
  expect(await count()).toBe(1);
  expect(await reconcile()).toMatchObject({status:"duplicate",evidence:{revision:1,visibility:"current"}});
  expect(await count()).toBe(1);
 });
 it("historical receipt remains valid but current revision is superseded",async()=>{
  await process();await process(next);
  expect(await reconcile()).toMatchObject({status:"duplicate",evidence:{revision:1,currentRevision:2,visibility:"superseded"}});
  expect((await readLifeCapitalMonth(db,owner,asOf,month)).find(s=>s.source==="amazon")?.metrics[0].value).toBe(4);
  expect(await count()).toBe(2);
 });
 it("rejects invalid envelope, owner injection, wrong ID and invalid payload before mutation",async()=>{
  for(const c of [{...command,owner:other},{...command,command_id:"synthetic99"},{...command,operation:"delete"},{...command,payload:{...payload,owner:other}},{...command,payload:{...payload,metrics:[{...payload.metrics[0],coverage:"unknown",value:0}]}}]){
   expect(await process(c)).toMatchObject({status:"rejected",code:"INVALID_REQUEST"});
  }
  expect(await count()).toBe(0);
 });
 it("same ID changed content conflicts and stale command has no effect",async()=>{
  await process();
  const changed={...command,payload:{...payload,metrics:[{...payload.metrics[0],value:9}]}};
  expect(await process(changed)).toMatchObject({status:"conflict",code:"BATCH_CONFLICT"});
  expect(await reconcile(changed)).toMatchObject({status:"conflict",code:"BATCH_CONFLICT"});
  const stale={...next,payload:{...next.payload,expectedRevision:0}};
  expect(await process(stale)).toMatchObject({status:"conflict",code:"STALE_REVISION"});
  expect(await count()).toBe(1);
 });
 it("owner isolation, missing owner is not confirmed and corrupted receipt fails closed",async()=>{
  await process();
  expect(await reconcile(command,other)).toMatchObject({status:"retryable_failure",code:"RECEIPT_NOT_FOUND"});
  expect(await process(command,"missing-owner")).toMatchObject({status:"retryable_failure"});
  await db.prepare("UPDATE life_capital_ledger SET digest=? WHERE owner_id=? AND batch_id=?").bind("a".repeat(64),owner,payload.batchId).run();
  expect(await reconcile()).toMatchObject({status:"retryable_failure",code:"READBACK_UNAVAILABLE"});
  expect(await process()).toMatchObject({status:"retryable_failure"});
  expect(await count()).toBe(1);
 });
});

import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import adoption from "../migrations/0010_life_capital_ledger.sql?raw";
import {LC_REGISTRY,type Source} from "../src/shared/life-capital-projection";
import {projectMasterObservation,allocationFromEvidence,type MasterObservation,type NormalizedRow} from "../src/shared/life-capital-source-adapters";
import {stageAmountCorrection,type AmountCorrectionRequest} from "../src/shared/life-capital-amount-correction";
import {verifiedSeries,verifiedAllocation} from "../src/shared/life-capital-verified-model";
import {applyProvenance,readProvenanceReceipt} from "../src/worker/life-capital-provenance-ledger";
import {processEnrichedCommand,reconcileEnrichedCommand} from "../src/worker/life-capital-enriched-commands";
import {beginDenseRead,DENSE_PAGE_BYTES,DENSE_PAGE_ROWS} from "../src/worker/life-capital-dense-read";
import {readVerifiedLifeCapitalPeriod} from "../src/worker/life-capital-verified-read";
import type {LedgerDb} from "../src/worker/life-capital-ledger";
const owner="owner",other="other",asOf="2026-12",now="2026-12-03T00:00:00.000Z",month="2026-11";
const sources=Object.keys(LC_REGISTRY) as Source[];
function observation(source:Source,m:string,revision=1,count=1):MasterObservation{
 const metrics=Object.keys(LC_REGISTRY[source]).map(metric=>({metric,coverage:"complete" as const,definitionVersion:"v1",...(metric==="overtime_minutes"?{regime:"ordinary"}:{})}));
 const rows:NormalizedRow[]=metrics.flatMap(({metric})=>Array.from({length:source==="attendance"?1:count},(_,i)=>({key:"synthetic_"+String(i).padStart(6,"0")+"_"+("x".repeat(32))+"_"+metric,metric,status:"confirmed" as const,value:metric==="outflow_yen"?1200:metric==="work_minutes"?9600:metric==="overtime_minutes"?600:1,...(metric==="outflow_yen"||metric==="work_minutes"?{classification:{revision:1,primary:"work" as const,tags:[],ruleVersion:"v1",evidence:"source_rule" as const,reasonCode:"synthetic"}}:{})})));
 return {source,month:m,sourceRevision:revision,expectedRevision:revision-1,sourceAsOf:now,metrics,rows};
}
describe("LC4 dense generation and immutable amount correction",()=>{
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
 const seed=async(source:Source,m:string,revision=1,count=1,who=owner)=>applyProvenance(db,who,asOf,now,await projectMasterObservation(observation(source,m,revision,count),asOf,now));
 it("valid 108-slot >1MiB annual generation, bounded pages, exact final result",async()=>{
  for(let i=1;i<=12;i++)for(const source of sources)await seed(source,"2025-"+String(i).padStart(2,"0"),1,source==="attendance"?1:160);
  const session=await beginDenseRead(db,owner,asOf,now,{year:2025});
  expect(session.eligibleSlots).toBe(108);expect(session.provenanceBytes).toBeGreaterThan(1048576);
  await expect(readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2025})).rejects.toThrow("PROVENANCE_BUDGET_EXCEEDED");
  let bytes=0,rows=0;
  for(let i=0;i<session.totalPages;i++){const p=await session.readNext(i);expect(p.generation).toBe(session.generation);expect(p.selectedRows).toBeLessThanOrEqual(DENSE_PAGE_ROWS);expect(p.provenanceBytes).toBeLessThanOrEqual(DENSE_PAGE_BYTES);bytes+=p.provenanceBytes;rows+=p.selectedRows}
  const model=await session.finalize();expect(model.evidence).toEqual({queryCount:session.totalPages+2,selectedRows:108,provenanceBytes:bytes});expect(rows).toBe(108);
  expect(verifiedSeries(model).find(s=>s.source==="golf")?.value).toBe(1920);
  expect(JSON.stringify(model)).not.toContain("synthetic_");
  await expect(session.finalize()).rejects.toThrow("DENSE_SESSION_CLOSED_OR_BUSY");
  console.log("LC4_DENSE_VALID_GENERATION "+JSON.stringify({slots:rows,pages:session.totalPages,provenanceBytes:bytes,payloadBytes:new TextEncoder().encode(JSON.stringify(model)).byteLength}));
 },120000);
 it("detects new formerly absent slot, changed latest revision and incomplete/duplicate order",async()=>{
  await seed("golf",month);
  const incomplete=await beginDenseRead(db,owner,asOf,now,{year:2026});
  await expect(incomplete.finalize()).rejects.toThrow("INCOMPLETE_GENERATION");
  const duplicate=await beginDenseRead(db,owner,asOf,now,{year:2026});await duplicate.readNext(0);await expect(duplicate.readNext(0)).rejects.toThrow("INVALID_PAGE_ORDER");
  const absent=await beginDenseRead(db,owner,asOf,now,{year:2026});await absent.readNext(0);await seed("amazon",month);await expect(absent.finalize()).rejects.toThrow("STALE_GENERATION");
  const changed=await beginDenseRead(db,owner,asOf,now,{year:2026});await seed("golf",month,2);
  for(let i=0;i<changed.totalPages;i++)await changed.readNext(i);
  await expect(changed.finalize()).rejects.toThrow("STALE_GENERATION");
  const isolated=await beginDenseRead(db,other,asOf,now,{year:2026});expect(isolated.totalPages).toBe(0);expect((await isolated.finalize()).slots).toEqual([]);
 });
 it("valid near-cap single receipt, exact pinned corruption rejection",async()=>{
  await seed("golf",month,1,1000);
  const s=await beginDenseRead(db,owner,asOf,now,{year:2026,month});
  expect(s.provenanceBytes).toBeGreaterThan(90000);expect(s.provenanceBytes).toBeLessThanOrEqual(DENSE_PAGE_BYTES);
  expect((await s.readNext(0)).selectedRows).toBe(1);expect((await s.finalize()).slots).toHaveLength(1);
  const tamper=await beginDenseRead(db,owner,asOf,now,{year:2026,month});
  await db.prepare("UPDATE life_capital_ledger SET metrics_json='[]' WHERE owner_id=?").bind(owner).run();
  await expect(tamper.readNext(0)).rejects.toThrow("NUMERIC_PROVENANCE_MISMATCH");
 });
 it("same-month amount correction requires exact receipt, reconciliation and preserves history",async()=>{
  const initial=await seed("household",month),prior=initial.receipt,p=prior.body.projection,row=p.rows[0];
  const request:AmountCorrectionRequest={operation:"correct_amount",source:"household",month,key:row.key,metric:"outflow_yen",expectedProjectionRevision:1,expectedReceiptDigest:prior.digest,expectedClassificationRevision:1,oldYen:1200,newYen:1500,sourceAsOf:now,observedTotalYen:1500,expectedTotalYen:1500,reasonCode:"synthetic_reconciliation",authority:"owner_confirmed"};
  const change=stageAmountCorrection(row,request),q=await projectMasterObservation({...observation("household",month,2),rows:[change.after]},asOf,now);
  const command=(mutation:unknown)=>({contract_version:2,command_id:q.batch.batchId,operation:"project_enriched_month",payload:q,mutation});
  expect(await processEnrichedCommand(db,owner,asOf,now,command(null))).toMatchObject({status:"conflict",code:"EXPLICIT_AMOUNT_CORRECTION_REQUIRED"});
  expect(await processEnrichedCommand(db,owner,asOf,now,command({...request,expectedReceiptDigest:"0".repeat(64)}))).toMatchObject({status:"conflict",code:"AMOUNT_CORRECTION_CONFLICT"});
  expect(await processEnrichedCommand(db,owner,asOf,now,command({...request,expectedTotalYen:1501}))).toMatchObject({status:"rejected"});
  const pinned=await beginDenseRead(db,owner,asOf,now,{year:2026,month});
  expect(await processEnrichedCommand(db,owner,asOf,now,command(request))).toMatchObject({status:"applied",evidence:{revision:2}});
  expect(await processEnrichedCommand(db,owner,asOf,now,command(request))).toMatchObject({status:"duplicate"});
  expect(await reconcileEnrichedCommand(db,owner,asOf,now,command({...request,reasonCode:"wrong"}))).toMatchObject({status:"conflict"});
  expect((await readProvenanceReceipt(db,owner,asOf,now,p.batch.batchId))?.numeric.metrics[0].value).toBe(1200);
  await pinned.readNext(0);await expect(pinned.finalize()).rejects.toThrow("STALE_GENERATION");
  const verified=await readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month});
  expect(verifiedAllocation(verified,"household",month)?.total).toBe(1500);
  const expected=await allocationFromEvidence(q,asOf,now);
  expect(verifiedAllocation(verified,"household",month)).toEqual(expected);
  expect((await readProvenanceReceipt(db,owner,asOf,now,q.batch.batchId))?.numeric.metrics[0].value).toBe(1500);
  expect(await readProvenanceReceipt(db,other,asOf,now,q.batch.batchId)).toBeNull();
 });
 it("lost ACK on amount correction recovered by exact replay",async()=>{
  const p=(await seed("household",month)).receipt,row=p.body.projection.rows[0];
  const request:AmountCorrectionRequest={operation:"correct_amount",source:"household",month,key:row.key,metric:"outflow_yen",expectedProjectionRevision:1,expectedReceiptDigest:p.digest,expectedClassificationRevision:1,oldYen:1200,newYen:1600,sourceAsOf:now,observedTotalYen:1600,expectedTotalYen:1600,reasonCode:"synthetic_ack",authority:"owner_confirmed"};
  const q=await projectMasterObservation({...observation("household",month,2),rows:[stageAmountCorrection(row,request).after]},asOf,now);
  const command={contract_version:2,command_id:q.batch.batchId,operation:"project_enriched_month",payload:q,mutation:request};
  const faulty:LedgerDb={prepare(sql){const s=db.prepare(sql);if(!sql.startsWith("INSERT INTO life_capital_ledger"))return s;const wrap=(x:ReturnType<LedgerDb["prepare"]>):ReturnType<LedgerDb["prepare"]>=>({bind(...args:unknown[]){return wrap(x.bind(...args))},first<T>(){return x.first<T>()},all<T>(){return x.all<T>()},async run(){await x.run();throw Error("SYNTHETIC_ACK_LOST")}});return wrap(s)}};
  expect(await processEnrichedCommand(faulty,owner,asOf,now,command)).toMatchObject({status:"duplicate",evidence:{revision:2}});
  expect((await db.prepare("SELECT COUNT(*) AS n FROM life_capital_ledger WHERE owner_id=?").bind(owner).first<{n:number}>())?.n).toBe(2);
 });
});

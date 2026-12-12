import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import adoption from "../migrations/0010_life_capital_ledger.sql?raw";
import compactDDL from "../migrations/0011_life_capital_accepted_compact.sql?raw";
import {LC_REGISTRY,type Source} from "../src/shared/life-capital-projection";
import {projectMasterObservation,stageRowCancellation,type MasterObservation,type NormalizedRow,type CancellationRequest} from "../src/shared/life-capital-source-adapters";
import {stageAmountCorrection,type AmountCorrectionRequest} from "../src/shared/life-capital-amount-correction";
import {verifiedSeries,verifiedAllocation,compareVerifiedPeriods} from "../src/shared/life-capital-verified-model";
import {applyProvenance,readProvenanceReceipt} from "../src/worker/life-capital-provenance-ledger";
import {processAcceptedCommand,reconcileAcceptedCommand} from "../src/worker/life-capital-enriched-commands";
import {readVerifiedLifeCapitalPeriod} from "../src/worker/life-capital-verified-read";
import {readAcceptedLifeCapitalPeriod} from "../src/worker/life-capital-accepted-read";
import {applyLifeCapital,type LedgerDb} from "../src/worker/life-capital-ledger";
const owner="owner",other="other",asOf="2026-12",now="2026-12-03T00:00:00.000Z",month="2026-11";
function observation(source:Source,m:string,revision=1,count=1):MasterObservation{
 const metrics=Object.keys(LC_REGISTRY[source]).map(metric=>({metric,coverage:"complete" as const,definitionVersion:"v1",...(metric==="overtime_minutes"?{regime:"ordinary"}:{})}));
 const rows:NormalizedRow[]=metrics.flatMap(({metric})=>Array.from({length:source==="attendance"?1:count},(_,i)=>({key:"synthetic_"+String(i).padStart(6,"0")+"_"+"x".repeat(32)+"_"+metric,metric,status:"confirmed" as const,value:metric==="outflow_yen"?1200:metric==="work_minutes"?9600:metric==="overtime_minutes"?600:1,...(metric==="outflow_yen"||metric==="work_minutes"?{classification:{revision:1,primary:"work" as const,tags:[],ruleVersion:"v1",evidence:"source_rule" as const,reasonCode:"synthetic"}}:{})})));
 return {source,month:m,sourceRevision:revision,expectedRevision:revision-1,sourceAsOf:now,metrics,rows};
}
const project=(source:Source,m=month,rev=1,n=1)=>projectMasterObservation(observation(source,m,rev,n),asOf,now);
const command=(p:Awaited<ReturnType<typeof project>>,mutation:unknown=null)=>({contract_version:2,command_id:p.batch.batchId,operation:"project_enriched_month",payload:p,mutation});
describe("LC4 acceptance-time compact ledger",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:LedgerDb}>>>|undefined,db:LedgerDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:LedgerDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  const clean=(s:string)=>s.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
  for(const q of clean(initial).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  for(const raw of [adoption,compactDDL]){
   const [head,...triggers]=raw.split("-- next-statement");
   for(const q of clean(head).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
   if(raw===compactDDL){} // Migration guard triggers are whole statements.
   for(const t of triggers)await db.prepare(clean(t).trim()).run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES ('owner','2026-01-01'),('other','2026-01-01')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{await db.prepare("DELETE FROM life_capital_ledger").run()});
 const read=(who=owner)=>readAcceptedLifeCapitalPeriod(db,who,asOf,now,{year:2026,month});
 const seed=async(source:Source,m=month,rev=1,n=1,who=owner)=>applyProvenance(db,who,asOf,now,await project(source,m,rev,n),undefined,true);
 it("atomic write, old numeric and enriched distinct, no implicit backfill",async()=>{
  const legacy=await project("amazon");await applyLifeCapital(db,owner,asOf,{...legacy.batch,batchId:"numeric_001"});
  const old=await project("golf");await applyProvenance(db,owner,asOf,now,old);
  expect(await processAcceptedCommand(db,owner,asOf,now,command(old))).toMatchObject({status:"retryable_failure"});
  const p=await project("household");
  expect(await processAcceptedCommand(db,owner,asOf,now,command(p))).toMatchObject({status:"applied"});
  expect(await processAcceptedCommand(db,owner,asOf,now,command(p))).toMatchObject({status:"duplicate"});
  const model=await read();
  expect(model.slots.map(s=>[s.source,s.state])).toEqual([["amazon","legacy_numeric_only"],["golf","acceptance_unavailable"],["household","verified"]]);
  expect(model.evidence).toMatchObject({queryCount:1,selectedRows:3,provenanceBytes:0,verification:"accepted_at_write"});
  expect(verifiedAllocation(model,"household",month)?.total).toBe(1200);
  expect((await read(other)).slots).toEqual([]);
  expect(JSON.stringify(model)).not.toContain("lc4_");
  expect(JSON.stringify(model)).not.toContain("synthetic_");
  await seed("golf",month,2);expect((await read()).slots.find(s=>s.source==="golf")).toMatchObject({state:"verified",revision:2});
  expect((await readProvenanceReceipt(db,owner,asOf,now,old.batch.batchId))?.numeric.revision).toBe(1);
 });
 it("same-month correction and cancellation atomically publish new compact and preserve old receipts",async()=>{
  const prior=(await seed("household")).receipt,p=prior.body.projection,row=p.rows[0];
  const correction:AmountCorrectionRequest={operation:"correct_amount",source:"household",month,key:row.key,metric:"outflow_yen",expectedProjectionRevision:1,expectedReceiptDigest:prior.digest,expectedClassificationRevision:1,oldYen:1200,newYen:1500,sourceAsOf:now,observedTotalYen:1500,expectedTotalYen:1500,reasonCode:"synthetic_reconciliation",authority:"owner_confirmed"};
  const q=await projectMasterObservation({...observation("household",month,2),rows:[stageAmountCorrection(row,correction).after]},asOf,now);
  expect(await processAcceptedCommand(db,owner,asOf,now,command(q,correction))).toMatchObject({status:"applied"});
  expect(verifiedAllocation(await read(),"household",month)?.total).toBe(1500);
  const cancel:CancellationRequest={operation:"cancel",source:"household",month,key:row.key,metric:"outflow_yen",expectedProjectionRevision:2,expectedRevision:1,reasonCode:"synthetic_cancel",authority:"owner_confirmed"};
  const z=await projectMasterObservation({...observation("household",month,3),rows:[stageRowCancellation(q.rows[0],cancel).after]},asOf,now);
  expect(await processAcceptedCommand(db,owner,asOf,now,command(z,cancel))).toMatchObject({status:"applied"});
  expect(verifiedAllocation(await read(),"household",month)?.total).toBe(0);
  expect((await readProvenanceReceipt(db,owner,asOf,now,p.batch.batchId))?.numeric.metrics[0].value).toBe(1200);
  expect(await reconcileAcceptedCommand(db,owner,asOf,now,command(q,correction))).toMatchObject({status:"duplicate",evidence:{visibility:"superseded",currentRevision:3}});
  expect((await db.prepare("SELECT COUNT(*) AS n FROM life_capital_ledger WHERE compact_json IS NOT NULL").first<{n:number}>())?.n).toBe(3);
  expect((await read()).slots).toEqual((await readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month})).slots);
 });
 it("failed insert, lost ACK, and no compact downgrade",async()=>{
  const p=await project("golf");
  const faulty=(after:boolean):LedgerDb=>({prepare(sql){const s=db.prepare(sql);if(!sql.startsWith("INSERT INTO life_capital_ledger"))return s;
   const wrap=(x:ReturnType<LedgerDb["prepare"]>):ReturnType<LedgerDb["prepare"]>=>({bind(...args:unknown[]){return wrap(x.bind(...args))},first<T>(){return x.first<T>()},all<T>(){return x.all<T>()},async run(){if(after)await x.run();throw Error("SYNTHETIC_WRITE_FAILURE")}});return wrap(s)}});
  expect(await processAcceptedCommand(faulty(false),owner,asOf,now,command(p))).toMatchObject({status:"retryable_failure"});
  expect((await read()).slots).toEqual([]);
  expect(await processAcceptedCommand(faulty(true),owner,asOf,now,command(p))).toMatchObject({status:"duplicate",evidence:{revision:1}});
  await expect(applyProvenance(db,owner,asOf,now,await project("golf",month,2))).rejects.toThrow("COMPACT_BINDING_REQUIRED");
  expect((await read()).slots[0]).toMatchObject({revision:1});
  expect((await db.prepare("SELECT COUNT(*) AS n FROM life_capital_ledger").first<{n:number}>())?.n).toBe(1);
 });
 it("rejects compact tamper and missing binding without fallback",async()=>{
  await seed("golf");await seed("golf",month,2);
  await expect(db.prepare("UPDATE life_capital_ledger SET compact_json=NULL WHERE revision=2").run()).rejects.toThrow("COMPACT_IMMUTABLE");
  const tamper=(kind:"digest"|"missing"|"owner"):LedgerDb=>({prepare(sql){const s=db.prepare(sql);const wrap=(x:ReturnType<LedgerDb["prepare"]>):ReturnType<LedgerDb["prepare"]>=>({bind(...args:unknown[]){return wrap(x.bind(...args))},first<T>(){return x.first<T>()},async all<T>(){const result=await x.all<T>();return {results:result.results.map(r=>{const v=r as Record<string,unknown>;if(kind==="missing")return {...v,compact_json:null,bytes:0} as T;
    if(kind==="owner"){const e=JSON.parse(v.compact_json as string);e.body.owner="other";const c=JSON.stringify(e);return {...v,compact_json:c,bytes:new TextEncoder().encode(c).byteLength} as T}
    return {...v,accepted_receipt_digest:"0".repeat(64)} as T})}},run(){return x.run()}});return wrap(s)}});
  for(const kind of ["digest","missing","owner"] as const)await expect(readAcceptedLifeCapitalPeriod(tamper(kind),owner,asOf,now,{year:2026,month})).rejects.toThrow("COMPACT_BINDING_MISMATCH");
  expect((await read()).slots[0]).toMatchObject({revision:2});
 });
 it("valid dense annual compact reads 108 latest slots in one SQL without raw transfer",async()=>{
  for(let i=1;i<=12;i++)for(const source of Object.keys(LC_REGISTRY) as Source[])await seed(source,"2025-"+String(i).padStart(2,"0"),1,source==="attendance"?1:160);
  let queries=0;const observed:LedgerDb={prepare(sql){queries++;expect(sql).not.toMatch(/SELECT[^]*l\.provenance_json\s*,/);return db.prepare(sql)}};
  const model=await readAcceptedLifeCapitalPeriod(observed,owner,asOf,now,{year:2025});
  expect(queries).toBe(1);expect(model.evidence).toMatchObject({selectedRows:108,provenanceBytes:0});
  expect(model.evidence.compactBytes).toBeLessThanOrEqual(108*2048);
  expect(verifiedSeries(model).find(s=>s.source==="golf")?.value).toBe(1920);
  expect(verifiedAllocation(model,"household")?.total).toBe(2304000);
  const n=await db.prepare("SELECT SUM(length(CAST(provenance_json AS BLOB))) AS n FROM life_capital_ledger WHERE owner_id=?").bind(owner).first<{n:number}>();
  expect(n!.n).toBeGreaterThan(1048576);
  console.log("LC4_ACCEPTED_DENSE_BYTES "+JSON.stringify({fullProvenanceBytes:n!.n,compactBytes:model.evidence.compactBytes,slots:108,queries}));
 },120000);

 it("compares only matching complete definitions and aligned closed periods",async()=>{
  await seed("golf","2026-11",1,3);await seed("golf","2026-10",1,2);await seed("golf","2025-11",1,1);
  const readMonth=(m:string)=>readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year:Number(m.slice(0,4)),month:m,source:"golf"});
  const current=await readMonth("2026-11"),previous=await readMonth("2026-10"),prior=await readMonth("2025-11");
  expect(compareVerifiedPeriods(current,previous,"previous_month")).toMatchObject([{source:"golf",delta:1,percent:50}]);
  expect(compareVerifiedPeriods(current,prior,"prior_year")).toMatchObject([{source:"golf",delta:2,percent:200}]);
  expect(compareVerifiedPeriods(current,prior,"previous_month")).toEqual([]);
  expect(compareVerifiedPeriods(current,{...previous,slots:[]},"previous_month")).toEqual([]);
  const y=await readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,source:"golf"}),old=await readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year:2025,source:"golf"});
  expect(compareVerifiedPeriods(y,old,"prior_year")).toEqual([]);
 });
});

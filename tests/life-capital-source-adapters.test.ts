import {describe,it,expect} from "vitest";
import {normalizeMasterEvent,projectMasterObservation,verifySourceProjection,stageRowClassificationCorrection,allocationFromEvidence,compareWithEvidence,type MasterObservation,type NormalizedRow,type SourceProjection} from "../src/shared/life-capital-source-adapters";
import {aggregateLifeCapital,type MonthSlot} from "../src/shared/life-capital-analysis";
import type {Source} from "../src/shared/life-capital-projection";
const asOf="2026-12",now="2026-12-02T00:00:00.000Z";
const row=(metric:string,key="one",value=1):NormalizedRow=>({metric,key,status:"confirmed",value});
function obs(source:Source,metric:string,rows:readonly NormalizedRow[],coverage:"complete"|"partial"|"unknown"="complete"):MasterObservation{return {source,month:"2026-11",sourceRevision:1,expectedRevision:0,sourceAsOf:now,metrics:[{metric,coverage,definitionVersion:"v1"}],rows}}
const project=(input:MasterObservation)=>projectMasterObservation(input,asOf,now);
const slot=(p:SourceProjection):MonthSlot=>({source:p.batch.source,month:p.batch.month,revision:p.batch.expectedRevision+1,sourceRevision:p.batch.sourceRevision,metrics:p.batch.metrics});
describe("LC4 master adapter contract",()=>{
 it("distinct normalized orders, utilized segments, visits, books, golf; duplicates and exclusions do not inflate",async()=>{
  const sources=[["amazon","orders"],["rakuten","orders"],["travel","travel_segments"],["dining","visits"],["uber","orders"],["kobo","books"],["golf","rounds"]] as const;
  for(const [source,metric] of sources){
   const a=row(metric),b=row(metric,"two"),excluded:NormalizedRow={metric,key:"excluded",status:"excluded",value:null};
   const p=await project(obs(source,metric,[a,b,a,excluded]));
   expect(p.batch.metrics[0]).toMatchObject({coverage:"complete",value:2});
   expect((await project(obs(source,metric,[excluded,b,a]))).batch.batchId).toBe(p.batch.batchId);
   expect(await verifySourceProjection(p,asOf,now)).toEqual(p);
   await expect(project(obs(source,metric,[a,{...a,status:"pending",value:null}]))).rejects.toThrow("SOURCE_CONFLICT");
   await expect(project(obs(source,metric,[row(metric,"bad",2)]))).rejects.toThrow("COUNT_NOT_EVENT");
  }
 });
 it("normalizes source-specific evidence, excludes transfers and planned events, checks rounded attendance decimal",async()=>{
  const cases=[["amazon","confirmed_order","canceled"],["rakuten","confirmed_order","canceled"],["travel","utilized","planned"],["dining","confirmed_food_visit","reservation"],["uber","fulfilled","refund_record"],["kobo","purchased_item","group_summary"],["golf","played","planned"]] as const;
  for(const [source,kind,excluded] of cases){
   expect(normalizeMasterEvent(source,{key:"event1",kind})).toMatchObject({status:"confirmed",value:1});
   expect(normalizeMasterEvent(source,{key:"event2",kind:excluded})).toMatchObject({status:"excluded",value:null});
  }
  expect(normalizeMasterEvent("household",{key:"expense",kind:"reconciled_outflow",yen:1200})).toMatchObject({status:"confirmed",value:1200});
  for(const kind of ["transfer","atm_withdrawal","forecast","settlement_duplicate"])expect(normalizeMasterEvent("household",{key:"excluded",kind}).status).toBe("excluded");
  expect(normalizeMasterEvent("attendance",{key:"monthly",kind:"confirmed_month",metric:"work_minutes",clock:"149:30",decimal:149.5}).value).toBe(8970);
  expect(normalizeMasterEvent("attendance",{key:"monthly",kind:"confirmed_month",metric:"overtime_minutes",clock:"3:20",decimal:3.33}).value).toBe(200);
  expect(normalizeMasterEvent("attendance",{key:"monthly",kind:"confirmed_no_work",metric:"work_minutes"}).value).toBe(0);
  expect(()=>normalizeMasterEvent("attendance",{key:"monthly",kind:"confirmed_month",metric:"work_minutes",clock:"3:20",decimal:3.5})).toThrow("WORK_TIME_MISMATCH");
  expect(()=>normalizeMasterEvent("travel",{key:"event",kind:"unknown"})).toThrow("INVALID_MASTER_EVENT");
 });
 it("explicit zero, absent unknown, pending downgrade and partial not zero",async()=>{
  expect((await project(obs("golf","rounds",[]))).batch.metrics[0]).toMatchObject({coverage:"complete",value:0});
  expect((await project(obs("golf","rounds",[],"unknown"))).batch.metrics[0]).toMatchObject({coverage:"unknown",value:null});
  expect((await project(obs("golf","rounds",[],"partial"))).batch.metrics[0]).toMatchObject({coverage:"unknown",value:null});
  const pending:NormalizedRow={metric:"rounds",key:"unconfirmed",status:"pending",value:null};
  expect((await project(obs("golf","rounds",[row("rounds"),pending]))).batch.metrics[0]).toMatchObject({coverage:"partial",value:1});
  expect((await project(obs("golf","rounds",[pending]))).batch.metrics[0]).toMatchObject({coverage:"unknown",value:null});
  await expect(project(obs("golf","rounds",[row("rounds")],"unknown"))).rejects.toThrow("CONTRADICTORY_COVERAGE");
 });
 it("actual reconciled household yen only, versioned primary classification and immutable correction",async()=>{
  const c={revision:1,primary:"home" as const,tags:["foundation","foundation"],ruleVersion:"v1",evidence:"source_rule" as const,reasonCode:"canonical_category"};
  const a:NormalizedRow={...row("outflow_yen","expense",1200),classification:c};
  const b:NormalizedRow={metric:"outflow_yen",key:"transfer",status:"excluded",value:null};
  const original=await project(obs("household","outflow_yen",[a,b]));
  expect(original.batch.metrics[0].value).toBe(1200);
  expect(await allocationFromEvidence(original,asOf,now)).toMatchObject({unit:"yen",total:1200,totals:{home:1200,foundation:0}});
  const request={key:a.key,metric:a.metric,expectedRevision:1,primary:"hobby" as const,tags:["foundation"],ruleVersion:"v2",reasonCode:"owner_review"};
  const change=stageRowClassificationCorrection(a,request);
  expect(change.before.classification.primary).toBe("home");
  expect(change.after).toMatchObject({value:1200,key:"expense",classification:{revision:2,primary:"hobby",evidence:"owner_confirmed"}});
  expect(a.classification?.primary).toBe("home");
  expect(()=>stageRowClassificationCorrection(change.after,request)).toThrow("STALE_CLASSIFICATION");
  expect(()=>stageRowClassificationCorrection(a,{...request,key:"other"})).toThrow("WRONG_CLASSIFICATION_TARGET");
  const corrected=await project({...obs("household","outflow_yen",[change.after,b]),sourceRevision:2,expectedRevision:1});
  expect(corrected.batch.batchId).not.toBe(original.batch.batchId);
  expect(await allocationFromEvidence(corrected,asOf,now)).toMatchObject({totals:{home:0,hobby:1200,foundation:0}});
  expect(await allocationFromEvidence(await project(obs("household","outflow_yen",[row("outflow_yen","uncategorized",1200)])),asOf,now)).toBeNull();
 });
 it("attendance has independent coverage, explicit zero, no implied work or impossible overtime",async()=>{
  const a:MasterObservation={...obs("attendance","work_minutes",[]),metrics:[{metric:"work_minutes",coverage:"complete",definitionVersion:"v1"},{metric:"overtime_minutes",coverage:"complete",definitionVersion:"v1",regime:"manager"}]};
  expect((await project(a)).batch.metrics.map(m=>m.value)).toEqual([null,null]);
  expect((await project({...a,rows:[row("work_minutes","monthly",0),row("overtime_minutes","monthly",0)]})).batch.metrics.map(m=>m.value)).toEqual([0,0]);
  await expect(project({...a,rows:[row("work_minutes","monthly",30),row("overtime_minutes","monthly",60)]})).rejects.toThrow("INVALID_OVERTIME");
  await expect(project({...a,rows:[row("work_minutes","monthly",30),row("work_minutes","other",60)]})).rejects.toThrow("MULTIPLE_ATTENDANCE_ROWS");
 });
 it("source-as-of, canonical metadata binding and tamper checks",async()=>{
  const a=obs("golf","rounds",[row("rounds")]);
  await expect(project({...a,sourceAsOf:"2026-11-30T14:59:59.999Z"})).rejects.toThrow("PREMATURE_COMPLETE");
  expect((await project({...a,sourceAsOf:"2026-11-30T15:00:00.000Z"})).batch.metrics[0].value).toBe(1);
  await expect(project({...a,sourceAsOf:"2026-12-03T00:00:00.000Z"})).rejects.toThrow("INVALID_OBSERVATION");
  await expect(project({...a,sourceAsOf:"2026-11-30T25:00:00.000Z"})).rejects.toThrow("INVALID_OBSERVATION");
  const p=await project(a);
  await expect(verifySourceProjection({...p,sourceAsOf:"2026-12-01T00:00:00.000Z"},asOf,now)).rejects.toThrow("EVIDENCE_MISMATCH");
 });
 it("aligned prior year definition comparison requires complete verified evidence and identical regime",async()=>{
  const a:MasterObservation={...obs("attendance","work_minutes",[]),metrics:[{metric:"work_minutes",coverage:"complete",definitionVersion:"v1"},{metric:"overtime_minutes",coverage:"complete",definitionVersion:"v1",regime:"ordinary"}],rows:[row("work_minutes","month",600),row("overtime_minutes","month",60)]};
  const p=await project(a),q=await project({...a,month:"2025-11",sourceAsOf:"2025-12-01T00:00:00.000Z",rows:[row("work_minutes","month",500),row("overtime_minutes","month",30)]});
  const s=(x:SourceProjection)=>aggregateLifeCapital(Number(x.batch.month.slice(0,4)),asOf,[slot(x)],x.batch.month).find(v=>v.metric==="overtime_minutes")!;
  expect(await compareWithEvidence(s(p),s(q),[slot(p),slot(q)],[p,q],asOf,now)).toEqual({delta:30,percent:100});
  expect(await compareWithEvidence(s(p),s(q),[slot(p),slot(q)],[p],asOf,now)).toBeNull();
  const r=await project({...a,month:"2025-11",sourceAsOf:"2025-12-01T00:00:00.000Z",metrics:[a.metrics[0],{...a.metrics[1],regime:"manager"}],rows:q.rows});
  expect(await compareWithEvidence(s(p),s(r),[slot(p),slot(r)],[p,r],asOf,now)).toBeNull();
 });
});

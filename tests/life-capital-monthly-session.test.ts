import {describe,it,expect} from "vitest";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {LC_REGISTRY,type Source} from "../src/shared/life-capital-projection";
import {prepareMonthSessionFromJson,exportMonthSessionBundle} from "../src/worker/life-capital-monthly-session";
const now="2026-12-03T00:00:00.000Z",asOf="2026-12",ownerScope="synthetic_scope";
const serial=(d:string)=>(Date.parse(d+"T00:00:00Z")-Date.UTC(1899,11,30))/86400000;
function request(month:string,allowNew=true,expectedRevision=0){
 return {version:1,mode:"sheets_serial",snapshot:now,context:{month,sourceRevision:1,expectedRevision,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"},
 tables:{rounds:{header:COUNT_HEADERS.golf.rounds,scope:"whole_table",snapshotBefore:now,snapshotAfter:now,extent:1,end:"source_end",pages:[{offset:0,snapshot:now,rows:[{cells:[serial(month+"-05"),"synthetic-course",90],review:{kind:"played",statuses:[],basis:"source_evidence",identity:{basis:"reviewed_reference",anchor:"synthetic-stable-ref",occurrence:"event"},allowNew,classification:null}}]}]}},
 allowNewIdentities:allowNew,independent:{basis:"independent_source_total",metrics:[{metric:"rounds",value:1}]},attendance:null,mutation:null};
}
function input(month:string,golf:unknown){
 return {version:1,ownerScope,month,sources:(Object.keys(LC_REGISTRY) as Source[]).map(source=>({source,request:source==="golf"?golf:null}))};
}
const prepare=(v:unknown,prior:unknown=null)=>prepareMonthSessionFromJson(JSON.stringify(v),prior===null?null:JSON.stringify(prior),asOf,now);
const exp=(v:unknown,source="golf")=>exportMonthSessionBundle(JSON.stringify(v),source,asOf,now);
describe("LC4 closed-month source-side session",()=>{
 it("all nine slots explicit; prepare and export only current source without private map",async()=>{
  const p=await prepare(input("2026-11",request("2026-11")));
  expect(p.report).toHaveLength(9);expect(p.report.filter(x=>x.status==="unavailable")).toHaveLength(8);
  expect(p.report.find(x=>x.source==="golf")).toMatchObject({status:"prepared",coverage:"complete"});
  expect(JSON.stringify(p.report)).not.toMatch(/synthetic-stable-ref|synthetic-course|identityMap/);
  const bundle=await exp(p);expect(bundle).toBe(p.carryForward.packages[0].package.bundle);
  expect(bundle).not.toMatch(/synthetic-stable-ref|synthetic-course|identityMap/);
  await expect(exp(p,"amazon")).rejects.toThrow("MONTH_SOURCE_NOT_PREPARED");
 });
 it("retains private map across month requests and missing source, never exports stale prior",async()=>{
  const a=await prepare(input("2026-10",request("2026-10")));
  const absent=await prepare(input("2026-11",null),a);
  expect(absent.carryForward).toEqual(a.carryForward);
  await expect(exp(absent)).rejects.toThrow("MONTH_SOURCE_NOT_PREPARED");
  const b=await prepare(input("2026-11",request("2026-11",false)),absent);
  expect(b.report.find(x=>x.source==="golf")).toMatchObject({status:"prepared"});
  expect(b.carryForward.packages[0].package.identityMap).toEqual(a.carryForward.packages[0].package.identityMap);
  expect(await exp(b)).not.toBe(await exp(a));
 });
 it("blocked reconciliation retains previous package and cannot export it",async()=>{
  const a=await prepare(input("2026-10",request("2026-10")));
  const r=request("2026-11",false);r.independent.metrics[0].value=2;
  const b=await prepare(input("2026-11",r),a.carryForward);
  expect(b.report.find(x=>x.source==="golf")).toMatchObject({status:"blocked",coverage:"unknown",commandId:null});
  expect(b.carryForward).toEqual(a.carryForward);await expect(exp(b)).rejects.toThrow("MONTH_SOURCE_NOT_PREPARED");
 });
 it("missing prior at nonzero ledger revision blocks; caller cannot replace private map",async()=>{
  const a=await prepare(input("2026-11",request("2026-11",false,1)));
  expect(a.report.find(x=>x.source==="golf")).toMatchObject({status:"blocked",code:"PRIOR_PACKAGE_REQUIRED"});
  const b=await prepare(input("2026-11",{...request("2026-11"),identityMap:{}}));
  expect(b.report.find(x=>x.source==="golf")).toMatchObject({status:"blocked",code:"INVALID_MONTH_SOURCE_REQUEST"});
 });
 it("rejects missing or duplicate source slots and cross-owner or future-month prior",async()=>{
  const i=input("2026-11",null);i.sources.pop();
  await expect(prepare(i)).rejects.toThrow("INVALID_MONTH_SESSION");
  const dup=input("2026-11",null);dup.sources[0].source="golf";await expect(prepare(dup)).rejects.toThrow("INVALID_MONTH_SOURCE");
  const a=await prepare(input("2026-11",request("2026-11")));
  await expect(prepare({...input("2026-11",null),ownerScope:"other"},a)).rejects.toThrow("PRIOR_SESSION_SCOPE_MISMATCH");
  await expect(prepare(input("2026-10",null),a)).rejects.toThrow("PRIOR_SESSION_SCOPE_MISMATCH");
 });
 it("unknown is not complete; rejects tampered report command and source",async()=>{
  const r=request("2026-11");r.context.coverage="partial";r.tables.rounds.scope="bounded";r.tables.rounds.end="unknown";r.tables.rounds.pages=[];r.tables.rounds.extent=0;r.independent={basis:"unavailable",metrics:[]};
  const a=await prepare(input("2026-11",r));expect(a.report.find(x=>x.source==="golf")).toMatchObject({status:"prepared",coverage:"unknown"});
  const b=structuredClone(a);b.report.find(x=>x.source==="golf")!.commandId="tampered";await expect(exp(b)).rejects.toThrow("MONTH_COMMAND_MISMATCH");
 });
});

import {describe,it,expect} from "vitest";
import {handleStepDrinkAudit} from "../src/worker/step-drink-audit";
import type {ImportDb,Statement} from "../src/worker/import";
const origin="https://synthetic-uat.invalid";
const enabled={remote:{target:"uat",origin,read:"true"}};
function dbFor(orphan:boolean){
 const statements:{sql:string;args:unknown[]}[]=[];
 const db={prepare(sql:string){const s={sql,args:[] as unknown[],bind(...args:unknown[]){s.args=args;return s;}};statements.push(s);return s as unknown as Statement;},
 batch:async()=>[{results:[]},{results:orphan?[{bad:1}]:[]}]} as unknown as ImportDb;
 return {db,statements};
}
describe("D audit index fail-closed",()=>{
 it("checks owner-scoped orphan drink item rows even without a date and rejects flagged integrity",async()=>{
  const {db,statements}=dbFor(true);
  const res=await handleStepDrinkAudit(new Request(origin+"/api/step-drink-audit/index?kind=drink&from=2025-01-01&to=2025-01-30",{headers:{"Sec-Fetch-Site":"same-origin"}}),db,"owner",enabled,enabled);
  expect(res.status).toBe(503);
  expect(statements[1].sql).toContain("FROM drink_day_batch_rows r WHERE r.owner_id=? AND NOT EXISTS");
  expect(statements[1].args).toEqual(["owner","2025-01-01","2025-01-30","owner"]);
 });
 it("rejects incomplete snapshot, orphan rows and overflow without partial output",async()=>{
  const op="d3720000-0000-4000-8000-000000000001";
  const query=(kind:string)=>new Request(origin+"/api/step-drink-audit/operation?kind="+kind+"&operationId="+op,{headers:{"Sec-Fetch-Site":"same-origin"}});
  const result=(rows:unknown[])=>({results:rows});
  const cases:[string,unknown][]=[
   ["step",[]],["step",[result([]),result([{steps:0}])]],
   ["step",[result([{operation_id:op}]),result(Array.from({length:8},()=>({steps:0})))]],
   ["drink",[result([]),result([{cups:null}]),result([]),result([{n:0}])]],
   ["drink",[result([{operation_id:op}]),result(Array.from({length:11},()=>({cups:null}))),result([]),result([{n:0}])]],
   ["drink",[result([{operation_id:op}]),result([]),result(Array.from({length:101},()=>({}))),result([{n:101}])]],
   ["drink",[result([{operation_id:op}]),result([]),result([]),result([{n:101}])]],
   ["drink",[result([{operation_id:op}]),result([]),result([]),{}]]
  ];
  for(const [kind,outputs] of cases){
   const {db}=dbFor(false);db.batch=async()=>outputs as Awaited<ReturnType<ImportDb["batch"]>>;
   const r=await handleStepDrinkAudit(query(kind),db,"owner",enabled,enabled);
   expect(r.status).toBe(503);expect(await r.json()).toEqual({error:"AUDIT_UNVERIFIED"});
   expect(r.headers.get("Cache-Control")).toBe("private, no-store");
  }
 });
 it("rejects cross-owner and malformed query before D1",async()=>{
  const {db,statements}=dbFor(false);
  const req=new Request(origin+"/api/step-drink-audit/index?kind=drink&from=2025-01-01&to=2025-01-30",{headers:{"Sec-Fetch-Site":"same-origin"}});
  expect((await handleStepDrinkAudit(req,db,"other",enabled,enabled)).status).toBe(403);
  expect(statements).toEqual([]);
 });
});

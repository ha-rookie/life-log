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
 it("rejects cross-owner and malformed query before D1",async()=>{
  const {db,statements}=dbFor(false);
  const req=new Request(origin+"/api/step-drink-audit/index?kind=drink&from=2025-01-01&to=2025-01-30",{headers:{"Sec-Fetch-Site":"same-origin"}});
  expect((await handleStepDrinkAudit(req,db,"other",enabled,enabled)).status).toBe(403);
  expect(statements).toEqual([]);
 });
});

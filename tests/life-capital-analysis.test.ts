import {describe,it,expect} from "vitest";
import {aggregateLifeCapital,compareLifeCapital,allocateLifeCapital,type MonthSlot} from "../src/shared/life-capital-analysis";
const row=(month:string,value:number|null,coverage:"complete"|"partial"|"unknown"="complete"):MonthSlot=>({source:"golf",month,revision:1,sourceRevision:1,metrics:[{metric:"rounds",unit:"count",coverage,value}]});
const golf=(year:number,rows:MonthSlot[],limit=12)=>aggregateLifeCapital(year,"2026-03",rows,undefined,limit).find(s=>s.source==="golf")!;
describe("LC4 coverage and allocation",()=>{
 it("closed months, zero and missing, subtotal and absent",()=>{
  const a=golf(2026,[row("2026-01",0)]);expect(a).toMatchObject({value:0,eligible:2,complete:1,unknown:1,absent:1,state:"partial"});
  expect(a.months[1].state).toBe("absent");expect(a.months[2].state).toBe("outside");
  expect(golf(2026,[]).value).toBeNull();expect(golf(2026,[row("2026-01",null,"unknown")]).absent).toBe(1);
  expect(golf(2026,[row("2026-01",4,"partial"),row("2026-02",0)]).value).toBe(4);
 });
 it("rejects duplicate, future and overflow",()=>{
  expect(()=>golf(2026,[row("2026-01",1),row("2026-01",2)])).toThrow("DUPLICATE_ROW");
  expect(()=>golf(2026,[row("2026-03",1)])).toThrow();
  expect(()=>golf(2026,[row("2026-01",Number.MAX_SAFE_INTEGER),row("2026-02",1)])).toThrow("INVALID_SUM");
 });
 it("prior year aligned definitions only, zero baseline, mismatch suppressed",()=>{
  const a=golf(2026,[row("2026-01",2),row("2026-02",1)]),b=golf(2025,[row("2025-01",0),row("2025-02",0)],2);
  expect(compareLifeCapital(a,b)).toBeNull();
  expect(compareLifeCapital(a,b,{id:"v1"},{id:"v1"})).toEqual({delta:3,percent:null});
  expect(compareLifeCapital(a,b,{id:"v1"},{id:"v2"})).toBeNull();
  expect(compareLifeCapital(a,golf(2025,[row("2025-01",0)],2),{id:"v1"},{id:"v1"})).toBeNull();
 });
 it("reconciles primary allocation once, tags not additive, rejects duplicate and mismatch",()=>{
  const r={key:"e1",primary:"work" as const,value:10,tags:["foundation","hobby"],ruleVersion:"v1",evidence:"confirmed" as const};
  const input={unit:"minutes" as const,total:10,complete:true,rows:[r]};
  expect(allocateLifeCapital(input)).toMatchObject({totals:{work:10,foundation:0,hobby:0}});
  expect(allocateLifeCapital({...input,complete:false})).toBeNull();
  expect(()=>allocateLifeCapital({...input,rows:[r,r]})).toThrow("INVALID_ALLOCATION");
  expect(()=>allocateLifeCapital({...input,total:11})).toThrow("UNRECONCILED_ALLOCATION");
 });
});

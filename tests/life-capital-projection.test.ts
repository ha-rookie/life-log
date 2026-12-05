import {describe,it,expect} from "vitest";
import {stageLifeCapital} from "../src/shared/life-capital-projection";
const asOf="2026-06";
const base={version:1,source:"amazon",month:"2026-05",sourceRevision:1,batchId:"synthetic01",expectedRevision:0,metrics:[{metric:"orders",unit:"count",coverage:"partial",value:3}]};
const stage=(b:unknown=base)=>stageLifeCapital(b,asOf,null);
describe("LC-D1 offline projection",()=>{
 it("stages bounded values without mutating input; exact replay",async()=>{
  const a=await stage(),b=await stageLifeCapital(base,asOf,a.projection);
  expect(a.status).toBe("staged");expect(a.projection.revision).toBe(1);
  expect(a.projection.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(b.status).toBe("replay");expect(b.projection).toBe(a.projection);
  expect(base.expectedRevision).toBe(0);expect(Object.isFrozen(a.projection.metrics[0])).toBe(true);
 });
 it("keeps explicit zero, partial and unknown distinct",async()=>{
  for(const [coverage,value] of [["complete",0],["partial",2],["unknown",null]]){
   const a=await stage({...base,metrics:[{metric:"orders",unit:"count",coverage,value}]});
   expect(a.projection.metrics[0]).toMatchObject({coverage,value});
  }
  for(const [coverage,value] of [["unknown",0],["partial",0],["complete",null],["complete",-1],["complete",1.2]]){
   await expect(stage({...base,metrics:[{metric:"orders",unit:"count",coverage,value}]})).rejects.toThrow("INVALID_METRIC");
  }
 });
 it("rejects stale, conflicting or wrong projection; preserves prior",async()=>{
  const a=(await stage()).projection;
  await expect(stageLifeCapital({...base,metrics:[{...base.metrics[0],value:4}]},asOf,a)).rejects.toThrow("BATCH_CONFLICT");
  await expect(stageLifeCapital({...base,batchId:"synthetic02",sourceRevision:2},asOf,a)).rejects.toThrow("STALE_REVISION");
  await expect(stageLifeCapital({...base,batchId:"synthetic02",expectedRevision:1},asOf,a)).rejects.toThrow("STALE_SOURCE");
  await expect(stageLifeCapital({...base,source:"rakuten"},asOf,a)).rejects.toThrow("WRONG_PROJECTION");
  const next=await stageLifeCapital({...base,batchId:"synthetic02",expectedRevision:1,sourceRevision:2},asOf,a);
  expect(next.projection.revision).toBe(2);expect(a.revision).toBe(1);
 });
 it("rejects extra fields, sources, invalid months, duplicate or wrong metric/unit",async()=>{
  for(const b of [{...base,owner:"forbidden"},{...base,source:"__proto__"},{...base,month:"2026-06"},{...base,month:"2026-13"},{...base,metrics:[]},{...base,metrics:[{...base.metrics[0],metric:"outflow_yen",unit:"yen"}]},{...base,metrics:[{...base.metrics[0],unit:"yen"}]}]){
   await expect(stage(b)).rejects.toThrow();
  }
 });
 it("registry order gives identical digest; attendance metrics are separate",async()=>{
  const metrics=[{metric:"work_minutes",unit:"minutes",coverage:"complete",value:600},{metric:"overtime_minutes",unit:"minutes",coverage:"unknown",value:null}];
  const b={...base,source:"attendance",metrics};
  const a=await stage(b),c=await stage({...b,metrics:[...metrics].reverse()});
  expect(a.projection.digest).toBe(c.projection.digest);
  expect(a.projection.metrics[1].value).toBeNull();
  await expect(stage({...b,metrics:[metrics[0],metrics[0]]})).rejects.toThrow("INVALID_METRIC");
 });
});

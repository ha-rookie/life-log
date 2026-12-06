import {it,expect} from "vitest";
import {observeMasterChanges,decodeToolOperation} from "../scripts/life-capital-tool-operation.mjs";
import {LC_REGISTRY} from "../src/shared/life-capital-projection";
const before="2026-11-01T00:00:00.000Z",after="2026-11-30T00:00:00.000Z",asOf="2026-12";
const meta=(modifiedTime=before,ref="synthetic-private-ref")=>({ref,modifiedTime});
const fixture=()=>({version:1,sources:Object.keys(LC_REGISTRY).map(source=>({source,previous:meta(),current:meta(),impact:null}))});
const row=(v,source)=>v.sources.find(x=>x.source===source);
const get=(v,source)=>observeMasterChanges(v,asOf).report.find(x=>x.source===source);
it("reports all distinct observation states without exposing source references or claiming unchanged content",()=>{
 const v=fixture();row(v,"amazon").current=null;row(v,"rakuten").previous=null;
 row(v,"travel").current=meta(after,"synthetic-replacement");
 row(v,"golf").previous=meta(after);row(v,"kobo").current=meta(after);
 const r=observeMasterChanges(v,asOf);
 expect(r.report).toHaveLength(9);
 expect(["household","amazon","rakuten","travel","golf","kobo"].map(s=>get(v,s).status)).toEqual(["same_stamp","metadata_unavailable","baseline_required","reference_changed","stamp_regressed","changed_scope_unknown"]);
 expect(r.report.every(x=>x.closedMonths.length===0)).toBe(true);
 expect(JSON.stringify(r)).not.toMatch(/synthetic-private-ref|synthetic-replacement|modifiedTime/);
});
it("requires explicit complete reviewed month scope; defers open month",()=>{
 const v=fixture(),r=row(v,"dining");r.current=meta(after);
 r.impact={basis:"reviewed_change_scope",before,after,months:["2026-11","2026-10","2026-12"],complete:true};
 expect(get(v,"dining")).toEqual({source:"dining",status:"changed_scope_reviewed",closedMonths:["2026-10","2026-11"],deferredMonths:["2026-12"]});
 expect(get(v,"uber").status).toBe("same_stamp");
 for(const patch of [{before:after},{complete:false},{months:["2027-01"]},{months:["2026-11","2026-11"]}]){
  const x=structuredClone(v);Object.assign(row(x,"dining").impact,patch);
  expect(()=>observeMasterChanges(x,asOf)).toThrow("INVALID_MASTER_IMPACT");
 }
});
it("rejects missing/duplicate source and invalid metadata",()=>{
 const v=fixture();v.sources.pop();expect(()=>observeMasterChanges(v,asOf)).toThrow("INVALID_MASTER_OBSERVATION");
 const d=fixture();d.sources[0].source=d.sources[1].source;expect(()=>observeMasterChanges(d,asOf)).toThrow("INVALID_MASTER_OBSERVATION");
 const m=fixture();m.sources[0].current.modifiedTime="not-a-stamp";expect(()=>observeMasterChanges(m,asOf)).toThrow("INVALID_MASTER_OBSERVATION");
});
const decode=v=>decodeToolOperation(JSON.stringify({version:1,...v}));
it("unified operation accepts strict plan and explicit confirmation only",()=>{
 expect(decode({action:"plan",request:{},candidateName:"candidate-synthetic-001.json"}).action).toBe("plan");
 const c={action:"confirm",requestId:"synthetic-request",source:"golf",basis:{},basisDigest:"a".repeat(64),confirmed:true};
 expect(decode(c).action).toBe("confirm");
 expect(()=>decode({...c,confirmed:false})).toThrow("INVALID_TOOL_OPERATION");
 const {confirmed,...without}=c;expect(()=>decode(without)).toThrow("INVALID_TOOL_OPERATION");
 expect(decode({...without,action:"receipt"}).action).toBe("receipt");
});
it("rejects extra fields, unknown actions, path traversal and invalid generation/digest",()=>{
 for(const v of [{action:"__proto__"},{action:"status",requestId:"synthetic-id",autoConfirm:true},{action:"plan",request:{},candidateName:"../candidate-synthetic.json"},{action:"prepare",requestId:"synthetic-id",expectedGeneration:-1,candidateName:"candidate-synthetic.json"},{action:"receipt",requestId:"synthetic-id",source:"golf",basis:{},basisDigest:"bad"}])expect(()=>decode(v)).toThrow("INVALID_TOOL_OPERATION");
});

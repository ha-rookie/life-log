import {describe,expect,it} from "vitest";
import {candidateState,editCandidateSteps,parseStepCandidates} from "../src/shared/step-image-candidates";
const today="2026-01-02";
const raw=(rows:unknown[])=>JSON.stringify({version:1,source:"screenshot_transcription",rows});
const parse=(rows:unknown[])=>parseStepCandidates(raw(rows),today,true);
describe("screenshot structured preview only",()=>{
 it("retains zero/null and year crossing, distinguishes current day",()=>{
   const rows=parse([{date:"2025-12-31",steps:0,weekday:"水"},{date:"2026-01-01",steps:null,weekday:"木"},{date:today,steps:42,weekday:"金"}]);
   expect(rows.map(x=>x.steps)).toEqual([0,null,42]);
   expect(rows.map(x=>candidateState(x,today))).toEqual(["candidate","unknown","incomplete"]);
 });
 it("rejects dates, weekday, duplicate, unknown fields and bad numeric types",()=>{
   const row={date:"2026-01-01",steps:12};
   for(const invalid of [{...row,date:"2026-02-30"},{...row,date:"2026-01-03"},{...row,date:"01-01"},{...row,weekday:"月"},{...row,steps:"12"},{...row,steps:-1},{...row,steps:1.2},{...row,steps:1000001},{...row,owner:"fake"},{date:row.date}]){
     expect(()=>parse([invalid])).toThrow();
   }
   expect(()=>parse([row,row])).toThrow();expect(()=>parse([])).toThrow();
   expect(()=>parse(Array.from({length:8},()=>row))).toThrow();
   expect(()=>parseStepCandidates(raw([row]),today,false)).toThrow();
   expect(()=>parseStepCandidates(" ".repeat(8193),today,true)).toThrow();
   expect(()=>parseStepCandidates(JSON.stringify({version:1,source:"fit",rows:[row]}),today,true)).toThrow();
 });
 it("corrects bounded steps, never turns a blank into zero",()=>{
   const row={date:"2026-01-01",steps:12};
   expect(editCandidateSteps(row,"").steps).toBeNull();
   expect(editCandidateSteps(row,"0").steps).toBe(0);
   expect(()=>editCandidateSteps(row,"1000001")).toThrow();
   expect(()=>editCandidateSteps(row,"1e3")).toThrow();
 });
});
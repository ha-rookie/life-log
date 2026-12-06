import {describe,it,expect} from "vitest";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {captureSheetTableFromJson} from "../src/worker/life-capital-sheet-capture";
import {prepareSourceHandoffFromJson} from "../src/worker/life-capital-source-handoff";
const now="2026-12-03T00:00:00.000Z",month="2026-11";
const review={kind:"played",statuses:[],basis:"source_evidence",identity:{basis:"reviewed_reference",anchor:"synthetic-stable-round",occurrence:"event"},allowNew:true,classification:null};
const row=["2026-11-05","synthetic-course",90];
function fixture(){
 return {version:1,source:"golf",table:"rounds",sheetName:"Synthetic rounds",header:COUNT_HEADERS.golf.rounds,headerRow:1,gridRows:6,gridColumns:8,mode:"display_text",snapshotBefore:now,snapshotAfter:now,scope:"whole_grid",pages:[
 {startRow:2,endRow:3,requestedRange:"A2:H3",returnedRange:"'Synthetic rounds'!A2:H3",modifiedTime:now,responseComplete:true,values:[row,[]]},
 {startRow:4,endRow:6,requestedRange:"A4:H6",returnedRange:"Synthetic rounds!A4:H6",modifiedTime:now,responseComplete:true,values:[["2026-10-01","other-synthetic-course",92]]}
 ],reviews:[{physicalRow:2,review}]};
}
const capture=(v:unknown)=>captureSheetTableFromJson(JSON.stringify(v));
describe("LC4 native range capture",()=>{
 it("converts contiguous full-width range responses, omits only fully blank rows and attaches reviews",async()=>{
  const p=capture(fixture());expect(p.report).toMatchObject({physicalRowsScanned:5,blankRows:3,logicalRows:2,gridComplete:true});
  expect(p.table).toMatchObject({scope:"whole_table",extent:2,end:"source_end"});
  expect(p.table.pages[0].rows.map(r=>r.review)).toEqual([review,null]);
  const x=await prepareSourceHandoffFromJson(JSON.stringify({version:1,ownerScope:"synthetic_scope",source:"golf",mode:"display_text",snapshot:now,context:{month,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"},tables:{rounds:p.table},identityMap:{version:1,ownerScope:"synthetic_scope",source:"golf",entries:[]},allowNewIdentities:true,independent:{basis:"independent_source_total",metrics:[{metric:"rounds",value:1}]},attendance:null,mutation:null}),"2026-12",now);
  expect(x.report.scopeComplete).toBe(true);expect(x.report.metrics[0].reconciled).toBe(true);
  expect(x.bundle).not.toMatch(/synthetic-stable-round|synthetic-course/);
 });
 it("rejects nonempty undated rows including extra columns outside mapped header",()=>{
  const f=fixture();f.pages[0].values[1]=["","","","","","","","extra"];
  expect(()=>capture(f)).toThrow("CAPTURE_UNDATED_ROW");
 });
 it("rejects gaps, mixed snapshot, incomplete responses and mismatched ranges",()=>{
  for(const patch of [{startRow:5},{modifiedTime:"2026-12-02T00:00:00.000Z"},{responseComplete:false}]){
   const f=fixture();Object.assign(f.pages[1],patch);expect(()=>capture(f)).toThrow("CAPTURE_PAGE_GAP_OR_SNAPSHOT");
  }
  for(const patch of [{returnedRange:"Other!A4:H6"},{requestedRange:"A4:E6"}]){
   const f=fixture();Object.assign(f.pages[1],patch);expect(()=>capture(f)).toThrow("CAPTURE_RANGE_MISMATCH");
  }
 });
 it("whole grid requires terminal extent, bounded capture never declares complete",()=>{
  const f=fixture();f.pages.pop();expect(()=>capture(f)).toThrow("CAPTURE_INCOMPLETE_GRID");
  f.scope="bounded";const p=capture(f);expect(p.table).toMatchObject({extent:null,end:"continuation",scope:"bounded"});expect(p.report.gridComplete).toBe(false);
 });
 it("rejects reviews on blank/unscanned rows and duplicate physical reviews",()=>{
  const f=fixture();f.reviews[0].physicalRow=3;expect(()=>capture(f)).toThrow("CAPTURE_REVIEW_ON_BLANK");
  const b=fixture();b.scope="bounded";b.pages.pop();b.reviews[0].physicalRow=4;expect(()=>capture(b)).toThrow("CAPTURE_UNUSED_REVIEW");
  const d=fixture();d.reviews.push(d.reviews[0]);expect(()=>capture(d)).toThrow("INVALID_CAPTURE_REVIEW");
 });
 it("fully captured empty grid does not fabricate event rows or independent totals",()=>{
  const f=fixture();f.reviews=[];for(const p of f.pages)p.values=[];
  const a=capture(f);expect(a.report).toMatchObject({blankRows:5,logicalRows:0,gridComplete:true});expect(a.table).toMatchObject({extent:0,pages:[]});
 });
});

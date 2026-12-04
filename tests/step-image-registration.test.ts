import {describe,it,expect} from "vitest";
import {parseRegistrationRows,registrationCandidate,validReceipt,validReview} from "../src/client/step-image-registration";
const today="2026-01-03",id="12345678-1234-4123-8123-123456789012";
const raw=(rows:unknown[])=>JSON.stringify({version:1,source:"screenshot_transcription",rows});
describe("A1 UI local registration contract",()=>{
 it("excludes unknown/current/over-limit explicitly; preserves zero and max",()=>{
  const rows=parseRegistrationRows(raw([{date:"2026-01-01",steps:0,weekday:"木"},{date:"2026-01-02",steps:300000},{date:today,steps:1}]),today);
  expect(()=>registrationCandidate(rows,[],today,true)).toThrow();
  expect(()=>registrationCandidate(rows,[today],today,false)).toThrow();
  expect(registrationCandidate(rows,[today],today,true).rows.map(x=>x.steps)).toEqual([0,300000]);
 });
 it("rejects invalid dates, duplicates, source and weekday",()=>{
  for(const rows of [[{date:"2026-01-01",steps:1,weekday:"月"}],[{date:"2026-02-30",steps:1}],[{date:"2026-01-01",steps:1},{date:"2026-01-01",steps:2}],[{date:"2026-01-01",steps:"2"}]])expect(()=>parseRegistrationRows(raw(rows),today)).toThrow();
 });
 it("accepts only matching reviewed rows and verified receipt shape/counts",()=>{
  const c=registrationCandidate([{date:"2026-01-01",steps:0}],[],today,true);
  const review={status:"preview",operationId:id,reviewToken:"1234567890."+"a".repeat(64),rows:[{date:"2026-01-01",steps:0,decision:"inserted",existing:[]}]};
  expect(validReview(review,c)).toBe(true);expect(validReview({...review,rows:[{...review.rows[0],steps:1}]},c)).toBe(false);
  const receipt={status:"confirmed",operationId:id,confirmedAt:"2026-01-03T00:00:00Z",inserted:1,skipped:0,rows:[{date:"2026-01-01",steps:0,decision:"inserted",reason:"new_image",source:"screenshot:steps"}]};
  expect(validReceipt(receipt,id,c)).toBe(true);expect(validReceipt({...receipt,inserted:0},id,c)).toBe(false);expect(validReceipt({...receipt,operationId:"wrong"},id,c)).toBe(false);expect(validReceipt({...receipt,rows:[{...receipt.rows[0],steps:1}]},id,c)).toBe(false);
 });
});
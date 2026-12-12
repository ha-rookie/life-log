import {describe,it,expect} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {FirstHouseholdImport,canConfirm,receiptMatches} from "../src/client/FirstHouseholdImport";
import {prepareBrowserPackage,restoreBrowserPackage} from "../src/client/first-household-browser";
import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS} from "../src/shared/life-capital-master-extractor";
const loc={version:1 as const,source:"household" as const,month:"2026-07" as const,batchId:"lc4_"+"a".repeat(64),receiptDigest:"b".repeat(64)};
const p={status:"ready" as const,basis:{body:{},digest:"c".repeat(64)},receiptLocator:loc,preview:{requestedCoverage:"complete",counts:{confirmed:1,excluded:0,pending:0},reconciliation:{observed:1200,expected:1200,difference:0},diff:{metrics:[]}}};
describe("first household owner UI boundary",()=>{
 it("initial display has no import controls until capability is returned",()=>{
  const html=renderToStaticMarkup(createElement(FirstHouseholdImport,{read:false,write:false}));
  expect(html).toContain("人生資本分析");expect(html).not.toContain("登録を確定する");expect(html).not.toContain('type="file"');
  const enabled=renderToStaticMarkup(createElement(FirstHouseholdImport,{read:true,write:false}));
  expect(enabled).toContain("登録停止・照会可");expect(enabled).toContain("Receiptを照会する");expect(enabled).not.toContain("登録を確定する");
 });
 it("requires read/write, ready preview, private map and locator retention, no attempted resend",()=>{
  const c={read:true,write:true};
  expect(canConfirm(c,p,false,false,true,true)).toBe(true);
  expect(canConfirm(c,p,false,true,true,true)).toBe(false);
  expect(canConfirm(c,p,false,false,false,true)).toBe(false);
  expect(canConfirm(c,p,false,false,true,false)).toBe(false);
  expect(canConfirm(c,p,true,false,true,true)).toBe(false);
  expect(canConfirm({...c,write:false},p,false,false,true,true)).toBe(false);
  expect(canConfirm(c,{...p,status:"duplicate"},false,false,true,true)).toBe(false);
 });
 it("only exact independent current receipt establishes success",()=>{
  const r={...loc,status:"verified",revision:1,currentRevision:1,visibility:"current"};
  expect(receiptMatches(r,loc)).toBe(true);
  for(const v of [{...r,status:"not_found"},{...r,receiptDigest:"d".repeat(64)},{...r,currentRevision:2},{...r,visibility:"superseded"},{...r,month:"2026-08"},null])expect(receiptMatches(v,loc)).toBe(false);
 });
});

describe("Android local first household handoff",()=>{
 const now="2026-12-03T00:00:00.000Z",month="2026-07",native="synthetic-native-id";
 function fixture(){
  const h=HOUSEHOLD_HEADERS,m=HOUSEHOLD_MONTH_HEADERS;
  const row=(header:readonly string[],v:Record<number,string|number>)=>Array.from({length:header.length},(_,i)=>v[i]??null);
  const serial=(day:string)=>(Date.parse(day+"T00:00:00Z")-Date.UTC(1899,11,30))/86400000;
  const table=(header:readonly string[],cells:unknown[],review:unknown)=>({header,scope:"whole_table",snapshotBefore:now,snapshotAfter:now,extent:1,end:"source_end",pages:[{offset:0,snapshot:now,rows:[{cells,review}]}]});
  return {version:1,ownerScope:"synthetic_owner",source:"household",mode:"sheets_serial",snapshot:now,
   context:{month,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"},
   tables:{detail:table(h,row(h,{0:"1",1:serial("2026-07-05"),8:"0",9:native,11:serial(month+"-01"),13:"限定的",21:"1,200"}),
    {kind:"reconciled_outflow",statuses:["限定的"],basis:"owner_confirmed",identity:{basis:"native_id",anchor:native,occurrence:"single"},allowNew:true,classification:null}),
    monthly:table(m,row(m,{0:"2026/07",9:"限定的",10:"費目別分析は参考",12:1200}),{kind:"month_total",statuses:["限定的","費目別分析は参考"],basis:"owner_confirmed",identity:null,allowNew:false,classification:null})},
   identityMap:{version:1,ownerScope:"synthetic_owner",source:"household",entries:[]},allowNewIdentities:true,
   independent:{basis:"independent_source_total",metrics:[{metric:"outflow_yen",value:1200}]},attendance:null,mutation:null};
 }
 it("prepares the exact existing canonical bundle locally, keeps identities in backup only, restores without remint",async()=>{
  const result=await prepareBrowserPackage(JSON.stringify(fixture()),now);
  expect(result.raw).toContain(native);expect(result.bundle).not.toContain(native);
  const restored=await restoreBrowserPackage(result.raw,now);
  expect(restored).toEqual(result);
  const parsed=JSON.parse(result.bundle);
  expect(parsed.body.projection.batch.month).toBe(month);
  expect(parsed.body.summary.reconciliation.difference).toBe(0);
 });
 it("rejects other month, incomplete totals and corrupt backup",async()=>{
  const other=fixture();other.context.month="2026-08";
  await expect(prepareBrowserPackage(JSON.stringify(other),now)).rejects.toThrow("FIRST_SCOPE_ONLY");
  const wrong=fixture();wrong.independent.metrics[0].value=1201;
  await expect(prepareBrowserPackage(JSON.stringify(wrong),now)).rejects.toThrow();
  const result=await prepareBrowserPackage(JSON.stringify(fixture()),now);
  const corrupt=JSON.parse(result.raw);corrupt.digest="0".repeat(64);
  await expect(restoreBrowserPackage(JSON.stringify(corrupt),now)).rejects.toThrow("PRIVATE_ARTIFACT_CORRUPT");
 });
});

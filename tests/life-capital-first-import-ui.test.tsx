import {describe,it,expect} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {FirstHouseholdImport,canConfirm,receiptMatches} from "../src/client/FirstHouseholdImport";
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

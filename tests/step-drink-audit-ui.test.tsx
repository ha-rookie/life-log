import {describe,it,expect} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {collectAudit,StepDrinkAudit} from "../src/client/StepDrinkAudit";
import {MvpFeatures} from "../src/client/MvpFeatures";
const id=(n:number)=>"d3720000-0000-4000-8000-"+String(n).padStart(12,"0");
const items=Array.from({length:21},(_,i)=>({day:"2025-01-01",operationId:id(i)}));
const makeGet=(change=false)=>{let scans=0,ops=0;return async(path:string)=>{
 const u=new URL(path,"https://fixture.invalid");
 if(u.pathname.endsWith("/index")){if(!u.searchParams.has("afterId")){scans++;return {schemaVersion:1,kind:"drink",items:items.slice(0,20),next:items[19]};}
 return {schemaVersion:1,kind:"drink",items:items.slice(20),next:null};}
 const operationId=u.searchParams.get("operationId");ops++;return {schemaVersion:1,kind:"drink",operationId,header:{operation_id:operationId,expected_rows:1},rows:[{cups:change&&ops>21?4:null}],events:[]};
};};
describe("daily-first audit UI",()=>{
 it("enumerates both pages, verifies second reads and preserves unknown",async()=>{
  const result=await collectAudit("drink","2025-01-01","2025-01-30",makeGet(),new AbortController().signal);
  expect(result.operationCount).toBe(21);expect(result.manifest.every(x=>/^[a-f0-9]{64}$/.test(x.sha256))).toBe(true);expect(result.operations[0].rows).toEqual([{cups:null}]);expect(result.notGlobalSnapshot).toBe(true);
 });
 it("rejects changed operation, invalid range and cancelled request",async()=>{
  await expect(collectAudit("drink","2025-01-01","2025-01-30",makeGet(true),new AbortController().signal)).rejects.toThrow("変化");
  await expect(collectAudit("drink","2025-01-01","2025-02-01",makeGet(),new AbortController().signal)).rejects.toThrow("30日");
  const c=new AbortController();c.abort();await expect(collectAudit("drink","2025-01-01","2025-01-30",makeGet(),c.signal)).rejects.toThrow("中断");
 });
 it("rejects inserted/deleted operations during re-enumeration and revoked page access",async()=>{
  for(const mutation of ["insert","delete","revoke"]){
   let scans=0;const base=makeGet();
   const get=async(path:string)=>{
    const u=new URL(path,"https://fixture.invalid");
    if(u.pathname.endsWith("/index")){
     if(!u.searchParams.has("afterId"))scans++;
     if(mutation==="revoke"&&u.searchParams.has("afterId"))throw Error("HTTP 403");
     if(scans===2&&u.searchParams.has("afterId"))return {schemaVersion:1,kind:"drink",items:mutation==="insert"?[items[20],{day:"2025-01-01",operationId:id(22)}]:[],next:null};
    }
    return base(path);
   };
   await expect(collectAudit("drink","2025-01-01","2025-01-30",get,new AbortController().signal)).rejects.toThrow(mutation==="revoke"?"403":"変化");
  }
 });
 it("shows audit and explicit deferred analysis without hiding plan editing",()=>{
  expect(renderToStaticMarkup(createElement(StepDrinkAudit,{step:true,drink:true}))).toContain("監査原本JSONを取得");
  const html=renderToStaticMarkup(createElement(MvpFeatures,{onSaved:()=>{},mode:"analysis",analyticsAvailable:false}));
  expect(html).toContain("長期分析は現在利用停止中");expect(html).toContain("行動計画を登録");expect(html).not.toContain("2期間の体重・生活比較");
 });
});

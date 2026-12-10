import {describe,it,expect} from "vitest";
import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS,ATTENDANCE_HEADERS} from "../src/shared/life-capital-master-extractor";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {normalizeMasterDate,normalizeMasterDuration,normalizeMasterNumber,normalizeMasterValues} from "../src/shared/life-capital-master-values";
import {createImportBundle,createImportBundleFromValuesJson} from "../src/worker/life-capital-import-bundle";
const month="2026-11",now="2026-12-03T00:00:00.000Z",asOf="2026-12",date="2026-11-05";
const serial=(day:string)=>(Date.parse(day+"T00:00:00Z")-Date.UTC(1899,11,30))/86400000;
const context={month,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"};
const count={...context,expectedCount:1};
const table=(header:readonly string[],rows:Record<number,unknown>[])=>({header,rows:rows.map(v=>Array.from({length:Math.max(...Object.keys(v).map(Number))+1},(_,i)=>v[i]??null))});
const d=(table:string,row:number,key:string,kind:string)=>({table,row,key,kind});
const review=(table:string,row:number,kind:string,statuses:(string|null)[],basis="source_evidence")=>({table,row,kind,statuses,basis});
const env=<T,R>(input:T,reviews:R[],mode="sheets_serial",scope="independently_reconciled")=>({version:1,mode,scope,input,reviews});
const h=COUNT_HEADERS;
function household(){
 return env({source:"household",context,detail:table(HOUSEHOLD_HEADERS,[{0:"1",1:serial(date),8:"0",9:"synthetic-private-id",11:serial(month+"-01"),13:"限定的",21:"1,200"}]),monthly:table(HOUSEHOLD_MONTH_HEADERS,[{0:"2026/11",9:"限定的",10:"費目別分析は参考",12:1200}]),decisions:[{id:"synthetic-private-id",key:"opaque_household",kind:"reconciled_outflow"}]},[review("detail",0,"reconciled_outflow",["限定的"],"owner_confirmed"),review("monthly",0,"month_total",["限定的","費目別分析は参考"],"owner_confirmed")]);
}
function golf(){
 return env({source:"golf",context:count,tables:{rounds:table(h.golf.rounds,[{0:serial(date),1:"synthetic-course",2:"90"}])},decisions:[d("rounds",0,"opaque_golf","played")]},[review("rounds",0,"played",[])]);
}
function kobo(){
 return env({source:"kobo",context:count,tables:{items:table(h.kobo.items,[{0:serial(date)+0.5,1:"2026",4:"synthetic-title",7:"有料",8:"synthetic-order"}]),groups:table(h.kobo.groups,[{0:serial(date)+0.5,1:"synthetic-order",2:"1",3:"1",4:"0"}])},decisions:[d("items",0,"opaque_book","purchased_item"),d("groups",0,"opaque_group","group_summary")]},[review("items",0,"purchased_item",["有料"]),review("groups",0,"group_summary",[])]);
}
function dining(){
 return env({source:"dining",context:{...count,coverage:"partial",expectedCount:null},tables:{food:table(h.dining.food,[{0:date+" 12:30",1:"2026",2:"11",3:"synthetic-shop",4:"飲食店",5:"来店推定"}]),all:table(h.dining.all,[{0:date+" 12:30",1:2026,2:11,3:"synthetic-shop",4:"飲食店",5:"来店推定"},{0:date+" 15:00",1:2026,2:11,3:"synthetic-salon",4:"美容院",5:"来店推定"}])},decisions:[d("food",0,"opaque_visit","unverified"),d("all",0,"opaque_visit","unverified"),d("all",1,"opaque_salon","non_food")]},[review("food",0,"unverified",["飲食店","来店推定"],"unresolved"),review("all",0,"unverified",["飲食店","来店推定"],"unresolved"),review("all",1,"non_food",["美容院","来店推定"])],"display_text","bounded_sample");
}
function examples(){
 return [
 household(),
 env({source:"attendance",context,regime:"ordinary",confirmedNoWork:false,table:table(ATTENDANCE_HEADERS,[{2:serial(month+"-01"),3:"2026",4:"11",20:10.5/24,21:160.5/24,22:"160.5"}])},[review("attendance",0,"confirmed_month",[])],"excel_1900"),
 env({source:"amazon",context:count,tables:{official:table(h.amazon.official,[{0:date+" 12:30:00",1:"synthetic-order",2:"synthetic-asin",4:"1",8:"Closed",10:"Shipped"}]),mail:table(h.amazon.mail,[{0:date,1:"通常注文",2:"synthetic-order"}]),returns:table(h.amazon.returns,[{0:"物理返金",1:"2026-12-01 00:00:00",2:"synthetic-order",5:"Completed / Completed"}])},decisions:[d("official",0,"opaque_order","confirmed_order"),d("mail",0,"opaque_order","confirmed_order"),d("returns",0,"opaque_order","return_reference")]},[review("official",0,"confirmed_order",["Closed","Shipped"]),review("mail",0,"confirmed_order",["通常注文"]),review("returns",0,"return_reference",["物理返金","Completed / Completed"])],"display_text"),
 env({source:"rakuten",context:count,tables:{mail:table(h.rakuten.mail,[{0:date,1:"synthetic-order",10:"発送済み",16:"ショップ確認"}])},decisions:[d("mail",0,"opaque_rakuten","confirmed_order")]},[review("mail",0,"confirmed_order",["発送済み","ショップ確認"])],"display_text"),
 env({source:"travel",context:count,tables:{segments:table(h.travel.segments,[{0:date,2:"rail",3:"synthetic-origin",6:"synthetic-dest",21:"利用確認"}])},decisions:[d("segments",0,"opaque_travel","utilized")]},[review("segments",0,"utilized",["利用確認"])],"display_text"),
 dining(),
 env({source:"uber",context:count,tables:{orders:table(h.uber.orders,[{0:date+" 12:30",1:"2026",2:"11",3:"synthetic-shop",6:"通常",7:0}])},decisions:[d("orders",0,"opaque_uber","fulfilled")]},[review("orders",0,"fulfilled",["通常"],"owner_confirmed")],"display_text"),
 kobo(),golf()
 ];
}
const bundle=(v:unknown)=>createImportBundleFromValuesJson(JSON.stringify(v),asOf,now);
describe("LC4 source-value normalization and bundle handoff",()=>{
 it("normalizes all nine actual-format synthetic shapes into existing canonical bundles",async()=>{
  const seen=new Set<string>();
  for(const v of examples()){
   const normalized=normalizeMasterValues(v),raw=await bundle(v);
   expect(raw).toBe(await createImportBundle(normalized,asOf,now));
   const body=JSON.parse(raw).body;
   seen.add(body.projection.batch.source);
   expect(raw).not.toMatch(/synthetic-private-id|synthetic-order|synthetic-shop|synthetic-course|synthetic-title|来店推定/);
   if(normalized.source==="dining")expect(body.projection.batch.metrics[0]).toMatchObject({value:null,coverage:"unknown"});
   if(normalized.source==="household")expect(body.projection.batch.metrics[0].value).toBe(1200);
  }
  expect(seen.size).toBe(9);
 });
 it("date and duration units are explicit, precise and validated",()=>{
  expect(normalizeMasterDate(serial(date),"sheets_serial","day")).toBe(date);
  expect(normalizeMasterDate("2026/11/5","display_text","day")).toBe(date);
  expect(normalizeMasterDate(serial(date)+0.5,"sheets_serial","datetime")).toBe(date+" 12:00:00");
  expect(normalizeMasterDate("2026/11","display_text","month")).toBe(month);
  expect(normalizeMasterDuration(160.5/24,"excel_1900")).toBe("160:30");
  expect(normalizeMasterDuration("160:30:00","display_text")).toBe("160:30");
  expect(normalizeMasterNumber("1,200")).toBe(1200);
  for(const v of ["2026-02-30","2026-11-05T12:30:00Z","2026-11-05 25:00"])expect(()=>normalizeMasterDate(v,"display_text","datetime")).toThrow();
  expect(()=>normalizeMasterDate(serial(date),"display_text","day")).toThrow("INVALID_VALUE_SERIAL");
  expect(()=>normalizeMasterDate(serial(date)+0.5,"sheets_serial","day")).toThrow("UNEXPECTED_VALUE_TIME");
  expect(()=>normalizeMasterDuration(160.5,"display_text")).toThrow("INVALID_VALUE_DURATION");
  expect(()=>normalizeMasterNumber("1,20")).toThrow("INVALID_VALUE_NUMBER");
 });
 it("complete scope and exact source review are mandatory; inferred visits never promoted",async()=>{
  const g=golf();await expect(bundle({...g,scope:"bounded_sample"})).rejects.toThrow("COMPLETE_SCOPE_NOT_CONFIRMED");
  await expect(bundle({...g,reviews:[]})).rejects.toThrow("VALUE_REVIEW_MISMATCH");
  const h=household();await expect(bundle({...h,reviews:[{...h.reviews[0],basis:"source_evidence"},h.reviews[1]]})).rejects.toThrow("COMPLETE_SCOPE_NOT_CONFIRMED");
  const v=dining();const input={...v.input,decisions:v.input.decisions.map(x=>x.key==="opaque_visit"?{...x,kind:"confirmed_food_visit"}:x)};
  const reviews=v.reviews.map(x=>x.kind==="unverified"?{...x,kind:"confirmed_food_visit",basis:"owner_confirmed"}:x);
  await expect(bundle({...v,input,reviews})).rejects.toThrow("INFERRED_VISIT_NOT_CONFIRMED");
 });
 it("blank order identities, inconsistent totals and foreign month cannot silently disappear",async()=>{
  const k=kobo();k.input.tables.items.rows[0][8]=null;await expect(bundle(k)).rejects.toThrow("UNRESOLVED_VALUE_ID");
  const h=household();h.input.monthly.rows[0][12]=999;await expect(bundle(h)).rejects.toThrow("MONTH_NOT_RECONCILED");
  const g=golf();g.input.tables.rounds.rows[0][0]=serial("2026-10-05");await expect(bundle(g)).rejects.toThrow("MASTER_MONTH_MISMATCH");
 });
 it("same opaque identity and canonical bundle across displayed and serial formats",async()=>{
  const a=golf(),b=golf();b.input.tables.rounds.rows[0][0]="2026/11/5";
  expect(await bundle(a)).toBe(await bundle({...b,mode:"display_text"}));
 });
});

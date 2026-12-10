import {describe,it,expect} from "vitest";
import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS,ATTENDANCE_HEADERS} from "../src/shared/life-capital-master-extractor";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {LC_REGISTRY,type Source} from "../src/shared/life-capital-projection";
import {prepareSourceHandoffFromJson,exportHandoffBundle} from "../src/worker/life-capital-source-handoff";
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

type CellTable={header:readonly string[];rows:unknown[][]};
type Review={kind:string;statuses:(string|null)[];basis:string;identity:{basis:string;anchor:string;occurrence:string}|null;allowNew:boolean;classification:null};
type Paged={header:readonly string[];scope:string;snapshotBefore:string;snapshotAfter:string;extent:number|null;end:string;pages:{offset:number;snapshot:string;rows:{cells:unknown[];review:Review|null}[]}[]};
type MapEntry={basis:string;anchor:string;occurrence:string;key:string};
type Input={version:number;ownerScope:string;source:Source;mode:string;snapshot:string;context:Record<string,unknown>;tables:Record<string,Paged>;identityMap:{version:number;ownerScope:string;source:Source;entries:MapEntry[]};allowNewIdentities:boolean;independent:{basis:string;metrics:{metric:string;value:number}[]};attendance:{regime:string;confirmedNoWork:boolean}|null;mutation:null};
function handoff(v:unknown):Input{
 const e=v as {mode:string;input:{source:Source;context:Record<string,unknown>;detail?:CellTable;monthly?:CellTable;table?:CellTable;tables?:Record<string,CellTable>;regime?:string;confirmedNoWork?:boolean;decisions?:{table?:string;row?:number;id?:string;key:string;kind:string}[]};reviews:{table:string;row:number;kind:string;statuses:(string|null)[];basis:string}[]};
 const a=e.input,source=a.source,ctx={...a.context};delete ctx.expectedCount;
 const tabs:Record<string,CellTable>=source==="household"?{detail:a.detail!,monthly:a.monthly!}:source==="attendance"?{attendance:a.table!}:a.tables!;
 const entries:MapEntry[]=[],identityByFixture=new Map<string,MapEntry>(),tables:Record<string,Paged>={};
 for(const [t,tab] of Object.entries(tabs)){
  const rows=tab.rows.map((cells,i)=>{
   const r=e.reviews.find(r=>r.table===t&&r.row===i)!;
   const decision=a.decisions?.find(d=>source==="household"?t==="detail"&&d.id===cells[9]:d.table===t&&d.row===i);
   let id:Review["identity"]=null,allowNew=false;
   if(decision){
    const col=source==="household"?9:source==="amazon"?t==="official"?1:2:source==="rakuten"?1:source==="kobo"?t==="items"?8:1:null;
    const occurrence=source==="household"?"single":source==="amazon"||source==="rakuten"?"order":source==="kobo"?t==="groups"?"group":"item:synthetic-occurrence":"event";
    id={basis:col===null?"reviewed_reference":"native_id",anchor:col===null?"synthetic-ref-"+decision.key:String(cells[col]),occurrence};
    // Fixture-supplied references are stable across duplicate views; no production derivation from row number.
    if(!identityByFixture.has(decision.key)){
     const m={...id,key:"id_"+String(identityByFixture.size+1).padStart(32,"0")};
     identityByFixture.set(decision.key,m);entries.push(m);
    }
   }
   return {cells,review:{kind:r.kind,statuses:r.statuses,basis:r.basis,identity:id,allowNew,classification:null}};
  });
  tables[t]={header:tab.header,scope:"whole_table",snapshotBefore:now,snapshotAfter:now,extent:rows.length,end:"source_end",pages:rows.length?[{offset:0,snapshot:now,rows}]:[]};
 }
 const metrics=Object.keys(LC_REGISTRY[source]).map(metric=>({metric,value:metric==="outflow_yen"?1200:metric==="work_minutes"?9630:metric==="overtime_minutes"?630:1}));
 return {version:1,ownerScope:"synthetic_scope",source,mode:e.mode,snapshot:now,context:ctx,tables,identityMap:{version:1,ownerScope:"synthetic_scope",source,entries},allowNewIdentities:false,independent:ctx.coverage==="complete"?{basis:"independent_source_total",metrics}:{basis:"unavailable",metrics:[]},attendance:source==="attendance"?{regime:a.regime!,confirmedNoWork:a.confirmedNoWork!}:null,mutation:null};
}
const prepare=(v:unknown)=>prepareSourceHandoffFromJson(JSON.stringify(v),asOf,now);
describe("LC4 source handoff complete scope and private identity",()=>{
 it("all nine source families use existing value/bundle path; linked return across month retained",async()=>{
  const seen=new Set<string>();
  for(const v of examples()){
   const p=await prepare(handoff(v));seen.add(p.report.source);
   expect(p.report.scopeComplete).toBe(true);
   expect(p.report.metrics.every(m=>m.coverage==="complete"?m.reconciled===true:m.reconciled===null)).toBe(true);
   expect(await exportHandoffBundle(JSON.stringify(p),asOf,now)).toBe(p.bundle);
   expect(p.bundle).not.toMatch(/synthetic-private-id|synthetic-order|synthetic-shop|synthetic-course|synthetic-title|synthetic-ref-|synthetic_scope/);
   if(p.report.source==="amazon")expect(p.report.tables.find(t=>t.table==="returns")).toMatchObject({inMonth:0,selected:1});
   if(p.report.source==="dining")expect(p.report.metrics[0]).toMatchObject({coverage:"unknown",reconciled:null});
  }
  expect(seen.size).toBe(9);
 });
 it("whole-table scope, terminal extent, exact page continuity and snapshot required",async()=>{
  const g=handoff(golf());
  g.tables.rounds.scope="bounded";
  await expect(prepare(g)).rejects.toThrow("COMPLETE_SCOPE_NOT_CONFIRMED");
  g.tables.rounds.scope="whole_table";g.tables.rounds.end="continuation";await expect(prepare(g)).rejects.toThrow("COMPLETE_SCOPE_NOT_CONFIRMED");
  g.tables.rounds.end="source_end";g.tables.rounds.extent=2;await expect(prepare(g)).rejects.toThrow("SOURCE_EXTENT_MISMATCH");
  g.tables.rounds.extent=1;g.tables.rounds.pages[0].offset=1;await expect(prepare(g)).rejects.toThrow("SOURCE_PAGE_GAP_OR_SNAPSHOT");
  g.tables.rounds.pages[0].offset=0;g.tables.rounds.pages[0].snapshot="2026-12-02T00:00:00.000Z";await expect(prepare(g)).rejects.toThrow("SOURCE_PAGE_GAP_OR_SNAPSHOT");
 });
 it("complete zero requires source extent and independent zero; incomplete no records stays unknown",async()=>{
  const g=handoff(golf());g.tables.rounds.extent=0;g.tables.rounds.pages=[];g.identityMap.entries=[];g.independent.metrics[0].value=0;
  const p=await prepare(g);expect(JSON.parse(p.bundle).body.projection.batch.metrics[0]).toMatchObject({coverage:"complete",value:0});
  g.tables.rounds.scope="bounded";g.tables.rounds.end="unknown";g.tables.rounds.extent=null;g.context.coverage="partial";g.independent={basis:"unavailable",metrics:[]};
  const q=await prepare(g);expect(q.report.scopeComplete).toBe(false);expect(JSON.parse(q.bundle).body.projection.batch.metrics[0]).toMatchObject({coverage:"unknown",value:null});
  g.context.coverage="complete";await expect(prepare(g)).rejects.toThrow("COMPLETE_SCOPE_NOT_CONFIRMED");
 });
 it("independent totals must reconcile, including attendance and household",async()=>{
  for(const v of examples().filter(x=>x.input.source==="attendance"||x.input.source==="household")){
   const x=handoff(v);x.independent.metrics[0].value++;
   await expect(prepare(x)).rejects.toThrow("INDEPENDENT_TOTAL_MISMATCH");
  }
  const g=handoff(golf());g.independent={basis:"unavailable",metrics:[]};await expect(prepare(g)).rejects.toThrow("INDEPENDENT_TOTAL_REQUIRED");
 });
 it("scope extraction counts other months; private map survives reorder and revision",async()=>{
  const g=handoff(golf()),t=g.tables.rounds;
  const r=t.pages[0].rows[0],second=structuredClone(r);
  second.cells[1]="synthetic-course-2";second.review!.identity!.anchor="synthetic-ref-other";
  r.review!.allowNew=true;second.review!.allowNew=true;
  g.identityMap.entries=[];g.allowNewIdentities=true;g.independent.metrics[0].value=2;
  t.extent=3;t.pages=[{offset:0,snapshot:now,rows:[r]},{offset:1,snapshot:now,rows:[{cells:[serial("2026-10-05")],review:null},second]}];
  const p=await prepare(g);expect(p.report.tables[0]).toMatchObject({scanned:3,inMonth:2,selected:2,outOfScope:1,complete:true});
  expect(p.identityMap.entries).toHaveLength(2);expect(p.identityMap.entries.every(e=>/^id_[a-f0-9]{32}$/.test(e.key))).toBe(true);
  g.identityMap=p.identityMap;g.allowNewIdentities=false;r.review!.allowNew=false;second.review!.allowNew=false;
  t.pages=[{offset:0,snapshot:now,rows:[second,r,{cells:[serial("2026-10-05")],review:null}]}];
  const reordered=await prepare(g);expect(reordered.bundle).toBe(p.bundle);
  g.context.expectedRevision=1;g.context.sourceRevision=2;
  const revised=await prepare(g);expect(revised.identityMap).toEqual(p.identityMap);
  g.identityMap.entries=[];await expect(prepare(g)).rejects.toThrow("PRIOR_IDENTITY_MAP_REQUIRED");
 });
 it("missing identity, mismatched native IDs and map conflicts cannot become new records",async()=>{
  const g=handoff(golf());g.identityMap.entries=[];await expect(prepare(g)).rejects.toThrow("UNRESOLVED_STABLE_ID");
  const k=handoff(kobo());k.tables.items.pages[0].rows[0].cells[8]=null;await expect(prepare(k)).rejects.toThrow("NATIVE_ID_MISMATCH");
  const a=handoff(golf());a.identityMap.entries.push({...a.identityMap.entries[0],anchor:"synthetic-ref-conflict"});await expect(prepare(a)).rejects.toThrow("IDENTITY_MAP_CONFLICT");
  const b=handoff(golf());b.identityMap.ownerScope="other";await expect(prepare(b)).rejects.toThrow("INVALID_IDENTITY_MAP");
 });
 it("export rejects tampered bundle; map is never exported",async()=>{
  const p=await prepare(handoff(golf())),b=JSON.parse(p.bundle);b.body.projection.extra="synthetic-private-value";
  await expect(exportHandoffBundle(JSON.stringify({...p,bundle:JSON.stringify(b)}),asOf,now)).rejects.toThrow();
  expect(await exportHandoffBundle(JSON.stringify(p),asOf,now)).toBe(p.bundle);
 });
});

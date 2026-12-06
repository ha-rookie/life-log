import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS,ATTENDANCE_HEADERS} from "./life-capital-master-extractor";
import {COUNT_HEADERS,type CountSource} from "./life-capital-count-extractor";
import type {MonthlyImportInput} from "../worker/life-capital-monthly-import";
export type ValueMode="display_text"|"sheets_serial"|"excel_1900";
type Basis="source_evidence"|"owner_confirmed"|"unresolved";
export type ValueReview=Readonly<{table:string;row:number;kind:string;statuses:readonly (string|null)[];basis:Basis}>;
export type MasterValueEnvelope=Readonly<{version:1;mode:ValueMode;scope:"bounded_sample"|"independently_reconciled";input:MonthlyImportInput;reviews:readonly ValueReview[]}>;
const rec=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
const exact=(x:unknown,k:readonly string[])=>rec(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.prototype.hasOwnProperty.call(x,y));
const blank=(v:unknown)=>v===null||v===undefined||v==="";
const modes=["display_text","sheets_serial","excel_1900"];
const fail=(code:string):never=>{throw Error(code)};
const pad=(n:number)=>String(n).padStart(2,"0");
function validDay(y:number,m:number,d:number){
 if(y<2000||y>2099||m<1||m>12||d<1||d>31)fail("INVALID_VALUE_DATE");
 const s=y+"-"+pad(m)+"-"+pad(d);
 if(new Date(s+"T00:00:00.000Z").toISOString().slice(0,10)!==s)fail("INVALID_VALUE_DATE");
 return s;
}
/** Explicit source epoch; numeric dates are never interpreted as unix timestamps. */
export function normalizeMasterDate(v:unknown,mode:ValueMode,kind:"day"|"month"|"datetime"):string{
 let date:string,seconds=0,hadTime=false;
 if(typeof v==="number"){
  if(mode==="display_text"||!Number.isFinite(v)||v<36526||v>=73051)fail("INVALID_VALUE_SERIAL");
  const s=v*86400,rounded=Math.round(s);
  if(Math.abs(s-rounded)>0.001)fail("INVALID_VALUE_SERIAL_PRECISION");
  const dt=new Date(Date.UTC(1899,11,30)+rounded*1000);
  date=validDay(dt.getUTCFullYear(),dt.getUTCMonth()+1,dt.getUTCDate());seconds=dt.getUTCHours()*3600+dt.getUTCMinutes()*60+dt.getUTCSeconds();hadTime=seconds!==0;
 }else{
  if(typeof v!=="string")return fail("INVALID_VALUE_DATE");
  const m=/^(20\d{2})([-/])(\d{1,2})(?:\2(\d{1,2}))?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\+09:00)?)?$/.exec(v);
  if(!m||(!m[4]&&kind!=="month")||(!m[4]&&m[5]))return fail("INVALID_VALUE_DATE");
  date=validDay(Number(m[1]),Number(m[3]),Number(m[4]??1));
  if(m[5]){const h=Number(m[5]),min=Number(m[6]),sec=Number(m[7]??0);if(h>23||min>59||sec>59)fail("INVALID_VALUE_DATE");seconds=h*3600+min*60+sec;hadTime=true}
 }
 if(kind==="month"){if(date.slice(8)!=="01"||seconds!==0||hadTime)fail("INVALID_VALUE_MONTH");return date.slice(0,7)}
 if(kind==="day"){if(seconds!==0||hadTime)fail("UNEXPECTED_VALUE_TIME");return date}
 return hadTime?date+" "+pad(Math.floor(seconds/3600))+":"+pad(Math.floor(seconds/60)%60)+":"+pad(seconds%60):date;
}
export function normalizeMasterNumber(v:unknown,decimal=false):number|null{
 if(blank(v))return null;
 let n:unknown=v;
 if(typeof v==="string"){
  if(!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v))fail("INVALID_VALUE_NUMBER");
  n=Number(v.replaceAll(",",""));
 }
 if(typeof n!=="number"||!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER||(!decimal&&!Number.isSafeInteger(n)))return fail("INVALID_VALUE_NUMBER");
 return n;
}
export function normalizeMasterDuration(v:unknown,mode:ValueMode):string|null{
 if(blank(v))return null;
 if(typeof v==="number"){
  if(mode==="display_text"||!Number.isFinite(v)||v<0)fail("INVALID_VALUE_DURATION");
  const minutes=v*1440,n=Math.round(minutes);
  if(!Number.isSafeInteger(n)||Math.abs(minutes-n)>0.00001||n>5999999)fail("INVALID_VALUE_DURATION");
  return Math.floor(n/60)+":"+pad(n%60);
 }
 if(typeof v!=="string")return fail("INVALID_VALUE_DURATION");
 const m=/^(\d{1,5}):([0-5]\d)(?::00)?$/.exec(v);
 if(!m)return fail("INVALID_VALUE_DURATION");
 return Number(m[1])+":"+m[2];
}
type MutableTable={header:unknown[];rows:unknown[][]};
function table(v:unknown,header:readonly string[]):MutableTable{
 if(!exact(v,["header","rows"])||!rec(v)||!Array.isArray(v.header)||JSON.stringify(v.header)!==JSON.stringify(header)||!Array.isArray(v.rows)||v.rows.length>10000)fail("INVALID_MASTER_HEADER_OR_SHAPE");
 const x=v as {header:unknown[];rows:unknown[]};
 const rows=x.rows.map(r=>{
  if(!Array.isArray(r)||r.length>header.length||r.length===0||r.every(blank)||r.some(c=>!blank(c)&&!["string","number","boolean"].includes(typeof c)))return fail("INVALID_MASTER_HEADER_OR_SHAPE");
  return Array.from({length:header.length},(_,i)=>blank(r[i])?null:r[i]);
 });
 return {header:[...header],rows};
}
function status(r:unknown[],cols:readonly number[]){
 return cols.map(i=>{const v=r[i];if(blank(v))return null;if(typeof v!=="string"||v.length>120||v.trim()!==v)return fail("INVALID_VALUE_STATUS");return v});
}
const unresolvedKinds=new Set(["unverified","unreconciled","return_unresolved"]);
function sourceEvidence(source:string,t:string,kind:string,values:readonly (string|null)[],row:unknown[]){
 const [a,b]=values;
 if(source==="household")return a==="限定的"&&(t==="monthly"?kind==="month_total":kind==="reconciled_outflow"||kind==="transfer"||kind==="atm_withdrawal"||kind==="settlement_duplicate");
 if(source==="attendance")return kind==="confirmed_month"&&row[20]!==null&&row[21]!==null;
 if(source==="amazon")return t==="official"?kind==="confirmed_order"&&a==="Closed"&&b==="Shipped":t==="mail"?kind==="confirmed_order"&&a==="通常注文":kind==="return_reference"&&["物理返金","デジタル返品"].includes(a??"")&&["Completed / Completed","Customer Return Complete / Unwanted"].includes(b??"");
 if(source==="rakuten")return kind==="confirmed_order"&&["発送済み","注文確認"].includes(a??"")&&["ショップ確認","楽天注文確認"].includes(b??"");
 if(source==="travel")return kind==="utilized"&&a==="利用確認";
 if(source==="dining")return kind==="non_food"&&t==="all"&&["美容・サロン","美容院"].includes(a??"");
 if(source==="kobo")return t==="groups"?kind==="group_summary":kind==="purchased_item"&&a==="有料";
 if(source==="golf")return kind==="played"&&typeof row[2]==="number"&&Number.isSafeInteger(row[2])&&row[2]>0;
 // Normal-order label alone does not certify Uber fulfillment.
 return false;
}
/** Source-side conversion only. Review assertions are trusted caller evidence, not authentication. */
export function normalizeMasterValues(raw:unknown):MonthlyImportInput{
 if(!exact(raw,["version","mode","scope","input","reviews"])||!rec(raw)||raw.version!==1||!modes.includes(String(raw.mode))||!(raw.scope==="bounded_sample"||raw.scope==="independently_reconciled")||!rec(raw.input)||!Array.isArray(raw.reviews)||raw.reviews.length>20000)fail("INVALID_VALUE_ENVELOPE");
 const a=structuredClone(raw.input) as Record<string,unknown>,mode=raw.mode as ValueMode,c=a.context;
 if(!rec(c)||typeof c.month!=="string"||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(c.month)||!["complete","partial","unknown"].includes(String(c.coverage)))fail("INVALID_COUNT_CONTEXT");
 if(c.coverage==="complete"&&raw.scope!=="independently_reconciled")fail("COMPLETE_SCOPE_NOT_CONFIRMED");
 const source=a.source;
 if(typeof source!=="string")return fail("INVALID_VALUE_SOURCE");
 const keys=source==="household"?["source","context","detail","monthly","decisions"]:source==="attendance"?["source","context","table","regime","confirmedNoWork"]:["source","context","tables","decisions"];
 if(Object.prototype.hasOwnProperty.call(a,"mutation"))keys.push("mutation");
 if(!exact(a,keys))fail("INVALID_VALUE_SOURCE");
 const reviews=new Map<string,ValueReview>();
 for(const v of raw.reviews){
  if(!exact(v,["table","row","kind","statuses","basis"])||!rec(v)||typeof v.table!=="string"||!Number.isSafeInteger(v.row)||Number(v.row)<0||typeof v.kind!=="string"||!Array.isArray(v.statuses)||v.statuses.some(x=>x!==null&&typeof x!=="string")||!["source_evidence","owner_confirmed","unresolved"].includes(String(v.basis)))fail("INVALID_VALUE_REVIEW");
  const k=v.table+":"+v.row;if(reviews.has(k))fail("DUPLICATE_VALUE_REVIEW");reviews.set(k,v as unknown as ValueReview);
 }
 const apply=(t:string,i:number,r:unknown[],kind:string,cols:readonly number[])=>{
  const k=t+":"+i,v=reviews.get(k),observed=status(r,cols);
  if(!v||v.kind!==kind||JSON.stringify(v.statuses)!==JSON.stringify(observed))return fail("VALUE_REVIEW_MISMATCH");
  if(v.basis==="unresolved"&&!unresolvedKinds.has(kind))fail("UNRESOLVED_VALUE_STATUS");
  if(v.basis==="source_evidence"&&!sourceEvidence(source,t,kind,observed,r))fail("VALUE_STATUS_REQUIRES_CONFIRMATION");
  if(source==="dining"&&observed[1]==="来店推定"&&kind==="confirmed_food_visit")fail("INFERRED_VISIT_NOT_CONFIRMED");
  if(c.coverage==="complete"&&(v.basis==="unresolved"||(source==="household"&&observed.includes("限定的")&&v.basis!=="owner_confirmed")))fail("COMPLETE_SCOPE_NOT_CONFIRMED");
  reviews.delete(k);
 };
 const date=(r:unknown[],i:number,k:"month"|"day"|"datetime")=>{r[i]=normalizeMasterDate(r[i],mode,k)};
 const num=(r:unknown[],i:number,decimal=false)=>{r[i]=normalizeMasterNumber(r[i],decimal)};
 const identity=(r:unknown[],i:number)=>{if(typeof r[i]!=="string"||blank(r[i])||String(r[i]).trim()!==r[i])fail("UNRESOLVED_VALUE_ID")};
 if(source==="household"){
  const d=table(a.detail,HOUSEHOLD_HEADERS),m=table(a.monthly,HOUSEHOLD_MONTH_HEADERS);
  if(!Array.isArray(a.decisions))fail("INVALID_MASTER_DECISION");
  const decisions=new Map(a.decisions.map(v=>[v.id,v.kind]));
  d.rows.forEach((r,i)=>{date(r,1,"day");date(r,11,"month");[0,8,21].forEach(j=>num(r,j));identity(r,9);const k=decisions.get(r[9]);if(typeof k!=="string")fail("UNMAPPED_MASTER_ROW");apply("detail",i,r,k,[13])});
  m.rows.forEach((r,i)=>{date(r,0,"month");num(r,12);apply("monthly",i,r,"month_total",[9,10])});
  a.detail=d;a.monthly=m;
 }else if(source==="attendance"){
  const t=table(a.table,ATTENDANCE_HEADERS);
  if(typeof a.confirmedNoWork!=="boolean")fail("INVALID_MASTER_DECISION");
  if(a.confirmedNoWork&&raw.scope!=="independently_reconciled")fail("NO_WORK_SCOPE_NOT_CONFIRMED");
  t.rows.forEach((r,i)=>{date(r,2,"month");num(r,3);num(r,4);r[20]=normalizeMasterDuration(r[20],mode);r[21]=normalizeMasterDuration(r[21],mode);num(r,22,true);apply("attendance",i,r,a.confirmedNoWork?"confirmed_no_work":r[20]===null&&r[21]===null?"unverified":"confirmed_month",[])});
  a.table=t;
 }else{
  if(!Object.prototype.hasOwnProperty.call(COUNT_HEADERS,source)||!rec(a.tables)||!Array.isArray(a.decisions))fail("INVALID_VALUE_SOURCE");
  const headers:Readonly<Record<string,readonly string[]>>=COUNT_HEADERS[source as CountSource];
  if(JSON.stringify(Object.keys(a.tables).sort())!==JSON.stringify(Object.keys(headers).sort()))fail("INVALID_MASTER_TABLES");
  const decisions=new Map(a.decisions.map(v=>[v.table+":"+v.row,v.kind]));
  const tables:Record<string,MutableTable>={};
  for(const [t,h] of Object.entries(headers)){
   const q=table(a.tables[t],h);
   q.rows.forEach((r,i)=>{
    const k=decisions.get(t+":"+i);if(typeof k!=="string")fail("UNMAPPED_MASTER_ROW");
    date(r,source==="amazon"&&t==="returns"?1:0,source==="golf"||source==="travel"||source==="rakuten"||source==="amazon"&&t==="mail"?"day":"datetime");
    let cols:readonly number[]=[];
    if(source==="amazon"){identity(r,t==="official"?1:2);if(t==="official"){identity(r,2);num(r,4);cols=[8,10]}else cols=t==="mail"?[1]:[0,5]}
    if(source==="rakuten"){identity(r,1);cols=[10,16]}
    if(source==="travel")cols=[21];
    if(source==="dining"||source==="uber"){num(r,1);num(r,2);cols=source==="dining"?[4,5]:[6]}
    if(source==="kobo"){identity(r,t==="items"?8:1);if(t==="items"){num(r,1);cols=[7]}else [2,3,4].forEach(j=>num(r,j))}
    if(source==="golf"&&!blank(r[2]))num(r,2);
    apply(t,i,r,k,cols);
   });
   tables[t]=q;
  }
  a.tables=tables;
 }
 if(reviews.size)fail("UNUSED_VALUE_REVIEW");
 return a as unknown as MonthlyImportInput;
}

import {LC_REGISTRY,type Source,type Metric} from "./life-capital-projection";
export type MonthSlot=Readonly<{source:Source;month:string;revision:number;sourceRevision:number;metrics:readonly Metric[]}>;
export type Series=Readonly<{source:Source;metric:string;unit:Metric["unit"];value:number|null;eligible:number;complete:number;partial:number;unknown:number;absent:number;state:"complete"|"partial"|"unknown";months:readonly Readonly<{month:string;state:"complete"|"partial"|"unknown"|"absent"|"outside";value:number|null}>[]}>;
export const SOURCES=Object.keys(LC_REGISTRY) as Source[];
export const isMonth=(v:unknown):v is string=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
export const isYear=(v:unknown):v is number=>typeof v==="number"&&Number.isInteger(v)&&v>=2000&&v<=2099;
export const monthKeys=(year:number)=>Array.from({length:12},(_,i)=>year+"-"+String(i+1).padStart(2,"0"));
export function checkedAdd(a:number,b:number){const n=a+b;if(!Number.isSafeInteger(n)||n<0)throw Error("INVALID_SUM");return n}
export function aggregateLifeCapital(year:number,asOf:string,rows:readonly MonthSlot[],month?:string,limit=12):readonly Series[]{
 if(!isYear(year)||!isMonth(asOf)||year>Number(asOf.slice(0,4))||!Number.isInteger(limit)||limit<1||limit>12||
 (month!==undefined&&(!isMonth(month)||!month.startsWith(year+"-")||month>=asOf)))throw Error("INVALID_PERIOD");
 const keys=monthKeys(year),allowed=new Set(keys.filter(m=>m<asOf)),seen=new Map<string,MonthSlot>();
 if(rows.length>108)throw Error("INVALID_ROWS");
 for(const r of rows){
  if(!SOURCES.includes(r.source)||!allowed.has(r.month)||!Number.isSafeInteger(r.revision)||r.revision<1||!Number.isSafeInteger(r.sourceRevision)||r.sourceRevision<1)throw Error("INVALID_ROW");
  const k=r.source+":"+r.month;if(seen.has(k))throw Error("DUPLICATE_ROW");
  const registry:Readonly<Record<string,Metric["unit"]>>=LC_REGISTRY[r.source];
  if(r.metrics.length!==Object.keys(registry).length||new Set(r.metrics.map(m=>m.metric)).size!==r.metrics.length)throw Error("INVALID_METRIC");
  for(const m of r.metrics){
   if(!Object.prototype.hasOwnProperty.call(registry,m.metric)||m.unit!==registry[m.metric]||!["complete","partial","unknown"].includes(m.coverage)||
    (m.coverage==="unknown"?m.value!==null:typeof m.value!=="number"||!Number.isSafeInteger(m.value)||m.value<0||(m.coverage==="partial"&&m.value===0)))throw Error("INVALID_METRIC");
  }
  seen.set(k,r);
 }
 return Object.freeze(SOURCES.flatMap(source=>Object.entries(LC_REGISTRY[source]).map(([metric,unit])=>{
  let complete=0,partial=0,unknown=0,absent=0,eligible=0,total=0,observed=0;
  const months=keys.map((key,i)=>{
   if(!allowed.has(key)||i>=limit||(month!==undefined&&key!==month))return {month:key,state:"outside" as const,value:null};
   eligible++;
   const row=seen.get(source+":"+key),m=row?.metrics.find(x=>x.metric===metric);
   if(!m){absent++;unknown++;return {month:key,state:"absent" as const,value:null}}
   if(m.coverage==="complete")complete++;else if(m.coverage==="partial")partial++;else unknown++;
   if(m.value!==null){total=checkedAdd(total,m.value);observed++}
   return {month:key,state:m.coverage,value:m.value};
  });
  const state:Series["state"]=observed===0?"unknown":complete===eligible?"complete":"partial";
  return Object.freeze({source,metric,unit,value:observed?total:null,eligible,complete,partial,unknown,absent,state,months:Object.freeze(months)});
 })));
}
export type Definition=Readonly<{id:string;regime?:string}>;
export function compareLifeCapital(now:Series,prior:Series,nowDef?:Definition,priorDef?:Definition){
 const nowMonths=now.months.filter(m=>m.state!=="outside").map(m=>m.month.slice(5)).join(",");
 const priorMonths=prior.months.filter(m=>m.state!=="outside").map(m=>m.month.slice(5)).join(",");
 const a=now.months.find(m=>m.state!=="outside"),b=prior.months.find(m=>m.state!=="outside");
 if(!a||!b||Number(a.month.slice(0,4))-Number(b.month.slice(0,4))!==1||nowMonths!==priorMonths||now.eligible!==prior.eligible||
 now.source!==prior.source||now.metric!==prior.metric||now.unit!==prior.unit||now.state!=="complete"||prior.state!=="complete"||now.value===null||prior.value===null||
 !nowDef?.id||nowDef.id!==priorDef?.id||(now.metric==="overtime_minutes"&&(!nowDef.regime||nowDef.regime!==priorDef.regime)))return null;
 const delta=now.value-prior.value;
 return Object.freeze({delta,percent:prior.value===0?null:delta/prior.value*100});
}
export const DOMAINS=["work","home","hobby","foundation","unclassified"] as const;
type Domain=typeof DOMAINS[number];
type AllocationRow=Readonly<{key:string;primary:Domain;value:number;tags:readonly string[];ruleVersion:string;evidence:"confirmed"}>;
export function allocateLifeCapital(input:Readonly<{unit:"yen"|"minutes";total:number|null;complete:boolean;rows:readonly AllocationRow[]}>){
 if(!["yen","minutes"].includes(input.unit))throw Error("INVALID_UNIT");
 if(!input.complete||input.total===null)return null;
 if(!Number.isSafeInteger(input.total)||input.total<0||input.rows.length>10000)throw Error("INVALID_TOTAL");
 const keys=new Set<string>(),totals:Record<Domain,number>={work:0,home:0,hobby:0,foundation:0,unclassified:0};let sum=0;
 for(const r of input.rows){
  if(typeof r.key!=="string"||!(/^[A-Za-z0-9_-]{1,80}$/).test(r.key)||keys.has(r.key)||!DOMAINS.includes(r.primary)||r.evidence!=="confirmed"||
   typeof r.ruleVersion!=="string"||!r.ruleVersion||r.ruleVersion.length>80||!Array.isArray(r.tags)||r.tags.length>20||r.tags.some(t=>typeof t!=="string"||t.length>80)||
   !Number.isSafeInteger(r.value)||r.value<0)throw Error("INVALID_ALLOCATION");
  keys.add(r.key);sum=checkedAdd(sum,r.value);totals[r.primary]=checkedAdd(totals[r.primary],r.value);
 }
 if(sum!==input.total)throw Error("UNRECONCILED_ALLOCATION");
 return Object.freeze({unit:input.unit,total:sum,totals:Object.freeze(totals)});
}

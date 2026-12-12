import {aggregateLifeCapital,allocateLifeCapital,compareLifeCapital,type Series,type Definition,type MonthSlot,monthKeys,isMonth,isYear,SOURCES} from "./life-capital-analysis";
import type {Source} from "./life-capital-projection";
export type VerifiedAllocation=NonNullable<ReturnType<typeof allocateLifeCapital>>;
type Identity=Readonly<{source:Source;month:string;revision:number;sourceRevision:number}>;
export type VerifiedSlot=(Identity&Readonly<{state:"verified";metrics:MonthSlot["metrics"];sourceAsOf:string;definitions:Readonly<Record<string,Definition>>;allocation:VerifiedAllocation|null}>)|(Identity&Readonly<{state:"legacy_numeric_only"|"acceptance_unavailable"}>);
export type VerifiedPeriod=Readonly<{asOf:string;year:number;month?:string;source?:Source;slots:readonly VerifiedSlot[];evidence:Readonly<{queryCount:number;selectedRows:number;provenanceBytes:number;verification?:"accepted_at_write";compactBytes?:number}>}>;
export type VerifiedPanelState={kind:"unavailable"|"loading"|"error"|"stale"}|{kind:"ready";model:VerifiedPeriod};
export function verifiedMonthSlots(model:VerifiedPeriod):readonly MonthSlot[]{
 return model.slots.filter((s):s is Extract<VerifiedSlot,{state:"verified"}>=>s.state==="verified").map(s=>({source:s.source,month:s.month,revision:s.revision,sourceRevision:s.sourceRevision,metrics:s.metrics}));
}
/** A period is comparable only with verified complete definitions in every selected month. */
export function verifiedDefinition(model:VerifiedPeriod,source:Source,metric:string,month?:string):Definition|undefined{
 if(!isMonth(model.asOf)||!isYear(model.year)||!SOURCES.includes(source)||model.source&&model.source!==source||model.month&&model.month!==month)return undefined;
 const keys=monthKeys(model.year).filter(m=>m<model.asOf&&(!month||m===month));if(!keys.length)return undefined;
 let result:Definition|undefined;
 for(const key of keys){
  const matching=model.slots.filter(s=>s.source===source&&s.month===key);if(matching.length!==1)return undefined;
  const slot=matching[0];if(slot.state!=="verified"||slot.metrics.find(m=>m.metric===metric)?.coverage!=="complete")return undefined;
  const d=slot.definitions[metric];if(!d?.id||metric==="overtime_minutes"&&!d.regime)return undefined;
  if(result&&JSON.stringify(result)!==JSON.stringify(d))return undefined;result=d;
 }
 return result;
}
/** Allocation sums only verified, reconciled, complete months of the same source and unit. */
export function verifiedAllocation(model:VerifiedPeriod,source:"household"|"attendance",month?:string):VerifiedAllocation|null{
 if(model.source&&model.source!==source||model.month&&model.month!==month)return null;
 const metric=source==="household"?"outflow_yen":"work_minutes";
 if(!verifiedDefinition(model,source,metric,month))return null;
 const keys=monthKeys(model.year).filter(m=>m<model.asOf&&(!month||m===month));let total=0;
 const totals={work:0,home:0,hobby:0,foundation:0,unclassified:0};
 const unit=source==="household"?"yen":"minutes";
 for(const key of keys){
  const s=model.slots.find(v=>v.source===source&&v.month===key);
  if(s?.state!=="verified"||!s.allocation||s.allocation.unit!==unit)return null;
  total+=s.allocation.total;if(!Number.isSafeInteger(total)||total<0)return null;
  for(const k of Object.keys(totals) as (keyof typeof totals)[]){totals[k]+=s.allocation.totals[k];if(!Number.isSafeInteger(totals[k])||totals[k]<0)return null}
 }
 if(Object.values(totals).reduce((a,b)=>a+b,0)!==total)return null;
 return Object.freeze({unit,total,totals:Object.freeze(totals)});
}
export function verifiedSeries(model:VerifiedPeriod){
 return aggregateLifeCapital(model.year,model.asOf,verifiedMonthSlots(model),model.month);
}

/** Explicitly aligned closed periods; no comparisons of partial, missing, or differently defined observations. */
export function compareVerifiedPeriods(current:VerifiedPeriod,prior:VerifiedPeriod,relation:"previous_month"|"prior_year"){
 if(current.asOf!==prior.asOf||current.source!==prior.source)return [];
 const selected=current.month;
 if(relation==="previous_month"){
  if(!selected||!prior.month)return [];
  const index=(m:string)=>Number(m.slice(0,4))*12+Number(m.slice(5))-1;
  if(index(selected)-index(prior.month)!==1)return [];
 }else if(current.year-prior.year!==1||!!selected!==!!prior.month||selected&&selected.slice(5)!==prior.month?.slice(5))return [];
 const now=verifiedSeries(current),limit=now[0]?.eligible??0;if(!limit)return [];
 const trimmed:VerifiedPeriod=selected?prior:{...prior,asOf:limit===12?String(prior.year+1)+"-01":prior.year+"-"+String(limit+1).padStart(2,"0"),slots:prior.slots.filter(s=>Number(s.month.slice(5))<=limit)};
 const old=verifiedSeries(trimmed);
 const metric=(s:Series)=>s.source+":"+s.metric;
 return now.flatMap(s=>{
  const p=old.find(x=>metric(x)===metric(s));if(!p)return [];
  const d=verifiedDefinition(current,s.source,s.metric,selected),e=verifiedDefinition(trimmed,p.source,p.metric,trimmed.month);
  if(!d||!e||JSON.stringify(d)!==JSON.stringify(e)||s.state!=="complete"||p.state!=="complete"||s.value===null||p.value===null||s.eligible!==p.eligible)return [];
  const cmp=relation==="prior_year"?compareLifeCapital(s,p,d,e):{delta:s.value-p.value,percent:p.value===0?null:(s.value-p.value)/p.value*100};
  return cmp?[{source:s.source,metric:s.metric,unit:s.unit,...cmp}]:[];
 });
}

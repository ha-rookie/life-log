import {buildAnalysisMetrics,type MetricInput,type MetricLifestyleRow,type MetricDrinkRow} from "./analysis-metrics";
import {groupDateBatches,resolveDateEvidence,type DateBatch} from "./drink-day-evidence";
import {pureAlcoholGrams} from "./drink-measures";
import {jstDay,parseDay} from "./weight-trend";
import {normalizePatch,type Plan} from "./drink-day-optional-details";
export type LifeRow=MetricLifestyleRow&{drink_cups:number|null};
export type OptionalRow={local_day:string;plan_json:string|null;mood_before:number|null;mood_after:number|null;control_rating:number|null;hangover:number|null;next_day_impact:number|null};
export type OutingRow={local_day:string;enjoyment:number|null};
type Input=Omit<MetricInput,"lifestyles">&{lifestyles:readonly LifeRow[];dateOnly:readonly DateBatch[];optional:readonly OptionalRow[];outings:readonly OutingRow[]};
type CupResolver=(rows:LifeRow[],drinks:MetricDrinkRow[],batches:DateBatch[])=>{state:string;cups:number|null};
type Reason="missing"|"partial"|"conflict";
type Value={value:number|null;reason:Reason|null};
const known=(value:number):Value=>({value,reason:null});
const unknown=(reason:Reason):Value=>({value:null,reason});
const DAY=86400000;
const date=(n:number)=>new Date(n).toISOString().slice(0,10);
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isFinite(v);
const round=(n:number)=>Math.round((n+Number.EPSILON)*100)/100;
const median=(xs:number[])=>{if(!xs.length)return null;const a=[...xs].sort((x,y)=>x-y),i=Math.floor(a.length/2);return round(a.length%2?a[i]:(a[i-1]+a[i])/2)};
function group<T>(rows:readonly T[],key:(row:T)=>string){const m=new Map<string,T[]>();for(const row of rows){const k=key(row);let a=m.get(k);if(!a){a=[];m.set(k,a)}a.push(row)}return m}
function coverage(values:Value[]){const pairs=values.flatMap(v=>v.value===null?[]:[v.value]);return {eligible:values.length,observed:pairs.length,missing:values.filter(v=>v.reason==="missing").length,partial:values.filter(v=>v.reason==="partial").length,conflict:values.filter(v=>v.reason==="conflict").length,median:pairs.length>=5?median(pairs):null}}
function comparison(a:Value[],b:Value[]){const left=coverage(a),right=coverage(b),qualified=left.observed>=5&&right.observed>=5;return {qualified,left:{...left,median:qualified?left.median:null},right:{...right,median:qualified?right.median:null}}}
const precedences=["before_known_timed","not_before_known_timed","unknown"] as const;
type Precedence=typeof precedences[number];
function timedInstant(s:unknown):number|null{
 if(typeof s!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(s)||parseDay(s.slice(0,10))===null)return null;
 const n=Date.parse(s);return Number.isFinite(n)?n:null;
}
function precedence(day:string,recordedAt:unknown,rows:MetricDrinkRow[],l:LifeRow[],b:DateBatch[],conflict:boolean,unassigned:boolean):Precedence{
 const at=timedInstant(recordedAt);
 if(at===null||new Date(at).toISOString()!==recordedAt||jstDay(at)!==day||conflict||unassigned)return "unknown";
 const alcohol=rows.filter(x=>x.alcohol===1);
 const times=alcohol.map(x=>timedInstant(x.observed_at));
 if(alcohol.some(x=>!Number.isSafeInteger(x.cups)||x.cups<=0)||times.some(x=>x===null))return "unknown";
 if(times.some(x=>x!==null&&x<=at))return "not_before_known_timed";
 if(!times.length||l.some(x=>x.drinking_presence===1||x.drinking_presence===null&&x.drink_cups!==null&&x.drink_cups>0)||b.some(x=>x.projection?.active!==false&&(x.state==="drank"||x.projection?.sourceChanged===true||x.projection?.coverage==="unresolved")))return "unknown";
 return "before_known_timed";
}
const rating=(v:number|null,min:number,max:number)=>v!==null&&(!Number.isInteger(v)||v<min||v>max)?null:v;
export function buildCrossAnalysis(input:Input,from:string,to:string,resolveCups:CupResolver){
 const start=parseDay(from),end=parseDay(to);
 if(start===null||end===null||![7,28,90].includes((end-start)/DAY+1)||!Array.isArray(input.dateOnly))throw Error("RANGE");
 const count=(end-start)/DAY+1,days=Array.from({length:count},(_,i)=>date(start+i*DAY));
 const inRange=(d:string)=>d>=from&&d<=to;
 const life=group(input.lifestyles,x=>x.local_day),timed=group(input.drinks.filter(x=>Number.isFinite(Date.parse(x.observed_at))),x=>jstDay(Date.parse(x.observed_at))),batches=groupDateBatches(input.dateOnly);
 const unassigned=input.drinks.some(x=>x.alcohol===1&&!Number.isFinite(Date.parse(x.observed_at)));
 const opt=new Map<string,OptionalRow>();
 for(const row of input.optional){if(!inRange(row.local_day)||opt.has(row.local_day))throw Error("OPTIONAL");opt.set(row.local_day,row)}
 const events=group(input.outings.filter(x=>inRange(x.local_day)),x=>x.local_day);
 // Use the existing canonical daily projection, in bounded 28-day windows, not separate DB reads.
 const canonical=new Map<string,ReturnType<typeof buildAnalysisMetrics>["daily"][number]>();
 for(let i=27;i<count+27;i+=28){const last=days[Math.min(i,count-1)];for(const d of buildAnalysisMetrics(input,last).daily)if(inRange(d.day))canonical.set(d.day,d)}
 const daily=days.map(day=>{
  const l=life.get(day)??[],t=timed.get(day)??[],b=batches.get(day)??[],alcohol=t.filter(x=>x.alcohol===1);
  const e=resolveDateEvidence(b,alcohol.reduce((n,x)=>n+x.cups,0),l);
  const c=resolveCups(l,t,b);
  const presence=new Set(l.filter(x=>x.drinking_presence===0||x.drinking_presence===1).map(x=>x.drinking_presence));
  const declaredCounts=new Set(l.flatMap(x=>x.drink_cups===null?[]:[x.drink_cups]));
  const invalid=alcohol.some(x=>!Number.isSafeInteger(x.cups)||x.cups<=0)||[...declaredCounts].some(x=>!Number.isSafeInteger(x)||x<0);
  const conflict=e.conflict||c.state==="conflict"||presence.size>1||declaredCounts.size>1||invalid||
   presence.has(0)&&alcohol.length>0||presence.has(1)&&[...declaredCounts].some(x=>alcohol.reduce((n,r)=>n+r.cups,0)>x);
  const status=conflict?"conflict":c.state==="none"?"no":c.state==="recorded"||c.state==="unknown-cups"?"yes":"unknown";
  const cups=conflict?unknown("conflict"):status==="unknown"?unknown("missing"):c.cups===null?unknown("partial"):known(c.cups);
  const g=alcohol.map(x=>pureAlcoholGrams({cups:x.cups,volumeMl:x.volume_ml,abvPct:x.abv_pct,alcohol:x.alcohol}));
  // CSV aggregate presence cannot prove that timed rows account for every gram.
  const grams=conflict?unknown("conflict"):status==="no"?known(0):status==="unknown"?unknown("missing"):
   presence.has(1)||e.aggregate||!e.fullyQuantified||e.unknownCount>0||g.some(x=>x===null)||(!alcohol.length&&!e.yes)
    ?unknown("partial"):known(round(g.reduce<number>((n,v)=>n+(v??0),0)+e.enteredG));
  const o=opt.get(day);let plan:Plan|null=null,planPrecedence:Precedence="unknown";
  if(o?.plan_json){const raw=JSON.parse(o.plan_json);const parsed=normalizePatch({plan:{unit:raw.unit,quantity:raw.quantity,timing:raw.timing}});if(!parsed?.plan)throw Error("PLAN");plan=parsed.plan;if(plan.timing==="prospective")planPrecedence=precedence(day,raw.recordedAt,t,l,b,conflict,unassigned)}
  const ratings=(events.get(day)??[]).map(x=>rating(x.enjoyment,1,5));
  const rated=ratings.filter((x):x is number=>x!==null);
  const ratingMean=ratings.length&&rated.length===ratings.length?rated.reduce((n,v)=>n+v,0)/rated.length:null;
  const metric=canonical.get(day),next=canonical.get(date(parseDay(day)!+DAY));
  const moodBefore=rating(o?.mood_before??null,1,5),moodAfter=rating(o?.mood_after??null,1,5);
  const value=(x:number|null|undefined)=>finite(x)?known(x):unknown("missing");
  return {status,cups,grams,plan,planPrecedence,ratings,ratingMean,
   moodChange:value(moodBefore!==null&&moodAfter!==null?moodAfter-moodBefore:null),
   control:value(rating(o?.control_rating??null,1,5)),hangover:value(rating(o?.hangover??null,0,3)),impact:value(rating(o?.next_day_impact??null,0,3)),
   nextSteps:value(next?.steps),nextWeightDelta:value(finite(metric?.weightKg)&&finite(next?.weightKg)?round(next.weightKg-metric.weightKg):null)};
 });
 const planGroups=(["cups","g"] as const).flatMap(unit=>(["unknown","retrospective"] as const).map(timing=>{
  const selected=daily.filter(d=>d.plan?.unit===unit&&d.plan.timing===timing);
  return {unit,timing,...coverage(selected.map(d=>{const actual=unit==="cups"?d.cups:d.grams;return actual.value===null?actual:known(round(actual.value-d.plan!.quantity))}))};
 }));
 const prospectiveGroups=(["cups","g"] as const).flatMap(unit=>precedences.map(precedence=>{
  const selected=daily.filter(d=>d.plan?.unit===unit&&d.plan.timing==="prospective"&&d.planPrecedence===precedence);
  return {unit,precedence,...coverage(selected.map(d=>{const actual=unit==="cups"?d.cups:d.grams;return actual.value===null?actual:known(round(actual.value-d.plan!.quantity))}))};
 }));
 const allRatings=daily.flatMap(d=>d.ratings),rated=allRatings.filter((x):x is number=>x!==null);
 const lower=daily.filter(d=>d.ratingMean!==null&&d.ratingMean<4),higher=daily.filter(d=>d.ratingMean!==null&&d.ratingMean>=4);
 const yes=daily.filter(d=>d.status==="yes"),no=daily.filter(d=>d.status==="no");
 const outcomes=(["moodChange","control","hangover","impact","nextSteps","nextWeightDelta"] as const).map(metric=>{
  // Most recent completed source day cannot have a completed next-day outcome.
  const objective=metric==="nextSteps"||metric==="nextWeightDelta";
  const candidates=objective?daily.slice(0,-1):daily;
  return {metric,outside:objective?1:0,drinkingStatusMissing:candidates.filter(d=>d.status==="unknown").length,
   drinkingStatusConflict:candidates.filter(d=>d.status==="conflict").length,
   ...comparison(candidates.filter(d=>d.status==="yes").map(d=>d[metric]),candidates.filter(d=>d.status==="no").map(d=>d[metric]))};
 });
 return {version:2,from,to,timezone:"Asia/Tokyo",days:count,minimumPairs:5,
  drinking:{yes:yes.length,no:no.length,unknown:daily.filter(d=>d.status==="unknown").length,conflict:daily.filter(d=>d.status==="conflict").length,cups:coverage(daily.map(d=>d.cups)),enteredGrams:coverage(daily.map(d=>d.grams))},
  plan:{unrecordedDays:daily.filter(d=>!d.plan).length,groups:planGroups,prospectiveGroups},
  outings:{recordedEvents:allRatings.length,ratedEvents:rated.length,missingRatings:allRatings.length-rated.length,distribution:[1,2,3,4,5].map(score=>({score,count:rated.filter(x=>x===score).length})),daysWithRecordedEvents:daily.filter(d=>d.ratings.length>0).length,allRatedDays:lower.length+higher.length,partialRatingDays:daily.filter(d=>d.ratings.length>0&&d.ratingMean===null).length,
    ratingVolume:{lowerThan4VsAtLeast4:{cups:comparison(lower.map(d=>d.cups),higher.map(d=>d.cups)),enteredGrams:comparison(lower.map(d=>d.grams),higher.map(d=>d.grams))}}},
  outcomes,monthly:"separate_existing_LC4",disclaimer:"観測された記録量と本人の主観の記述的比較です。欠測は0ではありません。純アルコール量は入力容量・度数による計算のみ。因果、診断、安全量、リスク相殺、将来予測ではありません。"};
}

import {readC2Snapshot} from "./drink-day-effective";
import {groupDateBatches,resolveDateEvidence,type DateBatch} from "../shared/drink-day-evidence";
import {buildWeightTrend,jstDay,parseDay,type Measurement} from "../shared/weight-trend";
import {isFitSource} from "./steps-trend";
type Stmt={bind(...args:unknown[]):Stmt;all<T>():Promise<{results:T[]}>};
export type MonthDb={prepare(sql:string):Stmt;batch(stmts:Stmt[]):Promise<unknown[]>};
type Step={local_day:string;steps:number|null;source_id:string};
type Lifestyle={local_day:string;drinking_presence:number|null;drink_cups:number|null;lunch_kind:string|null;dinner_kind:string|null;late_meal:0|1|null;source_id:string};
type Drink={observed_at:string;alcohol:0|1;cups:number};
type Outing={local_day:string};
const DAY=86400000,CAP=10000,headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers});
const rank=(s:string)=>isFitSource(s)?0:s.startsWith("manual:")?1:s==="screenshot:steps"?2:9;
function group<T>(rows:T[],key:(r:T)=>string){const result=new Map<string,T[]>();for(const r of rows){const k=key(r);const old=result.get(k)??[];old.push(r);result.set(k,old);}return result;}
function chooseField<T>(rows:Lifestyle[],f:(r:Lifestyle)=>T|null):{value:T|null;conflict:boolean}{
 const observed=rows.filter(x=>f(x)!==null);
 const manual=observed.filter(x=>x.source_id.startsWith("manual:"));
 const chosen=manual.length?manual:observed;
 const values=[...new Set(chosen.map(f))];return {value:values.length===1?values[0]:null,conflict:values.length>1};
}
export function drinkStatus(rows:Pick<Lifestyle,"drinking_presence"|"drink_cups">[],drinks:{observed_at:string;alcohol:number;cups:number}[],batches:DateBatch[]=[]){
 const timedCups=drinks.filter(x=>x.alcohol===1).reduce((n,x)=>n+x.cups,0);
 const daily=rows.filter(x=>x.drinking_presence===0||x.drinking_presence===1);
 const presence=[...new Set(daily.map(x=>x.drinking_presence))];
 const counts=[...new Set(daily.map(x=>x.drink_cups).filter(x=>x!==null))];
 const dailyCups=counts.length===1?counts[0]:null;
 if(batches.length){const e=resolveDateEvidence(batches,timedCups,rows);const extra={dateOnlyKnownCups:e.knownCups,dateOnlyUnknownCount:e.unknownCount,dateOnlyConflict:e.conflict};if(e.conflict)return {state:"conflict",cups:null,timedCups,dailyCups,...extra};if(e.aggregate){if(presence.length>1||counts.length>1||dailyCups!==null&&timedCups>dailyCups)return {state:"conflict",cups:null,timedCups,dailyCups,...extra,dateOnlyConflict:true};const cups=dailyCups===null||e.unknownCount?null:dailyCups+e.knownCups;return {state:cups===null?"unknown-cups":"recorded",cups,timedCups,dailyCups,...extra};}if(e.yes)return {state:e.unknownCount?"unknown-cups":"recorded",cups:e.unknownCount?null:timedCups+e.knownCups,timedCups,dailyCups,...extra};if(e.none)return {state:"none",cups:0,timedCups,dailyCups,...extra};}

 const conflict=presence.length>1||counts.length>1||presence.includes(0)&&timedCups>0||(presence.includes(1)&&dailyCups!==null&&timedCups>dailyCups);
 if(conflict)return {state:"conflict",cups:null,timedCups,dailyCups};
 if(presence.includes(0))return {state:"none",cups:0,timedCups,dailyCups};
 if(presence.includes(1)){
   if(dailyCups!==null)return {state:"recorded",cups:dailyCups,timedCups,dailyCups};
   return {state:"unknown-cups",cups:null,timedCups,dailyCups};
 }
 return timedCups>0?{state:"recorded",cups:timedCups,timedCups,dailyCups}:{state:"unobserved",cups:null,timedCups,dailyCups};
}
export async function handleRecordMonth(req:Request,db:MonthDb,owner:string,now=Date.now(),c2=false):Promise<Response>{
 if(owner!=="owner")return reply({error:"FORBIDDEN"},403);
 if(req.method!=="GET")return reply({error:"METHOD"},405);
 const q=new URL(req.url).searchParams,month=q.get("month");
 if(q.size!==1||!month||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith("0000"))return reply({error:"MONTH"},400);
 const from=month+"-01",start=parseDay(from),today=jstDay(now);
 if(start===null)return reply({error:"MONTH"},400);
 const days=Array.from({length:31},(_,i)=>new Date(start+i*DAY).toISOString().slice(0,10)).filter(d=>d.startsWith(month+"-")&&d<=today);
 const through=days.at(-1)??null;
 if(!through)return reply({version:1,month,through,days:[]});
 const min=Math.floor(Date.parse(from+"T00:00:00+09:00")/1000),max=Math.floor(Date.parse(through+"T00:00:00+09:00")/1000)+86400;
 try{
 const statements=[
 db.prepare("SELECT id,measured_at,weight_kg,source_kind,source_id,anomaly_flag FROM body_measurements WHERE owner_id=? AND unixepoch(measured_at)>=? AND unixepoch(measured_at)<? ORDER BY measured_at,id LIMIT 10001").bind(owner,min,max),
 db.prepare("SELECT local_day,steps,source_id FROM activity_daily WHERE owner_id=? AND local_day>=? AND local_day<=? ORDER BY local_day,source_id,id LIMIT 10001").bind(owner,from,through),
 db.prepare("SELECT local_day,drinking_presence,drink_cups,lunch_kind,dinner_kind,late_meal,source_id FROM lifestyle_days WHERE owner_id=? AND local_day>=? AND local_day<=? ORDER BY local_day,source_id LIMIT 10001").bind(owner,from,through),
 db.prepare("SELECT observed_at,alcohol,cups FROM drink_entries WHERE owner_id=? AND unixepoch(observed_at)>=? AND unixepoch(observed_at)<? ORDER BY observed_at,id LIMIT 10001").bind(owner,min,max),
 db.prepare("SELECT local_day FROM outings WHERE owner_id=? AND local_day>=? AND local_day<=? ORDER BY local_day,id LIMIT 10001").bind(owner,from,through)];
 const snapshot=c2?await readC2Snapshot(db,owner,from,through,statements):null;
 const result=(snapshot?snapshot.extra:await db.batch(statements)) as [{results:Measurement[]},{results:Step[]},{results:Lifestyle[]},{results:Drink[]},{results:Outing[]}];
 if(result.length!==5||result.some(x=>!Array.isArray(x.results)))throw Error("RESULT");
 if(result.some(x=>x.results.length>CAP))return reply({error:"TOO_MANY"},422);
 const batches=groupDateBatches(snapshot?.dateOnly??[]);
 const weights=buildWeightTrend(result[0].results,from,through).days;
 const step=group(result[1].results,x=>x.local_day),life=group(result[2].results,x=>x.local_day),drink=group(result[3].results,x=>jstDay(Date.parse(x.observed_at))),out=group(result[4].results,x=>x.local_day);
 return reply({version:1,month,through,days:days.map((day,i)=>{
 const w=weights[i],s=(step.get(day)??[]).filter(x=>x.steps!==null&&Number.isSafeInteger(x.steps)&&x.steps>=0&&rank(x.source_id)<9).sort((a,b)=>rank(a.source_id)-rank(b.source_id))[0];
 const l=life.get(day)??[],lunch=chooseField(l,x=>x.lunch_kind),dinner=chooseField(l,x=>x.dinner_kind),late=chooseField(l,x=>x.late_meal);
 return {day,weight:w.weightKg===null?null:{kg:w.weightKg,source:w.source},steps:s?{value:s.steps,source:s.source_id}:null,meals:{lunch:lunch.value,dinner:dinner.value,late:late.value,conflict:lunch.conflict||dinner.conflict||late.conflict},drinks:drinkStatus(l,drink.get(day)??[],batches.get(day)??[]),outings:out.get(day)?.length??0};
 })});
 }catch{return reply({error:"DATA_UNAVAILABLE"},503);}
}

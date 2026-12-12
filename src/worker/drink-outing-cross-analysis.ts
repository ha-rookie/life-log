import {readC2Snapshot} from "./drink-day-effective";
import {drinkStatus} from "./record-month";
import {buildCrossAnalysis,type LifeRow,type OptionalRow,type OutingRow} from "../shared/drink-outing-cross-analysis";
import type {MetricBodyRow,MetricStepRow,MetricDrinkRow} from "../shared/analysis-metrics";
import {jstDay,parseDay} from "../shared/weight-trend";
import {localHost} from "./step-drink-capabilities";
import {optionalDrinkCapabilities,type OptionalRemote} from "./drink-day-optional-details";
type Db=Parameters<typeof readC2Snapshot>[0];
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers});
export async function handleDrinkOutingAnalysis(req:Request,db:Db,owner:string,local:string|undefined,c2:boolean,passkey:boolean,now=Date.now(),remote?:OptionalRemote){
 const u=new URL(req.url);
 if(owner!=="owner"||!passkey||(!(local==="true"&&localHost(u))&&!optionalDrinkCapabilities(req,remote).read)||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!=="drink-outing-analysis-v1")return reply({error:"FORBIDDEN"},403);
 if(req.method!=="GET")return reply({error:"METHOD"},405);
 if(!c2)return reply({error:"C2_UNAVAILABLE"},503);
 const q=u.searchParams,n=q.get("days");
 if(q.size!==1||!n||!["7","28","90"].includes(n))return reply({error:"RANGE"},400);
 const end=parseDay(jstDay(now))!-86400000,from=new Date(end-(Number(n)-1)*86400000).toISOString().slice(0,10),to=new Date(end).toISOString().slice(0,10);
 const min=Math.floor(Date.parse(from+"T00:00:00+09:00")/1000),max=Math.floor(Date.parse(to+"T00:00:00+09:00")/1000)+86400;
 try{
  const statements=[
   db.prepare("SELECT id,measured_at,source_id,source_kind,anomaly_flag,weight_kg,body_fat_pct,skeletal_muscle_pct,bmi,visceral_fat_level,bone_mass_kg,basal_metabolism_kcal FROM body_measurements WHERE owner_id=? AND unixepoch(measured_at)>=? AND unixepoch(measured_at)<? ORDER BY measured_at,id LIMIT 10001").bind(owner,min,max),
   db.prepare("SELECT local_day,steps,source_id FROM activity_daily WHERE owner_id=? AND local_day>=? AND local_day<=? ORDER BY local_day,source_id,id LIMIT 10001").bind(owner,from,to),
   db.prepare("SELECT local_day,drinking_presence,drink_cups,source_id FROM lifestyle_days WHERE owner_id=? AND local_day>=? AND local_day<=? ORDER BY local_day,source_id LIMIT 10001").bind(owner,from,to),
   db.prepare("SELECT observed_at,drink_kind,drink_variant,source_id,alcohol,cups,volume_ml,abv_pct FROM drink_entries WHERE owner_id=? AND unixepoch(observed_at)>=? AND unixepoch(observed_at)<? ORDER BY observed_at,id LIMIT 10001").bind(owner,min,max),
   db.prepare("SELECT local_day,plan_json,mood_before,mood_after,control_rating,hangover,next_day_impact FROM drink_day_optional_details WHERE owner_id=? AND local_day>=? AND local_day<=? ORDER BY local_day LIMIT 10001").bind(owner,from,to),
   db.prepare("SELECT local_day,enjoyment FROM outings WHERE owner_id=? AND source_id='manual:outing' AND local_day>=? AND local_day<=? ORDER BY local_day LIMIT 10001").bind(owner,from,to)
  ];
  const snap=await readC2Snapshot(db,owner,from,to,statements);
  const [b,s,l,d,o,e]=snap.extra as [{results:MetricBodyRow[]},{results:MetricStepRow[]},{results:LifeRow[]},{results:MetricDrinkRow[]},{results:OptionalRow[]},{results:OutingRow[]}];
  if([b,s,l,d,o,e].some(x=>x.results.length>10000))return reply({error:"TOO_MANY"},422);
  return reply(buildCrossAnalysis({bodies:b.results,steps:s.results,lifestyles:l.results,drinks:d.results,optional:o.results,outings:e.results,dateOnly:snap.dateOnly},from,to,drinkStatus));
 }catch{return reply({error:"DATA_UNAVAILABLE"},503)}
}

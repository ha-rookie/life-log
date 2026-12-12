import {readFirstJson} from "./life-capital-first-import-route";
import {localHost,remoteOrigin,type RemoteFeature} from "./step-drink-capabilities";
import {readAcceptedLifeCapitalPeriod} from "./life-capital-accepted-read";
import type {LedgerDb} from "./life-capital-ledger";
import type {VerifiedPeriod} from "../shared/life-capital-verified-model";
import {jstDay} from "../shared/weight-trend";
import {LABEL_LIMIT,DEFAULT_LABELS,KINDS,UUID,validIdentity,validRevision,validDay,validMonth,monthLength,storedValue,normalizeCommand,mergeLabels,builtin,isLabel,isDay,labelKind,venueDomain,type Kind,type RecordRow,type LabelRow,type DayRow,type WorkRow,type Label,type DayInput,type DayValue,type Work,type Command} from "../shared/life-capital-personal";
type Bound={first<T>():Promise<T|null>;all<T>():Promise<{results:T[]}>;run():Promise<unknown>};
export type PersonalDb={prepare(sql:string):{bind(...args:unknown[]):Bound};batch(stmts:Bound[]):Promise<unknown[]>};
type Raw={kind:Kind;period:string;record_id:string;revision:number;value_json:string};
type Receipt={operation_id:string;kind:Kind;period:string;record_id:string;revision:number;recorded_at:string;salt:string;request_digest:string};
export type PersonalConfig=RemoteFeature&{localOnly?:string;passkey:boolean};
export type DaySnapshot={day:string;labels:LabelRow[];records:DayRow[];write:boolean};
export type Attendance={state:"ready";model:VerifiedPeriod}|{state:"error"|"not_closed"};
export type WorkSnapshot={month:string;manual:WorkRow|null;attendance:Attendance;write:boolean};
type LabelCount={month:string;kind:"activity_day"|"venue_day";id:string;present:number;absent:number};
type GroupCount={month:string;group:string;days:number};
type TotalCount={month:string;observed:number;present:number};
export type PersonalSummary={from:string;to:string;months:{month:string;eligible:number}[];labels:LabelRow[];counts:LabelCount[];domains:GroupCount[];exchanges:GroupCount[];totals:TotalCount[];work:WorkRow[];attendance:Attendance};
export const PERSONAL_PREFIX="/api/life-capital/personal/";
const TABLE="life_capital_personal_records", RECEIPTS="life_capital_personal_receipts";
const COLS="kind,period,record_id,revision,value_json";
const HEADER={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:HEADER});
const fail=(code:string,status=400)=>json({status:"rejected",code},status);
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
export function personalCapabilities(req:Request,c:PersonalConfig){
 const u=new URL(req.url),read=c.passkey===true&&c.read==="true"&&((c.localOnly==="true"&&localHost(u)&&["https:","http:"].includes(u.protocol))||remoteOrigin(req,c));
 return {read,write:read&&c.write==="true"};
}
function decode(r:Raw):RecordRow{
 if(!KINDS.includes(r.kind)||!validIdentity(r.kind,r.period,r.record_id)||!validRevision(r.revision)||r.revision===0)throw Error("RECORD_INVALID");
 const value=storedValue(r.kind,r.period,JSON.parse(r.value_json));if(!value)throw Error("RECORD_INVALID");
 return {kind:r.kind,period:r.period,id:r.record_id,revision:r.revision,value};
}
const row=async(db:PersonalDb,owner:string,k:Kind,p:string,id:string)=>{
 const r=await db.prepare("SELECT "+COLS+" FROM "+TABLE+" WHERE owner_id=? AND kind=? AND period=? AND record_id=?").bind(owner,k,p,id).first<Raw>();
 return r?decode(r):null;
};
const receipt=async(db:PersonalDb,owner:string,id:string)=>db.prepare("SELECT operation_id,kind,period,record_id,revision,recorded_at,salt,request_digest FROM "+RECEIPTS+" WHERE owner_id=? AND operation_id=?").bind(owner,id).first<Receipt>();
const view=(r:Receipt)=>({status:"saved",operationId:r.operation_id,kind:r.kind,period:r.period,id:r.record_id,revision:r.revision,recordedAt:r.recorded_at});
const labelStatement=(db:PersonalDb,owner:string)=>db.prepare("SELECT "+COLS+" FROM "+TABLE+" WHERE owner_id=? AND kind IN ('activity_label','venue_label') AND period='' ORDER BY kind,record_id LIMIT 129").bind(owner);
function labels(raw:Raw[]):LabelRow[]{
 if(raw.length>128)throw Error("LABEL_LIMIT");
 const result=mergeLabels(raw.map(decode) as LabelRow[]);
 if(result.filter(x=>x.kind==="activity_label").length>LABEL_LIMIT||result.filter(x=>x.kind==="venue_label").length>LABEL_LIMIT)throw Error("LABEL_LIMIT");
 return result;
}
function results<T>(v:unknown):T[]{const r=v as {results?:T[]};if(!Array.isArray(r?.results))throw Error("READ_FAILED");return r.results;}
async function attendance(db:PersonalDb,owner:string,asOf:string,now:string,year:number,month?:string):Promise<Attendance>{
 if(month&&month>=asOf)return {state:"not_closed"};
 try{return {state:"ready",model:await readAcceptedLifeCapitalPeriod(db as unknown as LedgerDb,owner,asOf,now,{year,...(month?{month}:{}),source:"attendance"})}}catch{return {state:"error"}}
}
async function save(db:PersonalDb,owner:string,p:Command,today:string,now:string):Promise<Response>{
 const canonical=JSON.stringify(p);
 const replay=async(r:Receipt)=>await sha(JSON.stringify([r.salt,canonical]))===r.request_digest?json(view(r)):fail("OPERATION_CONFLICT",409);
 const prior=await receipt(db,owner,p.operationId);if(prior)return replay(prior);
 if(isDay(p.kind)&&p.period>today||p.kind==="work_month"&&(p.period>today.slice(0,7)||(p.value as Work).status==="confirmed"&&p.period===today.slice(0,7)))return fail("FUTURE_OR_OPEN_PERIOD");
 const current=await row(db,owner,p.kind,p.period,p.id);
 if((current?.revision??0)!==p.expectedRevision)return fail("STALE_REVISION",409);
 let value:Label|DayValue|Work=p.value as Label|Work, guard="",guardArgs:unknown[]=[];
 if(isDay(p.kind)){
  const k=labelKind(p.kind),master=(await row(db,owner,k,"",p.id) as LabelRow|null)??builtin(k,p.id),input=p.value as DayInput;
  if(!master)return fail("LABEL_NOT_FOUND",409);
  if(master.revision!==p.expectedLabelRevision)return fail("STALE_LABEL",409);
  const previous=current?.value as DayValue|undefined;
  if(!master.value.active&&input.state==="present"&&previous?.state!=="present")return fail("LABEL_INACTIVE",409);
  value={...input,domain:input.state!=="present"?null:p.kind==="venue_day"?venueDomain(input.exchange):previous?.state==="present"?previous.domain:master.value.domain};
  guard=" AND COALESCE((SELECT revision FROM "+TABLE+" WHERE owner_id=? AND kind=? AND period='' AND record_id=?),0)=?";
  guardArgs=[owner,k,p.id,p.expectedLabelRevision];
 }else if(isLabel(p.kind)&&!current&&!builtin(p.kind,p.id)){
  const allowed=LABEL_LIMIT-(p.kind==="activity_label"?DEFAULT_LABELS.length:0);
  guard=" AND (SELECT COUNT(*) FROM "+TABLE+" WHERE owner_id=? AND kind=? AND period='' AND length(record_id)=36)<?";
  guardArgs=[owner,p.kind,allowed];
 }
 const salt=crypto.randomUUID(),hash=await sha(JSON.stringify([salt,canonical])),revision=p.expectedRevision+1;
 try{
  await db.batch([
   db.prepare("INSERT INTO "+RECEIPTS+"(owner_id,operation_id,kind,period,record_id,revision,recorded_at,salt,request_digest) VALUES(?,?,?,?,?,CASE WHEN COALESCE((SELECT revision FROM "+TABLE+" WHERE owner_id=? AND kind=? AND period=? AND record_id=?),0)=?"+guard+" THEN ? ELSE 0 END,?,?,?)").bind(owner,p.operationId,p.kind,p.period,p.id,owner,p.kind,p.period,p.id,p.expectedRevision,...guardArgs,revision,now,salt,hash),
   db.prepare("INSERT INTO "+TABLE+"(owner_id,kind,period,record_id,revision,value_json,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(owner_id,kind,period,record_id) DO UPDATE SET revision=excluded.revision,value_json=excluded.value_json,updated_at=excluded.updated_at").bind(owner,p.kind,p.period,p.id,revision,JSON.stringify(value),now)
  ]);
 }catch{
  const recovered=await receipt(db,owner,p.operationId);if(recovered)return replay(recovered);
  if(((await row(db,owner,p.kind,p.period,p.id))?.revision??0)!==p.expectedRevision)return fail("STALE_REVISION",409);
  if(isDay(p.kind)&&((await row(db,owner,labelKind(p.kind),"",p.id))?.revision??0)!==p.expectedLabelRevision)return fail("STALE_LABEL",409);
  if(isLabel(p.kind)&&!current&&!builtin(p.kind,p.id)){
   const cap=await db.prepare("SELECT COUNT(*) AS n FROM "+TABLE+" WHERE owner_id=? AND kind=? AND period='' AND length(record_id)=36").bind(owner,p.kind).first<{n:number}>();
   if(cap&&cap.n>=LABEL_LIMIT-(p.kind==="activity_label"?DEFAULT_LABELS.length:0))return fail("LABEL_LIMIT",409);
  }
  return fail("SAVE_UNVERIFIED",503);
 }
 const done=await receipt(db,owner,p.operationId);return done?replay(done):fail("SAVE_UNVERIFIED",503);
}
async function summarize(db:PersonalDb,owner:string,from:string,to:string,today:string,now:string,year:number,month?:string):Promise<PersonalSummary>{
 const mFrom=from.slice(0,7),mTo=to.slice(0,7);
 const scope=" FROM "+TABLE+" WHERE owner_id=? AND kind IN ('activity_day','venue_day') AND period>=? AND period<=?";
 const st=(sql:string)=>db.prepare(sql).bind(owner,from,to);
 const state="json_extract(value_json,'$.state')";
 const snap=await db.batch([
  labelStatement(db,owner),
  st("SELECT substr(period,1,7) AS month,kind,record_id AS id,SUM(CASE WHEN "+state+"='present' THEN 1 ELSE 0 END) AS present,SUM(CASE WHEN "+state+"='absent' THEN 1 ELSE 0 END) AS absent"+scope+" GROUP BY month,kind,id ORDER BY month,kind,id LIMIT 1537"),
  st("SELECT substr(period,1,7) AS month,json_extract(value_json,'$.domain') AS 'group',COUNT(DISTINCT period) AS days"+scope+" AND "+state+"='present' GROUP BY month,2 ORDER BY month,2 LIMIT 61"),
  st("SELECT substr(period,1,7) AS month,COALESCE(json_extract(value_json,'$.exchange'),'unclassified') AS 'group',COUNT(DISTINCT period) AS days"+scope+" AND kind='venue_day' AND "+state+"='present' GROUP BY month,2 ORDER BY month,2 LIMIT 73"),
  st("SELECT substr(period,1,7) AS month,COUNT(DISTINCT CASE WHEN "+state+" IN ('present','absent') THEN period END) AS observed,COUNT(DISTINCT CASE WHEN "+state+"='present' THEN period END) AS present"+scope+" GROUP BY month ORDER BY month LIMIT 13"),
  db.prepare("SELECT "+COLS+" FROM "+TABLE+" WHERE owner_id=? AND kind='work_month' AND period>=? AND period<=? ORDER BY period LIMIT 13").bind(owner,mFrom,mTo)
 ]);
 const counts=results<LabelCount>(snap[1]),domains=results<GroupCount>(snap[2]),exchanges=results<GroupCount>(snap[3]),totals=results<TotalCount>(snap[4]),work=results<Raw>(snap[5]).map(decode) as WorkRow[];
 if(counts.length>1536||domains.length>60||exchanges.length>72||totals.length>12||work.length>12)throw Error("SUMMARY_LIMIT");
 const months=Array.from({length:12},(_,i)=>year+"-"+String(i+1).padStart(2,"0")).filter(m=>m>=mFrom&&m<=mTo).map(m=>({month:m,eligible:m===today.slice(0,7)?Number(today.slice(8)):monthLength(m)}));
 return {from,to,months,labels:labels(results<Raw>(snap[0])),counts,domains,exchanges,totals,work,attendance:await attendance(db,owner,today.slice(0,7),now,year,month)};
}
export async function handlePersonalCapital(req:Request,db:PersonalDb,owner:string,config:PersonalConfig,clock=Date.now):Promise<Response>{
 const u=new URL(req.url),action=u.pathname.slice(PERSONAL_PREFIX.length),caps=personalCapabilities(req,config);
 if(owner!=="owner"||!caps.read||!u.pathname.startsWith(PERSONAL_PREFIX)||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!=="personal-capital-v1")return fail("ACCESS_DENIED",403);
 if(!["GET","POST"].includes(req.method))return fail("METHOD",405);
 if(req.method==="POST"&&(!caps.write||action!=="save"||u.search||req.headers.get("Origin")!==u.origin||req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json"))return fail("WRITE_DENIED",403);
 const ms=clock(),now=new Date(ms).toISOString(),today=jstDay(ms),current=today.slice(0,7),q=u.searchParams;
 try{
  if(req.method==="POST"){let raw:unknown;try{raw=await readFirstJson(req,8192)}catch(e){return fail("PAYLOAD",e instanceof Error&&e.message==="FIRST_BODY_TOO_LARGE"?413:400)}const command=normalizeCommand(raw);return command?await save(db,owner,command,today,now):fail("PAYLOAD");}
  if(action==="capabilities"&&q.size===0)return json(caps);
  if(action==="receipt"&&q.size===1&&UUID.test(q.get("operationId")??"")){const r=await receipt(db,owner,q.get("operationId")!);return r?json(view(r)):fail("NOT_FOUND",404);}
  if(action==="day"&&q.size===1){
   const day=q.get("day");if(!validDay(day)||day>today)return fail("DAY");
   const data=await db.batch([labelStatement(db,owner),db.prepare("SELECT "+COLS+" FROM "+TABLE+" WHERE owner_id=? AND kind IN ('activity_day','venue_day') AND period=? ORDER BY kind,record_id LIMIT 129").bind(owner,day)]);
   const ls=labels(results<Raw>(data[0])),records=results<Raw>(data[1]).map(decode) as DayRow[];
   if(records.length>128||records.some(r=>!ls.some(l=>l.kind===labelKind(r.kind)&&l.id===r.id)))throw Error("DAY_LIMIT");
   return json({day,labels:ls,records,write:caps.write} satisfies DaySnapshot);
  }
  if(action==="work"&&q.size===1){
   const month=q.get("month");if(!validMonth(month)||month>current)return fail("MONTH");
   return json({month,manual:await row(db,owner,"work_month",month,"work") as WorkRow|null,attendance:await attendance(db,owner,current,now,Number(month.slice(0,4)),month),write:caps.write} satisfies WorkSnapshot);
  }
  if(action==="summary"&&q.size===1){
   const month=q.get("month"),ys=q.get("year");
   if(month!==null){if(!validMonth(month)||month>current)return fail("MONTH");return json(await summarize(db,owner,month+"-01",month===current?today:month+"-"+monthLength(month),today,now,Number(month.slice(0,4)),month));}
   if(ys!==null&&/^20\d\d$/.test(ys)&&ys<=today.slice(0,4))return json(await summarize(db,owner,ys+"-01-01",ys===today.slice(0,4)?today:ys+"-12-31",today,now,Number(ys)));
   return fail("PERIOD");
  }
  return fail("NOT_FOUND",404);
 }catch{return fail("DATA_UNAVAILABLE",503)}
}

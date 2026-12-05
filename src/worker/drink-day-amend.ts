import {type ImportDb,type Statement} from "./import";
import {featurePost,type FeatureConfig} from "./step-drink-capabilities";
import {digest,uuid,exact,SESSION,active,normalize,read,session,snapshotSql,validateSnapshot,queries,args,mac,assertion} from "./drink-day-batch";
import {dateBatchSql,decodeDateBatches} from "./drink-day-read";
import {parseDay,jstDay} from "../shared/weight-trend";
import type {DateItem,DateBatch} from "../shared/drink-day-evidence";
type Effective={state:DateBatch["state"];rows:DateItem[];active:boolean;coverage:"included"|"additional"|"unresolved";sourceDigest:string|null};
type Event={operation_id:string;target_id:string;local_day:string;revision:number;action:string;reason:string;request_json:string;request_digest:string;before_json:string;after_json:string;source_digest:string;recorded_at:string;receipt_digest:string};
type Candidate={targetId:string;day:string;expectedRevision:number;action:"replace"|"retract"|"coverage";reason:string;replacement:{state:DateBatch["state"];rows:DateItem[]}|null;coverage:Effective["coverage"]|null};
const VERSION="drink-day-amend-v1",headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers}),fail=(error:string,status=400)=>json({error},status);
export const eventQuery="SELECT json_group_array(json(a)) FROM (SELECT json_array(operation_id,target_id,local_day,revision,action,reason,request_json,request_digest,before_json,after_json,source_digest,recorded_at,receipt_digest) a FROM drink_day_amendments WHERE owner_id=? AND local_day=? ORDER BY target_id,revision LIMIT 101)";
export const sourceFingerprint=(s:{timed:string;daily:string})=>digest(JSON.stringify([s.timed,s.daily]));
export function initialEffective(b:DateBatch):Effective{return {state:b.state,rows:b.rows,active:true,coverage:"unresolved",sourceDigest:null};}
function candidate(v:unknown):Candidate{
 if(!exact(v,["targetId","day","expectedRevision","action","reason","replacement","coverage"])||typeof v.targetId!=="string"||!uuid.test(v.targetId)||typeof v.day!=="string"||parseDay(v.day)===null||v.day>=jstDay(Date.now())||!Number.isSafeInteger(v.expectedRevision)||Number(v.expectedRevision)<0||!["replace","retract","coverage"].includes(String(v.action))||typeof v.reason!=="string"||!v.reason.trim()||v.reason.trim().length>240)throw Error("CANDIDATE");
 const action=v.action as Candidate["action"];let replacement:Candidate["replacement"]=null,coverage:Candidate["coverage"]=null;
 if(action==="replace"){if(!exact(v.replacement,["state","rows"])||v.coverage!==null)throw Error("REPLACE");const n=normalize({version:1,day:v.day,additional:true,state:v.replacement.state,rows:v.replacement.rows});replacement={state:n.state,rows:n.rows};}
 else if(action==="coverage"){if(v.replacement!==null||!["included","additional","unresolved"].includes(String(v.coverage)))throw Error("COVERAGE");coverage=v.coverage as Effective["coverage"];}
 else if(v.replacement!==null||v.coverage!==null)throw Error("RETRACT");
 return {targetId:v.targetId,day:v.day,expectedRevision:Number(v.expectedRevision),action,reason:v.reason.trim(),replacement,coverage};
}
const rowToEvent=(r:unknown[]):Event=>Object.fromEntries(["operation_id","target_id","local_day","revision","action","reason","request_json","request_digest","before_json","after_json","source_digest","recorded_at","receipt_digest"].map((k,i)=>[k,r[i]])) as Event;
const eventPayload=(e:Omit<Event,"receipt_digest">)=>JSON.stringify([e.operation_id,e.target_id,e.local_day,e.revision,e.action,e.reason,e.request_json,e.request_digest,e.before_json,e.after_json,e.source_digest,e.recorded_at]);
export async function validateEvent(e:Event){
 if(!uuid.test(e.operation_id)||!uuid.test(e.target_id)||!Number.isSafeInteger(e.revision)||e.revision<1||!Number.isFinite(Date.parse(e.recorded_at))||await digest(e.request_json)!==e.request_digest||await digest(eventPayload(e))!==e.receipt_digest)throw Error("EVENT_INTEGRITY");
 const c=candidate(JSON.parse(e.request_json));if(JSON.stringify(c)!==e.request_json||c.targetId!==e.target_id||c.day!==e.local_day||c.expectedRevision+1!==e.revision||c.reason!==e.reason||c.action!==e.action)throw Error("EVENT_REQUEST");
 return c;
}
function transition(before:Effective,c:Candidate,fingerprint:string):Effective{
 if(!before.active)throw Error("INACTIVE");
 if(c.action==="replace")return {...c.replacement!,active:true,coverage:"unresolved",sourceDigest:null};
 if(c.action==="retract")return {...before,active:false,coverage:"unresolved",sourceDigest:null};
 return {...before,coverage:c.coverage!,sourceDigest:c.coverage==="unresolved"?null:fingerprint};
}
export async function replayEvents(b:DateBatch,events:Event[]){
 let current=initialEffective(b),revision=0,currentJson=JSON.stringify(current);
 for(const e of events){const c=await validateEvent(e);if(e.target_id!==b.operationId||e.local_day!==b.day||e.revision!==revision+1||e.before_json!==currentJson)throw Error("EVENT_CHAIN");
 const next=transition(current,c,e.source_digest),nextJson=JSON.stringify(next);if(nextJson!==e.after_json)throw Error("EVENT_TRANSITION");current=next;currentJson=nextJson;revision++;}
 return {current,revision};
}
export async function loadAmendmentState(db:ImportDb,o:string,day:string){
 const out=await db.batch([db.prepare(snapshotSql).bind(...args(o,day).flat()),db.prepare("SELECT ("+eventQuery+") events").bind(o,day),db.prepare(dateBatchSql).bind(o,day,day)]) as {results:unknown[]}[];
 if(out.length!==3||out.some(x=>!Array.isArray(x.results))||out[0].results.length!==1||out[1].results.length!==1)throw Error("SNAPSHOT_RESULT");
 const snap=validateSnapshot(out[0].results[0] as Parameters<typeof validateSnapshot>[0]),v=out[1].results[0] as {events:string};
 if(!v||typeof v.events!=="string")throw Error("EVENTS");const rows=JSON.parse(v.events) as unknown[][];if(!Array.isArray(rows)||rows.length>100)throw Error("CAP");
 const original=await decodeDateBatches(out[2].results as Parameters<typeof decodeDateBatches>[0]),events=rows.map(rowToEvent),source=await sourceFingerprint(snap);
 const chains=new Map(original.map(b=>[b.operationId,[] as Event[]]));
 for(const event of events){const chain=chains.get(event.target_id);if(!chain)throw Error("ORPHAN");chain.push(event);}
 const targets=await Promise.all(original.map(async b=>({original:b,...await replayEvents(b,chains.get(b.operationId)!)})));
 return {snap,eventJson:v.events,source,targets,events};
}
function receiptValue(e:Event){return {status:"confirmed",operationId:e.operation_id,targetId:e.target_id,day:e.local_day,revision:e.revision,action:e.action,reason:e.reason,before:JSON.parse(e.before_json),after:JSON.parse(e.after_json),recordedAt:e.recorded_at};}
async function receipt(db:ImportDb,o:string,op:string,d?:string){
 const e=await db.prepare("SELECT * FROM drink_day_amendments WHERE owner_id=? AND operation_id=?").bind(o,op).first<Event>();if(!e)return null;if(d&&e.request_digest!==d)return fail("OPERATION_CONFLICT",409);await validateEvent(e);return json(receiptValue(e));
}
export async function handleDrinkDayAmend(req:Request,db:ImportDb,o:string,config:FeatureConfig):Promise<Response>{
 const u=new URL(req.url),key=config.reviewKey??"";
 const readOnly=["/api/drink-day-amend/receipt","/api/drink-day-amend/inspect"].includes(u.pathname);
 if(o!=="owner"||!["/api/drink-day-amend/preview","/api/drink-day-amend/confirm","/api/drink-day-amend/receipt","/api/drink-day-amend/inspect"].includes(u.pathname)||!featurePost(req,config,readOnly)||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==VERSION||req.headers.get("Content-Type")?.split(";")[0].trim()!=="application/json")return fail("DISABLED",403);
 try{const s=await session(req);if(!s||!await active(db,o,s))return fail("PASSKEY_REQUIRED",403);
 let v:unknown;try{v=await read(req);}catch{return fail("PAYLOAD");}
 const action=u.pathname.slice("/api/drink-day-amend/".length);
 if(action==="receipt"){if(!exact(v,["operationId"])||typeof v.operationId!=="string"||!uuid.test(v.operationId))return fail("PAYLOAD");return await receipt(db,o,v.operationId)??fail("NOT_FOUND",404);}
 if(action==="inspect"){if(!exact(v,["day"])||typeof v.day!=="string"||parseDay(v.day)===null||v.day>=jstDay(Date.now()))return fail("DAY");const st=await loadAmendmentState(db,o,v.day);return json({day:v.day,targets:st.targets,sourceDigest:st.source,daily:JSON.parse(st.snap.daily),timed:JSON.parse(st.snap.timed)});}
 if(action!=="preview"&&action!=="confirm")return fail("NOT_FOUND",404);
 if(!exact(v,action==="preview"?["candidate"]:["candidate","operationId","reviewToken","confirmed"]))return fail("PAYLOAD");
 let c:Candidate;try{c=candidate(v.candidate);}catch{return fail("CANDIDATE",422);}
 const raw=JSON.stringify(c),d=await digest(raw),now=Math.floor(Date.now()/1000);
 if(action==="confirm"){if(v.confirmed!==true||typeof v.operationId!=="string"||!uuid.test(v.operationId)||typeof v.reviewToken!=="string")return fail("CONFIRM");const prior=await receipt(db,o,v.operationId,d);if(prior)return prior;}
 const st=await loadAmendmentState(db,o,c.day),target=st.targets.find(t=>t.original.operationId===c.targetId);if(!target||!target.current.active||target.revision!==c.expectedRevision)return fail("STALE_REVISION",409);
 const daily=JSON.parse(st.snap.daily) as unknown[][],timed=JSON.parse(st.snap.timed) as unknown[][];
 // Positive overlap decisions require actual aggregate drinking evidence and an alcohol batch.
 if(c.action==="coverage"&&c.coverage!=="unresolved"&&(!daily.some(x=>x[2]===1)||daily.some(x=>x[2]===0)||target.current.state!=="drank"))return fail("SOURCE_CONFLICT",409);
 const after=transition(target.current,c,st.source);
 if(after.active&&after.state==="none"&&(timed.some(x=>x[3]===1)||daily.some(x=>x[2]===1)||st.targets.some(t=>t.original.operationId!==c.targetId&&t.current.active&&t.current.state==="drank")))return fail("SOURCE_CONFLICT",409);
 if(after.active&&after.state==="drank"&&(daily.some(x=>x[2]===0)||st.targets.some(t=>t.original.operationId!==c.targetId&&t.current.active&&t.current.state==="none")))return fail("SOURCE_CONFLICT",409);
 const h=await digest(JSON.stringify([st.snap,st.eventJson]));
 if(action==="preview"){const op=crypto.randomUUID(),expiry=now+300,t=expiry+"."+await mac(key,JSON.stringify([VERSION,o,s,op,d,h,expiry]));return json({status:"preview",operationId:op,reviewToken:t,targetId:c.targetId,day:c.day,revision:target.revision+1,before:target.current,after,sourceDigest:st.source});}
 const op=v.operationId as string,t=v.reviewToken as string,m=/^(\d{1,12})\.([a-f0-9]{64})$/.exec(t),expiry=m?Number(m[1]):0;
 if(!m||expiry<=now||expiry>now+300||!await mac(key,JSON.stringify([VERSION,o,s,op,d,h,expiry]),m[2]))return fail("REVIEW_STALE",409);
 const e:Omit<Event,"receipt_digest">={operation_id:op,target_id:c.targetId,local_day:c.day,revision:target.revision+1,action:c.action,reason:c.reason,request_json:raw,request_digest:d,before_json:JSON.stringify(target.current),after_json:JSON.stringify(after),source_digest:st.source,recorded_at:new Date().toISOString()};
 const rd=await digest(eventPayload(e)),guardArgs=args(o,c.day),values=Object.values(st.snap);
 const ops:Statement[]=[assertion(db,o,op,0,SESSION+" AND unixepoch()<?",[o,s,expiry]),assertion(db,o,op,1,queries.map(q=>"("+q+")=?").join(" AND "),guardArgs.flatMap((a,i)=>[...a,values[i]])),assertion(db,o,op,2,"("+eventQuery+")=?",[o,c.day,st.eventJson]),db.prepare("INSERT INTO drink_day_amendments(owner_id,operation_id,target_id,local_day,revision,action,reason,request_json,request_digest,before_json,after_json,source_digest,recorded_at,receipt_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(o,e.operation_id,e.target_id,e.local_day,e.revision,e.action,e.reason,e.request_json,e.request_digest,e.before_json,e.after_json,e.source_digest,e.recorded_at,rd),db.prepare("DELETE FROM drink_day_asserts WHERE owner_id=? AND operation_id=?").bind(o,op)];
 try{await db.batch(ops);}catch{if(!await active(db,o,s))return fail("PASSKEY_REQUIRED",403);return await receipt(db,o,op,d)??fail("CONFIRM_UNVERIFIED",503);}
 if(!await active(db,o,s))return fail("PASSKEY_REQUIRED",403);return await receipt(db,o,op,d)??fail("CONFIRM_UNKNOWN",503);
 }catch{return fail("DATA_UNAVAILABLE",503);}
}
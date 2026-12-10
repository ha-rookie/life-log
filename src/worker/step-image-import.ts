import {type ImportDb,type Statement} from "./import";
import {featurePost,type FeatureConfig} from "./step-drink-capabilities";
import {jstDay,parseDay} from "../shared/weight-trend";
import {isFitSource} from "./steps-trend";

const VERSION="step-image-v1", SOURCE="screenshot:steps", LIMIT=8192, CAP=12;
const HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:HEADERS});
const fail=(error:string,status=400)=>json({error},status);
const enc=new TextEncoder();
const HEX="0123456789abcdef";
const hex=(b:Uint8Array)=>{let out="";for(const x of b)out+=HEX[x>>>4]+HEX[x&15];return out;};
const hash=async(x:unknown)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(JSON.stringify(x)))));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Row={date:string;steps:number};
type Existing={kind:"activity"|"lifestyle";id:string;source:string;rowKey:string;steps:number|null};
type Day={row:Row;existing:Existing[];decision:"inserted"|"skipped"|"conflict";ref:Existing|null};
type Receipt={operation_id:string;request_digest:string;confirmed_at:string;expected_rows:number;inserted:number;skipped:number};
type Audit={local_day:string;steps:number;decision:"inserted"|"skipped";reason:string;reference_kind:string;reference_id:string;reference_source:string};
type Config=FeatureConfig;
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>obj(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
function normalize(v:unknown):Row[]{
  if(!exact(v,["version","source","confirmedDate","confirmedSource","rows"])||
    v.version!==1||v.source!=="screenshot_transcription"||v.confirmedDate!==true||v.confirmedSource!==true||
    !Array.isArray(v.rows)||v.rows.length<1||v.rows.length>7)throw Error("CANDIDATE");
  const today=jstDay(Date.now()),seen=new Set<string>();
  return v.rows.map((r:unknown)=>{
    if(!exact(r,["date","steps"])||typeof r.date!=="string"||r.date.startsWith("0000")||parseDay(r.date)===null||
       r.date>=today||seen.has(r.date)||typeof r.steps!=="number"||
       !Number.isSafeInteger(r.steps)||r.steps<0||r.steps>300000)throw Error("ROW");
    seen.add(r.date);return {date:r.date,steps:r.steps};
  }).sort((a,b)=>a.date.localeCompare(b.date));
}
async function body(req:Request):Promise<unknown>{
  const reader=req.body?.getReader();if(!reader)throw Error("BODY");
  const chunks:Uint8Array<ArrayBuffer>[]=[];let n=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;
    n+=value.byteLength;if(n>LIMIT){await reader.cancel();throw Error("SIZE");}
    chunks.push(Uint8Array.from(value));
  }}finally{reader.releaseLock();}
  const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer());
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
}
async function sessionHash(req:Request):Promise<string|null>{
  const values=(req.headers.get("Cookie")??"").split(";").map(x=>x.trim()).filter(x=>x.startsWith("__Host-life_log_session="));
  if(values.length!==1)return null;
  const token=values[0].slice("__Host-life_log_session=".length);
  if(!/^[0-9a-f]{64}$/.test(token))return null;
  // Existing owner_sessions uses SHA-256 of raw cookie, not JSON encoding.
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(token))));
}
const SESSION="EXISTS(SELECT 1 FROM owner_sessions s JOIN owner_passkey_sessions p ON p.token_hash=s.token_hash WHERE s.owner_id=? AND s.token_hash=? AND s.expires_at>unixepoch())";
async function active(db:ImportDb,owner:string,session:string){
  return (await db.prepare("SELECT CASE WHEN "+SESSION+" THEN 1 ELSE 0 END AS ok").bind(owner,session).first<{ok:number}>())?.ok===1;
}
async function plan(db:ImportDb,owner:string,rows:Row[]):Promise<Day[]>{
  const statements=rows.map(row=>db.prepare(
    "SELECT 'activity' AS kind,id,source_id AS source,source_row_key AS rowKey,steps FROM activity_daily WHERE owner_id=? AND local_day=? "+
    "UNION ALL SELECT 'lifestyle' AS kind,source_row_key AS id,source_id AS source,source_row_key AS rowKey,steps FROM lifestyle_days WHERE owner_id=? AND local_day=? "+
    "ORDER BY kind,source,rowKey,id LIMIT 13").bind(owner,row.date,owner,row.date));
  const results=await db.batch(statements);
  if(results.length!==rows.length)throw Error("SNAPSHOT");
  return rows.map((row,i)=>{
    const existing=(results[i] as {results?:Existing[]}).results;
    if(!Array.isArray(existing)||existing.length>CAP)throw Error("SNAPSHOT");
    if(existing.some(x=>x.steps!==null&&(!Number.isSafeInteger(x.steps)||x.steps<0)))throw Error("SNAPSHOT");
    const rank=(x:Existing)=>x.kind==="activity"?(isFitSource(x.source)?0:x.source.startsWith("manual:")?1:x.source===SOURCE?2:3):4;
    const present=existing.filter(x=>x.steps!==null).sort((a,b)=>rank(a)-rank(b));
    const conflict=present.some(x=>x.steps!==row.steps)||existing.some(x=>x.kind==="activity"&&x.source===SOURCE&&x.steps===null);
    return {row,existing,decision:conflict?"conflict":present.length?"skipped":"inserted",ref:present[0]??null};
  });
}
const snapshotDigest=(days:Day[])=>hash(days.map(d=>[d.row.date,d.existing.map(x=>[x.kind,x.id,x.source,x.rowKey,x.steps])]));
const requestDigest=(rows:Row[])=>hash([VERSION,SOURCE,rows]);
const signingInput=(owner:string,session:string,op:string,digest:string,snapshot:string,expiry:number)=>JSON.stringify([VERSION,owner,session,op,digest,snapshot,expiry]);
async function key(raw:string){return crypto.subtle.importKey("raw",enc.encode(raw),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);}
async function sign(raw:string,msg:string){return hex(new Uint8Array(await crypto.subtle.sign("HMAC",await key(raw),enc.encode(msg))));}
async function verify(raw:string,msg:string,sig:string){
  if(!/^[a-f0-9]{64}$/.test(sig))return false;
  return crypto.subtle.verify("HMAC",await key(raw),Uint8Array.from(sig.match(/../g)!,x=>parseInt(x,16)),enc.encode(msg));
}
export async function verifyStepReceipt(owner:string,r:Receipt,a:Audit[]){
  if(!uuid.test(r.operation_id)||!Number.isFinite(Date.parse(r.confirmed_at))||!/^[a-f0-9]{64}$/.test(r.request_digest)||a.length<1||a.length>7||new Set(a.map(x=>x.local_day)).size!==a.length||a.some(x=>parseDay(x.local_day)===null||!Number.isSafeInteger(x.steps)||x.steps<0||x.steps>300000||!["inserted","skipped"].includes(x.decision)||!["activity","lifestyle"].includes(x.reference_kind)||!x.reference_id||!x.reference_source))throw Error("RECEIPT_UNVERIFIED");
  if(a.length!==r.expected_rows||a.filter(x=>x.decision==="inserted").length!==r.inserted||
    a.filter(x=>x.decision==="skipped").length!==r.skipped||
    a.some(x=>x.decision==="inserted"?(x.reason!=="new_image"||x.reference_source!==SOURCE||x.reference_kind!=="activity"||x.reference_id!==SOURCE+":"+owner+":"+x.local_day):x.reason!=="same_value")||
    await requestDigest(a.map(x=>({date:x.local_day,steps:x.steps})))!==r.request_digest)throw Error("RECEIPT_UNVERIFIED");
}
async function receipt(db:ImportDb,owner:string,op:string,digest?:string):Promise<Response|null>{
  const r=await db.prepare("SELECT operation_id,request_digest,confirmed_at,expected_rows,inserted,skipped FROM step_image_receipts WHERE owner_id=? AND operation_id=?").bind(owner,op).first<Receipt>();
  if(!r)return null;
  if(digest!==undefined&&r.request_digest!==digest)return fail("OPERATION_CONFLICT",409);
  const a=(await db.prepare("SELECT local_day,steps,decision,reason,reference_kind,reference_id,reference_source FROM step_image_receipt_rows WHERE owner_id=? AND operation_id=? ORDER BY local_day").bind(owner,op).all<Audit>()).results;
  try{await verifyStepReceipt(owner,r,a);}catch{return fail("RECEIPT_UNVERIFIED",503);}
  return json({status:"confirmed",operationId:op,confirmedAt:r.confirmed_at,inserted:r.inserted,skipped:r.skipped,rows:a.map(x=>({date:x.local_day,steps:x.steps,decision:x.decision,reason:x.reason,source:x.reference_source}))});
}
function assertion(db:ImportDb,owner:string,op:string,n:number,condition:string,args:unknown[]):Statement{
  return db.prepare("INSERT INTO step_image_asserts(owner_id,operation_id,assertion_id,passed) VALUES(?,?,?,CASE WHEN "+condition+" THEN 1 ELSE 0 END)").bind(owner,op,n,...args);
}
function snapshotGuard(db:ImportDb,owner:string,op:string,n:number,d:Day):Statement{
  const condition:string[]=[],args:unknown[]=[];
  for(const kind of ["activity","lifestyle"] as const){
    const table=kind==="activity"?"activity_daily":"lifestyle_days";
    const rows=d.existing.filter(x=>x.kind===kind);
    condition.push("(SELECT COUNT(*) FROM "+table+" WHERE owner_id=? AND local_day=?)=?");
    args.push(owner,d.row.date,rows.length);
    for(const row of rows){
      condition.push("EXISTS(SELECT 1 FROM "+table+" WHERE owner_id=? AND local_day=? AND source_id=? AND source_row_key=? AND steps IS ?"+(kind==="activity"?" AND id=?":"")+")");
      args.push(owner,d.row.date,row.source,row.rowKey,row.steps);
      if(kind==="activity")args.push(row.id);
    }
  }
  return assertion(db,owner,op,n,condition.join(" AND "),args);
}
async function commit(db:ImportDb,owner:string,session:string,op:string,digest:string,snapshot:string,expiry:number,days:Day[]){
  const inserted=days.filter(d=>d.decision==="inserted").length,skipped=days.length-inserted;
  const ops:Statement[]=[assertion(db,owner,op,0,SESSION+" AND unixepoch()<?",[owner,session,expiry])];
  for(let i=0;i<days.length;i++)ops.push(snapshotGuard(db,owner,op,i+1,days[i]));
  ops.push(db.prepare("INSERT INTO step_image_receipts(owner_id,operation_id,contract_version,request_digest,review_digest,confirmed_at,expected_rows,inserted,skipped) VALUES(?,?,'step-image-v1',?,?,?,?,?,?)").bind(owner,op,digest,snapshot,new Date().toISOString(),days.length,inserted,skipped));
  // At most 7*6 and 7*9 bindings: below D1's 100-bound-parameter limit.
  // Keep all preconditions, original receipt, per-day audit and postconditions
  // inside the same atomic batch. Plain INSERT retains conflict rollback.
  const newDays=days.filter(d=>d.decision==="inserted");
  if(newDays.length)ops.push(db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES"+newDays.map(()=>"(?,?,?,?,?,?)").join(",")).bind(...newDays.flatMap(d=>[SOURCE+":"+owner+":"+d.row.date,owner,d.row.date,d.row.steps,SOURCE,d.row.date])));
  ops.push(db.prepare("INSERT INTO step_image_receipt_rows(owner_id,operation_id,local_day,steps,decision,reason,reference_kind,reference_id,reference_source) VALUES"+days.map(()=>"(?,?,?,?,?,?,?,?,?)").join(",")).bind(...days.flatMap(d=>{
    const ref=d.decision==="inserted"?{kind:"activity",id:SOURCE+":"+owner+":"+d.row.date,source:SOURCE}:d.ref!;
    return [owner,op,d.row.date,d.row.steps,d.decision,d.decision==="inserted"?"new_image":"same_value",ref.kind,ref.id,ref.source];
  })));
  for(const [i,d] of days.entries())if(d.decision==="inserted")ops.push(assertion(db,owner,op,20+i,"EXISTS(SELECT 1 FROM activity_daily WHERE owner_id=? AND id=? AND local_day=? AND source_id=? AND source_row_key=? AND steps=?)",[owner,SOURCE+":"+owner+":"+d.row.date,d.row.date,SOURCE,d.row.date,d.row.steps]));
  ops.push(assertion(db,owner,op,40,"(SELECT COUNT(*) FROM step_image_receipt_rows WHERE owner_id=? AND operation_id=?)=? AND (SELECT COUNT(*) FROM step_image_receipt_rows WHERE owner_id=? AND operation_id=? AND decision='inserted')=?",[owner,op,days.length,owner,op,inserted]));
  ops.push(db.prepare("DELETE FROM step_image_asserts WHERE owner_id=? AND operation_id=?").bind(owner,op));
  await db.batch(ops);
}
export async function handleStepImage(req:Request,db:ImportDb,owner:string,config:Config={}):Promise<Response>{
  const url=new URL(req.url),path=url.pathname,rawKey=config.reviewKey??"";
  const readOnly=path==="/api/steps-image/receipt";
  if(owner!=="owner"||!["/api/steps-image/preview","/api/steps-image/confirm","/api/steps-image/receipt"].includes(path)||!featurePost(req,config,readOnly)||
     req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==VERSION||
     req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")return fail("STEP_IMAGE_DISABLED",403);
  try{
    const session=await sessionHash(req);
    if(!session||!await active(db,owner,session))return fail("PASSKEY_REQUIRED",403);
    let data:unknown;try{data=await body(req);}catch{return fail("PAYLOAD");}
    if(path==="/api/steps-image/receipt"){
      if(!exact(data,["operationId"])||typeof data.operationId!=="string"||!uuid.test(data.operationId))return fail("PAYLOAD");
      return await receipt(db,owner,data.operationId)??fail("RECEIPT_NOT_FOUND",404);
    }
    const preview=path==="/api/steps-image/preview";
    if(!preview&&path!=="/api/steps-image/confirm")return fail("NOT_FOUND",404);
    if(!exact(data,preview?["candidate"]:["candidate","operationId","reviewToken","confirmed"]))return fail("PAYLOAD");
    let rows:Row[];try{rows=normalize(data.candidate);}catch{return fail("CANDIDATE",422);}
    const digest=await requestDigest(rows);
    if(preview){
      const days=await plan(db,owner,rows),op=crypto.randomUUID(),expiry=Math.floor(Date.now()/1000)+300;
      const snapshot=await snapshotDigest(days);
      const token=expiry+"."+await sign(rawKey,signingInput(owner,session,op,digest,snapshot,expiry));
      return json({status:"preview",operationId:op,reviewToken:token,rows:days.map(d=>({date:d.row.date,steps:d.row.steps,decision:d.decision,existing:d.existing.map(x=>({source:x.source,steps:x.steps}))}))});
    }
    const op=data.operationId,token=data.reviewToken;
    if(data.confirmed!==true||typeof op!=="string"||!uuid.test(op)||typeof token!=="string"||token.length>90)return fail("CONFIRMATION");
    const prior=await receipt(db,owner,op,digest);if(prior)return prior;
    const match=/^(\d{1,12})\.([a-f0-9]{64})$/.exec(token);
    const expiry=match?Number(match[1]):0,now=Math.floor(Date.now()/1000);
    if(!match||expiry<=now||expiry>now+300)return fail("REVIEW_STALE",409);
    const days=await plan(db,owner,rows),snapshot=await snapshotDigest(days);
    if(!await verify(rawKey,signingInput(owner,session,op,digest,snapshot,expiry),match[2])){
      // A concurrent identical confirmation may have committed after prior lookup.
      if(!await active(db,owner,session))return fail("PASSKEY_REQUIRED",403);
      return await receipt(db,owner,op,digest)??fail("REVIEW_STALE",409);
    }
    if(days.some(d=>d.decision==="conflict"))return fail("SOURCE_CONFLICT",409);
    try{await commit(db,owner,session,op,digest,snapshot,expiry,days);}catch{
      // Never repeat an ambiguous write. A parallel winner or lost ACK may have committed.
      if(!await active(db,owner,session))return fail("PASSKEY_REQUIRED",403);
      const winner=await receipt(db,owner,op,digest);if(winner)return winner;
      return fail("CONFIRM_UNVERIFIED",503);
    }
    if(!await active(db,owner,session))return fail("PASSKEY_REQUIRED",403);
    return await receipt(db,owner,op,digest)??fail("CONFIRM_UNKNOWN",503);
  }catch{return fail("DATA_UNAVAILABLE",503);}
}

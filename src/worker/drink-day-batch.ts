import {type ImportDb,type Statement} from "./import";
import {featurePost,type FeatureConfig} from "./step-drink-capabilities";
import {loadAmendmentState,eventQuery} from "./drink-day-amend";
import {jstDay,parseDay} from "../shared/weight-trend";
import {isDrinkKind,type DrinkKind} from "../shared/drink-measures";
const VERSION="drink-day-v1",CAP=10;
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers}),fail=(error:string,status=400)=>json({error},status);
const enc=new TextEncoder(),HEX="0123456789abcdef";
// Byte-identical lowercase encoding, avoid per-byte allocation and numeric formatting.
const hex=(b:Uint8Array)=>{let out="";for(const x of b)out+=HEX[x>>>4]+HEX[x&15];return out;};
export const digest=async(s:string)=>hex(new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s))));
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
type Item={kind:DrinkKind;cups:number|null;volumeMl:number|null;abvPct:number|null};
type Candidate={version:1;day:string;state:"drank"|"none"|"non_alcohol_only";additional:true;rows:Item[]};
type Snapshot={timed:string;daily:string;batches:string;items:string};
type Config=FeatureConfig;
export const SESSION="EXISTS(SELECT 1 FROM owner_sessions s JOIN owner_passkey_sessions p ON p.token_hash=s.token_hash WHERE s.owner_id=? AND s.token_hash=? AND s.expires_at>unixepoch())";
export function normalize(v:unknown):Candidate{
 if(!exact(v,["version","day","state","additional","rows"])||v.version!==1||typeof v.day!=="string"||v.day.startsWith("0000")||parseDay(v.day)===null||v.day>=jstDay(Date.now())||v.additional!==true||!["drank","none","non_alcohol_only"].includes(String(v.state))||!Array.isArray(v.rows)||v.rows.length>CAP)throw Error("CANDIDATE");
 const state=v.state as Candidate["state"],seen=new Set<string>();
 const rows=v.rows.map((x:unknown):Item=>{
  if(!exact(x,["kind","cups","volumeMl","abvPct"])||!isDrinkKind(x.kind)||seen.has(x.kind)||!(x.cups===null||typeof x.cups==="number"&&Number.isInteger(x.cups)&&x.cups>=1&&x.cups<=50)||!(x.volumeMl===null||typeof x.volumeMl==="number"&&Number.isFinite(x.volumeMl)&&x.volumeMl>0&&x.volumeMl<=3000)||!(x.abvPct===null||typeof x.abvPct==="number"&&Number.isFinite(x.abvPct)&&x.abvPct>=0&&x.abvPct<=100)||(x.kind==="non_alcohol"&&x.abvPct!==null&&x.abvPct!==0))throw Error("ROW");
  seen.add(x.kind);return {kind:x.kind,cups:x.cups as number|null,volumeMl:x.volumeMl as number|null,abvPct:x.abvPct as number|null};
 }).sort((a,b)=>a.kind.localeCompare(b.kind));
 if(state==="none"?rows.length!==0:!rows.length||(state==="drank")!==rows.some(x=>x.kind!=="non_alcohol"))throw Error("STATE");
 return {version:1,day:v.day,state,additional:true,rows};
}
export async function read(req:Request){const reader=req.body?.getReader();if(!reader)throw Error("BODY");let size=0;const chunks:Uint8Array<ArrayBuffer>[]=[];try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();throw Error("SIZE");}chunks.push(Uint8Array.from(value));}}finally{reader.releaseLock();}return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await new Blob(chunks).arrayBuffer()));}
export async function session(req:Request){const cookies=(req.headers.get("Cookie")??"").split(";").map(x=>x.trim()).filter(x=>x.startsWith("__Host-life_log_session="));const token=cookies.length===1?cookies[0].slice("__Host-life_log_session=".length):"";return /^[0-9a-f]{64}$/.test(token)?digest(token):null;}
export const active=async(db:ImportDb,o:string,s:string)=>(await db.prepare("SELECT CASE WHEN "+SESSION+" THEN 1 ELSE 0 END ok").bind(o,s).first<{ok:number}>())?.ok===1;
// Stable SQL JSON snapshots, bounded to 51 evidence rows per source. Same SQL is
// evaluated inside the write transaction, so intervening inserts/updates/deletes fail.
export const queries=[
 "SELECT json_group_array(json(a)) FROM (SELECT json_array(id,observed_at,drink_kind,alcohol,cups,volume_ml,abv_pct,source_id,source_row_key,drink_variant,size_label) a FROM drink_entries WHERE owner_id=? AND unixepoch(observed_at)>=? AND unixepoch(observed_at)<? ORDER BY id LIMIT 51)",
 "SELECT json_group_array(json(a)) FROM (SELECT json_array(source_id,source_row_key,drinking_presence,drink_cups) a FROM lifestyle_days WHERE owner_id=? AND local_day=? ORDER BY source_id LIMIT 51)",
 "SELECT json_group_array(json(a)) FROM (SELECT json_array(operation_id,revision,state,request_digest,candidate_json) a FROM drink_day_batches WHERE owner_id=? AND local_day=? ORDER BY revision LIMIT 51)",
 "SELECT json_group_array(json(a)) FROM (SELECT json_array(r.operation_id,r.kind,r.cups,r.volume_ml,r.abv_pct) a FROM drink_day_batches b CROSS JOIN drink_day_batch_rows r ON b.owner_id=r.owner_id AND b.operation_id=r.operation_id WHERE b.owner_id=? AND b.local_day=? ORDER BY b.revision,r.kind LIMIT 51)"
];
export function args(o:string,d:string){const min=Math.floor(Date.parse(d+"T00:00:00+09:00")/1000);return [[o,min,min+86400],[o,d],[o,d],[o,d]];}
export const snapshotSql="SELECT ("+queries[0]+") timed,("+queries[1]+") daily,("+queries[2]+") batches,("+queries[3]+") items";
export function validateSnapshot(s:Snapshot|null){if(!s||Object.values(s).some(x=>{if(typeof x!=="string")return true;const rows=JSON.parse(x);return !Array.isArray(rows)||rows.length>50;}))throw Error("CAP");return s;}
export async function snapshot(db:ImportDb,o:string,d:string){return validateSnapshot(await db.prepare(snapshotSql).bind(...args(o,d).flat()).first<Snapshot>());}
function evidence(st:Awaited<ReturnType<typeof loadAmendmentState>>,c:Candidate){
 const timed=JSON.parse(st.snap.timed) as unknown[][],daily=JSON.parse(st.snap.daily) as unknown[][],batches=JSON.parse(st.snap.batches) as unknown[][];
 const timedCups=timed.filter(x=>x[3]===1).reduce((n,x)=>n+Number(x[4]),0);
 const live=st.targets.filter(t=>t.current.active),dailyCounts=daily.filter(x=>x[2]===0||x[2]===1).map(x=>({presence:x[2],cups:x[3],source:x[0]}));
 const csvYes=dailyCounts.some(x=>x.presence===1),csvNone=dailyCounts.some(x=>x.presence===0);
 const known=live.filter(t=>!(csvYes&&!csvNone&&t.current.coverage==="included"&&t.current.sourceDigest===st.source)).flatMap(t=>t.current.rows.filter(x=>x.kind!=="non_alcohol"));
 const hasAlcohol=timedCups>0||live.some(t=>t.current.state==="drank")||csvYes;
 const hasNone=live.some(t=>t.current.state==="none")||csvNone;
 const conflict=c.state==="none"?(hasAlcohol||hasNone):c.state==="drank"&&(hasNone||csvYes);
 return {revision:batches.length,timedCups,dailyCounts,additionalKnownCups:known.reduce((n,x)=>n+(x.cups??0),0),additionalUnknown:known.some(x=>x.cups===null),conflict};
}
const canonical=(c:Candidate)=>JSON.stringify(c);
export async function mac(key:string,input:string,signature?:string){const k=await crypto.subtle.importKey("raw",enc.encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);return signature===undefined?hex(new Uint8Array(await crypto.subtle.sign("HMAC",k,enc.encode(input)))):crypto.subtle.verify("HMAC",k,Uint8Array.from(signature.match(/../g)!,x=>parseInt(x,16)),enc.encode(input));}
type Stored={local_day:string;revision:number;state:string;recorded_at:string;request_digest:string;candidate_json:string;expected_rows:number};
async function receipt(db:ImportDb,o:string,op:string,expected?:string){
 const x=await db.prepare("SELECT local_day,revision,state,recorded_at,request_digest,candidate_json,expected_rows FROM drink_day_batches WHERE owner_id=? AND operation_id=?").bind(o,op).first<Stored>();if(!x)return null;
 if(expected!==undefined&&x.request_digest!==expected)return fail("OPERATION_CONFLICT",409);
 const rows=(await db.prepare("SELECT kind,cups,volume_ml volumeMl,abv_pct abvPct FROM drink_day_batch_rows WHERE owner_id=? AND operation_id=? ORDER BY kind").bind(o,op).all<Item>()).results;
 const candidate=normalize(JSON.parse(x.candidate_json));
 if(rows.length!==x.expected_rows||canonical(candidate)!==x.candidate_json||await digest(x.candidate_json)!==x.request_digest||candidate.day!==x.local_day||candidate.state!==x.state||JSON.stringify(rows.map(y=>({kind:y.kind,cups:y.cups,volumeMl:y.volumeMl,abvPct:y.abvPct})))!==JSON.stringify(candidate.rows))return fail("RECEIPT_UNVERIFIED",503);
 return json({status:"confirmed",operationId:op,day:x.local_day,revision:x.revision,state:x.state,recordedAt:x.recorded_at,rows:candidate.rows});
}
export function assertion(db:ImportDb,o:string,op:string,n:number,condition:string,values:unknown[]){return db.prepare("INSERT INTO drink_day_asserts VALUES(?,?,?,CASE WHEN "+condition+" THEN 1 ELSE 0 END)").bind(o,op,n,...values);}
export async function handleDrinkDayBatch(req:Request,db:ImportDb,o:string,config:Config={}):Promise<Response>{
 const url=new URL(req.url),key=config.reviewKey??"";
 const readOnly=url.pathname==="/api/drink-day/receipt";
 if(o!=="owner"||!["/api/drink-day/preview","/api/drink-day/confirm","/api/drink-day/receipt"].includes(url.pathname)||!featurePost(req,config,readOnly)||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==VERSION||req.headers.get("Content-Type")?.split(";")[0].trim()!=="application/json")return fail("DISABLED",403);
 try{
  const s=await session(req);if(!s||!await active(db,o,s))return fail("PASSKEY_REQUIRED",403);
  let v:unknown;try{v=await read(req);}catch{return fail("PAYLOAD");}
  const action=url.pathname.startsWith("/api/drink-day/")?url.pathname.slice("/api/drink-day/".length):"";
  if(action==="receipt"){if(!exact(v,["operationId"])||typeof v.operationId!=="string"||!uuid.test(v.operationId))return fail("PAYLOAD");return await receipt(db,o,v.operationId)??fail("NOT_FOUND",404);}
  if(action!=="preview"&&action!=="confirm")return fail("NOT_FOUND",404);
  if(!exact(v,action==="preview"?["candidate"]:["candidate","operationId","reviewToken","confirmed"]))return fail("PAYLOAD");
  let c:Candidate;try{c=normalize(v.candidate);}catch{return fail("CANDIDATE",422);}
  const raw=canonical(c),d=await digest(raw),now=Math.floor(Date.now()/1000);
  if(action==="preview"){
   const st=await loadAmendmentState(db,o,c.day),ev=evidence(st,c);const op=crypto.randomUUID(),expiry=now+300,h=await digest(JSON.stringify([st.snap,st.eventJson]));
   const token=expiry+"."+await mac(key,JSON.stringify([VERSION,o,s,op,d,h,expiry]));
   return json({status:"preview",operationId:op,reviewToken:token,day:c.day,evidence:ev,rows:c.rows});
  }
  const op=v.operationId,t=v.reviewToken;
  if(v.confirmed!==true||typeof op!=="string"||!uuid.test(op)||typeof t!=="string"||t.length>90)return fail("CONFIRM");
  const prior=await receipt(db,o,op,d);if(prior)return prior;
  const m=/^(\d{1,12})\.([a-f0-9]{64})$/.exec(t),expiry=m?Number(m[1]):0;
  if(!m||expiry<=now||expiry>now+300)return fail("REVIEW_STALE",409);
  const st=await loadAmendmentState(db,o,c.day),snap=st.snap,ev=evidence(st,c),h=await digest(JSON.stringify([snap,st.eventJson]));
  if(!await mac(key,JSON.stringify([VERSION,o,s,op,d,h,expiry]),m[2]))return await receipt(db,o,op,d)??fail("REVIEW_STALE",409);
  if(ev.conflict)return fail("SOURCE_CONFLICT",409);
  const guardArgs=args(o,c.day),values=Object.values(snap);
  const ops:Statement[]=[assertion(db,o,op,0,SESSION+" AND unixepoch()<?",[o,s,expiry]),assertion(db,o,op,1,queries.map(q=>"("+q+")=?").join(" AND "),guardArgs.flatMap((a,i)=>[...a,values[i]]))];
  ops.push(assertion(db,o,op,3,"("+eventQuery+")=?",[o,c.day,st.eventJson]));
  ops.push(db.prepare("INSERT INTO drink_day_batches VALUES(?,?,?,?,?,'manual:drink-day',?,?,?,?,?)").bind(o,op,c.day,ev.revision+1,c.state,new Date().toISOString(),d,h,raw,c.rows.length));
  // 10 kinds maximum, 60 bindings; same atomic batch and row-count guard.
  if(c.rows.length)ops.push(db.prepare("INSERT INTO drink_day_batch_rows VALUES"+c.rows.map(()=>"(?,?,?,?,?,?)").join(",")).bind(...c.rows.flatMap(row=>[o,op,row.kind,row.cups,row.volumeMl,row.abvPct])));
  ops.push(assertion(db,o,op,2,"(SELECT count(*) FROM drink_day_batch_rows WHERE owner_id=? AND operation_id=?)=?",[o,op,c.rows.length]));
  ops.push(db.prepare("DELETE FROM drink_day_asserts WHERE owner_id=? AND operation_id=?").bind(o,op));
  try{await db.batch(ops);}catch{if(!await active(db,o,s))return fail("PASSKEY_REQUIRED",403);return await receipt(db,o,op,d)??fail("CONFIRM_UNVERIFIED",503);}
  if(!await active(db,o,s))return fail("PASSKEY_REQUIRED",403);
  return await receipt(db,o,op,d)??fail("CONFIRM_UNKNOWN",503);
 }catch{return fail("DATA_UNAVAILABLE",503);}
}
import {keyFor,revision} from "./ai-read-model";
import {stepValid,weightValid,validTime,NO_OTHER_STEPS} from "./manual-entry";
import {jstDay,parseDay} from "../shared/weight-trend";
import {initialDailyWindow} from "./ai-sheet-snapshot";
import {activePasskeyReference,type AuthDb} from "./password-auth";
type Bound={first<T>():Promise<T|null>;all<T>():Promise<{results:T[]}>;run():Promise<unknown>};
export type HealthDb={prepare(sql:string):{bind(...args:unknown[]):Bound};batch(stmts:Bound[]):Promise<unknown[]>};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
const exact=(v:unknown,ks:string[]):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
export const COMMAND_HEADERS=["contract_version","command_id","requested_at_utc","operation","record_type","target_key","expected_revision","payload_json","requested_by"] as const;
type Payload={measured_at_jst:string;weight_kg:number}|{local_day:string;steps:number};
export type HealthCommand={id:string;requestedAt:string;operation:"create"|"correct";kind:"weight"|"steps";target:string|null;expected:string|null;payload:Payload};
export type HealthScope={enabled:boolean;owner:string;spreadsheetId:string;pauseCutoffMs:number;requireStaged?:boolean};
type Receipt={command_id:string;payload_digest:string;record_key:string;committed_at:string};
type Outcome={status:"applied"|"duplicate";receipt:Receipt}|{status:"rejected"|"conflict"|"retryable_failure";code:string};
const reject=(code:string):Outcome=>({status:"rejected",code});
const conflict=(code:string):Outcome=>({status:"conflict",code});
const sha=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
export async function healthCommandDigest(c:HealthCommand){return sha(JSON.stringify(c))}
export function decodeHealthCommand(header:readonly unknown[],cells:readonly unknown[],now:number):HealthCommand|null{
 if(JSON.stringify(header)!==JSON.stringify(COMMAND_HEADERS)||cells.length!==9)return null;
 const [version,id,at,operation,kind,target,expected,raw,by]=cells;
 if(version!=="ai-sheets-v1"||typeof id!=="string"||!UUID.test(id)||typeof at!=="string"||!Number.isFinite(Date.parse(at))||new Date(Date.parse(at)).toISOString()!==at||Date.parse(at)>now||Date.parse(at)<now-86400000||by!=="chatgpt_sheets"||
 (operation!=="create"&&operation!=="correct")||(kind!=="manual_weight"&&kind!=="manual_steps")||typeof raw!=="string"||new TextEncoder().encode(raw).length>2048)return null;
 if(operation==="create"?![null,""].includes(target as null|string)||![null,""].includes(expected as null|string):typeof target!=="string"||!new RegExp("^"+kind.slice(7)+":[a-f0-9]{16}$").test(target)||typeof expected!=="string"||!/^[a-f0-9]{16}$/.test(expected))return null;
 let p:unknown;try{p=JSON.parse(raw)}catch{return null}
 let payload:Payload;
 if(kind==="manual_weight"){
  if(!exact(p,["measured_at_jst","weight_kg"])||!validTime(p.measured_at_jst,now)||!weightValid(p.weight_kg))return null;
  payload={measured_at_jst:p.measured_at_jst,weight_kg:p.weight_kg};
 }else{
  if(!exact(p,["local_day","steps"])||typeof p.local_day!=="string"||parseDay(p.local_day)===null||p.local_day>jstDay(now)||!stepValid(p.steps))return null;
  payload={local_day:p.local_day,steps:p.steps};
 }
 return {id,requestedAt:at,operation,kind:kind==="manual_weight"?"weight":"steps",target:operation==="create"?null:target as string,expected:operation==="create"?null:expected as string,payload};
}
export const healthScopeAllowed=(s:HealthScope,id:string,now:number)=>s.enabled===true&&s.owner==="owner"&&/^[A-Za-z0-9_-]{20,128}$/.test(s.spreadsheetId)&&s.spreadsheetId===id&&Number.isSafeInteger(s.pauseCutoffMs)&&s.pauseCutoffMs>=0&&s.pauseCutoffMs<=now;
export const healthLedgerReceipt=(db:HealthDb,id:string)=>db.prepare("SELECT command_id,payload_digest,record_key,committed_at FROM sync_command_ledger WHERE owner_id='owner' AND command_id=?").bind(id).first<Receipt>();
/** Internal only. The caller must authenticate the actual owner and explicit displayed command. */
export async function approveHealthCommand(db:HealthDb,scope:HealthScope,workbook:string,header:readonly unknown[],cells:readonly unknown[],session:string,confirmedDigest:string,now=Date.now()){
 if(!healthScopeAllowed(scope,workbook,now)||!HEX.test(session)||!await activePasskeyReference(session,db as unknown as AuthDb,Math.floor(now/1000)))return false;
 const c=decodeHealthCommand(header,cells,now);if(!c||Date.parse(c.requestedAt)<scope.pauseCutoffMs)return false;
 const digest=await healthCommandDigest(c);if(digest!==confirmedDigest)return false;
 const prior=await healthLedgerReceipt(db,c.id);if(prior)return false;
 if(scope.requireStaged&&!await stagedOK(db,scope,c,digest,now))return false;
 await db.prepare("INSERT INTO sync_health_approvals(owner_id,command_id,payload_digest,workbook_id,session_ref,expires_at) SELECT 'owner',?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM sync_command_ledger WHERE owner_id='owner' AND command_id=?) ON CONFLICT(owner_id,command_id) DO UPDATE SET session_ref=excluded.session_ref,expires_at=excluded.expires_at WHERE payload_digest=excluded.payload_digest AND workbook_id=excluded.workbook_id").bind(c.id,digest,workbook,session,Math.floor(now/1000)+300,c.id).run();
 const a=await db.prepare("SELECT payload_digest,workbook_id,session_ref,expires_at FROM sync_health_approvals WHERE owner_id='owner' AND command_id=?").bind(c.id).first<{payload_digest:string;workbook_id:string;session_ref:string;expires_at:number}>();
 return !!a&&a.payload_digest===digest&&a.workbook_id===workbook&&a.session_ref===session&&a.expires_at>Math.floor(now/1000);
}
const STAGED="EXISTS(SELECT 1 FROM sync_health_inbox i WHERE i.owner_id='owner' AND i.command_id=? AND i.payload_digest=? AND i.workbook_id=? AND i.blocked=0 AND i.requested_at_ms>=? AND i.first_seen_ms>=?)";
const stageArgs=(scope:HealthScope,c:HealthCommand,digest:string,now:number)=>[c.id,digest,scope.spreadsheetId,Math.max(scope.pauseCutoffMs,now-86400000),Math.max(scope.pauseCutoffMs,now-86400000)];
async function stagedOK(db:HealthDb,scope:HealthScope,c:HealthCommand,digest:string,now:number){
 return (await db.prepare("SELECT CASE WHEN "+STAGED+" THEN 1 ELSE 0 END AS ok").bind(...stageArgs(scope,c,digest,now)).first<{ok:number}>())?.ok===1;
}
type Plan={key:string;guard:string;args:unknown[];mutation:Bound;before:Payload|null};
type Weight={id:string;measured_at:string;weight_kg:number;source_id:string;source_kind:string;anomaly_flag:number};
type Step={id:string;local_day:string;steps:number;source_id:string};
const PRIOR_WEIGHT="NOT EXISTS(SELECT 1 FROM body_measurements WHERE owner_id='owner' AND (source_id='eclear' OR source_id LIKE 'csv:eclear%' OR source_id LIKE 'eclear:%') AND source_kind='measured' AND anomaly_flag=0 AND weight_kg>0 AND weight_kg<500 AND date(measured_at,'+9 hours')=?)";
async function plan(db:HealthDb,c:HealthCommand,now:number):Promise<Plan|null>{
 const range=initialDailyWindow(now);
 if(c.kind==="weight"){
  const p=c.payload as Extract<Payload,{weight_kg:number}>,id="manual:weight:"+c.id;
  if(c.operation==="create")return {key:keyFor("owner","weight",id),before:null,guard:"NOT EXISTS(SELECT 1 FROM body_measurements WHERE id=? OR (owner_id='owner' AND source_id='manual:weight' AND source_row_key=?))",args:[id,c.id],mutation:db.prepare("INSERT INTO body_measurements(id,owner_id,measured_at,weight_kg,source_id,source_row_key,source_kind) VALUES(?,'owner',?,?,'manual:weight',?,'measured')").bind(id,p.measured_at_jst,p.weight_kg,c.id)};
  const rows=(await db.prepare("SELECT id,measured_at,weight_kg,source_id,source_kind,anomaly_flag FROM body_measurements WHERE owner_id='owner' AND source_id='manual:weight' AND date(measured_at,'+9 hours') BETWEEN ? AND ? ORDER BY id LIMIT 1001").bind(range.from,range.to).all<Weight>()).results;
  if(rows.length>1000)return null;
  const matches=rows.filter(r=>keyFor("owner","weight",r.id)===c.target);
  if(matches.length!==1)return null;
  const r=matches[0];if(r.source_kind!=="measured"||r.anomaly_flag!==0||!weightValid(r.weight_kg)||revision(c.target!,[r.source_id,r.source_kind,r.anomaly_flag,r.measured_at,r.weight_kg,"manual"])!==c.expected)return null;
  return {key:c.target!,before:{measured_at_jst:r.measured_at,weight_kg:r.weight_kg},guard:"EXISTS(SELECT 1 FROM body_measurements WHERE owner_id='owner' AND id=? AND source_id='manual:weight' AND source_kind='measured' AND anomaly_flag=0 AND measured_at=? AND weight_kg=?) AND "+PRIOR_WEIGHT+" AND "+PRIOR_WEIGHT,args:[r.id,r.measured_at,r.weight_kg,jstDay(Date.parse(r.measured_at)),jstDay(Date.parse(p.measured_at_jst))],mutation:db.prepare("UPDATE body_measurements SET measured_at=?,weight_kg=? WHERE owner_id='owner' AND id=? AND source_id='manual:weight' AND measured_at=? AND weight_kg=?").bind(p.measured_at_jst,p.weight_kg,r.id,r.measured_at,r.weight_kg)};
 }
 const p=c.payload as Extract<Payload,{steps:number}>,day=p.local_day,key=keyFor("owner","steps",day),id="manual:steps:owner:"+day;
 const otherArgs=["owner",day,"manual:steps","owner",day];
 if(c.operation==="create")return {key,before:null,guard:"NOT EXISTS(SELECT 1 FROM activity_daily WHERE owner_id='owner' AND source_id='manual:steps' AND (local_day=? OR source_row_key=?)) AND "+NO_OTHER_STEPS,args:[day,day,...otherArgs],mutation:db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES(?,'owner',?,?,'manual:steps',?)").bind(id,day,p.steps,day)};
 if(day<range.from||day>range.to||key!==c.target)return null;
 const rows=(await db.prepare("SELECT id,local_day,steps,source_id FROM activity_daily WHERE owner_id='owner' AND source_id='manual:steps' AND local_day=? LIMIT 2").bind(day).all<Step>()).results;
 if(rows.length!==1)return null;
 const r=rows[0];if(!stepValid(r.steps)||revision(key,[r.id,r.source_id,r.steps,"manual"])!==c.expected)return null;
 return {key,before:{local_day:day,steps:r.steps},guard:"(SELECT COUNT(*) FROM activity_daily WHERE owner_id='owner' AND source_id='manual:steps' AND local_day=?)=1 AND EXISTS(SELECT 1 FROM activity_daily WHERE owner_id='owner' AND id=? AND source_id='manual:steps' AND local_day=? AND steps=?) AND "+NO_OTHER_STEPS,args:[day,r.id,day,r.steps,...otherArgs],mutation:db.prepare("UPDATE activity_daily SET steps=? WHERE owner_id='owner' AND id=? AND source_id='manual:steps' AND local_day=? AND steps=?").bind(p.steps,r.id,day,r.steps)};
}
async function guardMatches(db:HealthDb,p:Plan){return (await db.prepare("SELECT CASE WHEN "+p.guard+" THEN 1 ELSE 0 END AS ok").bind(...p.args).first<{ok:number}>())?.ok===1}
export async function reviewHealthCommand(db:HealthDb,c:HealthCommand,now=Date.now()){
 const p=await plan(db,c,now);
 return p&&await guardMatches(db,p)?{ready:true as const,before:p.before}:{ready:false as const,before:null};
}
/** Server-only, no live service entrypoint. The fixed scope must originate from authenticated runtime configuration. */
export async function applyHealthCommand(db:HealthDb,scope:HealthScope,workbook:string,header:readonly unknown[],cells:readonly unknown[],now=Date.now()):Promise<Outcome>{
 if(!healthScopeAllowed(scope,workbook,now))return reject("SERVICE_DENIED");
 const c=decodeHealthCommand(header,cells,now);if(!c||Date.parse(c.requestedAt)<scope.pauseCutoffMs)return reject("COMMAND_INVALID");
 const digest=await healthCommandDigest(c);
 const replay=(r:Receipt):Outcome=>r.payload_digest===digest?{status:"duplicate",receipt:r}:conflict("COMMAND_ID_CONFLICT");
 try{
  const old=await healthLedgerReceipt(db,c.id);if(old)return replay(old);
  const p=await plan(db,c,now);if(!p||!await guardMatches(db,p))return conflict("STALE_OR_SOURCE");
  const sec=Math.floor(now/1000),at=new Date(now).toISOString();
  const approval="EXISTS(SELECT 1 FROM sync_health_approvals a JOIN owner_sessions s ON s.token_hash=a.session_ref JOIN owner_passkey_sessions k ON k.token_hash=s.token_hash WHERE a.owner_id='owner' AND a.command_id=? AND a.payload_digest=? AND a.workbook_id=? AND a.expires_at>? AND s.owner_id='owner' AND s.expires_at>?)";
  try{
   await db.batch([
    db.prepare("INSERT INTO sync_command_ledger(owner_id,command_id,payload_digest,record_key,committed_at,accepted) VALUES('owner',?,?,?,?,CASE WHEN "+approval+" AND "+p.guard+(scope.requireStaged?" AND "+STAGED:"")+" THEN 1 ELSE 0 END)").bind(c.id,digest,p.key,at,c.id,digest,workbook,sec,sec,...p.args,...(scope.requireStaged?stageArgs(scope,c,digest,now):[])),
    p.mutation,
    db.prepare("DELETE FROM sync_health_approvals WHERE owner_id='owner' AND command_id=? AND payload_digest=?").bind(c.id,digest)
   ]);
  }catch{const recovered=await healthLedgerReceipt(db,c.id);return recovered?replay(recovered):{status:"retryable_failure",code:"COMMIT_UNVERIFIED_OR_CONFLICT"}}
  const result=await healthLedgerReceipt(db,c.id);return result&&result.payload_digest===digest?{status:"applied",receipt:result}:{status:"retryable_failure",code:"RECEIPT_UNVERIFIED"};
 }catch{return {status:"retryable_failure",code:"COMMAND_UNAVAILABLE"}}
}
export async function readHealthReceipt(db:HealthDb,session:string,id:string,digest:string,now=Date.now()){
 if(!UUID.test(id)||!HEX.test(digest)||!await activePasskeyReference(session,db as unknown as AuthDb,Math.floor(now/1000)))return null;
 const r=await healthLedgerReceipt(db,id);return r?.payload_digest===digest?r:null;
}

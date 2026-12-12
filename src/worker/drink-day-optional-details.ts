import {isSafeLocalManual} from "./manual-entry";
import {localHost,remoteOrigin,type RemoteFeature} from "./step-drink-capabilities";
import {parseDay,jstDay} from "../shared/weight-trend";
import {applyPatch,emptyDetails,exact,isObject,normalizePatch,type Details} from "../shared/drink-day-optional-details";
type Bound={first<T>():Promise<T|null>;run():Promise<unknown>};
export type OptionalDetailsDb={prepare(sql:string):{bind(...args:unknown[]):Bound};batch(stmts:Bound[]):Promise<unknown[]>};
type Row={revision:number;purposes_json:string|null;plan_json:string|null;mood_before:number|null;mood_after:number|null;control_rating:number|null;hangover:number|null;next_day_impact:number|null;memo:string|null};
type Receipt={operation_id:string;local_day:string;revision:number;recorded_at:string;salt:string;request_digest:string};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(data:unknown,status=200)=>Response.json(data,{status,headers});
const fail=(error:string,status=422)=>json({error},status);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const validDay=(v:unknown,now:number):v is string=>typeof v==="string"&&parseDay(v)!==null&&v<=jstDay(now);
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,"0")).join("");
const receiptView=(r:Receipt)=>({status:"saved",operationId:r.operation_id,day:r.local_day,revision:r.revision,recordedAt:r.recorded_at});
const receipt=(db:OptionalDetailsDb,o:string,op:string)=>db.prepare("SELECT operation_id,local_day,revision,recorded_at,salt,request_digest FROM drink_day_optional_receipts WHERE owner_id=? AND operation_id=?").bind(o,op).first<Receipt>();
const read=(db:OptionalDetailsDb,o:string,day:string)=>db.prepare("SELECT revision,purposes_json,plan_json,mood_before,mood_after,control_rating,hangover,next_day_impact,memo FROM drink_day_optional_details WHERE owner_id=? AND local_day=?").bind(o,day).first<Row>();
const details=(r:Row|null):Details=>r?{purposes:r.purposes_json===null?null:JSON.parse(r.purposes_json),plan:r.plan_json===null?null:JSON.parse(r.plan_json),moodBefore:r.mood_before,moodAfter:r.mood_after,control:r.control_rating,hangover:r.hangover,nextDayImpact:r.next_day_impact,memo:r.memo}:emptyDetails();
const serial=(v:unknown)=>v===null?null:JSON.stringify(v);
async function parseBody(req:Request):Promise<unknown>{
 if(req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")return null;
 if(Number(req.headers.get("Content-Length")??0)>8192)return null;
 const raw=await req.text();if(new TextEncoder().encode(raw).length>8192)return null;
 try{return JSON.parse(raw)}catch{return null}
}
export type OptionalRemote=RemoteFeature&{passkey:boolean};
export function optionalDrinkCapabilities(req:Request,remote?:OptionalRemote){
 const read=remote?.passkey===true&&remote.read==="true"&&remoteOrigin(req,remote);
 return {read,write:read&&remote?.write==="true"};
}
export async function handleOptionalDetails(req:Request,db:OptionalDetailsDb,owner:string,flag?:string,clock:()=>number=Date.now,remote?:OptionalRemote):Promise<Response>{
 const u=new URL(req.url),path=u.pathname,method=req.method;
 const local=flag==="true"&&localHost(u)&&["http:","https:"].includes(u.protocol);
 const caps=optionalDrinkCapabilities(req,remote);
 if(owner!=="owner"||(!local&&!caps.read)||req.headers.get("Sec-Fetch-Site")!=="same-origin"||
  req.headers.get("X-Life-Log-Intent")!=="day-optional-v1")return fail("DISABLED",403);
 if(method!=="GET"&&(local?!isSafeLocalManual(req,flag):!caps.write||req.headers.get("Origin")!==u.origin||!!u.search))return fail("DISABLED",403);
 if(!["/api/drink-day-optional","/api/drink-day-optional/receipt"].includes(path))return fail("NOT_FOUND",404);
 try{
  if(method==="GET"){
   const key=path.endsWith("/receipt")?"operationId":"day";
   if([...u.searchParams.keys()].length!==1||!u.searchParams.has(key))return fail("QUERY");
   const v=u.searchParams.get(key)!;
   if(key==="operationId"){if(!uuid.test(v))return fail("OPERATION");const r=await receipt(db,owner,v);return r?json(receiptView(r)):fail("NOT_FOUND",404);}
   if(!validDay(v,clock()))return fail("DAY");
   const row=await read(db,owner,v);return json({day:v,revision:row?.revision??0,details:details(row)});
  }
  if(method!=="POST"||path.endsWith("/receipt"))return fail("METHOD",405);
  if(u.search)return fail("QUERY");
  const p=await parseBody(req);
  if(!isObject(p)||!exact(p,["operationId","day","expectedRevision","patch"])||typeof p.operationId!=="string"||
    !uuid.test(p.operationId)||typeof p.day!=="string"||parseDay(p.day)===null||typeof p.expectedRevision!=="number"||!Number.isSafeInteger(p.expectedRevision)||
    p.expectedRevision<0||p.expectedRevision>=Number.MAX_SAFE_INTEGER)return fail("PAYLOAD");
  const patch=normalizePatch(p.patch);if(!patch)return fail("PATCH");
  const op=p.operationId,day=p.day,rev=p.expectedRevision,canonical=JSON.stringify([day,rev,patch]);
  const replay=async(r:Receipt)=>await digest(JSON.stringify([r.salt,canonical]))===r.request_digest?json(receiptView(r)):fail("OPERATION_CONFLICT",409);
  const prior=await receipt(db,owner,op);if(prior)return replay(prior);
  const current=await read(db,owner,day);if((current?.revision??0)!==rev)return fail("STALE_REVISION",409);
  const now=clock(),at=new Date(now).toISOString(),old=details(current),next=applyPatch(old,patch,at);
  if(!validDay(day,now))return fail("DAY");
  if(next.plan?.timing==="prospective"&&next.plan!==old.plan&&day!==jstDay(now))return fail("PLAN_DAY");
  const salt=crypto.randomUUID(),hash=await digest(JSON.stringify([salt,canonical]));
  // CHECK(revision>0) fails inside the atomic batch if another operation moved the revision.
  // A conflicting operation UUID also aborts the entire batch; no raw payload in receipt.
  try{await db.batch([
   db.prepare("INSERT INTO drink_day_optional_receipts(owner_id,operation_id,local_day,revision,recorded_at,salt,request_digest) VALUES(?,?,?,CASE WHEN COALESCE((SELECT revision FROM drink_day_optional_details WHERE owner_id=? AND local_day=?),0)=? THEN ? ELSE 0 END,?,?,?)").bind(owner,op,day,owner,day,rev,rev+1,at,salt,hash),
   db.prepare("INSERT INTO drink_day_optional_details(owner_id,local_day,revision,purposes_json,plan_json,mood_before,mood_after,control_rating,hangover,next_day_impact,memo) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,local_day) DO UPDATE SET revision=excluded.revision,purposes_json=excluded.purposes_json,plan_json=excluded.plan_json,mood_before=excluded.mood_before,mood_after=excluded.mood_after,control_rating=excluded.control_rating,hangover=excluded.hangover,next_day_impact=excluded.next_day_impact,memo=excluded.memo").bind(owner,day,rev+1,serial(next.purposes),serial(next.plan),next.moodBefore,next.moodAfter,next.control,next.hangover,next.nextDayImpact,next.memo)
  ])}catch{
   const recovered=await receipt(db,owner,op);if(recovered)return replay(recovered);
   if(((await read(db,owner,day))?.revision??0)!==rev)return fail("STALE_REVISION",409);
   return fail("SAVE_UNVERIFIED",503);
  }
  const saved=await receipt(db,owner,op);return saved?replay(saved):fail("SAVE_UNVERIFIED",503);
 }catch{return fail("DATA_UNAVAILABLE",503)}
}

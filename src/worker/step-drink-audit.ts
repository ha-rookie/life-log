import type {ImportDb,Statement} from "./import";
import {featureRead,type FeatureConfig} from "./step-drink-capabilities";
import {parseDay} from "../shared/weight-trend";
import {uuid,normalize} from "./drink-day-batch";
import {verifyStepReceipt} from "./step-image-import";
import {decodeDateBatches} from "./drink-day-read";
import {replayEvents} from "./drink-day-amend";
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers});
const fail=(error:string,status=400)=>reply({error},status);
type StepHeader=Parameters<typeof verifyStepReceipt>[1]&{contract_version:string;review_digest:string};
type StepRow=Parameters<typeof verifyStepReceipt>[2][number];
type OriginalRow=Parameters<typeof decodeDateBatches>[0][number];
type DrinkHeader=Omit<OriginalRow,"kind"|"cups"|"volume_ml"|"abv_pct">&{source_id:string;review_digest:string};
type DrinkRow=Pick<OriginalRow,"kind"|"cups"|"volume_ml"|"abv_pct">;
type Event=Parameters<typeof replayEvents>[1][number];
type IndexRow={day:string;operationId:string};
const digest=/^[a-f0-9]{64}$/;
const day=(v:string|null):v is string=>v!==null&&parseDay(v)!==null&&!v.startsWith("0000");
async function snapshot(db:ImportDb,s:Statement[]):Promise<unknown[][]>{
 const out=await db.batch(s) as {results:unknown[]}[];
 if(!Array.isArray(out)||out.length!==s.length||out.some(x=>!Array.isArray(x?.results)))throw Error("SNAPSHOT");
 return out.map(x=>x.results);
}
export async function handleStepDrinkAudit(req:Request,db:ImportDb,owner:string,step:FeatureConfig,drink:FeatureConfig){
 const u=new URL(req.url),q=u.searchParams,kind=q.get("kind");
 if(owner!=="owner"||req.method!=="GET"||req.headers.get("Sec-Fetch-Site")!=="same-origin"||(req.headers.has("Origin")&&req.headers.get("Origin")!==u.origin))return fail("DENIED",403);
 if(kind!=="step"&&kind!=="drink")return fail("KIND");
 if(!featureRead(req,kind==="step"?step:drink))return fail("DISABLED",403);
 const exact=(required:string[],optional:string[]=[])=>required.every(k=>q.getAll(k).length===1)&&[...q.keys()].every(k=>[...required,...optional].includes(k)&&q.getAll(k).length===1);
 try{
 if(u.pathname==="/api/step-drink-audit/index"){
  if(!exact(["kind","from","to"],["afterDay","afterId"]))return fail("QUERY");
  const from=q.get("from"),to=q.get("to"),afterDay=q.get("afterDay"),afterId=q.get("afterId");
  if(!day(from)||!day(to)||from>to||Date.parse(to)-Date.parse(from)>29*86400000||(afterDay===null)!==(afterId===null)||afterDay!==null&&(!day(afterDay)||afterDay<from||afterDay>to||!uuid.test(afterId!)))return fail("RANGE");
  const sql=kind==="step"?"SELECT MIN(r.local_day) day,r.operation_id operationId FROM step_image_receipt_rows r JOIN step_image_receipts h ON h.owner_id=r.owner_id AND h.operation_id=r.operation_id WHERE r.owner_id=? AND r.local_day BETWEEN ? AND ? GROUP BY r.operation_id":"SELECT local_day day,operation_id operationId FROM drink_day_batches WHERE owner_id=? AND local_day BETWEEN ? AND ?";
  const orphan=kind==="step"?"SELECT 1 bad FROM step_image_receipts h WHERE h.owner_id=? AND NOT EXISTS(SELECT 1 FROM step_image_receipt_rows r WHERE r.owner_id=h.owner_id AND r.operation_id=h.operation_id) UNION ALL SELECT 1 FROM step_image_receipt_rows r WHERE r.owner_id=? AND r.local_day BETWEEN ? AND ? AND NOT EXISTS(SELECT 1 FROM step_image_receipts h WHERE h.owner_id=r.owner_id AND h.operation_id=r.operation_id) LIMIT 1":"SELECT 1 bad FROM drink_day_amendments e WHERE e.owner_id=? AND e.local_day BETWEEN ? AND ? AND NOT EXISTS(SELECT 1 FROM drink_day_batches b WHERE b.owner_id=e.owner_id AND b.operation_id=e.target_id AND b.local_day=e.local_day) UNION ALL SELECT 1 FROM drink_day_batch_rows r WHERE r.owner_id=? AND NOT EXISTS(SELECT 1 FROM drink_day_batches b WHERE b.owner_id=r.owner_id AND b.operation_id=r.operation_id) LIMIT 1";
  const result=await snapshot(db,[db.prepare("SELECT day,operationId FROM ("+sql+") WHERE day>? OR (day=? AND operationId>?) ORDER BY day,operationId LIMIT 21").bind(owner,from,to,afterDay??"",afterDay??"",afterId??""),db.prepare(orphan).bind(...(kind==="step"?[owner,owner,from,to]:[owner,from,to,owner]))]);
  if(result[1].length)throw Error("ORPHAN");
  const rows=result[0] as IndexRow[];
  if(rows.length>21||rows.some((x,i)=>!day(x.day)||x.day<from||x.day>to||!uuid.test(x.operationId)||i>0&&(x.day<rows[i-1].day||x.day===rows[i-1].day&&x.operationId<=rows[i-1].operationId)))throw Error("INDEX");
  const items=rows.slice(0,20);return reply({schemaVersion:1,kind,items,next:rows.length===21?items.at(-1):null});
 }
 if(u.pathname!=="/api/step-drink-audit/operation"||!exact(["kind","operationId"]))return fail("QUERY");
 const op=q.get("operationId")!;if(!uuid.test(op))return fail("OPERATION");
 if(kind==="step"){
  const [hs,rs]=await snapshot(db,[db.prepare("SELECT operation_id,contract_version,request_digest,review_digest,confirmed_at,expected_rows,inserted,skipped FROM step_image_receipts WHERE owner_id=? AND operation_id=?").bind(owner,op),db.prepare("SELECT local_day,steps,decision,reason,reference_kind,reference_id,reference_source FROM step_image_receipt_rows WHERE owner_id=? AND operation_id=? ORDER BY local_day LIMIT 8").bind(owner,op)]);
  if(!hs.length&&!rs.length)return fail("NOT_FOUND",404);
  if(hs.length!==1)throw Error("HEADER");const h=hs[0] as StepHeader,rows=rs as StepRow[];
  if(h.operation_id!==op||h.contract_version!=="step-image-v1"||!digest.test(h.review_digest))throw Error("HEADER");
  await verifyStepReceipt(owner,h,rows);
  return reply({schemaVersion:1,kind,operationId:op,header:h,rows,events:[]});
 }
 const [hs,rs,es,counts]=await snapshot(db,[
  db.prepare("SELECT operation_id,local_day,revision,state,source_id,recorded_at,request_digest,review_digest,candidate_json,expected_rows FROM drink_day_batches WHERE owner_id=? AND operation_id=?").bind(owner,op),
  db.prepare("SELECT kind,cups,volume_ml,abv_pct FROM drink_day_batch_rows WHERE owner_id=? AND operation_id=? ORDER BY kind LIMIT 11").bind(owner,op),
  db.prepare("SELECT operation_id,target_id,local_day,revision,action,reason,request_json,request_digest,before_json,after_json,source_digest,recorded_at,receipt_digest FROM drink_day_amendments WHERE owner_id=? AND target_id=? ORDER BY revision LIMIT 101").bind(owner,op),
  db.prepare("SELECT COUNT(*) n FROM drink_day_amendments WHERE owner_id=? AND local_day=(SELECT local_day FROM drink_day_batches WHERE owner_id=? AND operation_id=?)").bind(owner,owner,op)]);
 if(!hs.length&&!rs.length&&!es.length)return fail("NOT_FOUND",404);
 if(hs.length!==1||rs.length>10||es.length>100||counts.length!==1||Number((counts[0] as {n:number}).n)>100)throw Error("CAP");
 const h=hs[0] as DrinkHeader,rows=rs as DrinkRow[],events=es as Event[];
 if(h.operation_id!==op||h.source_id!=="manual:drink-day"||!day(h.local_day)||!digest.test(h.review_digest)||rows.length!==h.expected_rows||new Set(rows.map(x=>x.kind)).size!==rows.length||events.some(e=>!digest.test(e.source_digest)))throw Error("HEADER");
 const decoded=await decodeDateBatches((rows.length?rows:[{kind:null,cups:null,volume_ml:null,abv_pct:null}]).map(x=>({...h,...x})));
 if(decoded.length!==1||JSON.stringify(normalize(JSON.parse(h.candidate_json)))!==h.candidate_json)throw Error("ORIGINAL");
 await replayEvents(decoded[0],events);
 return reply({schemaVersion:1,kind,operationId:op,header:h,rows,events});
 }catch{return fail("AUDIT_UNVERIFIED",503);}
}

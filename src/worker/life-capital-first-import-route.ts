import {IMPORT_BUNDLE_MAX_BYTES,previewImportBundle,executeImportBundle} from "./life-capital-import-bundle";
import {lookupAcceptedReceipt,type AcceptedReceiptLocator} from "./life-capital-provenance-ledger";
import {readAcceptedLifeCapitalPeriod} from "./life-capital-accepted-read";
import {localHost,remoteOrigin} from "./step-drink-capabilities";
import type {LedgerDb} from "./life-capital-ledger";

export const FIRST_MONTH="2026-07";
const PREFIX="/api/life-capital/first-household/";
const INTENT="first-household-v1",LIMIT=2*IMPORT_BUNDLE_MAX_BYTES+16384;
const HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:HEADERS});
const fail=(code:string,status=400)=>json({status:"rejected",code},status);
const rec=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const enc=new TextEncoder();
export type FirstImportConfig={localOnly?:string;read?:string;write?:string;target?:string;origin?:string;passkey:boolean};
/** Narrow preflight only. Canonical integrity/definitions/metrics are verified by existing core. */
export function assertFirstBundle(raw:unknown):asserts raw is string{
 if(typeof raw!=="string"||raw.length>IMPORT_BUNDLE_MAX_BYTES||enc.encode(raw).length>IMPORT_BUNDLE_MAX_BYTES)throw Error("INVALID_FIRST_BUNDLE");
 let b:unknown;try{b=JSON.parse(raw)}catch{throw Error("INVALID_FIRST_BUNDLE")}
 if(!rec(b)||!rec(b.body)||!rec(b.body.projection)||!rec(b.body.projection.batch)||!rec(b.body.summary))throw Error("INVALID_FIRST_BUNDLE");
 const v=b.body.projection.batch,s=b.body.summary;
 if(v.source!=="household"||v.month!==FIRST_MONTH||v.expectedRevision!==0||v.sourceRevision!==1||b.body.mutation!==null||
 s.requestedCoverage!=="complete"||!rec(s.counts)||s.counts.pending!==0||!rec(s.reconciliation)||s.reconciliation.difference!==0||
 !Array.isArray(v.metrics)||!v.metrics.length||!v.metrics.every(x=>rec(x)&&x.coverage==="complete"))throw Error("FIRST_SCOPE_ONLY");
}
export function isFirstReceiptLocator(v:unknown):v is AcceptedReceiptLocator{
 return exact(v,["version","source","month","batchId","receiptDigest"])&&v.version===1&&v.source==="household"&&v.month===FIRST_MONTH&&
 typeof v.batchId==="string"&&/^lc4_[a-f0-9]{64}$/.test(v.batchId)&&hex(v.receiptDigest);
}
export async function readFirstJson(req:Request,max:number):Promise<unknown>{
 const declared=req.headers.get("Content-Length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))throw Error("FIRST_BODY_TOO_LARGE");
 const reader=req.body?.getReader();if(!reader)throw Error("INVALID_FIRST_JSON");
 const chunks:Uint8Array[]=[];let n=0;
 try{
  while(true){const item=await reader.read();if(item.done)break;n+=item.value.byteLength;
   if(n>max){await reader.cancel();throw Error("FIRST_BODY_TOO_LARGE")}chunks.push(item.value);}
 }finally{reader.releaseLock()}
 const bytes=new Uint8Array(n);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length}
 try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))}catch{throw Error("INVALID_FIRST_JSON")}
}
const unknown=()=>json({status:"unknown",code:"FIRST_RECEIPT_UNVERIFIED"},409);
/** Reuse the existing passkey capability response, never probe a disabled LC4 route. */
export function firstHouseholdCapabilities(req:Request,config:FirstImportConfig){
 const u=new URL(req.url);
 const local=config.localOnly==="true"&&localHost(u)&&(u.protocol==="http:"||u.protocol==="https:");
 const remote=remoteOrigin(req,{target:config.target,origin:config.origin});
 const read=config.passkey===true&&config.read==="true"&&(local||remote);
 return {read,write:read&&config.write==="true"};
}
/** Private browser-only route. No credential/configuration or network mutation. */
export async function handleFirstHouseholdImport(req:Request,db:LedgerDb,owner:string,config:FirstImportConfig,nowMs=Date.now()):Promise<Response>{
 const u=new URL(req.url),action=u.pathname.slice(PREFIX.length);
 if(owner!=="owner"||config.passkey!==true||!u.pathname.startsWith(PREFIX)||u.search||u.hash||
 req.headers.get("Sec-Fetch-Site")!=="same-origin")return fail("FIRST_ACCESS_DENIED",403);
 const {read,write}=firstHouseholdCapabilities(req,config);
 if(!read)return fail("FIRST_READ_DISABLED",403);
 if(action==="confirm"&&!write)return fail("FIRST_WRITE_DISABLED",403);
 const now=new Date(nowMs).toISOString(),asOf=new Date(nowMs+9*3600000).toISOString().slice(0,7);
 if(asOf<=FIRST_MONTH)return fail("FIRST_MONTH_NOT_CLOSED",409);
 if(action==="month"&&req.method==="GET"){
  try{return json(await readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month:FIRST_MONTH,source:"household"}))}
  catch{return fail("FIRST_MONTH_UNAVAILABLE",503)}
 }
 if(!["preview","confirm","receipt"].includes(action)||req.method!=="POST"||
 req.headers.get("Origin")!==u.origin||req.headers.get("X-Life-Log-Intent")!==INTENT||
 !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type")??""))return fail("FIRST_REQUEST_DENIED",403);
 try{
  const input=await readFirstJson(req,action==="receipt"?4096:LIMIT);
  if(action==="receipt"){
   if(!exact(input,["locator"])||!isFirstReceiptLocator(input.locator))return fail("FIRST_SCOPE_ONLY");
   return json(await lookupAcceptedReceipt(db,owner,asOf,now,input.locator));
  }
  if(action==="preview"){
   if(!exact(input,["bundle"]))return fail("INVALID_FIRST_JSON");
   assertFirstBundle(input.bundle);
   const p=await previewImportBundle(db,owner,asOf,now,input.bundle);
   if(p.status==="blocked")return json(p,409);
   if(p.basis.body.expectedRevision!==0||p.basis.body.priorReceiptDigest!==null||
      !isFirstReceiptLocator(p.receiptLocator)||p.preview.diff.currentRevision!==(p.status==="duplicate"?1:0))return fail("FIRST_SCOPE_ONLY",409);
   return json(p);
  }
  if(!exact(input,["bundle","basis","acceptDigest","confirmed","mapRetained","locatorRetained"])||
   input.confirmed!==true||input.mapRetained!==true||input.locatorRetained!==true||!hex(input.acceptDigest)||
   !rec(input.basis)||!rec(input.basis.body)||input.basis.body.source!=="household"||
   input.basis.body.month!==FIRST_MONTH||input.basis.body.expectedRevision!==0||input.basis.body.priorReceiptDigest!==null)return fail("FIRST_CONFIRMATION_REQUIRED");
  assertFirstBundle(input.bundle);
  const basisJson=JSON.stringify(input.basis);if(enc.encode(basisJson).length>8192)return fail("FIRST_BODY_TOO_LARGE",413);
  const result=await executeImportBundle(db,owner,asOf,now,input.bundle,basisJson,input.acceptDigest,"confirm");
  // All non-verified outcomes are non-success, including an ambiguous commit response.
  if(result.status!=="applied"&&result.status!=="duplicate")return unknown();
  const expected={version:1,source:"household",month:FIRST_MONTH,batchId:result.evidence.batchId,receiptDigest:result.evidence.digest};
  if(!isFirstReceiptLocator(expected)||result.evidence.revision!==1||result.evidence.currentRevision!==1)return unknown();
  const receipt=await lookupAcceptedReceipt(db,owner,asOf,now,expected);
  return receipt.status==="verified"&&receipt.revision===1&&receipt.currentRevision===1&&receipt.visibility==="current"?
    json({status:"verified",receipt}):unknown();
 }catch(e){
  // Never echo source data or exception details. A confirm may already have committed.
  if(action==="confirm"&&!(e instanceof Error&&["FIRST_BODY_TOO_LARGE","INVALID_FIRST_JSON","INVALID_FIRST_BUNDLE","FIRST_SCOPE_ONLY"].includes(e.message)))return unknown();
  const code=e instanceof Error&&["FIRST_BODY_TOO_LARGE","INVALID_FIRST_JSON","INVALID_FIRST_BUNDLE","FIRST_SCOPE_ONLY"].includes(e.message)?e.message:"FIRST_REQUEST_UNAVAILABLE";
  return fail(code,code==="FIRST_BODY_TOO_LARGE"?413:400);
 }
}

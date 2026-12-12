/** Client-independent LC4 REST interface; existing core/ledger remain authoritative. */
import {previewImportBundle,executeImportBundle,IMPORT_BUNDLE_MAX_BYTES} from "./life-capital-import-bundle";
import {readFirstJson} from "./life-capital-first-import-route";
import {lookupAcceptedReceipt} from "./life-capital-provenance-ledger";
import {readAcceptedLifeCapitalPeriod} from "./life-capital-accepted-read";
import {sessionPasskeyReference,activePasskeyReference,type AuthDb} from "./password-auth";
import {remoteOrigin} from "./step-drink-capabilities";
import {isMonth,isYear,SOURCES} from "../shared/life-capital-analysis";
import type {Source} from "../shared/life-capital-projection";
import type {LedgerDb} from "./life-capital-ledger";
import {serviceAuthorized,operation,issueGrant,grantSession,type MachineKeys,type Ready} from "./life-capital-api-auth";

export const LIFE_CAPITAL_API_PREFIX="/api/v1/life-capital/";
const OWNER="owner",PURPOSE="life-log:life-capital-api:grant:v1",INTENT="life-capital-api-v1",MAX=2*IMPORT_BUNDLE_MAX_BYTES+16384;
const HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:HEADERS});
const fail=(code:string,status=400)=>json({status:"rejected",code},status);
const uncertain=()=>json({status:"unknown",code:"RECEIPT_UNVERIFIED"},409);
const rec=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:unknown,ks:readonly string[]):v is Record<string,unknown>=>rec(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
export type LifeCapitalApiConfig=MachineKeys&{read?:string;write?:string;domainRead?:string;domainWrite?:string;target?:string;passkeyOnly?:string};
export function lifeCapitalApiCapabilities(req:Request,c:LifeCapitalApiConfig){
 const read=c.passkeyOnly==="true"&&c.read==="true"&&c.domainRead==="true"&&hex(c.serviceKey)&&remoteOrigin(req,{target:c.target,origin:c.origin});
 return {read,write:read&&c.write==="true"&&c.domainWrite==="true"&&hex(c.grantKey)&&c.grantKey!==c.serviceKey};
}
function validBundle(raw:unknown):raw is string{
 if(typeof raw!=="string"||raw.length>IMPORT_BUNDLE_MAX_BYTES||new TextEncoder().encode(raw).length>IMPORT_BUNDLE_MAX_BYTES)return false;
 try{const v:unknown=JSON.parse(raw);return rec(v)&&rec(v.body)&&!(rec(v.body.mutation)&&v.body.mutation.operation==="cancel")}catch{return false}
}
function locatorOnly(p:Ready){return {status:"receipt_only",operationRef:operation(p),receiptLocator:p.receiptLocator}}
export async function handleLifeCapitalApi(req:Request,db:LedgerDb,c:LifeCapitalApiConfig,ms=Date.now()):Promise<Response>{
 const u=new URL(req.url),action=u.pathname.slice(LIFE_CAPITAL_API_PREFIX.length),caps=lifeCapitalApiCapabilities(req,c);
 if(!u.pathname.startsWith(LIFE_CAPITAL_API_PREFIX)||!caps.read)return fail("API_READ_DISABLED",403);
 if((action==="approve"||action==="confirm")&&!caps.write)return fail("API_WRITE_DISABLED",403);
 const now=new Date(ms).toISOString(),sec=Math.floor(ms/1000),asOf=new Date(ms+9*3600000).toISOString().slice(0,7);
 let attempting=false;
 try{
  let session:string|null=null;
  if(action==="approve"){
   if(req.headers.has("Authorization")||req.headers.get("Origin")!==u.origin||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==INTENT)return fail("OWNER_REQUIRED",403);
   session=await sessionPasskeyReference(req,db as unknown as AuthDb,sec);
   if(!session)return fail("OWNER_REQUIRED",403);
  }else if(!await serviceAuthorized(req,c))return fail("SERVICE_REQUIRED",403);
  if(action==="period"&&req.method==="GET"){
   const q=u.searchParams,ys=q.get("year"),year=Number(ys),month=q.get("month"),source=q.get("source"),keys=[...q.keys()];
   if(keys.some(k=>!["year","month","source"].includes(k))||new Set(keys).size!==keys.length||!ys||!/^20\d\d$/.test(ys)||!isYear(year)||year>Number(asOf.slice(0,4))||
    (month!==null&&(!isMonth(month)||!month.startsWith(ys+"-")||month>=asOf))||(source!==null&&!SOURCES.includes(source as Source)))return fail("PERIOD");
   return json(await readAcceptedLifeCapitalPeriod(db,OWNER,asOf,now,{year,...(month?{month}:{}),...(source?{source:source as Source}:{})}));
  }
  if(req.method!=="POST"||u.search||u.hash||!["preview","approve","confirm","receipt"].includes(action)||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type")??""))return fail("REQUEST_DENIED",403);
  const input=await readFirstJson(req,action==="receipt"?4096:MAX);
  if(action==="receipt"){
   if(!exact(input,["locator"]))return fail("LOCATOR");
   const r=await lookupAcceptedReceipt(db,OWNER,asOf,now,input.locator);
   return json(r,r.status==="verified"?200:r.status==="not_found"?404:r.status==="mismatch"?409:r.status==="rejected"?400:503);
  }
  const keys=action==="preview"?["bundle"]:action==="approve"?["bundle","basisDigest","confirmed","mapRetained","locatorRetained"]:["bundle","operationRef","basisDigest","approvalRef"];
  if(!exact(input,keys)||!validBundle(input.bundle))return fail("BUNDLE_OR_REQUEST_INVALID");
  if(action==="approve"&&(!hex(input.basisDigest)||input.confirmed!==true||input.mapRetained!==true||input.locatorRetained!==true))return fail("CONFIRMATION_REQUIRED");
  if(action==="confirm"&&(!hex(input.basisDigest)||typeof input.operationRef!=="string"||!/^op_[a-f0-9]{64}$/.test(input.operationRef)))return fail("CONFIRMATION_REQUIRED");
  const p=await previewImportBundle(db,OWNER,asOf,now,input.bundle);
  if(p.status==="blocked")return json(p,409);
  if(action==="preview")return json({status:p.status,operationRef:operation(p),basisDigest:p.basis.digest,receiptLocator:p.receiptLocator,preview:p.preview});
  if(p.basis.digest!==input.basisDigest||(action==="confirm"&&input.operationRef!==operation(p)))return fail("BASIS_MISMATCH",409);
  if(p.status==="duplicate")return json(locatorOnly(p),409);
  if(action==="approve")return json({status:"approved",operationRef:operation(p),basisDigest:p.basis.digest,receiptLocator:p.receiptLocator,...await issueGrant(c,p,session!,sec,PURPOSE)});
  const signedSession=await grantSession(c,p,input.approvalRef,sec,PURPOSE);
  if(!signedSession||!await activePasskeyReference(signedSession,db as unknown as AuthDb,sec))return fail("OWNER_APPROVAL_REQUIRED",403);
  attempting=true;
  const r=await executeImportBundle(db,OWNER,asOf,now,input.bundle,JSON.stringify(p.basis),p.basis.digest,"confirm");
  const revision=p.basis.body.expectedRevision+1;
  if(r.status==="conflict"||r.status==="rejected")return json(r,409);
  if((r.status!=="applied"&&r.status!=="duplicate")||r.evidence.revision!==revision||
   r.evidence.batchId!==p.receiptLocator.batchId||r.evidence.digest!==p.receiptLocator.receiptDigest)return uncertain();
  const receipt=await lookupAcceptedReceipt(db,OWNER,asOf,now,p.receiptLocator);
  return receipt.status==="verified"&&receipt.revision===revision?json({status:"verified",receipt,receiptLocator:p.receiptLocator}):uncertain();
 }catch(e){
  if(attempting)return uncertain();
  if(e instanceof Error&&e.message==="FIRST_BODY_TOO_LARGE")return fail("BODY_TOO_LARGE",413);
  if(e instanceof Error&&e.message==="INVALID_FIRST_JSON")return fail("INVALID_JSON");
  return fail("API_UNAVAILABLE",503);
 }
}

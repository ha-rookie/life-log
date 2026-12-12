/** First household MCP transport only. Existing Owner browser and LC4 ledger remain canonical. */
import {previewImportBundle,executeImportBundle,IMPORT_BUNDLE_MAX_BYTES} from "./life-capital-import-bundle";
import {assertFirstBundle,readFirstJson,isFirstReceiptLocator,FIRST_MONTH} from "./life-capital-first-import-route";
import {lookupAcceptedReceipt} from "./life-capital-provenance-ledger";
import {sessionPasskeyReference,activePasskeyReference,type AuthDb} from "./password-auth";
import {remoteOrigin} from "./step-drink-capabilities";
import type {LedgerDb} from "./life-capital-ledger";

export const FIRST_MCP_PREFIX="/api/life-capital/first-household-mcp/";
const OWNER="owner",TTL=300,MAX=2*IMPORT_BUNDLE_MAX_BYTES+16384;
const HEADER={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:HEADER});
const fail=(code:string,status=403)=>json({status:"rejected",code},status);
const uncertain=()=>json({status:"unknown",code:"MCP_RECEIPT_UNVERIFIED"},409);
const rec=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:unknown,ks:readonly string[]):v is Record<string,unknown>=>rec(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const enc=new TextEncoder();
export type HouseholdMcpConfig={read?:string;write?:string;firstRead?:string;firstWrite?:string;target?:string;origin?:string;passkeyOnly?:string;serviceKey?:string;grantKey?:string};
export function householdMcpCapabilities(req:Request,c:HouseholdMcpConfig){
 const read=c.passkeyOnly==="true"&&c.read==="true"&&c.firstRead==="true"&&hex(c.serviceKey)&&remoteOrigin(req,{target:c.target,origin:c.origin});
 return {read,write:read&&c.write==="true"&&c.firstWrite==="true"&&hex(c.grantKey)&&c.grantKey!==c.serviceKey};
}
const hmac=(key:string)=>crypto.subtle.importKey("raw",enc.encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
const b64=(v:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
function decodeMac(s:string){return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0))}
async function serviceAuthorized(req:Request,c:HouseholdMcpConfig){
 // This is a separate machine credential, never a general Owner identity or cookie.
 if(req.headers.has("Cookie")||req.headers.has("Origin"))return false;
 const token=req.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
 if(!token||!hex(c.serviceKey))return false;
 const msg=enc.encode("life-log:first-household:service:v1");
 const proof=await crypto.subtle.sign("HMAC",await hmac(token),msg);
 return crypto.subtle.verify("HMAC",await hmac(c.serviceKey),proof,msg);
}
type Ready=Exclude<Awaited<ReturnType<typeof previewImportBundle>>,{status:"blocked"}>;
function operation(p:Ready){return "op_"+p.basis.body.bundleDigest}
function grantMessage(c:HouseholdMcpConfig,p:Ready,expiry:number,session:string){
 return enc.encode(JSON.stringify(["life-log:first-household:grant:v1",OWNER,c.origin,c.serviceKey,"confirm",operation(p),p.basis.digest,p.receiptLocator.receiptDigest,expiry,session]));
}
async function issueGrant(c:HouseholdMcpConfig,p:Ready,session:string,sec:number){
 const expiry=sec+TTL;
 const mac=await crypto.subtle.sign("HMAC",await hmac(c.grantKey!),grantMessage(c,p,expiry,session));
 return {approvalRef:"v1_"+expiry+"_"+session+"_"+b64(mac),expiresAt:new Date(expiry*1000).toISOString()};
}
async function grantSession(c:HouseholdMcpConfig,p:Ready,raw:unknown,sec:number):Promise<string|null>{
 if(typeof raw!=="string")return null;
 const m=raw.match(/^v1_([0-9]{10})_([a-f0-9]{64})_([A-Za-z0-9_-]{43})$/);
 if(!m)return null;
 const expiry=Number(m[1]),session=m[2];
 if(expiry<=sec||expiry>sec+TTL)return null;
 const valid=await crypto.subtle.verify("HMAC",await hmac(c.grantKey!),decodeMac(m[3]),grantMessage(c,p,expiry,session));
 return valid?session:null;
}
async function checkedPreview(db:LedgerDb,raw:unknown,asOf:string,now:string){
 assertFirstBundle(raw);
 const p=await previewImportBundle(db,OWNER,asOf,now,raw);
 if(p.status==="blocked"||p.basis.body.expectedRevision!==0||p.basis.body.priorReceiptDigest!==null||
 !isFirstReceiptLocator(p.receiptLocator)||p.preview.diff.currentRevision!==(p.status==="duplicate"?1:0))throw Error("MCP_PREVIEW_BLOCKED");
 return {p,bundle:raw};
}
const locatorOnly=(p:Ready)=>({status:"receipt_only",operationRef:operation(p),receiptLocator:p.receiptLocator});
/** Dedicated endpoints: the only machine route outside general browser Owner authorization. */
export async function handleFirstHouseholdMcp(req:Request,db:LedgerDb,c:HouseholdMcpConfig,nowMs=Date.now()):Promise<Response>{
 const u=new URL(req.url),action=u.pathname.slice(FIRST_MCP_PREFIX.length);
 if(!u.pathname.startsWith(FIRST_MCP_PREFIX)||u.search||u.hash||req.method!=="POST"||
 !["preview","approve","confirm","receipt"].includes(action)||
 !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type")??""))return fail("MCP_REQUEST_DENIED");
 const caps=householdMcpCapabilities(req,c);
 if(!caps.read)return fail("MCP_READ_DISABLED");
 if((action==="approve"||action==="confirm")&&!caps.write)return fail("MCP_WRITE_DISABLED");
 const sec=Math.floor(nowMs/1000),now=new Date(nowMs).toISOString(),asOf=new Date(nowMs+9*3600000).toISOString().slice(0,7);
 if(asOf<=FIRST_MONTH)return fail("MCP_MONTH_NOT_CLOSED",409);
 const authDb=db as unknown as AuthDb;
 let attempting=false;
 try{
  let session:string|null=null;
  if(action==="approve"){
   if(req.headers.has("Authorization")||req.headers.get("Origin")!==u.origin||
    req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!=="first-household-mcp-v1")return fail("MCP_OWNER_REQUIRED");
   session=await sessionPasskeyReference(req,authDb,sec);
   if(!session)return fail("MCP_OWNER_REQUIRED");
  }else if(!await serviceAuthorized(req,c))return fail("MCP_SERVICE_REQUIRED");
  const input=await readFirstJson(req,action==="receipt"?4096:MAX);
  if(action==="receipt"){
   if(!isFirstReceiptLocator(input))return fail("MCP_SCOPE_ONLY",400);
   return json(await lookupAcceptedReceipt(db,OWNER,asOf,now,input));
  }
  if(action==="preview"){
   if(!exact(input,["bundle"]))return fail("MCP_INVALID_REQUEST",400);
   const {p}=await checkedPreview(db,input.bundle,asOf,now);
   return json({status:p.status,operationRef:operation(p),basisDigest:p.basis.digest,receiptLocator:p.receiptLocator,
    requestedCoverage:p.preview.requestedCoverage,counts:p.preview.counts,reconciliation:p.preview.reconciliation,metrics:p.preview.diff.metrics,
    ...(p.status==="duplicate"?{receiptOnly:true}:{})});
  }
  if(action==="approve"){
   if(!exact(input,["bundle","basisDigest","confirmed","mapRetained","locatorRetained"])||
    input.confirmed!==true||input.mapRetained!==true||input.locatorRetained!==true||!hex(input.basisDigest))return fail("MCP_OWNER_APPROVAL_REQUIRED",400);
   const {p}=await checkedPreview(db,input.bundle,asOf,now);
   if(p.basis.digest!==input.basisDigest)return fail("MCP_BASIS_MISMATCH",409);
   if(p.status==="duplicate")return json(locatorOnly(p),409);
   return json({status:"approved",operationRef:operation(p),basisDigest:p.basis.digest,receiptLocator:p.receiptLocator,...await issueGrant(c,p,session!,sec)});
  }
  if(!exact(input,["bundle","operationRef","basisDigest","approvalRef"])||!hex(input.basisDigest)||
   typeof input.operationRef!=="string"||!/^op_[a-f0-9]{64}$/.test(input.operationRef))return fail("MCP_INVALID_REQUEST",400);
  const {p,bundle}=await checkedPreview(db,input.bundle,asOf,now);
  if(input.operationRef!==operation(p)||input.basisDigest!==p.basis.digest)return fail("MCP_BASIS_MISMATCH",409);
  if(p.status==="duplicate")return json(locatorOnly(p),409);
  const signedSession=await grantSession(c,p,input.approvalRef,sec);
  if(!signedSession||!await activePasskeyReference(signedSession,authDb,sec))return fail("MCP_OWNER_APPROVAL_REQUIRED");
  attempting=true;
  const result=await executeImportBundle(db,OWNER,asOf,now,bundle,JSON.stringify(p.basis),p.basis.digest,"confirm");
  if((result.status!=="applied"&&result.status!=="duplicate")||result.evidence.revision!==1||result.evidence.currentRevision!==1||
   result.evidence.batchId!==p.receiptLocator.batchId||result.evidence.digest!==p.receiptLocator.receiptDigest)return uncertain();
  const receipt=await lookupAcceptedReceipt(db,OWNER,asOf,now,p.receiptLocator);
  return receipt.status==="verified"&&receipt.revision===1&&receipt.currentRevision===1&&receipt.visibility==="current"?
   json({status:"verified",receipt,receiptLocator:p.receiptLocator}):uncertain();
 }catch(e){
  if(attempting)return uncertain();
  const code=e instanceof Error&&["FIRST_BODY_TOO_LARGE","INVALID_FIRST_JSON","INVALID_FIRST_BUNDLE","FIRST_SCOPE_ONLY","MCP_PREVIEW_BLOCKED"].includes(e.message)?e.message:"MCP_REQUEST_UNAVAILABLE";
  return fail(code,code==="FIRST_BODY_TOO_LARGE"?413:code==="MCP_REQUEST_UNAVAILABLE"?503:400);
 }
}

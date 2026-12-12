import {readFirstJson,firstHouseholdCapabilities,type FirstImportConfig} from "./life-capital-first-import-route";
import {IMPORT_BUNDLE_MAX_BYTES,previewImportBundle,executeImportBundle} from "./life-capital-import-bundle";
import {lookupAcceptedReceipt} from "./life-capital-provenance-ledger";
import {readAcceptedLifeCapitalPeriod} from "./life-capital-accepted-read";
import {isMonth,isYear,SOURCES} from "../shared/life-capital-analysis";
import type {Source} from "../shared/life-capital-projection";
import type {LedgerDb} from "./life-capital-ledger";
export const LC_BROWSER_PREFIX="/api/life-capital/browser/";
const INTENT="life-capital-browser-v1",HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:HEADERS});
const fail=(code:string,status=400)=>json({status:"rejected",code},status);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const bundle=(v:unknown):v is string=>typeof v==="string"&&v.length<=IMPORT_BUNDLE_MAX_BYTES&&new TextEncoder().encode(v).length<=IMPORT_BUNDLE_MAX_BYTES;
const unknown=()=>json({status:"unknown",code:"RECEIPT_UNVERIFIED"},409);
export async function handleLifeCapitalBrowser(req:Request,db:LedgerDb,owner:string,c:FirstImportConfig,ms=Date.now()){
 const u=new URL(req.url),action=u.pathname.slice(LC_BROWSER_PREFIX.length),caps=firstHouseholdCapabilities(req,c);
 if(owner!=="owner"||!caps.read||!u.pathname.startsWith(LC_BROWSER_PREFIX)||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==INTENT)return fail("ACCESS_DENIED",403);
 const now=new Date(ms).toISOString(),asOf=new Date(ms+9*3600000).toISOString().slice(0,7);
 if(req.method==="GET"&&action==="period"){
  const q=u.searchParams,ys=q.get("year"),year=Number(ys),month=q.get("month"),source=q.get("source"),keys=[...q.keys()];
  if(keys.some(k=>!["year","month","source"].includes(k))||new Set(keys).size!==keys.length||!ys||!/^20\d\d$/.test(ys)||!isYear(year)||year>Number(asOf.slice(0,4))||
   (month!==null&&(!isMonth(month)||!month.startsWith(ys+"-")||month>=asOf))||(source!==null&&!SOURCES.includes(source as Source)))return fail("PERIOD");
  try{return json(await readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year,...(month?{month}:{}),...(source?{source:source as Source}:{})}))}catch{return fail("PERIOD_UNAVAILABLE",503)}
 }
 if(req.method!=="POST"||!["preview","confirm","receipt"].includes(action)||u.search||req.headers.get("Origin")!==u.origin||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type")??""))return fail("REQUEST_DENIED",403);
 if(action==="confirm"&&!caps.write)return fail("WRITE_DISABLED",403);
 let v:unknown;
 try{v=await readFirstJson(req,action==="receipt"?4096:2*IMPORT_BUNDLE_MAX_BYTES+16384)}catch(e){return fail("BODY",e instanceof Error&&e.message==="FIRST_BODY_TOO_LARGE"?413:400)}
 try{
  if(action==="receipt"){
   if(!exact(v,["locator"]))return fail("LOCATOR");
   return json(await lookupAcceptedReceipt(db,owner,asOf,now,v.locator));
  }
  if(action==="preview"){
   if(!exact(v,["bundle"])||!bundle(v.bundle))return fail("BUNDLE");
   const p=await previewImportBundle(db,owner,asOf,now,v.bundle);return json(p,p.status==="blocked"?409:200);
  }
  if(!exact(v,["bundle","basis","acceptDigest","confirmed","mapRetained","locatorRetained"])||!bundle(v.bundle)||!hex(v.acceptDigest)||v.confirmed!==true||v.mapRetained!==true||v.locatorRetained!==true)return fail("CONFIRMATION_REQUIRED");
  const basis=JSON.stringify(v.basis);if(!basis||new TextEncoder().encode(basis).length>8192)return fail("BASIS");
  const r=await executeImportBundle(db,owner,asOf,now,v.bundle,basis,v.acceptDigest,"confirm");
  if(r.status!=="applied"&&r.status!=="duplicate")return unknown();
  // Recover only using independent accepted evidence, not an asserted client locator.
  if(!exact(v.basis,["body","digest"])||!v.basis.body||typeof v.basis.body!=="object")return unknown();
  const b=v.basis.body as Record<string,unknown>;
  const receipt=await lookupAcceptedReceipt(db,owner,asOf,now,{version:1,source:b.source,month:b.month,batchId:r.evidence.batchId,receiptDigest:r.evidence.digest});
  return receipt.status==="verified"&&receipt.revision===r.evidence.revision?json({status:"verified",receipt}):unknown();
 }catch{return action==="confirm"?unknown():fail("UNAVAILABLE",503)}
}

import {firstHouseholdCapabilities,readFirstJson,type FirstImportConfig} from "./life-capital-first-import-route";
import {sessionPasskeyReference,type AuthDb} from "./password-auth";
import {healthScopeAllowed,readHealthReceipt,type HealthDb,type HealthScope} from "./ai-health-commands";
import {pendingHealthInbox,confirmHealthInbox} from "./ai-health-inbox";
export const HEALTH_OWNER_PREFIX="/api/ai-health/";
const INTENT="ai-health-owner-v1",HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:HEADERS});
const fail=(code:string,status=400)=>json({status:"rejected",code},status);
const exact=(v:unknown,ks:string[]):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[0-9a-f]{12}$/,HEX=/^[a-f0-9]{64}$/;
export type HealthOwnerConfig=FirstImportConfig&{workbookId?:string;pauseCutoff?:string};
export function healthOwnerCapabilities(req:Request,c:HealthOwnerConfig,now=Date.now()){
 const caps=firstHouseholdCapabilities(req,c),ms=Date.parse(c.pauseCutoff??"");
 const scope:HealthScope={enabled:caps.read,owner:"owner",spreadsheetId:c.workbookId??"",pauseCutoffMs:ms,requireStaged:true};
 const read=healthScopeAllowed(scope,scope.spreadsheetId,now)&&typeof c.pauseCutoff==="string"&&new Date(ms).toISOString()===c.pauseCutoff;
 return {read,write:read&&caps.write,scope};
}
export async function handleHealthOwner(req:Request,db:HealthDb,owner:string,config:HealthOwnerConfig,now=Date.now()){
 const u=new URL(req.url),action=u.pathname.slice(HEALTH_OWNER_PREFIX.length),caps=healthOwnerCapabilities(req,config,now);
 if(owner!=="owner"||!u.pathname.startsWith(HEALTH_OWNER_PREFIX)||!caps.read||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==INTENT)return fail("ACCESS_DENIED",403);
 try{
  const session=await sessionPasskeyReference(req,db as unknown as AuthDb,Math.floor(now/1000));
  if(!session)return fail("PASSKEY_REQUIRED",403);
  if(req.method==="GET"&&action==="inbox"&&!u.search)return json({...await pendingHealthInbox(db,caps.scope,now),write:caps.write});
  if(req.method==="GET"&&action==="receipt"){
   const q=u.searchParams,id=q.get("id"),digest=q.get("digest");
   if(q.size!==2||!id||!digest||!UUID.test(id)||!HEX.test(digest))return fail("LOCATOR");
   const receipt=await readHealthReceipt(db,session,id,digest,now);
   return receipt?json({status:"verified",receipt}):fail("RECEIPT_UNVERIFIED",404);
  }
  if(req.method!=="POST"||action!=="confirm"||u.search||!caps.write||req.headers.get("Origin")!==u.origin||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type")??""))return fail("WRITE_DENIED",403);
  const v=await readFirstJson(req,4096);
  if(!exact(v,["confirmed","items"])||v.confirmed!==true||!Array.isArray(v.items)||v.items.length<1||v.items.length>10)return fail("CONFIRMATION");
  const ids=new Set<string>(),items:{id:string;digest:string}[]=[];
  for(const i of v.items){
   if(!exact(i,["id","digest"])||typeof i.id!=="string"||!UUID.test(i.id)||typeof i.digest!=="string"||!HEX.test(i.digest)||ids.has(i.id))return fail("CONFIRMATION");
   ids.add(i.id);items.push({id:i.id,digest:i.digest});
  }
  const outcomes=[];
  for(const i of items){
   const result=await confirmHealthInbox(db,caps.scope,session,i.id,i.digest,now);
   outcomes.push({id:i.id,digest:i.digest,result});
  }
  return json({outcomes});
 }catch{return fail("RESULT_UNAVAILABLE",503)}
}

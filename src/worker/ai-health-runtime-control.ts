import {firstHouseholdCapabilities,readFirstJson,type FirstImportConfig} from "./life-capital-first-import-route";
import {healthOwnerCapabilities,type HealthOwnerConfig} from "./ai-health-owner-route";
export const HEALTH_CONTROL_PREFIX="/api/ai-health-control/";
export const HEALTH_OBJECT_NAME="life-log-uat-health-v1";
const INTERNAL="https://health-runtime.internal/",INTENT="ai-health-control-v1";
const HEADERS={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const json=(v:unknown,status=200)=>Response.json(v,{status,headers:HEADERS});
const fail=(code:string,status=400)=>json({status:"rejected",code},status);
const HEX=/^[a-f0-9]{64}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const exact=(v:unknown,ks:string[]):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
type ObjectId={toString():string};
export type HealthNamespace={idFromName(name:string):ObjectId;get(id:ObjectId):{fetch(req:Request):Promise<Response>}};
export type HealthControlConfig=FirstImportConfig&{namespace?:HealthNamespace;start?:string;runtimeEnabled?:string;runtimeConfig?:string;recoveryJobId?:string;health:HealthOwnerConfig};
export function healthControlCapabilities(req:Request,c:HealthControlConfig){
 return {read:!!c.namespace&&firstHouseholdCapabilities(req,c).read,start:c.start==="true"};
}
type RuntimeStatus={enabled:boolean;job:{id:string;kind:"read"|"commands";started:number;possibleResultsWrite:boolean}|null;lastOutcome:string;nextRead:number;nextCommands:number;cpuSampleMs:null;cpuEvidence:"platform-enforced-unmeasured"};
const finite=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
function status(v:unknown):RuntimeStatus{
 if(!exact(v,["enabled","job","lastOutcome","nextRead","nextCommands","cpuSampleMs","cpuEvidence"])||typeof v.enabled!=="boolean"||typeof v.lastOutcome!=="string"||!["initialized","scheduled","running","interrupted","unresolved","runtime_error","stopped","reconciled","sheet_copy_verified","already","rejected"].includes(v.lastOutcome)||!finite(v.nextRead)||!finite(v.nextCommands)||v.cpuSampleMs!==null||v.cpuEvidence!=="platform-enforced-unmeasured")throw Error("STATUS");
 if(v.job!==null&&(!exact(v.job,["id","kind","started","possibleResultsWrite"])||typeof v.job.id!=="string"||!UUID.test(v.job.id)||(v.job.kind!=="read"&&v.job.kind!=="commands")||!finite(v.job.started)||typeof v.job.possibleResultsWrite!=="boolean"))throw Error("STATUS");
 return v as RuntimeStatus;
}
/** Only caller is the existing owner/passkey-authenticated Worker route. No browser-selected target. */
export async function handleHealthControl(req:Request,owner:string,c:HealthControlConfig,now=Date.now()){
 const u=new URL(req.url),action=u.pathname.slice(HEALTH_CONTROL_PREFIX.length),caps=healthControlCapabilities(req,c);
 if(owner!=="owner"||!u.pathname.startsWith(HEALTH_CONTROL_PREFIX)||!caps.read||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!==INTENT||u.search)return fail("ACCESS_DENIED",403);
 const get=req.method==="GET";
 if(get?!["target","status"].includes(action):req.method!=="POST"||!["initialize","start","stop","recover"].includes(action)||req.headers.get("Origin")!==u.origin||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get("Content-Type")??""))return fail("METHOD_DENIED",403);
 try{
  const ns=c.namespace!,id=ns.idFromName(HEALTH_OBJECT_NAME),objectId=id.toString();if(!HEX.test(objectId))throw Error("TARGET");
  if(action==="target")return json({objectId}); // does not instantiate an object
  let cfg:Record<string,unknown>;
  try{cfg=JSON.parse(c.runtimeConfig??"")}catch{return fail("CONFIG_NOT_READY",409)}
  if(!cfg||cfg.objectId!==objectId)return fail("CONFIG_NOT_READY",409);
  if(action==="initialize"||action==="start"){
   const h=healthOwnerCapabilities(req,c.health,now);
   if(!caps.start||!h.read||c.runtimeEnabled!=="true"||cfg.workbook!==h.scope.spreadsheetId||cfg.pauseCutoffMs!==h.scope.pauseCutoffMs)return fail("START_DENIED",403);
  }
  const call=async(path:string,body:unknown)=>{
   const r=await ns.get(id).fetch(new Request(INTERNAL+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}));
   return r;
  };
  const view=async()=>{
   const r=await call("status",{});if(!r.ok)throw Error("STATUS");
   const v=status(await r.json());return {...v,recoveryReady:!v.enabled&&!!v.job&&v.job.id===c.recoveryJobId};
  };
  if(action==="status")return json(await view());
  const v=await readFirstJson(req,1024);
  const phrases:Record<string,string>={initialize:"INITIALIZE FIXED HEALTH TARGET",start:"START FIXED HEALTH SYNC",stop:"STOP HEALTH SYNC"};
  if(action==="recover"){
   if(!exact(v,["confirmation","jobId"])||v.confirmation!=="DRAIN VERIFIED; READBACK ONLY"||typeof v.jobId!=="string"||!UUID.test(v.jobId)||v.jobId!==c.recoveryJobId)return fail("RECOVERY_GRANT_REQUIRED",403);
   const current=await view();if(!current.recoveryReady||current.job?.id!==v.jobId)return fail("RECOVERY_CONFLICT",409);
  }else if(!exact(v,["confirmation"])||v.confirmation!==phrases[action])return fail("CONFIRMATION");
  const r=await call(action,v);
  if(!r.ok)return fail("OPERATION_UNVERIFIED",r.status===409?409:503);
  // Return independently fetched state, not a generic success or raw response.
  return json(await view());
 }catch{return fail("STATE_UNAVAILABLE",503)}
}

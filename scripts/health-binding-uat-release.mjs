/** Explicit, stopped-runtime UAT deployment only. No D1 SQL, Google or Secrets writes. */
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,rmSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {checkDatabaseIdentity,checkGithubMainSha} from "./d1-schema-readonly.mjs";
import {prepareConfig,readRemoteSettings,assertSameBindings,WORKER,ORIGIN} from "./uat-ui-release-guard.mjs";
export const REGISTER="REGISTER LIFELOG HEALTH BINDING",PRESERVE="PRESERVE LIFELOG HEALTH BINDING";
const CLASS="AiHealthRuntime",BINDING="HEALTH_RUNTIME",TAG="health-runtime-v1";
const HEX=/^[a-f0-9]{32}$/;
const OFF=["HEALTH_RUNTIME_ENABLED","AI_HEALTH_CONTROL_ENABLED","AI_HEALTH_CONTROL_START_ENABLED","AI_HEALTH_READ_ENABLED","AI_HEALTH_WRITE_ENABLED","LC_MCP_READ_ENABLED","LC_MCP_WRITE_ENABLED","LC_MCP_ENABLED"];
export function namespaceMetadata(body){
 assert(body?.success===true&&Array.isArray(body.result),"NAMESPACE_METADATA");
 const rows=body.result,info=body.result_info;
 assert(rows.length<=100&&(!info||((info.page===undefined||info.page===1)&&(info.total_pages===undefined||info.total_pages<=1)&&(info.total_count===undefined||info.total_count===rows.length)))&& (rows.length<100||info?.total_count===rows.length),"NAMESPACE_INCOMPLETE");
 assert(rows.every(x=>x&&typeof x.script==="string"&&typeof x.class==="string"&&typeof x.id==="string"&&HEX.test(x.id)),"NAMESPACE_SHAPE");
 assert(new Set(rows.map(x=>x.id)).size===rows.length,"NAMESPACE_DUPLICATE");
 const own=rows.filter(x=>x.script===WORKER);
 if(!own.length)return null;
 assert(own.length===1&&own[0].class===CLASS&&own[0].use_sqlite===true,"NAMESPACE_TARGET");
 return {id:own[0].id,script:WORKER,class:CLASS,use_sqlite:true};
}
function assertStopped(state){
 const get=n=>state.bindings.find(b=>b.name===n);
 for(const n of OFF){const v=get(n);assert(!v||v.type==="plain_text"&&v.text==="false","RUNTIME_MUST_BE_DISABLED")}
 assert(!get("AI_HEALTH_RECOVERY_JOB_ID"),"RECOVERY_GRANT_PRESENT");
 for(const [n,v] of Object.entries({PASSWORD_ONLY_UAT:"true",LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN,LC_BROWSER_READ_ENABLED:"true",LC_PERSONAL_READ_ENABLED:"true",OPTIONAL_DRINK_REMOTE_READ_ENABLED:"true"}))assert(get(n)?.type==="plain_text"&&get(n).text===v,"EXISTING_CORE_REQUIRED");
}
function binding(state){return state.bindings.find(b=>b.name===BINDING)}
function exactExisting(state,ns){
 const b=binding(state);
 assert(ns&&HEX.test(ns.id)&&ns.class===CLASS&&ns.script===WORKER&&ns.use_sqlite===true&&b?.type==="durable_object_namespace"&&b.class_name===CLASS&&(b.namespace_id===undefined||b.namespace_id===ns.id),"NAMESPACE_BINDING_MISMATCH");
}
export function planHealthBinding(state,ns,configText,confirmation){
 assertStopped(state);
 assert([REGISTER,PRESERVE].includes(confirmation),"CONFIRMATION");
 if(confirmation===REGISTER)assert(!ns&&!binding(state),"ALREADY_REGISTERED_OR_AMBIGUOUS");
 else exactExisting(state,ns);
 const cfg=JSON.parse(prepareConfig(configText)),uat=cfg.env.uat;
 uat.durable_objects={bindings:[{name:BINDING,class_name:CLASS}]};
 uat.migrations=[{tag:TAG,new_sqlite_classes:[CLASS]}];
 return {cfg,confirmation,before:state,namespace:ns};
}
export function verifyHealthBinding(plan,after,ns){
 assertStopped(after);exactExisting(after,ns);
 if(plan.confirmation===PRESERVE){
  assert.deepEqual(ns,plan.namespace,"NAMESPACE_ID_CHANGED");
  assertSameBindings(plan.before,after);
 }else{
  assertSameBindings(plan.before,{...after,bindings:after.bindings.filter(b=>b.name!==BINDING)});
 }
 return true;
}
export async function readHealthNamespace(env,request=fetch){
 const token=env.CLOUDFLARE_API_TOKEN,account=env.CLOUDFLARE_ACCOUNT_ID;
 assert(typeof token==="string"&&token.length>0&&HEX.test(account??""),"CREDENTIAL_METADATA");
 const r=await request("https://api.cloudflare.com/client/v4/accounts/"+account+"/workers/durable_objects/namespaces?page=1&per_page=100",{method:"GET",headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(15000)});
 assert(r.ok,"NAMESPACE_HTTP");return namespaceMetadata(await r.json());
}
function wrangler(args,env){
 const r=spawnSync("npx",["--no-install","wrangler",...args],{env:{...env,CI:"true"},encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:180000,maxBuffer:4*1024*1024});
 assert.equal(r.status,0,"WRANGLER_FAILED");
}
async function run(env){
 assert.equal(env.GITHUB_REPOSITORY,"ha-rookie/life-log","REPO");assert.equal(env.GITHUB_REF,"refs/heads/main","REF");
 assert(["workflow_dispatch","workflow_run"].includes(env.GITHUB_EVENT_NAME)&&env.GITHUB_RUN_ATTEMPT==="1","EVENT");
 if(env.GITHUB_EVENT_NAME==="workflow_dispatch")assert(env.GITHUB_ACTOR==="ha-rookie"&&env.GITHUB_TRIGGERING_ACTOR==="ha-rookie","OWNER");
 assert(/^[a-f0-9]{40}$/.test(env.TARGET_SHA??""),"SHA");
 const source=readFileSync("src/worker/index.ts","utf8");
 assert(source.includes('export {AiHealthRuntime} from "./ai-health-runtime"')&&source.includes("return handleHealthControl("),"CONTROLLER_REQUIRED");
 const main=()=>checkGithubMainSha(fetch,env);
 const state=()=>readRemoteSettings(env,fetch,true),namespace=()=>readHealthNamespace(env);
 await main();await checkDatabaseIdentity(fetch,env);
 const before=await state(),ns=await namespace(),p=planHealthBinding(before,ns,readFileSync("wrangler.jsonc","utf8"),env.CONFIRMATION);
 const config=".wrangler-health-binding-"+randomBytes(8).toString("hex")+".json";
 try{
  writeFileSync(config,JSON.stringify(p.cfg),{mode:0o600,flag:"wx"});
  const args=["deploy","--config",config,"--env","uat","--keep-vars"];
  wrangler([...args,"--dry-run"],env);
  await main();assertSameBindings(before,await state());assert.deepEqual(ns,await namespace(),"NAMESPACE_CHANGED_BEFORE_DEPLOY");
  wrangler(args,env);
  const after=await state(),current=await namespace();verifyHealthBinding(p,after,current);
  for(const path of ["/api/ai-health/inbox","/api/ai-health-control/status","/api/ai-health-control/target"]){
   const r=await fetch(ORIGIN+path,{redirect:"manual",signal:AbortSignal.timeout(15000)});assert([401,403].includes(r.status),"ANONYMOUS_DENIAL");
  }
  console.log("Health SQLite binding "+(p.confirmation===REGISTER?"registered":"preserved")+"; namespace "+current.id+"; all other bindings unchanged; runtime disabled.");
 }finally{rmSync(config,{force:true})}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await run(process.env)}catch(e){console.error("HEALTH_BINDING_RELEASE_STOPPED: "+(typeof e?.message==="string"&&/^[A-Z_]+$/.test(e.message)?e.message:"UNEXPECTED"));process.exitCode=1}
}

#!/usr/bin/env node
/** Existing UAT Connector-only activation. No D1 operations. */
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomBytes} from "node:crypto";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {prepareConfig,readRemoteSettings,assertSameBindings,ORIGIN} from "./uat-ui-release-guard.mjs";
import {checkGithubMainSha} from "./d1-schema-readonly.mjs";
export const CONFIRM="RELEASE LIFELOG CONNECTOR";
const FLAGS={LC_MCP_READ_ENABLED:"true",LC_MCP_WRITE_ENABLED:"true"};
const KEYS=["LC_MCP_SERVICE_KEY","LC_MCP_GRANT_KEY"];
const hex=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
export function planMcpRelease(state,configText,serviceKey,randomKey=()=>randomBytes(32).toString("hex")){
 assert(hex(serviceKey),"SERVICE_KEY_REQUIRED");
 const cfg=JSON.parse(prepareConfig(configText)),get=n=>state.bindings.find(b=>b.name===n);
 for(const [n,v] of Object.entries({PASSWORD_ONLY_UAT:"true",LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN,LC_FIRST_LOCAL_ONLY:"false",LC_FIRST_READ_ENABLED:"true",LC_FIRST_WRITE_ENABLED:"true"})){
  assert(get(n)?.type==="plain_text"&&get(n).text===v,"FIRST_HOUSEHOLD_NOT_ACTIVE");
 }
 for(const n of Object.keys(FLAGS)){const old=get(n);assert(!old||old.type==="plain_text"&&["true","false"].includes(old.text),"MCP_FLAG_TYPE");}
 for(const n of KEYS){const old=get(n);assert(!old||old.type==="secret_text","MCP_KEY_TYPE");}
 const secrets={};
 if(!get(KEYS[0]))secrets[KEYS[0]]=serviceKey;
 if(!get(KEYS[1])){
  const grant=randomKey();assert(hex(grant)&&grant!==serviceKey,"GRANT_KEY_INVALID");secrets[KEYS[1]]=grant;
 }
 cfg.env.uat.vars={...FLAGS};
 const bindings=state.bindings.filter(b=>!Object.hasOwn(FLAGS,b.name)).map(b=>({...b}));
 for(const [name,text] of Object.entries(FLAGS))bindings.push({name,type:"plain_text",text});
 for(const name of Object.keys(secrets))bindings.push({name,type:"secret_text"});
 bindings.sort((a,b)=>a.name.localeCompare(b.name,"en"));
 return {cfg,secrets,expected:{...state,bindings}};
}
function wrangler(args,env){
 const safeEnv={...env,CI:"true"};delete safeEnv.LC_MCP_SERVICE_KEY;
 const result=spawnSync("npx",["--no-install","wrangler",...args],{env:safeEnv,encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:180000,maxBuffer:4*1024*1024});
 assert.equal(result.status,0,"WRANGLER_FAILED");
}
export async function verifyMcpTransport(serviceKey,request=fetch){
 const prefix=ORIGIN+"/api/life-capital/first-household-mcp/";
 async function probe(action,key,status,code){
  const r=await request(prefix+action,{method:"POST",headers:{"Content-Type":"application/json",...(key?{Authorization:"Bearer "+key}:{})},body:"{}",redirect:"error",signal:AbortSignal.timeout(15000)});
  assert.equal(r.status,status,"MCP_TRANSPORT_STATUS");
  const v=await r.json();assert(v?.status==="rejected"&&v.code===code,"MCP_TRANSPORT_RESULT");
 }
 await probe("receipt",null,403,"MCP_SERVICE_REQUIRED");
 await probe("receipt",serviceKey,400,"MCP_SCOPE_ONLY");
 await probe("confirm",serviceKey,400,"MCP_INVALID_REQUEST");
 const r=await request(ORIGIN+"/api/life-capital/first-household/month",{redirect:"manual",signal:AbortSignal.timeout(15000)});
 assert.equal(r.status,403,"BROWSER_ANONYMOUS_DENIAL");
}
async function run(env){
 assert.equal(env.GITHUB_REPOSITORY,"ha-rookie/life-log","REPO");
 assert.equal(env.GITHUB_REF,"refs/heads/main","REF");
 assert(["workflow_run","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME),"EVENT");
 assert.equal(env.CONFIRMATION,CONFIRM,"CONFIRMATION");
 assert(/^[a-f0-9]{40}$/.test(env.TARGET_SHA??""),"SHA");
 assert(hex(env.LC_MCP_SERVICE_KEY),"SERVICE_KEY_REQUIRED");
 const main=()=>checkGithubMainSha(fetch,env);
 await main();
 const before=await readRemoteSettings(env),p=planMcpRelease(before,readFileSync("wrangler.jsonc","utf8"),env.LC_MCP_SERVICE_KEY);
 const dir=mkdtempSync(join(tmpdir(),"lc-mcp-release-"));
 const config=".wrangler-mcp-release-"+randomBytes(8).toString("hex")+".json";
 try{
  writeFileSync(config,JSON.stringify(p.cfg),{mode:0o600,flag:"wx"});
  const args=["deploy","--config",config,"--env","uat","--keep-vars"];
  let secretFile;
  if(Object.keys(p.secrets).length){
   secretFile=join(dir,"keys.json");
   writeFileSync(secretFile,JSON.stringify(p.secrets),{mode:0o600,flag:"wx"});
  }
  await main();assertSameBindings(before,await readRemoteSettings(env));
  wrangler(secretFile?[...args,"--secrets-file",secretFile]:args,env);
  assertSameBindings(p.expected,await readRemoteSettings(env));
  await verifyMcpTransport(env.LC_MCP_SERVICE_KEY);
  console.log("Connector UAT transport enabled; existing bindings retained; no D1 operation or actual household import.");
 }finally{rmSync(config,{force:true});rmSync(dir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await run(process.env)}catch(e){console.error("CONNECTOR_RELEASE_STOPPED: "+(typeof e?.message==="string"&&/^[A-Z_]+$/.test(e.message)?e.message:"UNEXPECTED"));process.exitCode=1;}
}

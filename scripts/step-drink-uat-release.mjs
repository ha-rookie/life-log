import assert from "node:assert/strict";
import {readFileSync,writeFileSync,rmSync,readdirSync,mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {assertDailyReleaseContext,readDailyReleaseSchema,checkGithubMainSha,checkDatabaseIdentity,DAILY_MIGRATIONS,DATABASE_ID} from "./d1-schema-readonly.mjs";
import {prepareConfig,readRemoteSettings,assertSameBindings,ORIGIN} from "./uat-ui-release-guard.mjs";
const READ=["STEP_IMAGE_REMOTE_READ_ENABLED","DRINK_DAY_REMOTE_READ_ENABLED"];
const WRITE=["STEP_IMAGE_REMOTE_WRITE_ENABLED","DRINK_DAY_REMOTE_WRITE_ENABLED"];
const KEYS=["STEP_IMAGE_REVIEW_KEY","DRINK_DAY_REVIEW_KEY"];
const get=(state,n)=>state.bindings.find(b=>b.name===n);
export function planRelease(state,phase,configText){
 const cfg=JSON.parse(prepareConfig(configText));
 assert.equal(get(state,"PASSWORD_ONLY_UAT")?.text,"true","EXISTING_AUTH_MODE");
 assert.equal(get(state,"PASSWORD_ONLY_UAT")?.type,"plain_text","AUTH_TYPE");
 for(const name of [...READ,...WRITE,"DRINK_DAY_REMOTE_ANALYTICS_ENABLED"]){
  const v=get(state,name);assert(!v||v.type==="plain_text"&&["true","false"].includes(v.text),"FLAG_TYPE");
 }
 for(const [name,value] of [["STEP_DRINK_REMOTE_TARGET","uat"],["STEP_DRINK_REMOTE_ORIGIN",ORIGIN]]){
  const v=get(state,name);assert(!v||v.type==="plain_text"&&v.text===value,"EXISTING_TARGET");
 }
 for(const name of KEYS){const v=get(state,name);assert(!v||v.type==="secret_text","KEY_TYPE");}
 const active=WRITE.some(n=>get(state,n)?.text==="true");
 if(phase==="migrate"){assert(!active,"STOP_DAILY_WRITES_FIRST");return {vars:{},missing:[]};}
 assert(["deploy-read","activate","stop-writes"].includes(phase),"PHASE");
 if(phase==="deploy-read")assert(!active,"STOP_DAILY_WRITES_FIRST");
 if(phase==="activate")assert(READ.every(n=>get(state,n)?.text==="true"),"READ_DEPLOY_REQUIRED");
 const vars={"STEP_DRINK_REMOTE_TARGET":"uat","STEP_DRINK_REMOTE_ORIGIN":ORIGIN,"DRINK_DAY_REMOTE_ANALYTICS_ENABLED":"false"};
 for(const n of READ)vars[n]=phase==="stop-writes"?(get(state,n)?.text??"false"):"true";
 for(const n of WRITE)vars[n]=phase==="activate"?"true":"false";
 const missing=phase==="activate"?KEYS.filter(n=>!get(state,n)):[];
 cfg.env.uat.vars=vars;
 const bindings=state.bindings.filter(b=>!Object.hasOwn(vars,b.name)).map(b=>({...b}));
 for(const [name,text] of Object.entries(vars))bindings.push({name,type:"plain_text",text});
 for(const name of missing)bindings.push({name,type:"secret_text"});
 bindings.sort((a,b)=>a.name.localeCompare(b.name,"en"));
 return {config:JSON.stringify(cfg,null,2)+"\n",vars,missing,expected:{...state,bindings}};
}
export function requirePrefix(schema,phase,files){
 assert.deepEqual([...files].sort(),[...DAILY_MIGRATIONS].sort(),"MIGRATION_FILES");
 assert.equal(schema.status,"VERIFIED_PREFIX","SCHEMA");
 assert(Array.isArray(schema.pending),"PENDING");
 assert(schema.pending.length<=3&&JSON.stringify(schema.pending)===JSON.stringify(DAILY_MIGRATIONS.slice(9-schema.pending.length)),"MIGRATION_ORDER");
 if(phase!=="migrate")assert.equal(schema.pending.length,0,"MIGRATION_REQUIRED");
}
async function bookmark(env){
 const url="https://api.cloudflare.com/client/v4/accounts/"+env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID+"/time_travel/bookmark";
 const r=await fetch(url,{headers:{Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN},signal:AbortSignal.timeout(15000)});
 assert(r.ok,"BOOKMARK_HTTP");
 const j=await r.json(),b=j.result?.bookmark;
 assert(j.success===true&&typeof b==="string"&&/^[a-f0-9-]{20,120}$/i.test(b),"BOOKMARK");
 return b;
}
function wrangler(args,env){
 const result=spawnSync("npx",["--no-install","wrangler",...args],{env:{...env,CI:"true"},encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:180000,maxBuffer:4*1024*1024});
 assert.equal(result.status,0,"WRANGLER_FAILED"); // never print stdout, stderr or secret data
}
async function run(env){
 assertDailyReleaseContext(env);
 const text=readFileSync("wrangler.jsonc","utf8"),phase=env.RELEASE_PHASE;
 const main=()=>checkGithubMainSha(fetch,env);
 await main();await checkDatabaseIdentity(fetch,env);
 const before=await readRemoteSettings(env),p=planRelease(before,phase,text);
 const schema=await readDailyReleaseSchema(fetch,env,text);
 const files=readdirSync("migrations").filter(n=>n.endsWith(".sql"));
 requirePrefix(schema,phase,files);
 if(phase==="migrate"){
  if(!schema.pending.length){console.log("Daily schema already complete; no write.");return;}
  const point=await bookmark(env);
  console.log("Pre-migration Time Travel bookmark: "+point);
  await main();await checkDatabaseIdentity(fetch,env);
  assertSameBindings(before,await readRemoteSettings(env));
  const latest=await readDailyReleaseSchema(fetch,env,text);requirePrefix(latest,phase,files);assert.deepEqual(latest.pending,schema.pending,"PREFIX_CHANGED");
  wrangler(["d1","migrations","apply","DB","--env","uat","--remote"],env);
  requirePrefix(await readDailyReleaseSchema(fetch,env,text),"deploy-read",files);
  console.log("Daily additive migration verified. No Worker deployment.");return;
 }
 // Temporary config stays in repo root so assets/migrations paths resolve identically.
 const privateDir=mkdtempSync(join(tmpdir(),"daily-release-"));
 const config=".wrangler-daily-release-"+randomBytes(8).toString("hex")+".json";
 try{
  writeFileSync(config,p.config,{mode:0o600,flag:"wx"});
  const args=["deploy","--config",config,"--env","uat","--keep-vars"];
  wrangler([...args,"--dry-run"],env);
  let secretFile;
  if(p.missing.length){
   secretFile=join(privateDir,"keys.json");
   writeFileSync(secretFile,JSON.stringify(Object.fromEntries(p.missing.map(n=>[n,randomBytes(48).toString("base64url")]))),{mode:0o600,flag:"wx"});
  }
  await main();assertSameBindings(before,await readRemoteSettings(env));
  requirePrefix(await readDailyReleaseSchema(fetch,env,text),phase,files);
  wrangler(secretFile?[...args,"--secrets-file",secretFile]:args,env);
  assertSameBindings(p.expected,await readRemoteSettings(env));
  // No owner session or health record required to check anonymous denial.
  const anon=await fetch(ORIGIN+"/api/step-drink-capabilities",{redirect:"manual",signal:AbortSignal.timeout(15000)});
  assert([401,403,404].includes(anon.status),"ANONYMOUS_DENIAL");
  console.log("Daily release phase "+phase+" deployed; bindings verified. Actual owner/CPU acceptance remains.");
 }finally{rmSync(config,{force:true});rmSync(privateDir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv[2]==="--guard")assertDailyReleaseContext(process.env);
  else {assert.equal(process.argv[2],"--execute","MODE");await run(process.env);}
 }catch{console.error("DAILY_RELEASE_STOPPED; no automatic retry or restore. Inspect the failed phase.");process.exitCode=1;}
}

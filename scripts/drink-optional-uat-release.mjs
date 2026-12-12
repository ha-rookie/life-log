/** Non-MCP optional drinking activation on the existing UAT. */
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {DATABASE_ID,checkDatabaseIdentity,checkGithubMainSha} from "./d1-schema-readonly.mjs";
import {LC_MIGRATIONS} from "./life-capital-first-release.mjs";
import {prepareConfig,readRemoteSettings,assertSameBindings,ORIGIN} from "./uat-ui-release-guard.mjs";
export const OPTIONAL_MIGRATION="0012_drink_day_optional_details.sql";
export const MIGRATIONS=[...LC_MIGRATIONS,OPTIONAL_MIGRATION];
export const PERSONAL_MIGRATION="0013_life_capital_personal_records.sql";
export const CORE_MIGRATIONS=[...MIGRATIONS,PERSONAL_MIGRATION];
const PERSONAL_TABLES=["life_capital_personal_records","life_capital_personal_receipts"];
const PERSONAL_COLUMNS=[["owner_id","kind","period","record_id","revision","value_json","updated_at"],["owner_id","operation_id","kind","period","record_id","revision","recorded_at","salt","request_digest"]];
const TABLES=["drink_day_optional_details","drink_day_optional_receipts"];
const COLUMNS=[
 ["owner_id","local_day","revision","purposes_json","plan_json","mood_before","mood_after","control_rating","hangover","next_day_impact","memo"],
 ["owner_id","operation_id","local_day","revision","recorded_at","salt","request_digest"]
];
const FLAGS={OPTIONAL_DRINK_REMOTE_READ_ENABLED:"true",OPTIONAL_DRINK_REMOTE_WRITE_ENABLED:"true",OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED:"true"};
export function classifyOptionalSchema(ledger,objects,columns){
 assert(Array.isArray(ledger)&&Array.isArray(objects)&&Array.isArray(columns)&&columns.length===2,"SCHEMA_METADATA");
 const prefix=ledger.map(x=>x.name),n=prefix.length;
 assert((n===11||n===12)&&JSON.stringify(prefix)===JSON.stringify(MIGRATIONS.slice(0,n)),"MIGRATION_PREFIX");
 assert.deepEqual(objects.map(x=>x.name).sort(),n===12?TABLES.slice().sort():[],"OPTIONAL_TABLES");
 for(let i=0;i<2;i++)assert.deepEqual(columns[i].map(x=>x.name),n===12?COLUMNS[i]:[],"OPTIONAL_COLUMNS");
 return n===11?[OPTIONAL_MIGRATION]:[];
}
export function classifyCoreSchema(ledger,objects,columns,personalObjects,personalColumns){
 assert(Array.isArray(ledger)&&[11,12,13].includes(ledger.length)&&JSON.stringify(ledger.map(x=>x.name))===JSON.stringify(CORE_MIGRATIONS.slice(0,ledger.length)),"CORE_PREFIX");
 const pending=classifyOptionalSchema(ledger.slice(0,12),objects,columns);
 assert(Array.isArray(personalObjects)&&Array.isArray(personalColumns)&&personalColumns.length===2,"PERSONAL_METADATA");
 const present=ledger.length===13;
 assert.deepEqual(personalObjects.map(x=>x.name).sort(),present?PERSONAL_TABLES.slice().sort():[],"PERSONAL_TABLES");
 for(let i=0;i<2;i++)assert.deepEqual(personalColumns[i].map(x=>x.name),present?PERSONAL_COLUMNS[i]:[],"PERSONAL_COLUMNS");
 return [...pending,...(present?[]:[PERSONAL_MIGRATION])];
}
export function planOptionalRelease(state,configText,core=false){
 const cfg=JSON.parse(prepareConfig(configText)),get=n=>state.bindings.find(b=>b.name===n);
 for(const [n,v] of Object.entries({PASSWORD_ONLY_UAT:"true",STEP_DRINK_REMOTE_TARGET:"uat",STEP_DRINK_REMOTE_ORIGIN:ORIGIN,DRINK_DAY_REMOTE_READ_ENABLED:"true"}))
  assert(get(n)?.type==="plain_text"&&get(n).text===v,"EXISTING_R1_REQUIRED");
 if(core)for(const [n,v] of Object.entries({LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN}))assert(get(n)?.type==="plain_text"&&get(n).text===v,"EXISTING_LC_REQUIRED");
 const flags=core?{...FLAGS,LC_PERSONAL_READ_ENABLED:"true",LC_PERSONAL_WRITE_ENABLED:"true",LC_BROWSER_READ_ENABLED:"true",LC_BROWSER_WRITE_ENABLED:"true"}:FLAGS;
 for(const n of Object.keys(flags)){const v=get(n);assert(!v||v.type==="plain_text"&&["true","false"].includes(v.text),"OPTIONAL_FLAG_TYPE");}
 cfg.env.uat.vars={...flags};
 const bindings=state.bindings.filter(b=>!Object.hasOwn(flags,b.name)).map(b=>({...b}));
 for(const [name,text] of Object.entries(flags))bindings.push({name,type:"plain_text",text});
 bindings.sort((a,b)=>a.name.localeCompare(b.name,"en"));
 return {cfg,expected:{...state,bindings}};
}
function wrangler(args,env){
 const r=spawnSync("npx",["--no-install","wrangler",...args],{env:{...env,CI:"true"},encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:180000,maxBuffer:4*1024*1024});
 assert.equal(r.status,0,"WRANGLER_FAILED");return r.stdout;
}
function query(sql,env){
 const v=JSON.parse(wrangler(["d1","execute","DB","--env","uat","--remote","--json","--command",sql],env));
 assert(Array.isArray(v)&&v.length===1&&v[0].success===true&&Array.isArray(v[0].results),"SCHEMA_QUERY");return v[0].results;
}
function schema(env,core){
 const ledger=query("SELECT name FROM d1_migrations ORDER BY id",env);
 const objects=query("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('drink_day_optional_details','drink_day_optional_receipts')",env),columns=TABLES.map(n=>query("PRAGMA table_info('"+n+"')",env));
 return core?classifyCoreSchema(ledger,objects,columns,query("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('life_capital_personal_records','life_capital_personal_receipts')",env),PERSONAL_TABLES.map(n=>query("PRAGMA table_info('"+n+"')",env))):classifyOptionalSchema(ledger,objects,columns);
}
async function bookmark(env){
 const r=await fetch("https://api.cloudflare.com/client/v4/accounts/"+env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID+"/time_travel/bookmark",{headers:{Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN},signal:AbortSignal.timeout(15000)});
 assert(r.ok,"BOOKMARK_HTTP");const j=await r.json(),b=j.result?.bookmark;
 assert(j.success===true&&typeof b==="string"&&/^[a-f0-9-]{20,120}$/i.test(b),"BOOKMARK");return b;
}
async function run(env){
 assert.equal(env.GITHUB_REPOSITORY,"ha-rookie/life-log","REPO");
 assert.equal(env.GITHUB_REF,"refs/heads/main","REF");
 assert(["workflow_run","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME),"EVENT");
 const core=env.CONFIRMATION==="RELEASE LIFELOG NON-MCP CORE";
 assert(core||env.CONFIRMATION==="RELEASE LIFELOG OPTIONAL DRINK","CONFIRMATION");
 const migrations=core?CORE_MIGRATIONS:MIGRATIONS;
 if(core){assert(readFileSync("src/worker/index.ts","utf8").includes("handleLifeCapitalBrowser"),"BROWSER_CODE_REQUIRED");}
 assert(/^[a-f0-9]{40}$/.test(env.TARGET_SHA??""),"SHA");
 const main=()=>checkGithubMainSha(fetch,env);
 await main();await checkDatabaseIdentity(fetch,env);
 const before=await readRemoteSettings(env),p=planOptionalRelease(before,readFileSync("wrangler.jsonc","utf8"),core),pending=schema(env,core);
 const dir=mkdtempSync(".optional-release-"),config=dir+".json";
 try{
  if(pending.length){
   console.log("Pre-migration Time Travel bookmark: "+await bookmark(env));
   await main();assertSameBindings(before,await readRemoteSettings(env));
   for(const file of migrations)copyFileSync(join("migrations",file),join(dir,file));
   const cfg=structuredClone(p.cfg);cfg.env.uat.d1_databases[0].migrations_dir=dir;
   writeFileSync(config,JSON.stringify(cfg),{mode:0o600,flag:"wx"});
   wrangler(["d1","migrations","apply","DB","--config",config,"--env","uat","--remote"],env);
   assert.equal(schema(env,core).length,0,"OPTIONAL_MIGRATION_INCOMPLETE");
   rmSync(config,{force:true});console.log(core?"Only pending non-MCP migrations 0012/0013 applied.":"Only pending optional migration 0012 applied.");
  }
  writeFileSync(config,JSON.stringify(p.cfg),{mode:0o600,flag:"wx"});
  await main();assertSameBindings(before,await readRemoteSettings(env));
  wrangler(["deploy","--config",config,"--env","uat","--keep-vars"],env);
  assertSameBindings(p.expected,await readRemoteSettings(env));
  for(const path of ["/api/drink-day-optional","/api/drink-outing-analysis",...(core?["/api/life-capital/personal/day","/api/life-capital/browser/period"]:[])]){
   const r=await fetch(ORIGIN+path,{redirect:"manual",signal:AbortSignal.timeout(15000)});
   assert([401,403].includes(r.status),"ANONYMOUS_DENIAL");
  }
  console.log((core?"Non-MCP core":"Optional drinking")+" deployed; unrelated bindings retained; no actual owner data accessed.");
 }finally{rmSync(config,{force:true});rmSync(dir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await run(process.env)}catch(e){console.error("OPTIONAL_RELEASE_STOPPED: "+(typeof e?.message==="string"&&/^[A-Z_]+$/.test(e.message)?e.message:"UNEXPECTED"));process.exitCode=1;}
}

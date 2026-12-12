/** Initial household deployment on existing protected UAT. No business-row queries. */
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {DAILY_MIGRATIONS,DATABASE_ID,checkDatabaseIdentity,checkGithubMainSha} from "./d1-schema-readonly.mjs";
import {prepareConfig,readRemoteSettings,assertSameBindings,ORIGIN} from "./uat-ui-release-guard.mjs";
export const LC_MIGRATIONS=[...DAILY_MIGRATIONS,"0010_life_capital_ledger.sql","0011_life_capital_accepted_compact.sql"];
const FLAGS={LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN,LC_FIRST_LOCAL_ONLY:"false",LC_FIRST_READ_ENABLED:"true",LC_FIRST_WRITE_ENABLED:"true"};
const names=["life_capital_ledger","idx_lc_owner_month","life_capital_provenance_no_downgrade","life_capital_compact_insert_guard","life_capital_compact_immutable"];
const BASE_COLUMNS=["owner_id","batch_id","source","local_month","revision","source_revision","digest","metrics_json","provenance_json"];
export function classifySchema(ledger,objects,columns){
 assert(Array.isArray(ledger)&&Array.isArray(objects)&&Array.isArray(columns),"SCHEMA_METADATA");
 const prefix=ledger.map(x=>x.name),n=prefix.length;
 assert(n>=9&&n<=11&&JSON.stringify(prefix)===JSON.stringify(LC_MIGRATIONS.slice(0,n)),"MIGRATION_PREFIX");
 const expectedNames=n===9?[]:n===10?names.slice(0,3):names;
 const expectedColumns=n===9?[]:n===10?BASE_COLUMNS:[...BASE_COLUMNS,"accepted_receipt_digest","compact_json"];
 // SQLite includes implicit autoindexes; explicit objects only.
 assert.deepEqual(objects.map(x=>x.name).sort(),expectedNames.slice().sort(),"LC_OBJECTS");
 assert.deepEqual(columns.map(x=>x.name),expectedColumns,"LC_COLUMNS");
 return LC_MIGRATIONS.slice(n);
}
export function planHouseholdRelease(state,configText){
 const cfg=JSON.parse(prepareConfig(configText)),get=n=>state.bindings.find(b=>b.name===n);
 assert.equal(get("PASSWORD_ONLY_UAT")?.type,"plain_text","AUTH_TYPE");
 assert.equal(get("PASSWORD_ONLY_UAT")?.text,"true","AUTH_MODE");
 for(const [n,v] of Object.entries(FLAGS)){
  const old=get(n);
  assert(!old||old.type==="plain_text"&&(n.endsWith("TARGET")||n.endsWith("ORIGIN")?old.text===v:["true","false"].includes(old.text)),"LC_FLAG_TYPE");
 }
 cfg.env.uat.vars={...FLAGS};
 const bindings=state.bindings.filter(b=>!Object.hasOwn(FLAGS,b.name)).map(b=>({...b}));
 for(const [name,text] of Object.entries(FLAGS))bindings.push({name,type:"plain_text",text});
 bindings.sort((a,b)=>a.name.localeCompare(b.name,"en"));
 return {cfg,expected:{...state,bindings}};
}
function wrangler(args,env){
 const result=spawnSync("npx",["--no-install","wrangler",...args],{env:{...env,CI:"true"},encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:180000,maxBuffer:4*1024*1024});
 assert.equal(result.status,0,"WRANGLER_FAILED");
 return result.stdout;
}
const SQL={
 ledger:"SELECT name FROM d1_migrations ORDER BY id",
 objects:"SELECT name FROM sqlite_schema WHERE tbl_name='life_capital_ledger' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name",
 columns:"PRAGMA table_info('life_capital_ledger')"
};
function query(sql,env){
 const v=JSON.parse(wrangler(["d1","execute","DB","--env","uat","--remote","--json","--command",sql],env));
 assert(Array.isArray(v)&&v.length===1&&v[0].success===true&&Array.isArray(v[0].results),"SCHEMA_QUERY");
 return v[0].results;
}
function schema(env){return classifySchema(query(SQL.ledger,env),query(SQL.objects,env),query(SQL.columns,env))}
async function bookmark(env){
 const r=await fetch("https://api.cloudflare.com/client/v4/accounts/"+env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID+"/time_travel/bookmark",{headers:{Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN},signal:AbortSignal.timeout(15000)});
 assert(r.ok,"BOOKMARK_HTTP");const j=await r.json(),b=j.result?.bookmark;
 assert(j.success===true&&typeof b==="string"&&/^[a-f0-9-]{20,120}$/i.test(b),"BOOKMARK");return b;
}
async function run(env){
 assert.equal(env.GITHUB_REPOSITORY,"ha-rookie/life-log","REPO");
 assert.equal(env.GITHUB_REF,"refs/heads/main","REF");
 assert(["workflow_run","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME),"EVENT");
 assert.equal(env.CONFIRMATION,"RELEASE LIFELOG FIRST HOUSEHOLD","CONFIRMATION");
 assert(/^[a-f0-9]{40}$/.test(env.TARGET_SHA??""),"SHA");
 const main=()=>checkGithubMainSha(fetch,env);
 await main();await checkDatabaseIdentity(fetch,env);
 const before=await readRemoteSettings(env),p=planHouseholdRelease(before,readFileSync("wrangler.jsonc","utf8"));
 const pending=schema(env);
 // Keep temporary configuration in repository root for relative assets/entry paths.
 const dir=mkdtempSync(".lc-release-"),config=dir+".json";
 try{
  if(pending.length){
   console.log("Pre-migration Time Travel bookmark: "+await bookmark(env));
   await main();
   for(const file of LC_MIGRATIONS)copyFileSync(join("migrations",file),join(dir,file));
   const cfg=structuredClone(p.cfg);
   cfg.env.uat.d1_databases[0].migrations_dir=dir;
   writeFileSync(config,JSON.stringify(cfg),{mode:0o600,flag:"wx"});
   wrangler(["d1","migrations","apply","DB","--config",config,"--env","uat","--remote"],env);
   assert.equal(schema(env).length,0,"LC_MIGRATION_INCOMPLETE");
   rmSync(config,{force:true});
   console.log("Only pending LC migrations applied.");
  }else console.log("LC migrations already applied.");
  writeFileSync(config,JSON.stringify(p.cfg),{mode:0o600,flag:"wx"});
  await main();assertSameBindings(before,await readRemoteSettings(env));
  wrangler(["deploy","--config",config,"--env","uat","--keep-vars"],env);
  assertSameBindings(p.expected,await readRemoteSettings(env));
  const anon=await fetch(ORIGIN+"/api/life-capital/first-household/month",{redirect:"manual",signal:AbortSignal.timeout(15000)});
  assert([401,403,404].includes(anon.status),"ANONYMOUS_DENIAL");
  console.log("First household deployed; existing bindings retained. Actual owner import not executed.");
 }finally{rmSync(config,{force:true});rmSync(dir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await run(process.env)}catch(e){console.error("FIRST_HOUSEHOLD_RELEASE_STOPPED: "+(typeof e?.message==="string"&&/^[A-Z_]+$/.test(e.message)?e.message:"UNEXPECTED"));process.exitCode=1;}
}

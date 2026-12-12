/** Non-MCP optional drinking activation on the existing UAT. */
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {readHealthNamespace} from "./health-binding-uat-release.mjs";
import {spawnSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {DATABASE_ID,checkDatabaseIdentity,checkGithubMainSha} from "./d1-schema-readonly.mjs";
import {LC_MIGRATIONS} from "./life-capital-first-release.mjs";
import {prepareConfig,readRemoteSettings,assertSameBindings,ORIGIN} from "./uat-ui-release-guard.mjs";
export const OPTIONAL_MIGRATION="0012_drink_day_optional_details.sql";
export const MIGRATIONS=[...LC_MIGRATIONS,OPTIONAL_MIGRATION];
export const PERSONAL_MIGRATION="0013_life_capital_personal_records.sql";
export const CORE_MIGRATIONS=[...MIGRATIONS,PERSONAL_MIGRATION];
export const HEALTH_MIGRATION="0014_ai_health_commands.sql";
export const ALL_CORE_MIGRATIONS=[...CORE_MIGRATIONS,HEALTH_MIGRATION];
const HEALTH_TABLES=["sync_health_approvals","sync_command_ledger","sync_health_inbox"];
const HEALTH_COLUMNS=[["owner_id","command_id","payload_digest","workbook_id","session_ref","expires_at"],["owner_id","command_id","payload_digest","record_key","committed_at","accepted"],["owner_id","command_id","workbook_id","payload_digest","command_json","requested_at_ms","first_seen_ms","blocked"]];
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
export function classifyFullCoreSchema(ledger,objects,columns,personalObjects,personalColumns,healthObjects,healthColumns,healthIndex){
 assert(Array.isArray(ledger)&&[11,12,13,14].includes(ledger.length)&&JSON.stringify(ledger.map(x=>x.name))===JSON.stringify(ALL_CORE_MIGRATIONS.slice(0,ledger.length)),"FULL_CORE_PREFIX");
 const pending=classifyCoreSchema(ledger.slice(0,13),objects,columns,personalObjects,personalColumns),present=ledger.length===14;
 assert(Array.isArray(healthObjects)&&Array.isArray(healthColumns)&&healthColumns.length===3&&Array.isArray(healthIndex),"HEALTH_METADATA");
 assert.deepEqual(healthObjects.map(x=>x.name).sort(),present?HEALTH_TABLES.slice().sort():[],"HEALTH_TABLES");
 for(let i=0;i<3;i++)assert.deepEqual(healthColumns[i].map(x=>x.name),present?HEALTH_COLUMNS[i]:[],"HEALTH_COLUMNS");
 assert.deepEqual(healthIndex.map(x=>x.name),present?["owner_id","workbook_id","blocked","first_seen_ms"]:[],"HEALTH_INDEX");
 return [...pending,...(present?[]:[HEALTH_MIGRATION])];
}
export function planOptionalRelease(state,configText,core=false,healthSchema=false){
 const cfg=JSON.parse(prepareConfig(configText)),get=n=>state.bindings.find(b=>b.name===n);
 for(const [n,v] of Object.entries({PASSWORD_ONLY_UAT:"true",STEP_DRINK_REMOTE_TARGET:"uat",STEP_DRINK_REMOTE_ORIGIN:ORIGIN,DRINK_DAY_REMOTE_READ_ENABLED:"true"}))
  assert(get(n)?.type==="plain_text"&&get(n).text===v,"EXISTING_R1_REQUIRED");
 if(core)for(const [n,v] of Object.entries({LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN}))assert(get(n)?.type==="plain_text"&&get(n).text===v,"EXISTING_LC_REQUIRED");
 if(healthSchema){assert(core,"CORE_REQUIRED");for(const n of ["AI_HEALTH_READ_ENABLED","AI_HEALTH_WRITE_ENABLED"]){const v=get(n);assert(!v||v.type==="plain_text"&&v.text==="false","HEALTH_RUNTIME_MUST_BE_DISABLED");}}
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
function query(sql,env,readBudget){
 const v=JSON.parse(wrangler(["d1","execute","DB","--env","uat","--remote","--json","--command",sql],env));
 assert(Array.isArray(v)&&v.length===1&&v[0].success===true&&Array.isArray(v[0].results),"SCHEMA_QUERY");
 if(readBudget){const m=v[0].meta;assert(m&&Number.isSafeInteger(m.rows_read)&&m.rows_read>=0&&m.rows_written===0&&m.changes===0&&m.changed_db===false,"ARCHIVE_QUERY_METADATA");readBudget(m.rows_read);}
 return v[0].results;
}
function schema(env,core,healthSchema,q=sql=>query(sql,env)){
 const ledger=q("SELECT name FROM d1_migrations ORDER BY id");
 const objects=q("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('drink_day_optional_details','drink_day_optional_receipts')"),columns=TABLES.map(n=>q("PRAGMA table_info('"+n+"')"));
 if(!core)return classifyOptionalSchema(ledger,objects,columns);
 const personalObjects=q("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('life_capital_personal_records','life_capital_personal_receipts')"),personalColumns=PERSONAL_TABLES.map(n=>q("PRAGMA table_info('"+n+"')"));
 if(!healthSchema)return classifyCoreSchema(ledger,objects,columns,personalObjects,personalColumns);
 const healthObjects=q("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('sync_health_approvals','sync_command_ledger','sync_health_inbox')"),healthColumns=HEALTH_TABLES.map(n=>q("PRAGMA table_info('"+n+"')")),healthIndex=q("PRAGMA index_info('idx_health_inbox_pending')");
 return classifyFullCoreSchema(ledger,objects,columns,personalObjects,personalColumns,healthObjects,healthColumns,healthIndex);
}
async function bookmark(env){
 const r=await fetch("https://api.cloudflare.com/client/v4/accounts/"+env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID+"/time_travel/bookmark",{headers:{Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN},signal:AbortSignal.timeout(15000)});
 assert(r.ok,"BOOKMARK_HTTP");const j=await r.json(),b=j.result?.bookmark;
 assert(j.success===true&&typeof b==="string"&&/^[a-f0-9-]{20,120}$/i.test(b),"BOOKMARK");return b;
}

export const ARCHIVE_CONFIRMATION="DEPLOY LIFELOG ARCHIVE ONLY";
export const ARCHIVE_BASE="15b4825569758179fb65248560516e15d69186b3";
const ARCHIVE_TITLE="chore(release): archive only once (issue 501)";
export const ARCHIVE_RECOVERY_BASE="c93b1c3cd7e4943b373d9520b07fb252d1d4926d";
const ARCHIVE_RECOVERY_TITLE="chore(release): archive reviewed tree recovery (issue 509)";
const ARCHIVE_RECOVERY_FILES=["docs/03_APPLICATION_ARCHITECTURE.md",".github/workflows/life-log-ci.yml","scripts/drink-optional-uat-release.mjs","tests/drink-optional-uat-release.test.mjs"];
const ARCHIVE_PAGED_FILES=["src/worker/owner-data-export.ts","src/client/MvpFeatures.tsx","tests/owner-data-export.test.ts"];
const ARCHIVE_FILES=["docs/03_APPLICATION_ARCHITECTURE.md","scripts/drink-optional-uat-release.mjs","scripts/uat-ui-release-guard.mjs",".github/workflows/life-log-daily-release.yml","tests/drink-optional-uat-release.test.mjs","tests/uat-ui-release-guard.test.mjs"];
const ARCHIVE_OFF=["HEALTH_RUNTIME_ENABLED","AI_HEALTH_CONTROL_ENABLED","AI_HEALTH_CONTROL_START_ENABLED","AI_HEALTH_READ_ENABLED","AI_HEALTH_WRITE_ENABLED"];
export const ARCHIVE_PREFLIGHT_READ_MAX=250000;
export function archiveReadBudget(max=ARCHIVE_PREFLIGHT_READ_MAX){
 let reads=0;return n=>{assert(Number.isSafeInteger(n)&&n>=0,"ARCHIVE_QUERY_METADATA");reads+=n;assert(reads<=max,"ARCHIVE_PREFLIGHT_READ_BUDGET");return reads;};
}
const sha=v=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
function git(args){
 const r=spawnSync("git",args,{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:15000,maxBuffer:1024*1024});
 assert.equal(r.status,0,"ARCHIVE_GIT");return r.stdout.trimEnd();
}
export function parseArchiveMerge(message,parents,target,recovery=false){
 assert(sha(target)&&Array.isArray(parents)&&parents.length===2&&parents[0]===(recovery?ARCHIVE_RECOVERY_BASE:ARCHIVE_BASE)&&sha(parents[1]),"ARCHIVE_PARENTS");
 const lines=message.trimEnd().split("\n");
 assert(lines.length===3&&lines[0]===(recovery?ARCHIVE_RECOVERY_TITLE:ARCHIVE_TITLE)&&lines[1]===""&&lines[2]==="Approved-Head: "+parents[1],"ARCHIVE_APPROVAL_MESSAGE");
 return {approvedHead:parents[1]};
}
export function archiveAuthorization(env,gitFn=git){
 assert(env.GITHUB_REPOSITORY==="ha-rookie/life-log"&&env.GITHUB_REF==="refs/heads/main"&&env.GITHUB_RUN_ATTEMPT==="1"&&env.GITHUB_ACTOR==="ha-rookie"&&env.GITHUB_TRIGGERING_ACTOR==="ha-rookie"&&env.CONFIRMATION===ARCHIVE_CONFIRMATION,"ARCHIVE_AUTH");
 const target=env.TARGET_SHA;assert(sha(target)&&gitFn(["rev-parse","HEAD"])===target,"ARCHIVE_TARGET");
 assert(gitFn(["merge-base",ARCHIVE_BASE,target])===ARCHIVE_BASE,"ARCHIVE_BASE");
 const files=gitFn(["diff","--name-only",ARCHIVE_BASE,target]).split("\n").filter(Boolean);
 const recovery=env.GITHUB_EVENT_NAME==="push";
 const allowed=recovery?[...ARCHIVE_FILES,...ARCHIVE_RECOVERY_FILES,...ARCHIVE_PAGED_FILES]:ARCHIVE_FILES;
 assert(files.length>0&&files.every(p=>allowed.includes(p)),"ARCHIVE_DELTA");
 if(recovery){
  const delta=gitFn(["diff","--name-only",ARCHIVE_RECOVERY_BASE,target]).split("\n").filter(Boolean);
  assert(delta.length===ARCHIVE_RECOVERY_FILES.length&&delta.every(p=>ARCHIVE_RECOVERY_FILES.includes(p)),"ARCHIVE_RECOVERY_DELTA");
 }
 if(env.GITHUB_EVENT_NAME==="workflow_run"||recovery){
  const p=parseArchiveMerge(gitFn(["log","-1","--format=%B",target]),gitFn(["show","-s","--format=%P",target]).split(" "),target,recovery);
  assert(gitFn(["diff","--name-only",p.approvedHead,target])==="","ARCHIVE_TREE_MISMATCH");
 }else assert(env.GITHUB_EVENT_NAME==="workflow_dispatch","ARCHIVE_EVENT");
 return target;
}
export function planArchiveRelease(state,namespace,configText,pending){
 assert(Array.isArray(pending)&&pending.length===0,"ARCHIVE_PENDING_MIGRATION");
 assert(namespace===null,"ARCHIVE_NAMESPACE_PRESENT");
 const get=n=>state.bindings.find(b=>b.name===n);
 for(const n of ARCHIVE_OFF){const v=get(n);assert(!v||v.type==="plain_text"&&v.text==="false","ARCHIVE_HEALTH_ENABLED")}
 assert(!get("HEALTH_RUNTIME")&&!get("AI_HEALTH_RECOVERY_JOB_ID"),"ARCHIVE_HEALTH_BINDING");
 for(const [n,v] of Object.entries({PASSWORD_ONLY_UAT:"true",STEP_DRINK_REMOTE_TARGET:"uat",STEP_DRINK_REMOTE_ORIGIN:ORIGIN,DRINK_DAY_REMOTE_READ_ENABLED:"true",LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN,...FLAGS,LC_PERSONAL_READ_ENABLED:"true",LC_PERSONAL_WRITE_ENABLED:"true",LC_BROWSER_READ_ENABLED:"true",LC_BROWSER_WRITE_ENABLED:"true"}))
  assert(get(n)?.type==="plain_text"&&get(n).text===v,"ARCHIVE_EXISTING_CORE");
 const cfg=JSON.parse(prepareConfig(configText));assert(!Object.hasOwn(cfg.env.uat,"vars")&&!Object.hasOwn(cfg.env.uat,"migrations")&&!Object.hasOwn(cfg.env.uat,"durable_objects"),"ARCHIVE_CONFIG");
 return {cfg,expected:state};
}
// Parse the fixed reviewed projection contract, not SQL from an input or from the DB.
export function archiveProjections(source){
 const start=source.indexOf('const tables:readonly (readonly [string,string,string,string?])[]=[');
 assert(start>=0,"ARCHIVE_PROJECTION");
 const body=source.slice(start).split("=[\n")[1]?.split("\n];")[0];
 assert(typeof body==="string","ARCHIVE_PROJECTION");
 let rows;try{rows=JSON.parse("["+body.trim().replace(/,$/,"")+"]")}catch{throw Error("ARCHIVE_PROJECTION")}
 const ident=x=>typeof x==="string"&&/^[a-z][a-z0-9_]*$/.test(x);
 const names=new Set(),childScopes=new Map([["import_row_audit","import_job_id IN (SELECT id FROM import_jobs WHERE owner_id=?)"],["import_job_target_manifest","import_job_id IN (SELECT id FROM import_jobs WHERE owner_id=?)"],["import_target_audit","import_job_id IN (SELECT id FROM import_jobs WHERE owner_id=?)"],["eclear_enrichment_row_audit","job_id IN (SELECT id FROM eclear_enrichment_jobs WHERE owner_id=?)"]]);
 assert(Array.isArray(rows)&&rows.length===25,"ARCHIVE_PROJECTION_COUNT");
 return rows.map(row=>{
  assert(Array.isArray(row)&&[3,4].includes(row.length),"ARCHIVE_PROJECTION");
  const [table,columns,order,scope]=row;
  assert(ident(table)&&!names.has(table)&&typeof columns==="string"&&typeof order==="string","ARCHIVE_PROJECTION");names.add(table);
  const fields=columns.split(","),sort=order.split(",");
  assert(fields.every(ident)&&new Set(fields).size===fields.length&&sort.every(k=>fields.includes(k))&&scope===childScopes.get(table),"ARCHIVE_PROJECTION");
  return {table,fields,required:[...new Set([...fields,...(scope?[]:["owner_id"])])],where:scope?scope.replace("?","'owner'"):"owner_id='owner'"};
 });
}
export function checkArchiveInventory(projections,tableNames,queryFn){
 for(const p of projections){
  assert(tableNames.includes(p.table),"ARCHIVE_TABLE_MISSING");
  const actual=queryFn("PRAGMA table_info('"+p.table+"')").map(x=>x.name);
  assert(p.required.every(c=>actual.includes(c)),"ARCHIVE_COLUMN_MISSING");
  // Paged export uses a rowid cursor; validate the column without scanning records.
  assert(Array.isArray(queryFn("SELECT rowid FROM "+p.table+" LIMIT 0")),"ARCHIVE_CURSOR_SCHEMA");
 }
 return {tables:projections.length};
}
// Only metadata GETs are retryable. No SQL, deployment or other mutation is retried.
export function archiveGet(request=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),report=()=>{}){
 return async(url,opts={})=>{
  assert((opts.method??"GET")==="GET","ARCHIVE_RETRY_GET_ONLY");
  for(let i=0;i<3;i++){
   let response;
   try{response=await request(url,{...opts,signal:AbortSignal.timeout(20000)});}
   catch{
    if(i===2)throw Error("ARCHIVE_GET_TRANSPORT_EXHAUSTED");
    report("transport retry "+(i+1));
    await wait(i===0?1000:3000);continue;
   }
   if(![429,502,503,504].includes(response.status)||i===2)return response;
   const delay=i===0?1000:3000,raw=response.headers.get("Retry-After");
   if(raw!==null){
    const minimum=/^\d+$/.test(raw)?Number(raw)*1000:Date.parse(raw)-Date.now();
    if(!Number.isFinite(minimum)||minimum>delay)return response;
   }
   await response.body?.cancel().catch(()=>{});
   report("HTTP "+response.status+" retry "+(i+1));await wait(delay);
  }
  throw Error("ARCHIVE_GET_TRANSPORT_EXHAUSTED");
 };
}
// Verify the required PR CI on the same tree before Cloudflare credentials are used.
export async function verifyArchivePrCi(head,env,request=archiveGet()){
 assert(sha(head)&&env.GITHUB_REPOSITORY==="ha-rookie/life-log","ARCHIVE_PR_CI_CONTEXT");
 const root="https://api.github.com/repos/ha-rookie/life-log/actions/workflows/";
 for(const workflow of ["template-validation.yml","life-log-ci.yml"]){
  const r=await request(root+workflow+"/runs?event=pull_request&head_sha="+head+"&per_page=100",{method:"GET",headers:{Authorization:"Bearer "+env.GH_TOKEN,Accept:"application/vnd.github+json"}});
  assert(r.ok,"ARCHIVE_PR_CI_HTTP");
  const body=await r.json(),runs=body.workflow_runs;
  assert(Array.isArray(runs)&&Number.isSafeInteger(body.total_count)&&body.total_count===runs.length&&runs.length===1,"ARCHIVE_PR_CI_AMBIGUOUS");
  const run=runs[0];
  assert(run.path===".github/workflows/"+workflow&&run.head_sha===head&&run.event==="pull_request"&&run.repository?.full_name===env.GITHUB_REPOSITORY&&run.head_repository?.full_name===env.GITHUB_REPOSITORY&&run.status==="completed"&&run.conclusion==="success","ARCHIVE_PR_CI_NOT_SUCCESS");
 }
 return true;
}
async function runArchive(env){
 archiveAuthorization(env);
 const get=archiveGet(fetch,undefined,message=>console.log("Archive metadata GET: "+message));
 const stage=name=>console.log("Archive stage: "+name);
 const main=()=>checkGithubMainSha(get,env),identity=()=>checkDatabaseIdentity(get,env);
 // No migration or flag-setting branch is called from this path.
 stage("initial main identity");await main();
 stage("initial D1 identity");await identity();
 const live=()=>readRemoteSettings(env,get,false,true),namespace=()=>readHealthNamespace(env,get);
 stage("initial Worker metadata");const before=await live();
 stage("initial namespace");const ns=await namespace();
 stage("schema and projection inventory");
 const budget=archiveReadBudget(),q=sql=>query(sql,env,budget);
 const plan=planArchiveRelease(before.state,ns,readFileSync("wrangler.jsonc","utf8"),schema(env,true,true,q));
 const projections=archiveProjections(readFileSync("src/worker/owner-data-export.ts","utf8"));
 const names=q("SELECT name FROM sqlite_schema WHERE type='table'").map(x=>x.name);
 checkArchiveInventory(projections,names,q);
 const cfg=".wrangler-archive-"+randomBytes(8).toString("hex")+".json";
 try{
  writeFileSync(cfg,JSON.stringify(plan.cfg),{mode:0o600,flag:"wx"});
  const args=["deploy","--config",cfg,"--env","uat","--keep-vars"];
  wrangler([...args,"--dry-run"],env);
  stage("final main identity");await main();
  stage("final D1 identity");await identity();
  stage("final Worker metadata");const latest=await live();assert.equal(latest.activeVersion,before.activeVersion,"ARCHIVE_VERSION_DRIFT");assertSameBindings(before.state,latest.state);
  assert.equal(await namespace(),null,"ARCHIVE_NAMESPACE_PRESENT");assert.equal(schema(env,true,true,q).length,0,"ARCHIVE_PENDING_MIGRATION");
  console.log("Archive-only previous active version (manual rollback target): "+before.activeVersion);
  console.log("One-time recovery: current account-wide usage and billing not independently verified; no plan change or new resource requested.");
  wrangler(args,env);
  stage("post-upload Worker metadata");const after=await live();assertSameBindings(plan.expected,after.state);assert.equal(await namespace(),null,"ARCHIVE_NAMESPACE_PRESENT");
  assert.notEqual(after.activeVersion,before.activeVersion,"ARCHIVE_VERSION_UNCHANGED");
  stage("anonymous denial");const r=await get(ORIGIN+"/api/mvp/export?format=archive",{headers:{"X-Life-Log-Intent":"owner-export-v1","Sec-Fetch-Site":"same-origin"},redirect:"manual",signal:AbortSignal.timeout(15000)});
  assert([401,403].includes(r.status)&&!r.headers.has("Content-Disposition"),"ARCHIVE_ANONYMOUS_DENIAL");
  console.log("Archive-only deployment metadata/anonymous gate PASS. Owner download, actual CPU and file size remain unverified.");
 }finally{rmSync(cfg,{force:true})}
}

async function run(env){
 if(env.CONFIRMATION===ARCHIVE_CONFIRMATION)return runArchive(env);
 assert.equal(env.GITHUB_REPOSITORY,"ha-rookie/life-log","REPO");
 assert.equal(env.GITHUB_REF,"refs/heads/main","REF");
 assert(["workflow_run","workflow_dispatch"].includes(env.GITHUB_EVENT_NAME),"EVENT");
 const healthSchema=env.CONFIRMATION==="RELEASE LIFELOG NON-MCP SCHEMA";
 const core=healthSchema||env.CONFIRMATION==="RELEASE LIFELOG NON-MCP CORE";
 assert(core||env.CONFIRMATION==="RELEASE LIFELOG OPTIONAL DRINK","CONFIRMATION");
 const migrations=healthSchema?ALL_CORE_MIGRATIONS:core?CORE_MIGRATIONS:MIGRATIONS;
 if(healthSchema)assert(readFileSync("src/worker/index.ts","utf8").includes("handleHealthOwner"),"HEALTH_CODE_REQUIRED");
 if(core){assert(readFileSync("src/worker/index.ts","utf8").includes("handleLifeCapitalBrowser"),"BROWSER_CODE_REQUIRED");}
 assert(/^[a-f0-9]{40}$/.test(env.TARGET_SHA??""),"SHA");
 const main=()=>checkGithubMainSha(fetch,env);
 await main();await checkDatabaseIdentity(fetch,env);
 const before=await readRemoteSettings(env),p=planOptionalRelease(before,readFileSync("wrangler.jsonc","utf8"),core,healthSchema),pending=schema(env,core,healthSchema);
 const dir=mkdtempSync(".optional-release-"),config=dir+".json";
 try{
  if(pending.length){
   console.log("Pre-migration Time Travel bookmark: "+await bookmark(env));
   await main();assertSameBindings(before,await readRemoteSettings(env));
   for(const file of migrations)copyFileSync(join("migrations",file),join(dir,file));
   const cfg=structuredClone(p.cfg);cfg.env.uat.d1_databases[0].migrations_dir=dir;
   writeFileSync(config,JSON.stringify(cfg),{mode:0o600,flag:"wx"});
   wrangler(["d1","migrations","apply","DB","--config",config,"--env","uat","--remote"],env);
   assert.equal(schema(env,core,healthSchema).length,0,"OPTIONAL_MIGRATION_INCOMPLETE");
   rmSync(config,{force:true});console.log(healthSchema?"Only pending non-MCP migrations 0012/0013/0014 applied; health runtime disabled.":core?"Only pending non-MCP migrations 0012/0013 applied.":"Only pending optional migration 0012 applied.");
  }
  writeFileSync(config,JSON.stringify(p.cfg),{mode:0o600,flag:"wx"});
  await main();assertSameBindings(before,await readRemoteSettings(env));
  wrangler(["deploy","--config",config,"--env","uat","--keep-vars"],env);
  assertSameBindings(p.expected,await readRemoteSettings(env));
  for(const path of ["/api/drink-day-optional","/api/drink-outing-analysis",...(core?["/api/life-capital/personal/day","/api/life-capital/browser/period"]:[]),...(healthSchema?["/api/ai-health/inbox"]:[])]){
   const r=await fetch(ORIGIN+path,{redirect:"manual",signal:AbortSignal.timeout(15000)});
   assert([401,403].includes(r.status),"ANONYMOUS_DENIAL");
  }
  console.log((core?"Non-MCP core":"Optional drinking")+" deployed; unrelated bindings retained; no actual owner data accessed.");
 }finally{rmSync(config,{force:true});rmSync(dir,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{if(process.argv[2]==="--archive-guard"){archiveAuthorization(process.env);const get=archiveGet();await checkGithubMainSha(get,process.env);if(process.env.GITHUB_EVENT_NAME==="push"){const head=git(["rev-parse","HEAD^2"]);await verifyArchivePrCi(head,process.env,get);console.log("Exact reviewed PR CI gate PASS.");}console.log("Archive-only authorization gate PASS (no Cloudflare access).")}else await run(process.env)}catch(e){console.error("OPTIONAL_RELEASE_STOPPED: "+(typeof e?.message==="string"&&/^[A-Z_]+$/.test(e.message)?e.message:"UNEXPECTED"));process.exitCode=1;}
}

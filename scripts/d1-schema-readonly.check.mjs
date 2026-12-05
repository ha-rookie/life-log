import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {
  DATABASE_ID,DATABASE_NAME,REPO,CONFIRMATION,MIGRATION_0005,TABLES,SQL,
  assertAllowedSql,assertManualContext,validateLocalConfig,sanitizeRows,
  readMetadata,queryOnly,renderSummary
} from "./d1-schema-readonly.mjs";

const SHA="a".repeat(40);
const env=()=>({
  GITHUB_EVENT_NAME:"workflow_dispatch",GITHUB_REF:"refs/heads/main",
  GITHUB_REPOSITORY:REPO,GITHUB_SHA:SHA,TARGET_SHA:SHA,
  CONFIRMATION,GH_TOKEN:"synthetic-gh-token-only",
  CLOUDFLARE_ACCOUNT_ID:"b".repeat(32),
  CLOUDFLARE_API_TOKEN:"synthetic-cloudflare-token-only"
});
const config=()=>JSON.stringify({
  d1_databases:[{binding:"DB",database_id:DATABASE_ID,
    database_name:DATABASE_NAME,migrations_dir:"migrations"}],
  env:{uat:{name:"life-log-uat",d1_databases:[{
    binding:"DB",database_id:DATABASE_ID,
    database_name:DATABASE_NAME,migrations_dir:"migrations"
  }]}}
});
const response=body=>({ok:true,json:async()=>body});
const queryResponse=rows=>response({success:true,result:[{
  success:true,results:rows,meta:{changes:0,changed_db:false}
}]});
const ddlRows=(present=false,ledger=true)=>[
  ...(ledger?[{type:"table",name:"d1_migrations",tbl_name:"d1_migrations",
    sql:"CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE, applied_at TIMESTAMP)"}]:[]),
  {type:"table",name:"body_measurements",tbl_name:"body_measurements",
    sql:"CREATE TABLE body_measurements(id TEXT PRIMARY KEY, weight_kg REAL)"},
  ...(present?TABLES.filter(n=>n.startsWith("eclear_enrichment_")).map(n=>({
    type:"table",name:n,tbl_name:n,sql:"CREATE TABLE "+n+"(id TEXT PRIMARY KEY)"
  })):[])
];
function stub({hasEclear=false,hasMigration=false,hasLedger=true,wrongId=false,
              changedDb=false,leak=false}={}){
  const requests=[];
  const fetchFn=async(url,opts)=>{
    requests.push({url,method:opts.method,body:opts.body});
    if(url==="https://api.github.com/repos/"+REPO+"/git/ref/heads/main")
      return response({object:{sha:SHA}});
    if(!url.includes("/query"))return response({
      success:true,result:{uuid:wrongId?"deadbeef":DATABASE_ID,name:DATABASE_NAME}
    });
    const payload=JSON.parse(opts.body);
    assert.equal(payload.params.length,0);
    assertAllowedSql(payload.sql);
    let rows=[];
    if(payload.sql===SQL.schema)rows=ddlRows(hasEclear,hasLedger);
    else if(payload.sql===SQL.migrations){
      rows=[{name:"0003_owner_passkey.sql",applied_at:"2026-11-08 00:00:00"}];
      if(hasMigration)rows.push({name:MIGRATION_0005,applied_at:"2026-11-12 00:00:00"});
    }
    else if(payload.sql===SQL["columns:body_measurements"]){
      rows=[{cid:0,name:"id",type:"TEXT",notnull:1,dflt_value:null,pk:1}];
      if(leak)rows[0].secret_cookie="NO_VALUE_MAY_ESCAPE";
    }
    return response({success:true,result:[{
      success:true,results:rows,meta:{changes:0,changed_db:changedDb}
    }]});
  };
  return {fetchFn,requests};
}
test("config and Owner-independent target identity locked to the one existing UAT D1",()=>{
  assert.equal(validateLocalConfig(config()),true);
  const wrong=JSON.parse(config());
  wrong.env.uat.d1_databases[0].database_id="c".repeat(36);
  assert.throws(()=>validateLocalConfig(JSON.stringify(wrong)));
  const other=JSON.parse(config());
  other.d1_databases.push(other.d1_databases[0]);
  assert.throws(()=>validateLocalConfig(JSON.stringify(other)));
  assert.equal(validateLocalConfig(readFileSync("wrangler.jsonc","utf8")),true);
});
test("manual event, exact main SHA and explicit confirmation fail closed",()=>{
  assertManualContext(env());
  for(const change of [
    {GITHUB_EVENT_NAME:"push"},{GITHUB_EVENT_NAME:"pull_request"},
    {GITHUB_REF:"refs/heads/feature"},{GITHUB_REPOSITORY:"someone/else"},
    {CONFIRMATION:"READ LIFELOG D1 METADATA"},
    {GITHUB_SHA:"c".repeat(40)},{TARGET_SHA:"bad"}
  ])assert.throws(()=>assertManualContext({...env(),...change}));
});
test("SQL allowlist exactly excludes row reads, secrets, writes and arbitrary PRAGMA",()=>{
  assert(SQL.schema.startsWith("SELECT type,name,tbl_name,sql FROM sqlite_schema"));
  assert(SQL.migrations.startsWith("SELECT name,applied_at FROM d1_migrations"));
  for(const sql of Object.values(SQL)){
    assertAllowedSql(sql);
    assert(!sql.includes(";"));
  }
  for(const disallowed of [
    "SELECT * FROM body_measurements",
    "SELECT weight_kg FROM body_measurements",
    "SELECT * FROM owner_sessions",
    "SELECT new_value FROM eclear_enrichment_cell_audit",
    "SELECT count(*) FROM body_measurements",
    "PRAGMA table_info('owner_passkey_credentials')",
    "PRAGMA writable_schema=ON",
    SQL.migrations+"; DELETE FROM body_measurements",
    "UPDATE body_measurements SET weight_kg=0",
    "DROP TABLE body_measurements",
    "SELECT name FROM sqlite_schema"
  ])assert.throws(()=>assertAllowedSql(disallowed));
  assert.equal(TABLES.filter(n=>n.startsWith("eclear_enrichment_")).length,4);
});
test("read-only metadata returns no measured, credential, session or audit row values",async()=>{
  const s=stub(),result=await readMetadata(s.fetchFn,env(),config());
  assert.equal(result.applied0005,false);
  assert.equal(result.eclearTablePresence,"0/4");
  assert(result.migrations.some(m=>m.name==="0003_owner_passkey.sql"));
  assert(!result.schema.some(s=>s.name==="owner_sessions"));
  assert.equal(s.requests[0].method,"GET");
  assert.equal(s.requests[1].method,"GET");
  assert(s.requests.slice(2).every(r=>r.method==="POST"));
  assert(s.requests.slice(2).every(r=>assertAllowedSql(JSON.parse(r.body).sql)));
  for(const r of s.requests.slice(2)){
    const sql=JSON.parse(r.body).sql;
    assert(!/\bFROM\s+(?:body_measurements|eclear_enrichment_cell_audit|owner_sessions|owner_passkey_credentials)\b/i.test(sql));
  }
  const summary=renderSummary(result);
  assert(summary.includes("Migration 0005 applied: false"));
  assert(!summary.includes("synthetic-cloudflare-token-only"));
  assert(!summary.includes("NO_VALUE_MAY_ESCAPE"));
});
test("missing migration ledger is UNKNOWN, not a claim 0005 is unapplied",async()=>{
  const s=stub({hasLedger:false});
  const result=await readMetadata(s.fetchFn,env(),config());
  assert.equal(result.migrationLedgerPresent,false);
  assert.equal(result.applied0005,null);
  assert(!s.requests.some(r=>r.body&&JSON.parse(r.body).sql===SQL.migrations));
  assert(renderSummary(result).includes("Migration 0005 applied: null"));
});
test("positive metadata-only 0005 and four tables are detected without row SQL",async()=>{
  const s=stub({hasEclear:true,hasMigration:true});
  const result=await readMetadata(s.fetchFn,env(),config());
  assert.equal(result.applied0005,true);
  assert.equal(result.eclearTablePresence,"4/4");
  assert(result.tables.eclear_enrichment_jobs.present);
  assert(renderSummary(result).includes(MIGRATION_0005));
  assert(renderSummary(result).includes("CREATE TABLE eclear_enrichment_jobs"));
  assert(s.requests.length>10);
});
test("identity mismatch blocks all D1 POSTs",async()=>{
  const s=stub({wrongId:true});
  await assert.rejects(()=>readMetadata(s.fetchFn,env(),config()),/REMOTE_D1_UUID_NAME_MISMATCH/);
  assert(s.requests.every(r=>r.method==="GET"));
});
test("preflight rejects credentials and unapproved events before network",async()=>{
  for(const change of [
    {CLOUDFLARE_API_TOKEN:""},
    {CLOUDFLARE_ACCOUNT_ID:"x"},
    {GH_TOKEN:""},
    {GITHUB_REF:"refs/heads/main2"},
    {GITHUB_EVENT_NAME:"push"},
    {CONFIRMATION:"WRONG"}
  ]){
    const s=stub();
    await assert.rejects(()=>readMetadata(s.fetchFn,{...env(),...change},config()));
    assert.equal(s.requests.length,0);
  }
});
test("unexpected private-data columns or write metadata reject the response",async()=>{
  const s=stub({leak:true});
  await assert.rejects(()=>readMetadata(s.fetchFn,env(),config()),/UNEXPECTED_RESULT_COLUMN/);
  const w=stub({changedDb:true});
  await assert.rejects(()=>readMetadata(w.fetchFn,env(),config()),/QUERY_REPORTED_DB_CHANGE/);
  assert.throws(()=>sanitizeRows([{name:"x",password_hash:"private"}],"migrations"));
});
test("arbitrary SQL cannot be passed through queryOnly even with valid transport",async()=>{
  const s=stub();
  await assert.rejects(()=>queryOnly(s.fetchFn,env(),"DELETE FROM owners","schema"));
  await assert.rejects(()=>queryOnly(s.fetchFn,env(),SQL.migrations,"schema"));
  assert.equal(s.requests.length,0);
});
test("new workflow remains manual-only and secrets occur after exact-SHA guard",()=>{
  const workflow=readFileSync(".github/workflows/life-log-d1-schema-readonly-manual.yml","utf8");
  const eventSection=workflow.slice(workflow.indexOf("\non:\n"),workflow.indexOf("\npermissions:"));
  assert.match(eventSection,/\n  workflow_dispatch:\n/);
  assert.doesNotMatch(eventSection,/\n  (?:push|pull_request|workflow_run|schedule|repository_dispatch):/);
  assert.match(workflow,/github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow,/github\.event_name == 'workflow_dispatch'/);
  assert.match(workflow,/github\.repository == 'ha-rookie\/life-log'/);
  assert.match(workflow,/READ LIFELOG D1 SCHEMA ONLY/);
  const auth=workflow.indexOf("- name: Enforce manual event, current exact main SHA and fixed UAT D1");
  const remote=workflow.indexOf("- name: Inspect D1 schema metadata ONLY (separately approved dispatch)");
  assert(auth>0&&remote>auth);
  assert.doesNotMatch(workflow.slice(0,remote),/secrets\.CLOUDFLARE_/);
  assert.match(workflow,/scripts\/d1-schema-readonly\.mjs --remote/);
  assert.doesNotMatch(workflow,/(?:wrangler\s+d1|wrangler deploy|migrations apply|workflow_run:)/i);
  const ci=readFileSync(".github/workflows/life-log-ci.yml","utf8");
  assert(ci.includes("node --test scripts/d1-schema-readonly.check.mjs"));
});

// O-L offline tests only; existing CI invocation is unchanged.
import "./step-drink-release-preflight.check.mjs";

import {DAILY_CONFIRMATION,DAILY_METADATA_SQL,DAILY_INDEX_SQL,assertDailyContext,readDailyMetadata,renderDailySummary} from "./d1-schema-readonly.mjs";
import {syntheticSchema} from "./step-drink-release-preflight.mjs";
const dailyEnv=()=>({...env(),METADATA_PROFILE:"daily",CONFIRMATION:DAILY_CONFIRMATION,CANDIDATE_HEAD:"c".repeat(40),APPROVAL_REF:"APR-372",READ_SCOPE_ATTESTATION:"D1_READ_ONLY_VERIFIED"});
function dailyStub({prefix=9,modify,wrongIdentity=false,wrongMain=false}={}){
 const fixtures=[syntheticSchema(prefix),syntheticSchema(prefix)],requests=[];let pass=-1;
 const fetchFn=async(url,opts)=>{
  requests.push({url,method:opts.method,body:opts.body});
  if(url==="https://api.github.com/repos/"+REPO+"/git/ref/heads/main")return response({object:{sha:wrongMain?"d".repeat(40):SHA}});
  const target="https://api.cloudflare.com/client/v4/accounts/"+dailyEnv().CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID;
  if(url===target){assert.equal(opts.method,"GET");return response({success:true,result:{uuid:wrongIdentity?"wrong":DATABASE_ID,name:DATABASE_NAME}});}
  assert.equal(url,target+"/query");assert.equal(opts.method,"POST");
  const {sql,params}=JSON.parse(opts.body);assert.deepEqual(params,[]);
  const registered=[...Object.entries(DAILY_METADATA_SQL),...Object.entries(DAILY_INDEX_SQL)];
  const entry=registered.find(([,s])=>s===sql);assert(entry,"unregistered query");const [key]=entry;
  if(key==="schema")pass++;
  assert(pass>=0&&pass<2);
  const v=fixtures[pass];let rows;
  if(key==="schema")rows=v.schema;
  else if(key==="ledger")rows=v.ledger;
  else if(key.includes(":")){const [kind,t]=key.split(":");rows=v.tables[t][{columns:"columns",indexes:"indexes",fk:"foreignKeys"}[kind]];}
  else rows=Object.values(v.tables).find(t=>Object.hasOwn(t.indexColumns,key)).indexColumns[key];
  const data={success:true,result:[{success:true,results:structuredClone(rows),meta:{changes:0,changed_db:false}}]};
  if(modify)modify(data,key,pass);
  return response(data);
 };
 return {fetchFn,requests};
}
test("O-R fixed daily queries, stable double read, four prefixes and redacted report",async()=>{
 for(let n=6;n<=9;n++){
  const s=dailyStub({prefix:n}),v=await readDailyMetadata(s.fetchFn,dailyEnv(),config());
  assert.equal(v.status,"VERIFIED_PREFIX");assert.equal(v.pending.length,9-n);
  assert.equal(v.authorization,false);assert.equal(v.atomicSnapshot,false);
  assert.equal(s.requests.filter(x=>x.body&&JSON.parse(x.body).sql===DAILY_METADATA_SQL.schema).length,2);
  assert.equal(s.requests.filter(x=>x.method==="GET").length,6);
  const summary=renderDailySummary(v);
  for(const forbidden of [DATABASE_ID,DATABASE_NAME,"synthetic-cloudflare-token-only","CREATE TABLE","NO_VALUE_MAY_ESCAPE"])assert(!summary.includes(forbidden));
  assert.deepEqual(Object.keys(v).sort(),["profile","target","mainSha","candidateHead","approvalRef","status","pending","authorization","atomicSnapshot"].sort());
 }
});
test("O-R preguard zero requests, wrong identity and changed main stop before query",async()=>{
 for(const change of [{METADATA_PROFILE:"eclear"},{CONFIRMATION:CONFIRMATION},{READ_SCOPE_ATTESTATION:"NOT_VERIFIED"},{APPROVAL_REF:"bad\n::notice::"},{CANDIDATE_HEAD:"bad"},{TARGET_SHA:"bad"},{GITHUB_EVENT_NAME:"push"},{GITHUB_REF:"refs/heads/feature"},{GITHUB_REPOSITORY:"other/repo"},{CLOUDFLARE_API_TOKEN:""},{CLOUDFLARE_ACCOUNT_ID:"x"}]){
  const s=dailyStub();await assert.rejects(()=>readDailyMetadata(s.fetchFn,{...dailyEnv(),...change},config()));assert.equal(s.requests.length,0);
 }
 const s=dailyStub();const bad=JSON.parse(config());bad.env.uat.name="wrong";
 await assert.rejects(()=>readDailyMetadata(s.fetchFn,dailyEnv(),JSON.stringify(bad)));assert.equal(s.requests.length,0);
 for(const options of [{wrongMain:true},{wrongIdentity:true}]){const t=dailyStub(options);await assert.rejects(()=>readDailyMetadata(t.fetchFn,dailyEnv(),config()));assert(t.requests.every(x=>x.method==="GET"));}
});
test("O-R fail closed on changed/truncated/extra/private/write metadata and unknown schema",async()=>{
 const mods=[
  (d,k,p)=>{if(k==="schema"&&p===1)d.result[0].results[0].sql+=" ";},
  (d,k)=>{if(k==="schema")d.result.push(d.result[0]);},
  (d,k)=>{if(k==="schema")d.result[0].results=Array(100).fill(d.result[0].results[0]);},
  (d,k)=>{if(k==="schema")d.result[0].results[0].secret_cookie="NO_VALUE_MAY_ESCAPE";},
  (d,k)=>{if(k==="schema")d.result[0].meta.changed_db=true;},
  (d,k)=>{if(k==="schema")d.result[0].meta.changes=1;},
  (d,k)=>{if(k==="schema")delete d.result[0].meta;},
  (d,k)=>{if(k.startsWith("indexes:")&&d.result[0].results.length)d.result[0].results[0].name="private_unregistered_index";}
 ];
 for(const modify of mods){const s=dailyStub({modify});await assert.rejects(()=>readDailyMetadata(s.fetchFn,dailyEnv(),config()));}
 const unknown=dailyStub({prefix:6,modify:(d,k)=>{if(k==="schema")d.result[0].results=[];}});
 const u=await readDailyMetadata(unknown.fetchFn,dailyEnv(),config());assert.equal(u.status,"UNKNOWN");assert.deepEqual(u.pending,[]);
 const mixed=dailyStub({prefix:9,modify:(d,k)=>{if(k==="ledger")d.result[0].results.pop();}});
 const m=await readDailyMetadata(mixed.fetchFn,dailyEnv(),config());assert.equal(m.status,"BLOCKED");assert.deepEqual(m.pending,[]);
});
test("O-R daily manual workflow guards are before credentials; no mutation or new trigger",()=>{
 const w=readFileSync(".github/workflows/life-log-d1-schema-readonly-manual.yml","utf8");
 const gate=w.indexOf("assertDailyContext(process.env)"),secret=w.indexOf("secrets.CLOUDFLARE_API_TOKEN");
 assert(gate>0&&secret>gate);assert.match(w,/options: \[eclear, daily\]/);
 assert.match(w,/READ LIFELOG DAILY D1 METADATA ONLY/);assert.match(w,/--remote-daily/);
 assert.match(w,/D1_READ_ONLY_VERIFIED/);assert.doesNotMatch(w,/(?:wrangler\s+d1|wrangler deploy|migrations apply|workflow_run:)/i);
 assertDailyContext(dailyEnv());
});

import {assertDailyReleaseContext,readDailyReleaseSchema,RELEASE_PHASES,DAILY_MIGRATIONS as RELEASE_MIGRATIONS} from "./d1-schema-readonly.mjs";
import {planRelease,requirePrefix} from "./step-drink-uat-release.mjs";
const releaseEnv=()=>({...env(),RELEASE_PHASE:"migrate",CONFIRMATION:RELEASE_PHASES.migrate,GITHUB_ACTOR:"ha-rookie",GITHUB_TRIGGERING_ACTOR:"ha-rookie",GITHUB_RUN_ATTEMPT:"1",GITHUB_WORKFLOW_REF:REPO+"/.github/workflows/life-log-daily-release.yml@refs/heads/main"});
test("R1 release dispatch and fixed metadata preguard",async()=>{
 assertDailyReleaseContext(releaseEnv());
 for(const change of [{GITHUB_EVENT_NAME:"push"},{GITHUB_ACTOR:"other"},{GITHUB_TRIGGERING_ACTOR:"other"},{GITHUB_RUN_ATTEMPT:"2"},{GITHUB_WORKFLOW_REF:"other"},{GITHUB_REF:"refs/heads/other"},{TARGET_SHA:"c".repeat(40)},{RELEASE_PHASE:"activate"},{CONFIRMATION:"bad"}]){
  const s=dailyStub();await assert.rejects(()=>readDailyReleaseSchema(s.fetchFn,{...releaseEnv(),...change},config()));assert.equal(s.requests.length,0);
 }
 const s=dailyStub({prefix:6});const v=await readDailyReleaseSchema(s.fetchFn,releaseEnv(),config());assert.deepEqual(v.pending,RELEASE_MIGRATIONS.slice(6));assert.equal(v.authorization,false);
 requirePrefix(v,"migrate",RELEASE_MIGRATIONS);assert.throws(()=>requirePrefix(v,"activate",RELEASE_MIGRATIONS));
 assert.throws(()=>requirePrefix({...v,pending:["0001_initial.sql"]},"migrate",RELEASE_MIGRATIONS));
 assert.throws(()=>requirePrefix(v,"migrate",[...RELEASE_MIGRATIONS,"0010_bad.sql"]));
});
test("R1 keeps existing auth and vars, read before write, no rotation",()=>{
 const cfg=readFileSync("wrangler.jsonc","utf8");
 const state={workerId:"synthetic",bindings:[{name:"PASSWORD_ONLY_UAT",type:"plain_text",text:"true"},{name:"LEGACY",type:"secret_text"},{name:"MANUAL_REMOTE_WRITE_ENABLED",type:"plain_text",text:"true"}]};
 assert.throws(()=>planRelease(state,"activate",cfg));
 const read=planRelease(state,"deploy-read",cfg);
 assert.equal(read.vars.DRINK_DAY_REMOTE_WRITE_ENABLED,"false");assert.equal(read.vars.DRINK_DAY_REMOTE_READ_ENABLED,"true");assert.equal(read.vars.DRINK_DAY_REMOTE_ANALYTICS_ENABLED,"false");assert.deepEqual(read.missing,[]);
 assert.deepEqual(read.expected.bindings.find(x=>x.name==="LEGACY"),state.bindings[1]);
 const active=planRelease(read.expected,"activate",cfg);assert.equal(active.missing.length,2);assert.equal(active.vars.STEP_IMAGE_REMOTE_WRITE_ENABLED,"true");
 const next=planRelease(active.expected,"activate",cfg);assert.deepEqual(next.missing,[]);
 assert.throws(()=>planRelease(active.expected,"migrate",cfg));
 const stopped=planRelease(active.expected,"stop-writes",cfg);assert.equal(stopped.vars.DRINK_DAY_REMOTE_READ_ENABLED,"true");assert.equal(stopped.vars.DRINK_DAY_REMOTE_WRITE_ENABLED,"false");
 const w=readFileSync(".github/workflows/life-log-daily-release.yml","utf8");
 assert.match(w,/\n  workflow_dispatch:/);assert.match(w,/\n  workflow_run:/);assert.doesNotMatch(w,/\n  (?:push|pull_request|schedule):/);
 assert(w.indexOf("--guard")<w.indexOf("secrets.CLOUDFLARE_API_TOKEN"));
});

import {R1_ONCE_MESSAGE,R1_ONCE_PARENT} from "./d1-schema-readonly.mjs";
test("R1 exact one-shot main CI release, rejects other events and replay",()=>{
 const e={...releaseEnv(),GITHUB_EVENT_NAME:"workflow_run"};
 const event={action:"completed",workflow_run:{name:"Life-log local app and D1 CI",event:"push",head_branch:"main",status:"completed",conclusion:"success",run_attempt:1,head_repository:{full_name:REPO},head_sha:e.TARGET_SHA,head_commit:{message:R1_ONCE_MESSAGE}}};
 assertDailyReleaseContext(e,event);
 for(const delta of [{event:"pull_request"},{head_branch:"other"},{conclusion:"failure"},{run_attempt:2},{head_sha:"f".repeat(40)},{head_repository:{full_name:"other/repo"}},{head_commit:{message:R1_ONCE_MESSAGE+" suffix"}},{name:"other"}])assert.throws(()=>assertDailyReleaseContext(e,{...event,workflow_run:{...event.workflow_run,...delta}}));
 assert.throws(()=>assertDailyReleaseContext({...e,GITHUB_RUN_ATTEMPT:"2"},event));
 assert.throws(()=>assertDailyReleaseContext({...e,RELEASE_PHASE:"stop-writes",CONFIRMATION:RELEASE_PHASES["stop-writes"]},event));
 const w=readFileSync(".github/workflows/life-log-daily-release.yml","utf8"),once=w.split("  approved-release-once:")[1];
 assert(once.includes(R1_ONCE_PARENT)&&once.indexOf("--guard")<once.indexOf("secrets.CLOUDFLARE_API_TOKEN"));
 assert(once.indexOf("RELEASE_PHASE=migrate")<once.indexOf("RELEASE_PHASE=deploy-read")&&once.indexOf("RELEASE_PHASE=deploy-read")<once.indexOf("RELEASE_PHASE=activate"));
});

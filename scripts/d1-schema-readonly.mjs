#!/usr/bin/env node
/**
 * D1 schema-only, opt-in inspection. No SQL is accepted from CLI, environment
 * inputs, GitHub Actions inputs, request bodies or callers.
 * Running this module in CI tests never makes a network request.
 */
import assert from "node:assert/strict";
import {appendFileSync,readFileSync} from "node:fs";

export const DATABASE_ID="421d0116-5c33-4782-a2b6-28f9684d3956";
export const DATABASE_NAME="life-log-dev";
export const UAT_NAME="life-log-uat";
export const REPO="ha-rookie/life-log";
export const CONFIRMATION="READ LIFELOG D1 SCHEMA ONLY";
export const MIGRATION_0005="0005_eclear_enrichment_audit.sql";
export const TABLES=Object.freeze([
  "d1_migrations","body_measurements",
  "eclear_enrichment_jobs","eclear_enrichment_row_audit",
  "eclear_enrichment_cell_audit","eclear_enrichment_asserts"
]);

const quoted=TABLES.map(t=>"'"+t+"'").join(",");
export const SQL=Object.freeze({
  schema:"SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index') AND (name IN ("+quoted+") OR tbl_name IN ("+quoted+")) ORDER BY type,name LIMIT 80",
  migrations:"SELECT name,applied_at FROM d1_migrations ORDER BY id LIMIT 100",
  ...Object.fromEntries(TABLES.flatMap(table=>[
    ["columns:"+table,"PRAGMA table_info('"+table+"')"],
    ["indexes:"+table,"PRAGMA index_list('"+table+"')"],
    ["foreignKeys:"+table,"PRAGMA foreign_key_list('"+table+"')"]
  ]))
});
const SAFE_SQL=new Set(Object.values(SQL));
const KEYS=Object.freeze({
  schema:["type","name","tbl_name","sql"],
  migrations:["name","applied_at"],
  columns:["cid","name","type","notnull","dflt_value","pk"],
  indexes:["seq","name","unique","origin","partial"],
  foreignKeys:["id","seq","table","from","to","on_update","on_delete","match"]
});
const identifier=v=>typeof v==="string"&&/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(v);
const safeString=(v,max=160)=>typeof v==="string"&&v.length<=max&&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const isInteger=v=>Number.isSafeInteger(v)&&v>=0;
export function assertAllowedSql(sql){
  assert.equal(typeof sql,"string");
  assert(SAFE_SQL.has(sql),"SQL_NOT_IN_EXACT_READ_ONLY_ALLOWLIST");
  assert(!sql.includes(";"),"MULTI_STATEMENT_FORBIDDEN");
  assert(/^(SELECT |PRAGMA (?:table_info|index_list|foreign_key_list)\()/i.test(sql));
  return true;
}
export function validateLocalConfig(configText){
  const cfg=JSON.parse(configText.split(/\r?\n/).filter(x=>!x.trimStart().startsWith("//")).join("\n"));
  const check=(list)=>Array.isArray(list)&&list.length===1&&list[0].binding==="DB"&&
    list[0].database_id===DATABASE_ID&&list[0].database_name===DATABASE_NAME&&
    list[0].migrations_dir==="migrations"&&!list[0].migrations_table;
  assert(check(cfg.d1_databases),"ROOT_D1_BINDING_MISMATCH");
  assert.equal(cfg.env?.uat?.name,UAT_NAME,"UAT_WORKER_MISMATCH");
  assert(check(cfg.env?.uat?.d1_databases),"UAT_D1_BINDING_MISMATCH");
  return true;
}
export function assertManualContext(env){
  assert.equal(env.GITHUB_EVENT_NAME,"workflow_dispatch","MANUAL_EVENT_REQUIRED");
  assert.equal(env.GITHUB_REF,"refs/heads/main","MAIN_REF_REQUIRED");
  assert.equal(env.GITHUB_REPOSITORY,REPO,"EXACT_REPOSITORY_REQUIRED");
  assert.equal(env.CONFIRMATION,CONFIRMATION,"EXPLICIT_CONFIRMATION_REQUIRED");
  assert(/^[a-f0-9]{40}$/.test(env.TARGET_SHA??""),"EXACT_SHA_REQUIRED");
  assert.equal(env.GITHUB_SHA,env.TARGET_SHA,"DISPATCH_SHA_MISMATCH");
  return true;
}

const allowedRow=(row,kind)=>{
  assert(row&&typeof row==="object"&&!Array.isArray(row),"UNEXPECTED_RESULT_ROW");
  const permitted=KEYS[kind]??[];
  assert(Object.keys(row).every(key=>permitted.includes(key)),"UNEXPECTED_RESULT_COLUMN");
  if(kind==="schema"){
    assert(["table","index"].includes(row.type));
    assert(identifier(row.name)&&identifier(row.tbl_name));
    assert(TABLES.includes(row.name)||TABLES.includes(row.tbl_name),"OUT_OF_SCOPE_SCHEMA");
    assert(row.sql===null||safeString(row.sql,22000),"INVALID_DDL");
    if(row.sql!==null)assert(/^CREATE (?:TABLE|(?:UNIQUE )?INDEX)\b/i.test(row.sql.trim()),"NON_DDL_SCHEMA");
  }else if(kind==="migrations"){
    assert(safeString(row.name)&&/^[a-zA-Z0-9_.\/-]{1,160}$/.test(row.name));
    assert(row.applied_at===null||
      safeString(row.applied_at,64)&&/^[0-9A-Za-z :+\-TZ.]{1,64}$/.test(row.applied_at));
  }else if(kind==="columns"){
    assert(isInteger(row.cid)&&identifier(row.name)&&safeString(row.type,120));
    assert([0,1].includes(row.notnull)&&isInteger(row.pk));
    assert(row.dflt_value===null||safeString(row.dflt_value,240));
  }else if(kind==="indexes"){
    assert(isInteger(row.seq)&&identifier(row.name)&&[0,1].includes(row.unique));
    assert(["c","u","pk"].includes(row.origin)&&[0,1].includes(row.partial));
  }else if(kind==="foreignKeys"){
    assert(isInteger(row.id)&&isInteger(row.seq)&&identifier(row.table)&&identifier(row.from));
    assert(row.to===null||identifier(row.to));
    for(const key of ["on_update","on_delete","match"])
      assert(safeString(row[key],24)&&/^[A-Z ]+$/.test(row[key]),"BAD_FOREIGN_KEY_POLICY");
  }
  return Object.fromEntries(permitted.filter(x=>Object.hasOwn(row,x)).map(x=>[x,row[x]]));
};
export function sanitizeRows(rows,kind){
  assert(Array.isArray(rows)&&rows.length<=100,"RESULT_SIZE_LIMIT");
  return rows.map(row=>allowedRow(row,kind));
}
async function callJson(fetchFn,url,opts){
  let response;
  try{response=await fetchFn(url,{...opts,signal:AbortSignal.timeout(20_000)});}
  catch{throw Error("REMOTE_TRANSPORT_FAILED");}
  if(!response.ok)throw Error("REMOTE_HTTP_ERROR");
  try{return await response.json();}
  catch{throw Error("REMOTE_JSON_INVALID");}
}
export async function checkGithubMainSha(fetchFn,env){
  const data=await callJson(fetchFn,
    "https://api.github.com/repos/"+REPO+"/git/ref/heads/main",{
      method:"GET",
      headers:{Authorization:"Bearer "+env.GH_TOKEN,Accept:"application/vnd.github+json"}
    });
  assert.equal(data.object?.sha,env.TARGET_SHA,"MAIN_SHA_CHANGED");
}
export async function checkDatabaseIdentity(fetchFn,env){
  const url="https://api.cloudflare.com/client/v4/accounts/"+
    env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID;
  const data=await callJson(fetchFn,url,{
    method:"GET",headers:{Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN}
  });
  assert(data.success===true&&data.result?.uuid===DATABASE_ID&&
    data.result?.name===DATABASE_NAME,"REMOTE_D1_UUID_NAME_MISMATCH");
  return true;
}
export async function queryOnly(fetchFn,env,sql,id){
  assertAllowedSql(sql);
  assert.equal(SQL[id],sql,"UNREGISTERED_QUERY_ID");
  const data=await callJson(fetchFn,
    "https://api.cloudflare.com/client/v4/accounts/"+
      env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID+"/query",{
      method:"POST",
      headers:{
        Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN,
        "Content-Type":"application/json"
      },
      body:JSON.stringify({sql,params:[]})
    });
  const result=data.result;
  assert(data.success===true&&Array.isArray(result)&&result.length===1&&
    result[0].success===true,"READ_ONLY_QUERY_FAILED");
  const meta=result[0].meta??{};
  assert(meta.changes===undefined||meta.changes===0,"QUERY_REPORTED_WRITES");
  assert(meta.changed_db===undefined||meta.changed_db===false,"QUERY_REPORTED_DB_CHANGE");
  return sanitizeRows(result[0].results,id.split(":")[0]);
}
export async function readMetadata(fetchFn,env,configText){
  assertManualContext(env);
  validateLocalConfig(configText);
  assert(/^[0-9a-fA-F]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID??""),"ACCOUNT_ID_INVALID");
  assert(typeof env.CLOUDFLARE_API_TOKEN==="string"&&env.CLOUDFLARE_API_TOKEN.length>=12,
    "CLOUDFLARE_READ_TOKEN_MISSING");
  assert(typeof env.GH_TOKEN==="string"&&env.GH_TOKEN.length>=12,"GITHUB_TOKEN_MISSING");
  // Exact live main ref is rechecked immediately before any Cloudflare API.
  await checkGithubMainSha(fetchFn,env);
  await checkDatabaseIdentity(fetchFn,env);
  const schema=await queryOnly(fetchFn,env,SQL.schema,"schema");
  const migrationTableExists=schema.some(r=>r.type==="table"&&r.name==="d1_migrations");
  const migrations=migrationTableExists?
    await queryOnly(fetchFn,env,SQL.migrations,"migrations"):[];
  assert(migrations.length<100,"MIGRATION_HISTORY_TRUNCATED");
  const tables={};
  for(const name of TABLES){
    const present=schema.some(r=>r.type==="table"&&r.name===name);
    const details={present,columns:[],indexes:[],foreignKeys:[]};
    if(present){
      details.columns=await queryOnly(fetchFn,env,SQL["columns:"+name],"columns:"+name);
      details.indexes=await queryOnly(fetchFn,env,SQL["indexes:"+name],"indexes:"+name);
      details.foreignKeys=await queryOnly(fetchFn,env,SQL["foreignKeys:"+name],"foreignKeys:"+name);
    }
    tables[name]=details;
  }
  // An absent migration ledger means UNKNOWN, never "not yet applied".
  const applied0005=migrationTableExists?
    migrations.some(m=>m.name===MIGRATION_0005):null;
  const eclearNames=TABLES.filter(n=>n.startsWith("eclear_enrichment_"));
  const eclearPresent=eclearNames.filter(name=>tables[name].present);
  return {
    mainSha:env.TARGET_SHA,databaseName:DATABASE_NAME,databaseId:DATABASE_ID,
    migrationLedgerPresent:migrationTableExists,migrations,applied0005,
    eclearTablePresence:eclearPresent.length+"/"+eclearNames.length,
    // DDL and constraints only, never a table's actual data rows.
    schema: schema.filter(r=>r.sql!==null),
    tables
  };
}
export function renderSummary(data){
  const lines=[
    "### Remote D1 metadata-only preflight",
    "- Read mode: manual, exact main SHA, fixed allowlist",
    "- Target: "+data.databaseName+" ("+data.databaseId+")",
    "- Approved main SHA: "+data.mainSha,
    "- Migration ledger present: "+String(data.migrationLedgerPresent),
    "- Migration 0005 applied: "+String(data.applied0005),
    "- ECLEAR tables found: "+data.eclearTablePresence,
    "",
    "#### Applied migrations (filenames and timestamps ONLY)",
    "| Filename | Applied at |","| --- | --- |"
  ];
  for(const m of data.migrations)lines.push("| "+m.name+" | "+(m.applied_at??"unknown")+" |");
  if(!data.migrations.length)lines.push("| (none or ledger missing) | - |");
  lines.push("","#### Allowed table / index DDL (schema text, no data rows)");
  for(const entry of data.schema){
    lines.push("**"+entry.type+": "+entry.name+"**");
    // Prefix every line with four spaces so SQL cannot escape Markdown code
    // blocks, execute commands or inject workflow-control syntax.
    lines.push(...entry.sql.replace(/\r/g,"").split("\n").map(x=>"    "+x));
  }
  for(const [name,details] of Object.entries(data.tables)){
    lines.push("","#### PRAGMA metadata: "+name,
      "- Present: "+String(details.present),
      "- Columns: "+JSON.stringify(details.columns),
      "- Indexes: "+JSON.stringify(details.indexes),
      "- Foreign keys: "+JSON.stringify(details.foreignKeys)
    );
  }
  lines.push("","No measurement/session/credential/audit data rows or values were queried.",
    "This is **not** authorization to apply Migration 0005.");
  return lines.join("\n")+"\n";
}
export async function runRemote(env=process.env,fetchFn=fetch){
  const config=readFileSync("wrangler.jsonc","utf8");
  const result=await readMetadata(fetchFn,env,config);
  if(env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY,renderSummary(result),{encoding:"utf8",flag:"a"});
  console.log("PASS D1 metadata only: migration 0005 present="+result.applied0005+
    "; ECLEAR tables="+result.eclearTablePresence+"; no row values emitted");
  return result;
}

/** Separate daily registry; never included in legacy SAFE_SQL/queryOnly. */
export const DAILY_MIGRATIONS=Object.freeze([
 "0001_initial.sql","0002_owner_auth.sql","0003_owner_passkey.sql","0004_drink_details.sql",
 "0005_eclear_enrichment_audit.sql","0006_csv_target_audit_v3.sql",
 "0007_step_image_receipts.sql","0008_drink_day_batches.sql","0009_drink_day_amendments.sql"]);
export const DAILY_GROUPS=Object.freeze([
 Object.freeze(["step_image_receipts","step_image_receipt_rows","step_image_asserts"]),
 Object.freeze(["drink_day_batches","drink_day_batch_rows","drink_day_asserts"]),
 Object.freeze(["drink_day_amendments"])]);
const dailyTables=DAILY_GROUPS.flat();
const dailyQuoted=["d1_migrations",...dailyTables].map(x=>"'"+x+"'").join(",");
export const DAILY_METADATA_SQL=Object.freeze({
 schema:"SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index') AND (name IN ("+dailyQuoted+") OR tbl_name IN ("+dailyQuoted+")) ORDER BY type,name LIMIT 100",
 ledger:"SELECT name FROM d1_migrations ORDER BY id LIMIT 100",
 ...Object.fromEntries(dailyTables.flatMap(t=>[
  ["columns:"+t,"PRAGMA table_info('"+t+"')"],
  ["indexes:"+t,"PRAGMA index_list('"+t+"')"],
  ["fk:"+t,"PRAGMA foreign_key_list('"+t+"')"]]))});
const dailyIndexNames=Object.freeze(["drink_day_amend_day",...dailyTables.flatMap(t=>[1,2].map(n=>"sqlite_autoindex_"+t+"_"+n))]);
export const DAILY_INDEX_SQL=Object.freeze(Object.fromEntries(dailyIndexNames.map(n=>[n,"PRAGMA index_xinfo('"+n+"')"])));
const keysAre=(x,keys)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join("|")===[...keys].sort().join("|");
const canon=x=>Array.isArray(x)?x.map(canon):x&&typeof x==="object"?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])])):x;
const eq=(a,b)=>JSON.stringify(canon(a))===JSON.stringify(canon(b));
function exactRows(rows,keys,identity){
 assert(Array.isArray(rows)&&rows.length<100,"METADATA_INCOMPLETE");
 const seen=new Set();for(const x of rows){assert(keysAre(x,keys),"METADATA_FIELDS");const id=identity(x);assert(!seen.has(id),"METADATA_DUPLICATE");seen.add(id);}
}
function verifyDailyShape(v){
 assert(keysAre(v,["complete","changed","schema","ledger","tables"])&&v.complete===true&&v.changed===false,"METADATA_UNVERIFIED");
 exactRows(v.schema,["type","name","tbl_name","sql"],x=>x.name);
 assert(v.schema.every(x=>["table","index"].includes(x.type)&&["d1_migrations",...dailyTables].includes(x.tbl_name)&&typeof x.name==="string"&&(x.sql===null||typeof x.sql==="string")),"SCHEMA_SCOPE");
 assert(v.tables&&typeof v.tables==="object"&&!Array.isArray(v.tables)&&Object.keys(v.tables).every(t=>dailyTables.includes(t)),"TABLE_SCOPE");
 for(const [t,m] of Object.entries(v.tables)){
  assert(keysAre(m,["columns","indexes","foreignKeys","indexColumns"]),"TABLE_FIELDS");
  exactRows(m.columns,["cid","name","type","notnull","dflt_value","pk"],x=>x.cid);
  exactRows(m.indexes,["seq","name","unique","origin","partial"],x=>x.name);
  exactRows(m.foreignKeys,["id","seq","table","from","to","on_update","on_delete","match"],x=>x.id+":"+x.seq);
  assert(keysAre(m.indexColumns,m.indexes.map(i=>i.name)),"INDEX_FIELDS");
  for(const [n,rows] of Object.entries(m.indexColumns)){assert(dailyIndexNames.includes(n),"INDEX_SCOPE");exactRows(rows,["seqno","cid","name","desc","coll","key"],x=>x.seqno);}
  assert(v.schema.some(x=>x.type==="table"&&x.name===t),"TABLE_MISSING");
 }
 if(v.ledger!==null)exactRows(v.ledger,["name"],x=>x.name);
}
export function classifyDailySchema(observed,reference){
 const blocked=reason=>({status:"BLOCKED",reason,migrations:[],pending:[]});
 try{
  verifyDailyShape(observed);verifyDailyShape(reference);
  const hasLedger=observed.schema.some(x=>x.type==="table"&&x.name==="d1_migrations");
  if(observed.ledger===null&&!hasLedger)return {status:"UNKNOWN",reason:"LEDGER_MISSING",migrations:[],pending:[]};
  assert(hasLedger&&observed.ledger!==null,"LEDGER_INCONSISTENT");
  const names=observed.ledger.map(x=>x.name);
  assert(eq(reference.ledger.map(x=>x.name),DAILY_MIGRATIONS),"REFERENCE_INVALID");
  assert(names.length>=6&&names.length<=9&&eq(names,DAILY_MIGRATIONS.slice(0,names.length)),"LEDGER_PREFIX");
  const migrations=DAILY_GROUPS.map((group,i)=>{
   const applied=names.includes(DAILY_MIGRATIONS[i+6]);
   const actual=observed.schema.filter(x=>group.includes(x.tbl_name));
   const expected=reference.schema.filter(x=>group.includes(x.tbl_name));
   const present=group.filter(t=>Object.hasOwn(observed.tables,t));
   assert(applied?present.length===group.length&&eq(actual,expected)&&group.every(t=>eq(observed.tables[t],reference.tables[t])):present.length===0&&actual.length===0,"SCHEMA_MISMATCH_"+(i+7));
   return {name:DAILY_MIGRATIONS[i+6],status:applied?"PRESENT_VERIFIED":"ABSENT"};
  });
  return {status:"VERIFIED_PREFIX",migrations,pending:migrations.filter(m=>m.status==="ABSENT").map(m=>m.name)};
 }catch(e){return blocked(typeof e?.message==="string"&&/^[A-Z_0-9]+$/.test(e.message)?e.message:"SCHEMA_UNVERIFIED");}
}

export const DAILY_CONFIRMATION="READ LIFELOG DAILY D1 METADATA ONLY";
export function assertDailyContext(env){
 assertManualContext({...env,CONFIRMATION:env.CONFIRMATION===DAILY_CONFIRMATION?CONFIRMATION:"INVALID"});
 assert.equal(env.METADATA_PROFILE,"daily","PROFILE");
 assert(/^[a-f0-9]{40}$/.test(env.CANDIDATE_HEAD??""),"CANDIDATE_HEAD");
 assert(/^APR-[0-9]{1,12}$/.test(env.APPROVAL_REF??""),"APPROVAL_REF");
 assert.equal(env.READ_SCOPE_ATTESTATION,"D1_READ_ONLY_VERIFIED","READ_SCOPE_REQUIRED");
 return true;
}
const dailyKeys={schema:["type","name","tbl_name","sql"],ledger:["name"],columns:KEYS.columns,indexes:KEYS.indexes,fk:KEYS.foreignKeys,index:["seqno","cid","name","desc","coll","key"]};
function sanitizeDaily(rows,kind){
 assert(Array.isArray(rows)&&rows.length<100,"METADATA_INCOMPLETE");
 const fields=dailyKeys[kind];assert(fields,"METADATA_KIND");
 for(const row of rows){
  assert(keysAre(row,fields),"METADATA_FIELDS");
  for(const v of Object.values(row))assert(v===null||isInteger(v)||typeof v==="number"&&Number.isSafeInteger(v)&&v>=-2||safeString(v,22000),"METADATA_VALUE");
  if(kind==="schema"){
   assert(["table","index"].includes(row.type)&&identifier(row.name)&&identifier(row.tbl_name)&&["d1_migrations",...dailyTables].includes(row.tbl_name),"SCHEMA_SCOPE");
   assert(row.sql===null||typeof row.sql==="string"&&/^CREATE (?:TABLE|(?:UNIQUE )?INDEX)\b/i.test(row.sql.trim()),"SCHEMA_DDL");
  }else if(kind==="ledger")assert(safeString(row.name,160)&&/^[a-zA-Z0-9_.\/-]+$/.test(row.name),"LEDGER_NAME");
  else if(kind==="columns")assert(isInteger(row.cid)&&identifier(row.name)&&safeString(row.type,120)&&[0,1].includes(row.notnull)&&isInteger(row.pk)&&(row.dflt_value===null||safeString(row.dflt_value,240)),"COLUMN");
  else if(kind==="indexes")assert(isInteger(row.seq)&&identifier(row.name)&&[0,1].includes(row.unique)&&["c","u","pk"].includes(row.origin)&&[0,1].includes(row.partial),"INDEX");
  else if(kind==="fk")assert(isInteger(row.id)&&isInteger(row.seq)&&identifier(row.table)&&identifier(row.from)&&(row.to===null||identifier(row.to))&&["on_update","on_delete","match"].every(k=>safeString(row[k],24)&&/^[A-Z ]+$/.test(row[k])),"FOREIGN_KEY");
  else if(kind==="index")assert(isInteger(row.seqno)&&Number.isSafeInteger(row.cid)&&row.cid>=-2&&(row.name===null||identifier(row.name))&&[0,1].includes(row.desc)&&[0,1].includes(row.key)&&safeString(row.coll,120),"INDEX_COLUMN");
 }
 return rows;
}
// Caller supplies a registered identifier, never SQL. This function stays private.
async function dailyQuery(fetchFn,env,id,index=false){
 const registry=index?DAILY_INDEX_SQL:DAILY_METADATA_SQL;
 assert(Object.hasOwn(registry,id),"DAILY_QUERY_ID");
 const sql=registry[id];
 assert(!sql.includes(";")&&/^(SELECT |PRAGMA (?:table_info|index_list|foreign_key_list|index_xinfo)\()/i.test(sql),"DAILY_SQL");
 const data=await callJson(fetchFn,"https://api.cloudflare.com/client/v4/accounts/"+env.CLOUDFLARE_ACCOUNT_ID+"/d1/database/"+DATABASE_ID+"/query",{method:"POST",headers:{Authorization:"Bearer "+env.CLOUDFLARE_API_TOKEN,"Content-Type":"application/json"},body:JSON.stringify({sql,params:[]})});
 assert(data.success===true&&Array.isArray(data.result)&&data.result.length===1&&data.result[0].success===true,"DAILY_QUERY_FAILED");
 const result=data.result[0];
 assert(result.meta?.changes===0&&result.meta?.changed_db===false,"DAILY_CHANGE_META");
 return sanitizeDaily(result.results,index?"index":id.split(":")[0]);
}
async function dailySnapshot(fetchFn,env){
 const schema=await dailyQuery(fetchFn,env,"schema");
 const ledger=schema.some(r=>r.type==="table"&&r.name==="d1_migrations")?await dailyQuery(fetchFn,env,"ledger"):null;
 const tables={};
 for(const t of dailyTables)if(schema.some(r=>r.type==="table"&&r.name===t)){
  const columns=await dailyQuery(fetchFn,env,"columns:"+t),indexes=await dailyQuery(fetchFn,env,"indexes:"+t),foreignKeys=await dailyQuery(fetchFn,env,"fk:"+t),indexColumns={};
  for(const i of indexes){assert(Object.hasOwn(DAILY_INDEX_SQL,i.name),"INDEX_SCOPE");assert(!Object.hasOwn(indexColumns,i.name),"INDEX_DUPLICATE");indexColumns[i.name]=await dailyQuery(fetchFn,env,i.name,true);}
  tables[t]={columns,indexes,foreignKeys,indexColumns};
 }
 const snapshot={complete:true,changed:false,schema,ledger,tables};
 verifyDailyShape(snapshot);
 return snapshot;
}
export async function readDailyMetadata(fetchFn,env,configText){
 assertDailyContext(env);return collectDailyMetadata(fetchFn,env,configText);
}
async function collectDailyMetadata(fetchFn,env,configText){
 validateLocalConfig(configText);
 assert(/^[0-9a-fA-F]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID??""),"ACCOUNT_ID_INVALID");
 assert(typeof env.CLOUDFLARE_API_TOKEN==="string"&&env.CLOUDFLARE_API_TOKEN.length>=12,"READ_TOKEN_MISSING");
 assert(typeof env.GH_TOKEN==="string"&&env.GH_TOKEN.length>=12,"GITHUB_TOKEN_MISSING");
 const {checkSchema}=await import("./step-drink-release-preflight.mjs");
 await checkGithubMainSha(fetchFn,env);await checkDatabaseIdentity(fetchFn,env);
 const first=await dailySnapshot(fetchFn,env);
 await checkGithubMainSha(fetchFn,env);await checkDatabaseIdentity(fetchFn,env);
 const second=await dailySnapshot(fetchFn,env);
 await checkGithubMainSha(fetchFn,env);await checkDatabaseIdentity(fetchFn,env);
 assert(eq(first,second),"METADATA_CHANGED");
 const classification=checkSchema(second);
 // Never return DDL, database identifiers, credentials or arbitrary error detail.
 return {profile:"daily",target:"uat-existing",mainSha:env.TARGET_SHA,candidateHead:env.CANDIDATE_HEAD,approvalRef:env.APPROVAL_REF,status:classification.status,pending:classification.status==="VERIFIED_PREFIX"?classification.pending:[],authorization:false,atomicSnapshot:false};
}
export const RELEASE_PHASES=Object.freeze({"migrate":"MIGRATE LIFELOG DAILY","deploy-read":"DEPLOY LIFELOG DAILY READ","activate":"ACTIVATE LIFELOG DAILY WRITES","stop-writes":"STOP LIFELOG DAILY WRITES"});
export const R1_ONCE_MESSAGE="chore(release): execute daily R1 once (issue 377)\n\nAuthorized daily R1 release for issue 377; existing UAT only.";
export const R1_ONCE_PARENT="90ca13eec749fc9bea53d3992bd3c492c6022c88";
export function assertDailyReleaseContext(env,event){
 assert(Object.hasOwn(RELEASE_PHASES,env.RELEASE_PHASE??"")&&env.CONFIRMATION===RELEASE_PHASES[env.RELEASE_PHASE],"RELEASE_CONFIRMATION");
 if(env.GITHUB_EVENT_NAME==="workflow_run"){
  const e=event??JSON.parse(readFileSync(env.GITHUB_EVENT_PATH,"utf8")),w=e.workflow_run;
  assert.equal(e.action,"completed","R1_ACTION");
  assert.equal(w?.name,"Life-log local app and D1 CI","R1_CI");
  assert.equal(w?.event,"push","R1_PUSH");assert.equal(w?.head_branch,"main","R1_MAIN");
  assert.equal(w?.status,"completed","R1_STATUS");assert.equal(w?.conclusion,"success","R1_SUCCESS");
  assert.equal(w?.run_attempt,1,"R1_CI_ATTEMPT");assert.equal(w?.head_repository?.full_name,REPO,"R1_REPO");
  assert.equal(w?.head_sha,env.TARGET_SHA,"R1_SHA");assert.equal(w?.head_commit?.message?.trim(),R1_ONCE_MESSAGE,"R1_MESSAGE");
  assert(["migrate","deploy-read","activate"].includes(env.RELEASE_PHASE),"R1_PHASE");
  assertManualContext({...env,GITHUB_EVENT_NAME:"workflow_dispatch",CONFIRMATION});
 }else{
  assertManualContext({...env,CONFIRMATION});
  assert.equal(env.GITHUB_ACTOR,"ha-rookie","RELEASE_OWNER");
  assert.equal(env.GITHUB_TRIGGERING_ACTOR,"ha-rookie","RELEASE_TRIGGERING_OWNER");
 }
 assert.equal(env.GITHUB_RUN_ATTEMPT,"1","NO_REPLAY");
 assert.equal(env.GITHUB_WORKFLOW_REF,REPO+"/.github/workflows/life-log-daily-release.yml@refs/heads/main","RELEASE_WORKFLOW");
 return true;
}
// An explicitly authorized write-capable release runner may read the SAME fixed
// metadata registry; this is not an assertion of a read-only credential.
export async function readDailyReleaseSchema(fetchFn,env,configText){
 assertDailyReleaseContext(env);
 const r=await collectDailyMetadata(fetchFn,env,configText);
 return {status:r.status,pending:r.pending,authorization:false};
}
export function renderDailySummary(data){
 assert(data.profile==="daily"&&data.target==="uat-existing"&&/^[a-f0-9]{40}$/.test(data.mainSha)&&/^[a-f0-9]{40}$/.test(data.candidateHead)&&/^APR-[0-9]{1,12}$/.test(data.approvalRef)&&["VERIFIED_PREFIX","BLOCKED","UNKNOWN"].includes(data.status)&&Array.isArray(data.pending)&&data.pending.every(x=>DAILY_MIGRATIONS.slice(6).includes(x)),"SUMMARY");
 return ["### Daily metadata only","- Target: uat-existing","- Main SHA: "+data.mainSha,"- Candidate HEAD: "+data.candidateHead,"- Approval reference: "+data.approvalRef,"- Classification: "+data.status,"- Pending: "+(data.pending.join(", ")||"(none reported)"),"- Two observations; not an atomic snapshot; not authorization.",""].join("\n");
}
export async function runDailyRemote(env=process.env,fetchFn=fetch){
 const result=await readDailyMetadata(fetchFn,env,readFileSync("wrangler.jsonc","utf8"));
 if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,renderDailySummary(result),{encoding:"utf8",flag:"a"});
 console.log("Daily metadata classification: "+result.status+"; no row values emitted");
 if(result.status!=="VERIFIED_PREFIX")throw Error("DAILY_METADATA_BLOCKED");
 return result;
}
// Entry point must be after daily registry initialization. Legacy CLI unchanged.
if(process.argv[1]&&new URL("file://"+process.argv[1]).href===import.meta.url){
 if(process.argv.length!==3||!["--remote","--remote-daily"].includes(process.argv[2]))throw Error("MANUAL_REMOTE_INVOCATION_ONLY");
 void (async()=>{try{
  if(process.argv[2]==="--remote-daily")await runDailyRemote();
  else {assert(!process.env.METADATA_PROFILE||process.env.METADATA_PROFILE==="eclear","PROFILE");await runRemote();}
 }catch{console.error("D1_METADATA_INSPECTION_FAILED (reason intentionally redacted)");process.exitCode=1;}})();
}

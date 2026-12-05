/** Offline evidence consistency checker. No execution, network, process,
 * credentials or live target access. Results are not operational authorization. */
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {DAILY_MIGRATIONS,DAILY_GROUPS,DAILY_METADATA_SQL,DAILY_INDEX_SQL,classifyDailySchema} from "./d1-schema-readonly.mjs";
const rows=(db,sql)=>db.prepare(sql).all().map(x=>({...x}));
/** Only an isolated in-memory SQLite instance constructed here is queried. */
export function syntheticSchema(prefix=9,alter){
 if(!Number.isInteger(prefix)||prefix<0||prefix>9)throw Error("PREFIX");
 const db=new DatabaseSync(":memory:");
 try{
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT UNIQUE, applied_at TIMESTAMP)");
  for(const name of DAILY_MIGRATIONS.slice(0,prefix)){db.exec(readFileSync(new URL("../migrations/"+name,import.meta.url),"utf8"));db.prepare("INSERT INTO d1_migrations(name) VALUES(?)").run(name);}
  // Test-only fixture mutation is supplied as a callback, not CLI/SQL input.
  if(alter)alter(db);
  const schema=rows(db,DAILY_METADATA_SQL.schema),tables={};
  const ledger=schema.some(x=>x.type==="table"&&x.name==="d1_migrations")?rows(db,DAILY_METADATA_SQL.ledger):null;
  for(const t of DAILY_GROUPS.flat())if(schema.some(x=>x.type==="table"&&x.name===t)){
   const indexes=rows(db,DAILY_METADATA_SQL["indexes:"+t]),indexColumns={};
   for(const i of indexes){if(!Object.hasOwn(DAILY_INDEX_SQL,i.name))throw Error("INDEX_SCOPE");indexColumns[i.name]=rows(db,DAILY_INDEX_SQL[i.name]);}
   tables[t]={columns:rows(db,DAILY_METADATA_SQL["columns:"+t]),indexes,foreignKeys:rows(db,DAILY_METADATA_SQL["fk:"+t]),indexColumns};
  }
  return {complete:true,changed:false,schema,ledger,tables};
 }finally{db.close();}
}
export const checkSchema=observed=>classifyDailySchema(observed,syntheticSchema());
const exact=(x,k)=>!!x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).sort().join("|")===[...k].sort().join("|");
const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const id=x=>typeof x==="string"&&/^[a-zA-Z0-9_-]{1,80}$/.test(x);
const time=x=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(Date.parse(x)).toISOString()===x.replace(/(?<!\.\d{3})Z$/,".000Z");
const number=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0;
const int=x=>Number.isSafeInteger(x)&&x>=0;
const require=(ok,code)=>{if(!ok)throw Error(code);};
const result=(fn)=>{try{return fn();}catch(e){return {status:"BLOCKED",reason:/^[A-Z_0-9]+$/.test(e?.message??"")?e.message:"INVALID_EVIDENCE",authorization:false};}};
export const WORKLOADS=Object.freeze(["step-preview","step-confirm","step-receipt","drink-preview","drink-confirm","drink-receipt","amend-inspect","amend-preview","amend-confirm","amend-receipt","calendar","history-30d","csv-30d","audit-index","audit-operation"]);
const limits={requests:100000,read:5000000,write:100000,storage:5000000000};
const budgets={requests:1000,read:100000,write:5000};
export function checkBudget(v){
 return result(()=>{
  require(exact(v,["plan","source","observedAt","day","before","after","trial","extraCharge","logAccess","samplingComplete"])&&v.plan==="free"&&v.source==="verified-account-dashboard"&&time(v.observedAt)&&v.day===v.observedAt.slice(0,10)&&v.extraCharge===0&&v.logAccess===true&&v.samplingComplete===true,"BUDGET_UNKNOWN");
  const ks=Object.keys(limits);
  for(const x of [v.before,v.after])require(exact(x,ks)&&ks.every(k=>int(x[k])),"BUDGET_VALUES");
  require(exact(v.trial,Object.keys(budgets))&&Object.keys(budgets).every(k=>int(v.trial[k])&&v.trial[k]<=budgets[k]&&v.after[k]>=v.before[k]+v.trial[k]),"TRIAL_BUDGET");
  require(ks.every(k=>v.after[k]>=v.before[k]&&v.after[k]<limits[k]*0.8),"ACCOUNT_LIMIT");
  return {status:"EVIDENCE_CONSISTENT",authorization:false};
 });
}
export function checkCpu(v){
 return result(()=>{
  require(exact(v,["sha","version","source","samplingComplete","observations","budget"])&&sha(v.sha)&&id(v.version)&&["cloudflare-invocation-log","approved-cloudflare-analytics"].includes(v.source)&&v.samplingComplete===true&&Array.isArray(v.observations)&&v.observations.length<=1000,"CPU_SOURCE");
  require(checkBudget(v.budget).status==="EVIDENCE_CONSISTENT","BUDGET");
  const seen=new Set(),groups=new Map(WORKLOADS.map(w=>[w,[]]));
  for(const o of v.observations){
   require(exact(o,["id","sha","version","workload","size","temperature","cpuMs","wallMs","status","outcome","readback","day"])&&id(o.id)&&!seen.has(o.id)&&o.sha===v.sha&&o.version===v.version&&groups.has(o.workload)&&["normal","max"].includes(o.size)&&["cold","warm"].includes(o.temperature)&&number(o.cpuMs)&&number(o.wallMs)&&o.cpuMs<=o.wallMs&&int(o.status)&&o.status>=200&&o.status<300&&o.outcome==="ok"&&o.readback===true&&o.day===v.budget.day,"CPU_OBSERVATION");
   seen.add(o.id);groups.get(o.workload).push(o);
  }
  require(v.budget.trial.requests>=seen.size,"REQUEST_ACCOUNTING");
  const workloads=[];
  for(const [w,os] of groups){
   require(os.length>=20&&new Set(os.map(o=>o.size+":"+o.temperature)).size===4,"CPU_COVERAGE");
   const a=os.map(o=>o.cpuMs).sort((a,b)=>a-b),p95=a[Math.ceil(a.length*.95)-1],max=a.at(-1);
   workloads.push({workload:w,count:a.length,p95,max,passed:p95<=8&&max<=10});
  }
  return {status:workloads.every(w=>w.passed)?"EVIDENCE_CONSISTENT":"BLOCKED",workloads,authorization:false};
 });
}
export const STAGES=Object.freeze(["metadata","backup","drain","migration-plan","migration-verified","disabled-deploy","read-activate","limited-write","acceptance","release"]);
const fields={
 metadata:["schemaVerified","bindingVerified"],backup:["backupVerified","restorePlanVerified"],drain:["allVersionsStopped","inFlightEnded","receiptsReconciled","sourceFreezeVerified"],
 "migration-plan":["orderedAdditiveOnly","independentReview","humanMergeApproved"],
 "migration-verified":["schemaVerified","integrityVerified","legacyDataEqual","assertsEmpty"],
 "disabled-deploy":["exactVersion","legacyPaths","anonymousDenied","writesDisabled","c2ReadsPreserved"],
 "read-activate":["passkey","originVerified","readAuditVerified","writesDisabled","analyticsOff"],
 "limited-write":["distinctKeys","originVerified","limitedMode","analyticsOff","c2ReadsPreserved"],
 acceptance:["receiptsReconciled","androidVerified","cpuEvidenceConsistent","costEvidenceConsistent"],
 release:["convergenceVerified","independentReview","humanMergeApproved","analyticsOff","c2ReadsPreserved"]};
export function checkOperationPlan(v){
 return result(()=>{
  require(exact(v,["sha","reviewedHead","version","target","asOf","c2DataExists","schema","cpu","stages"])&&sha(v.sha)&&sha(v.reviewedHead)&&id(v.version)&&v.target==="uat-existing"&&time(v.asOf)&&typeof v.c2DataExists==="boolean"&&Array.isArray(v.stages)&&v.stages.length<=STAGES.length,"PLAN");
  const schema=checkSchema(v.schema);require(schema.status==="VERIFIED_PREFIX","SCHEMA");
  const ids=new Set();let prior=null,last=0;
  for(let i=0;i<v.stages.length;i++){
   const x=v.stages[i],stage=STAGES[i];
   require(exact(x,["stage","id","previous","sha","version","target","occurredAt","approval","evidence"])&&x.stage===stage&&id(x.id)&&!ids.has(x.id)&&x.previous===prior&&x.sha===v.sha&&x.version===v.version&&x.target===v.target&&time(x.occurredAt)&&Date.parse(x.occurredAt)>=last&&Date.parse(x.occurredAt)<=Date.parse(v.asOf),"STAGE_ORDER");
   ids.add(x.id);const a=x.approval;
   require(exact(a,["id","stage","sha","version","target","approvedAt","expiresAt","explicit"])&&id(a.id)&&!ids.has(a.id)&&a.stage===stage&&a.sha===v.sha&&a.version===v.version&&a.target===v.target&&a.explicit===true&&time(a.approvedAt)&&time(a.expiresAt)&&Date.parse(a.approvedAt)<=Date.parse(x.occurredAt)&&Date.parse(a.expiresAt)>=Date.parse(x.occurredAt)&&Date.parse(a.approvedAt)>=last,"APPROVAL");
   ids.add(a.id);const e=x.evidence;
   const extra=stage==="migration-plan"?["pending","reviewedHead","approvedMain"]:stage==="migration-verified"?["postSchema"]:stage==="acceptance"?["cpuEvidenceId"]:[];const required=fields[stage].filter(k=>k!=="c2ReadsPreserved"||v.c2DataExists);
   require(exact(e,[...fields[stage],...extra,"id"])&&id(e.id)&&!ids.has(e.id)&&required.every(k=>e[k]===true)&&fields[stage].every(k=>typeof e[k]==="boolean"),"STAGE_EVIDENCE");
   ids.add(e.id);
   if(stage==="migration-plan"){require(e.reviewedHead===v.reviewedHead&&e.approvedMain===v.sha,"REVIEW_MAIN_BINDING");require(JSON.stringify(e.pending)===JSON.stringify(schema.pending),"MIGRATION_ORDER");}
   if(stage==="migration-verified"){const post=checkSchema(e.postSchema);require(post.status==="VERIFIED_PREFIX"&&post.pending.length===0,"POST_SCHEMA");}
   if(stage==="acceptance"){require(id(e.cpuEvidenceId)&&!ids.has(e.cpuEvidenceId)&&v.cpu?.sha===v.sha&&v.cpu?.version===v.version&&checkCpu(v.cpu).status==="EVIDENCE_CONSISTENT","CPU_ACCEPTANCE");ids.add(e.cpuEvidenceId);}
   prior=x.id;last=Date.parse(x.occurredAt);
  }
  return {status:v.stages.length===STAGES.length?"EVIDENCE_CONSISTENT":"PENDING",completed:v.stages.length,next:STAGES[v.stages.length]??null,authorization:false};
 });
}

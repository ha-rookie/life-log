import test from "node:test";
import assert from "node:assert/strict";
import {syntheticSchema,checkSchema,checkCpu,checkBudget,checkOperationPlan,WORKLOADS,STAGES} from "./step-drink-release-preflight.mjs";
import {assertAllowedSql,DAILY_METADATA_SQL,DAILY_INDEX_SQL,DAILY_MIGRATIONS} from "./d1-schema-readonly.mjs";
const clone=structuredClone;
test("O-L actual isolated migration ordered prefix, no remote allowlist extension",()=>{
 for(let n=6;n<=9;n++){const v=checkSchema(syntheticSchema(n));assert.equal(v.status,"VERIFIED_PREFIX",JSON.stringify(v));assert.deepEqual(v.pending,DAILY_MIGRATIONS.slice(n));}
 for(const sql of [...Object.values(DAILY_METADATA_SQL),...Object.values(DAILY_INDEX_SQL)])assert.throws(()=>assertAllowedSql(sql));
});
test("O-L unknown/mixed/mismatch/duplicate, indexes FK and exact fields",()=>{
 const missing=syntheticSchema(9,db=>db.exec("DROP TABLE d1_migrations"));assert.equal(checkSchema(missing).status,"UNKNOWN");
 for(const mutate of [
  x=>x.ledger.splice(6,1),x=>x.ledger.push(x.ledger[0]),x=>x.ledger.reverse(),x=>x.complete=false,x=>x.changed=true,
  x=>delete x.tables.step_image_asserts,x=>x.tables.drink_day_batches.columns[0].notnull=0,
  x=>x.tables.drink_day_batch_rows.foreignKeys[0].table="other",
  x=>x.tables.drink_day_amendments.indexColumns.drink_day_amend_day.reverse(),
  x=>x.schema.find(s=>s.name==="step_image_receipts").sql+=" CHECK(1)",
  x=>x.tables.step_image_receipts.columns[0].private_value="forbidden",
  x=>x.schema.push(x.schema[0]),x=>x.tables.step_image_receipts.indexes.push(x.tables.step_image_receipts.indexes[0])
 ]){const v=syntheticSchema();mutate(v);assert.equal(checkSchema(v).status,"BLOCKED");}
 const mixed=syntheticSchema(6);mixed.schema.push(...syntheticSchema(7).schema.filter(x=>x.tbl_name==="step_image_receipts"));assert.equal(checkSchema(mixed).status,"BLOCKED");
});
const sha="a".repeat(40),version="synthetic-version",day="2026-12-05",now=day+"T12:00:00Z";
const budget=()=>({plan:"free",source:"verified-account-dashboard",observedAt:now,day,before:{requests:100,read:100,write:10,storage:1000},after:{requests:800,read:10000,write:1000,storage:10000},trial:{requests:600,read:9000,write:900},extraCharge:0,logAccess:true,samplingComplete:true});
const cpu=()=>({sha,version,source:"cloudflare-invocation-log",samplingComplete:true,budget:budget(),observations:WORKLOADS.flatMap(w=>Array.from({length:20},(_,i)=>({id:w+"-"+i,sha,version,workload:w,size:i%2?"normal":"max",temperature:i%4<2?"cold":"warm",cpuMs:8,wallMs:12,status:200,outcome:"ok",readback:true,day})))});
test("O-L CPU boundaries, all workloads and budget, no authority",()=>{
 const v=cpu();v.observations[0].cpuMs=10;assert.equal(checkCpu(v).status,"EVIDENCE_CONSISTENT");assert.equal(checkCpu(v).authorization,false);
 v.observations[1].cpuMs=8.01;assert.equal(checkCpu(v).status,"BLOCKED");
 for(const mutate of [x=>x.source="local-cdp",x=>x.observations.pop(),x=>x.observations[0].cpuMs=10.01,x=>x.observations[0].status=1102,x=>x.observations[0].version="other",x=>x.observations[1].id=x.observations[0].id,x=>x.observations[0].cookie="secret",x=>x.samplingComplete=false,x=>x.observations.forEach(o=>o.temperature="warm"),x=>x.budget.trial.requests=1]){const x=cpu();mutate(x);assert.equal(checkCpu(x).status,"BLOCKED");}
 for(const mutate of [x=>x.extraCharge=1,x=>x.after.requests=80000,x=>x.trial.write=5001,x=>x.logAccess=false,x=>x.plan="paid",x=>x.after.read=0]){const x=budget();mutate(x);assert.equal(checkBudget(x).status,"BLOCKED");}
});
const evidence=[
 {schemaVerified:true,bindingVerified:true},{backupVerified:true,restorePlanVerified:true},{allVersionsStopped:true,inFlightEnded:true,receiptsReconciled:true,sourceFreezeVerified:true},
 {orderedAdditiveOnly:true,convergenceVerified:true,humanMergeApproved:true,pending:DAILY_MIGRATIONS.slice(6),candidateHead:"b".repeat(40),approvedMain:sha},
 {schemaVerified:true,integrityVerified:true,legacyDataEqual:true,assertsEmpty:true,postSchema:syntheticSchema()},
 {exactVersion:true,legacyPaths:true,anonymousDenied:true,writesDisabled:true,c2ReadsPreserved:true},
 {passkey:true,originVerified:true,readAuditVerified:true,writesDisabled:true,analyticsOff:true},
 {distinctKeys:true,originVerified:true,limitedMode:true,analyticsOff:true,c2ReadsPreserved:true},
 {receiptsReconciled:true,androidVerified:true,cpuEvidenceConsistent:true,costEvidenceConsistent:true,cpuEvidenceId:"cpu-1"},
 {convergenceVerified:true,humanMergeApproved:true,analyticsOff:true,c2ReadsPreserved:true}];
const plan=()=>({sha,candidateHead:"b".repeat(40),version,target:"uat-existing",asOf:now,c2DataExists:true,schema:syntheticSchema(6),cpu:cpu(),stages:STAGES.map((stage,i)=>({stage,id:"stage-"+i,previous:i?"stage-"+(i-1):null,sha,version,target:"uat-existing",occurredAt:now,approval:{id:"approval-"+i,stage,sha,version,target:"uat-existing",approvedAt:now,expiresAt:day+"T13:00:00Z",explicit:true},evidence:{...clone(evidence[i]),id:"evidence-"+i}}))});
test("O-L ordered plan, evidence only, unknown/replay/stale/unsafe fail closed",()=>{
 const p=plan();assert.equal(checkOperationPlan(p).status,"EVIDENCE_CONSISTENT",JSON.stringify(checkOperationPlan(p)));assert.equal(checkOperationPlan(p).authorization,false);
 p.stages.pop();assert.equal(checkOperationPlan(p).next,"release");
 for(const mutate of [x=>x.stages.splice(2,1),x=>x.stages[1].approval.id=x.stages[0].approval.id,x=>x.stages[2].approval.expiresAt=day+"T11:00:00Z",x=>x.stages[1].evidence.backupVerified=false,x=>x.stages[2].evidence.inFlightEnded=false,x=>x.stages[3].evidence.pending.reverse(),x=>x.stages[3].evidence.humanMergeApproved=false,x=>x.stages[3].evidence.convergenceVerified=false,x=>x.stages[9].evidence.humanMergeApproved=false,x=>x.stages[3].evidence.independentReview=true,x=>x.stages[3].evidence.candidateHead=x.sha,x=>x.stages[3].evidence.approvedMain="c".repeat(40),x=>x.stages[5].evidence.c2ReadsPreserved=false,x=>x.stages[7].evidence.analyticsOff=false,x=>x.stages[4].evidence.postSchema=syntheticSchema(8),x=>x.stages[1].sha="b".repeat(40),x=>x.stages[1].target="wrong",x=>x.cpu.source="local-cdp"]){const x=plan();mutate(x);assert.equal(checkOperationPlan(x).status,"BLOCKED");}
});
test("O-L local profile requires no network",()=>{
 const old=globalThis.fetch;globalThis.fetch=()=>{throw Error("NETWORK_FORBIDDEN");};
 try{assert.equal(checkSchema(syntheticSchema()).status,"VERIFIED_PREFIX");assert.equal(checkOperationPlan(plan()).status,"EVIDENCE_CONSISTENT");}finally{globalThis.fetch=old;}
});

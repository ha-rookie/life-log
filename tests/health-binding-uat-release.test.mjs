import {describe,it,expect} from "vitest";
import {REGISTER,PRESERVE,namespaceMetadata,planHealthBinding,verifyHealthBinding,readHealthNamespace} from "../scripts/health-binding-uat-release.mjs";
import {snapshotBindings,normalizeWorkerState,DATABASE,ORIGIN,WORKER,COMPATIBILITY_DATE} from "../scripts/uat-ui-release-guard.mjs";
const id="a".repeat(32),ns={id,script:WORKER,class:"AiHealthRuntime",use_sqlite:true};
const config=JSON.stringify({name:"life-log-dev",main:"src/worker/index.ts",compatibility_date:COMPATIBILITY_DATE,assets:{directory:"./dist",binding:"ASSETS",run_worker_first:true,not_found_handling:"single-page-application"},d1_databases:[{binding:"DB",database_name:"life-log-dev",database_id:DATABASE}],env:{uat:{name:WORKER,workers_dev:true,assets:{directory:"./dist",binding:"ASSETS",run_worker_first:true,not_found_handling:"single-page-application"},d1_databases:[{binding:"DB",database_name:"life-log-dev",database_id:DATABASE}],unsafe:{bindings:[{name:"AUTH_RATE_LIMITER",type:"ratelimit",namespace_id:"1001",simple:{limit:5,period:60}}]},vars:{MANUAL_REMOTE_WRITE_ENABLED:"false",MANUAL_REMOTE_TARGET:"uat",MANUAL_REMOTE_ORIGIN:ORIGIN}}}});
const raw=[{type:"assets",name:"ASSETS"},{type:"d1",name:"DB",id:DATABASE},{type:"ratelimit",name:"AUTH_RATE_LIMITER",namespace_id:"1001",simple:{limit:5,period:60}},{type:"secret_text",name:"OWNER_SECRET"},...Object.entries({MANUAL_REMOTE_WRITE_ENABLED:"true",MANUAL_REMOTE_TARGET:"uat",MANUAL_REMOTE_ORIGIN:ORIGIN,PASSWORD_ONLY_UAT:"true",LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:ORIGIN,LC_BROWSER_READ_ENABLED:"true",LC_PERSONAL_READ_ENABLED:"true",OPTIONAL_DRINK_REMOTE_READ_ENABLED:"true"}).map(([name,text])=>({type:"plain_text",name,text}))];
const doBinding={name:"HEALTH_RUNTIME",type:"durable_object_namespace",class_name:"AiHealthRuntime",namespace_id:id};
const state=(b=raw)=>({workerId:"worker-id",bindings:snapshotBindings(b,true),runtime:{date:COMPATIBILITY_DATE,flags:[]},assets:{run_worker_first:true,not_found_handling:"single-page-application"}});
const existing=()=>state([...raw,doBinding]);
const metadata=(rows,info={page:1,total_pages:1,total_count:rows.length})=>({success:true,result:rows,result_info:info});
describe("fixed health binding release",()=>{
 it("registers only one SQLite class in temporary UAT config; verifies all prior metadata retained",()=>{
  const before=state(),p=planHealthBinding(before,null,config,REGISTER);
  expect(p.cfg.env.uat.durable_objects).toEqual({bindings:[{name:"HEALTH_RUNTIME",class_name:"AiHealthRuntime"}]});
  expect(p.cfg.env.uat.migrations).toEqual([{tag:"health-runtime-v1",new_sqlite_classes:["AiHealthRuntime"]}]);
  expect(p.cfg.env.uat.vars).toBeUndefined();expect(p.cfg.keep_vars).toBe(true);
  expect(p.cfg.env.uat.d1_databases[0].database_id).toBe(DATABASE);expect(p.cfg.durable_objects).toBeUndefined();
  expect(verifyHealthBinding(p,existing(),ns)).toBe(true);
  expect(()=>verifyHealthBinding(p,state([...raw.filter(b=>b.name!=="OWNER_SECRET"),doBinding]),ns)).toThrow();
  expect(()=>planHealthBinding(existing(),ns,config,REGISTER)).toThrow();
  expect(()=>planHealthBinding(state(),ns,config,REGISTER)).toThrow();
  expect(()=>planHealthBinding(existing(),null,config,REGISTER)).toThrow();
 });
 it("preserves same namespace and migration history, denies drift and missing binding",()=>{
  const p=planHealthBinding(existing(),ns,config,PRESERVE);
  expect(p.cfg.env.uat.migrations).toEqual([{tag:"health-runtime-v1",new_sqlite_classes:["AiHealthRuntime"]}]);
  expect(verifyHealthBinding(p,existing(),ns)).toBe(true);
  const changed={...ns,id:"b".repeat(32)};
  expect(()=>verifyHealthBinding(p,state([...raw,{...doBinding,namespace_id:changed.id}]),changed)).toThrow();
  expect(()=>verifyHealthBinding(p,state(),ns)).toThrow();
  expect(()=>planHealthBinding(existing(),{...ns,use_sqlite:false},config,PRESERVE)).toThrow();
  expect(()=>planHealthBinding(existing(),changed,config,PRESERVE)).toThrow();
 });
 it("legacy guards stay closed, opt-in accepts only fixed local class, active runtime and recovery denied",()=>{
  expect(()=>snapshotBindings([...raw,doBinding])).toThrow();
  expect(()=>snapshotBindings([...raw,{...doBinding,name:"OTHER"}],true)).toThrow();
  expect(()=>snapshotBindings([...raw,{...doBinding,class_name:"Other"}],true)).toThrow();
  expect(()=>snapshotBindings([...raw,{...doBinding,script_name:"other-worker"}],true)).toThrow();
  expect(()=>snapshotBindings([...raw,{...doBinding,environment:"production"}],true)).toThrow();
  for(const name of ["HEALTH_RUNTIME_ENABLED","AI_HEALTH_CONTROL_ENABLED","AI_HEALTH_CONTROL_START_ENABLED","AI_HEALTH_READ_ENABLED","AI_HEALTH_WRITE_ENABLED","LC_MCP_READ_ENABLED","LC_MCP_WRITE_ENABLED","AI_HEALTH_RECOVERY_JOB_ID"])expect(()=>planHealthBinding(state([...raw,{name,type:"plain_text",text:"true"}]),null,config,REGISTER)).toThrow();
  const settings={compatibility_date:COMPATIBILITY_DATE,bindings:[...raw,doBinding]},version={...settings,assets:{config:{run_worker_first:true,not_found_handling:"single-page-application"}}};
  expect(()=>normalizeWorkerState(settings,version,"worker-id")).toThrow();
  expect(normalizeWorkerState(settings,version,"worker-id",true).bindings).toEqual(existing().bindings);
  expect(()=>normalizeWorkerState(settings,{...version,bindings:raw},"worker-id",true)).toThrow();
 });
 it("requires complete independent SQLite namespace metadata; GET only",async()=>{
  expect(namespaceMetadata(metadata([]))).toBeNull();
  expect(namespaceMetadata(metadata([ns]))).toEqual(ns);
  for(const v of [metadata([ns],{total_pages:2}),metadata([ns],{total_count:2}),metadata([{...ns,use_sqlite:false}]),metadata([{...ns,class:"Other"}]),metadata([ns,{...ns,id:"b".repeat(32)}]),metadata([ns,ns])])expect(()=>namespaceMetadata(v)).toThrow();
  const calls=[];
  const value=await readHealthNamespace({CLOUDFLARE_API_TOKEN:"synthetic",CLOUDFLARE_ACCOUNT_ID:"a".repeat(32)},async(url,options)=>{calls.push({url,options});return Response.json(metadata([ns]))});
  expect(value).toEqual(ns);expect(calls).toHaveLength(1);expect(calls[0].options.method).toBe("GET");expect(calls[0].options.redirect).toBe("error");
 });
});

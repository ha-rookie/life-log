import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {MIGRATIONS,OPTIONAL_MIGRATION,PERSONAL_MIGRATION,CORE_MIGRATIONS,ALL_CORE_MIGRATIONS,HEALTH_MIGRATION,classifyOptionalSchema,classifyCoreSchema,classifyFullCoreSchema,planOptionalRelease,planArchiveRelease,archiveProjections,checkArchiveInventory,archiveReadBudget,parseArchiveMerge,archiveAuthorization,archiveGet,verifyArchivePrCi,ARCHIVE_BASE,ARCHIVE_RECOVERY_BASE,ARCHIVE_CONFIRMATION} from "../scripts/drink-optional-uat-release.mjs";
const ledger=n=>MIGRATIONS.slice(0,n).map(name=>({name}));
const names=["drink_day_optional_details","drink_day_optional_receipts"].map(name=>({name}));
const cols=[
 ["owner_id","local_day","revision","purposes_json","plan_json","mood_before","mood_after","control_rating","hangover","next_day_impact","memo"],
 ["owner_id","operation_id","local_day","revision","recorded_at","salt","request_digest"]
].map(a=>a.map(name=>({name})));
const config=readFileSync("wrangler.jsonc","utf8");
const origin="https://life-log-uat.ha-rookie.workers.dev";
const bindings=[...Object.entries({PASSWORD_ONLY_UAT:"true",STEP_DRINK_REMOTE_TARGET:"uat",STEP_DRINK_REMOTE_ORIGIN:origin,DRINK_DAY_REMOTE_READ_ENABLED:"true",DRINK_DAY_REMOTE_ANALYTICS_ENABLED:"false",LC_FIRST_WRITE_ENABLED:"true",LC_MCP_READ_ENABLED:"false"}).map(([name,text])=>({name,type:"plain_text",text})),{name:"DB",type:"d1",id:"existing"},{name:"DRINK_DAY_REVIEW_KEY",type:"secret_text"}];
const state={bindings,runtime:{date:"2026-11-04",flags:[]}};
describe("optional drinking release",()=>{
 it("selects only 0012 or no migration; rejects mismatched ledger and tables",()=>{
  expect(classifyOptionalSchema(ledger(11),[],[[],[]])).toEqual([OPTIONAL_MIGRATION]);
  expect(classifyOptionalSchema(ledger(12),names,cols)).toEqual([]);
  expect(()=>classifyOptionalSchema(ledger(10),[],[[],[]])).toThrow("MIGRATION_PREFIX");
  expect(()=>classifyOptionalSchema(ledger(11),names,cols)).toThrow("OPTIONAL_TABLES");
  expect(()=>classifyOptionalSchema(ledger(12),names,[cols[0],cols[1].slice(1)])).toThrow("OPTIONAL_COLUMNS");
  expect(()=>classifyOptionalSchema([...ledger(12),{name:"unexpected.sql"}],names,cols)).toThrow("MIGRATION_PREFIX");
 });
 it("enables only optional features and retains broad analytics, R1, household and MCP state",()=>{
  const r=planOptionalRelease(state,config);
  expect(r.cfg.keep_vars).toBe(true);
  expect(r.cfg.env.uat.vars).toEqual({OPTIONAL_DRINK_REMOTE_READ_ENABLED:"true",OPTIONAL_DRINK_REMOTE_WRITE_ENABLED:"true",OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED:"true"});
  expect(r.expected.bindings).toEqual(expect.arrayContaining(bindings));
  expect(()=>planOptionalRelease({bindings:bindings.filter(b=>b.name!=="DRINK_DAY_REMOTE_READ_ENABLED")},config)).toThrow("EXISTING_R1_REQUIRED");
  expect(()=>planOptionalRelease({bindings:[...bindings,{name:"OPTIONAL_DRINK_REMOTE_WRITE_ENABLED",type:"secret_text"}]},config)).toThrow("OPTIONAL_FLAG_TYPE");
 });

 it("combined activation selects only pending 0012/0013 and refuses mixed metadata",()=>{
  const cl=n=>CORE_MIGRATIONS.slice(0,n).map(name=>({name}));
  const personalNames=["life_capital_personal_records","life_capital_personal_receipts"].map(name=>({name}));
  const personalCols=[["owner_id","kind","period","record_id","revision","value_json","updated_at"],["owner_id","operation_id","kind","period","record_id","revision","recorded_at","salt","request_digest"]].map(a=>a.map(name=>({name})));
  expect(classifyCoreSchema(cl(11),[],[[],[]],[],[[],[]])).toEqual([OPTIONAL_MIGRATION,PERSONAL_MIGRATION]);
  expect(classifyCoreSchema(cl(12),names,cols,[],[[],[]])).toEqual([PERSONAL_MIGRATION]);
  expect(classifyCoreSchema(cl(13),names,cols,personalNames,personalCols)).toEqual([]);
  expect(()=>classifyCoreSchema(cl(12),names,cols,personalNames,personalCols)).toThrow("PERSONAL_TABLES");
  expect(()=>classifyCoreSchema(cl(13),names,cols,personalNames,[personalCols[0],[]])).toThrow("PERSONAL_COLUMNS");
 });
 it("combined release enables personal and browser but never MCP or broad analytics",()=>{
  const live={...state,bindings:[...bindings,{name:"LC_FIRST_REMOTE_TARGET",type:"plain_text",text:"uat"},{name:"LC_FIRST_REMOTE_ORIGIN",type:"plain_text",text:origin}]};
  const r=planOptionalRelease(live,config,true);
  expect(r.cfg.env.uat.vars).toEqual({OPTIONAL_DRINK_REMOTE_READ_ENABLED:"true",OPTIONAL_DRINK_REMOTE_WRITE_ENABLED:"true",OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED:"true",LC_PERSONAL_READ_ENABLED:"true",LC_PERSONAL_WRITE_ENABLED:"true",LC_BROWSER_READ_ENABLED:"true",LC_BROWSER_WRITE_ENABLED:"true"});
  expect(r.expected.bindings).toEqual(expect.arrayContaining(live.bindings));
  expect(()=>planOptionalRelease(state,config,true)).toThrow("EXISTING_LC_REQUIRED");
 });

 it("separate schema-only authorization selects pending 0012–0014, never activates health",()=>{
  const cl=n=>ALL_CORE_MIGRATIONS.slice(0,n).map(name=>({name}));
  const named=a=>a.map(name=>({name}));
  const personalNames=named(["life_capital_personal_records","life_capital_personal_receipts"]);
  const personalCols=[["owner_id","kind","period","record_id","revision","value_json","updated_at"],["owner_id","operation_id","kind","period","record_id","revision","recorded_at","salt","request_digest"]].map(named);
  const healthNames=named(["sync_health_approvals","sync_command_ledger","sync_health_inbox"]);
  const healthCols=[["owner_id","command_id","payload_digest","workbook_id","session_ref","expires_at"],["owner_id","command_id","payload_digest","record_key","committed_at","accepted"],["owner_id","command_id","workbook_id","payload_digest","command_json","requested_at_ms","first_seen_ms","blocked"]].map(named);
  const idx=named(["owner_id","workbook_id","blocked","first_seen_ms"]);
  expect(classifyFullCoreSchema(cl(11),[],[[],[]],[],[[],[]],[],[[],[],[]],[])).toEqual([OPTIONAL_MIGRATION,PERSONAL_MIGRATION,HEALTH_MIGRATION]);
  expect(classifyFullCoreSchema(cl(12),names,cols,[],[[],[]],[],[[],[],[]],[])).toEqual([PERSONAL_MIGRATION,HEALTH_MIGRATION]);
  expect(classifyFullCoreSchema(cl(13),names,cols,personalNames,personalCols,[],[[],[],[]],[])).toEqual([HEALTH_MIGRATION]);
  expect(classifyFullCoreSchema(cl(14),names,cols,personalNames,personalCols,healthNames,healthCols,idx)).toEqual([]);
  expect(()=>classifyFullCoreSchema(cl(14),names,cols,personalNames,personalCols,healthNames,healthCols,[])).toThrow("HEALTH_INDEX");
  expect(()=>classifyFullCoreSchema(cl(13),names,cols,personalNames,personalCols,healthNames,healthCols,idx)).toThrow("HEALTH_TABLES");
  const live={...state,bindings:[...bindings,{name:"LC_FIRST_REMOTE_TARGET",type:"plain_text",text:"uat"},{name:"LC_FIRST_REMOTE_ORIGIN",type:"plain_text",text:origin}]};
  const p=planOptionalRelease(live,config,true,true);
  expect(p.cfg.env.uat.vars).toEqual(planOptionalRelease(live,config,true).cfg.env.uat.vars);
  expect(p.expected.bindings).toEqual(expect.arrayContaining(live.bindings));
  expect(()=>planOptionalRelease({...live,bindings:[...live.bindings,{name:"AI_HEALTH_READ_ENABLED",type:"plain_text",text:"true"}]},config,true,true)).toThrow("HEALTH_RUNTIME_MUST_BE_DISABLED");
 });
});


describe("archive-only release",()=>{
 const source=readFileSync("src/worker/owner-data-export.ts","utf8");
 const core=Object.entries({LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:origin,OPTIONAL_DRINK_REMOTE_READ_ENABLED:"true",OPTIONAL_DRINK_REMOTE_WRITE_ENABLED:"true",OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED:"true",LC_PERSONAL_READ_ENABLED:"true",LC_PERSONAL_WRITE_ENABLED:"true",LC_BROWSER_READ_ENABLED:"true",LC_BROWSER_WRITE_ENABLED:"true"}).map(([name,text])=>({name,type:"plain_text",text}));
 const live={...state,bindings:[...bindings,...core]};
 it("omits vars, migrations and DO configuration and preserves existing state",()=>{
  const p=planArchiveRelease(live,null,config,[]);
  expect(p.expected).toEqual(live);expect(p.cfg.keep_vars).toBe(true);
  expect(p.cfg.env.uat).not.toHaveProperty("vars");expect(p.cfg.env.uat).not.toHaveProperty("migrations");expect(p.cfg.env.uat).not.toHaveProperty("durable_objects");
  expect(()=>planArchiveRelease(live,null,config,[HEALTH_MIGRATION])).toThrow("ARCHIVE_PENDING_MIGRATION");
  expect(()=>planArchiveRelease(live,{id:"other"},config,[])).toThrow("ARCHIVE_NAMESPACE_PRESENT");
  for(const n of ["HEALTH_RUNTIME_ENABLED","AI_HEALTH_CONTROL_ENABLED","AI_HEALTH_CONTROL_START_ENABLED","AI_HEALTH_READ_ENABLED","AI_HEALTH_WRITE_ENABLED"])expect(()=>planArchiveRelease({...live,bindings:[...live.bindings,{name:n,type:"plain_text",text:"true"}]},null,config,[])).toThrow("ARCHIVE_HEALTH_ENABLED");
  for(const n of ["HEALTH_RUNTIME","AI_HEALTH_RECOVERY_JOB_ID"])expect(()=>planArchiveRelease({...live,bindings:[...live.bindings,{name:n,type:"plain_text",text:"false"}]},null,config,[])).toThrow("ARCHIVE_HEALTH_BINDING");
  expect(()=>planArchiveRelease({...live,bindings:live.bindings.filter(b=>b.name!=="LC_BROWSER_WRITE_ENABLED")},null,config,[])).toThrow("ARCHIVE_EXISTING_CORE");
 });
 it("uses the exact 25 runtime projections including owner scope; rejects missing or oversized inventory",()=>{
  const ps=archiveProjections(source),ns=ps.map(p=>p.table);
  expect(ps.length).toBe(25);expect(ps.find(p=>p.table==="body_measurements").required).toContain("owner_id");expect(ps.find(p=>p.table==="import_row_audit").where).toContain("SELECT id FROM import_jobs WHERE owner_id='owner'");
  const fake=(sql)=>sql.startsWith("PRAGMA")?ps.find(p=>sql.includes("'"+p.table+"'")).required.map(name=>({name})):[{n:1,bytes:100}];
  expect(checkArchiveInventory(ps,ns,fake)).toEqual({tables:25});
  expect(()=>checkArchiveInventory(ps,ns.slice(1),fake)).toThrow("ARCHIVE_TABLE_MISSING");
  expect(()=>checkArchiveInventory(ps,ns,sql=>sql.startsWith("PRAGMA")?[]:fake(sql))).toThrow("ARCHIVE_COLUMN_MISSING");
  expect(()=>archiveProjections(source.replace("owner_id=?)","owner_id=1)"))).toThrow("ARCHIVE_PROJECTION");
 });
 it("caps aggregate preflight reads without requiring a dashboard receipt",()=>{
  const add=archiveReadBudget();
  expect(add(100000)).toBe(100000);expect(add(150000)).toBe(250000);
  expect(()=>add(1)).toThrow("ARCHIVE_PREFLIGHT_READ_BUDGET");
  for(const n of [-1,NaN,0.5,undefined])expect(()=>archiveReadBudget()(n)).toThrow("ARCHIVE_QUERY_METADATA");
 });
 it("one-shot requires exact parent, approved head and message; no manual receipt",()=>{
  const head="a".repeat(40),target="b".repeat(40),msg="chore(release): archive only once (issue 501)\n\nApproved-Head: "+head;
  expect(parseArchiveMerge(msg,[ARCHIVE_BASE,head],target)).toEqual({approvedHead:head});
  expect(()=>parseArchiveMerge("Merge pull request #502",[ARCHIVE_BASE,head],target)).toThrow("ARCHIVE_APPROVAL_MESSAGE");
  expect(()=>parseArchiveMerge(msg,[target,head],target)).toThrow("ARCHIVE_PARENTS");
  expect(()=>parseArchiveMerge(msg,[ARCHIVE_BASE,target],target)).toThrow("ARCHIVE_APPROVAL_MESSAGE");
  expect(()=>parseArchiveMerge(msg+"\nEvidence: {}",[ARCHIVE_BASE,head],target)).toThrow("ARCHIVE_APPROVAL_MESSAGE");
  expect(()=>archiveAuthorization({GITHUB_REPOSITORY:"ha-rookie/life-log"},()=>{throw Error("must not run")})).toThrow("ARCHIVE_AUTH");
  const env={GITHUB_REPOSITORY:"ha-rookie/life-log",GITHUB_REF:"refs/heads/main",GITHUB_RUN_ATTEMPT:"1",GITHUB_ACTOR:"ha-rookie",GITHUB_TRIGGERING_ACTOR:"ha-rookie",CONFIRMATION:ARCHIVE_CONFIRMATION,TARGET_SHA:target,GITHUB_EVENT_NAME:"workflow_dispatch"};
  const fake=args=>args[0]==="rev-parse"?target:args[0]==="merge-base"?ARCHIVE_BASE:args[0]==="diff"?"scripts/drink-optional-uat-release.mjs":"";
  expect(archiveAuthorization(env,fake)).toBe(target);
  expect(()=>archiveAuthorization({...env,GITHUB_RUN_ATTEMPT:"2"},fake)).toThrow("ARCHIVE_AUTH");
  expect(()=>archiveAuthorization(env,args=>args[0]==="diff"?"src/worker/index.ts":fake(args))).toThrow("ARCHIVE_DELTA");
  const oneShot=args=>args[0]==="log"?msg:args[0]==="show"?ARCHIVE_BASE+" "+head:args[0]==="diff"&&args[2]===head?"":fake(args);
  expect(archiveAuthorization({...env,GITHUB_EVENT_NAME:"workflow_run"},oneShot)).toBe(target);
  expect(()=>archiveAuthorization({...env,GITHUB_EVENT_NAME:"workflow_run"},args=>args[0]==="diff"&&args[2]===head?"src/worker/index.ts":oneShot(args))).toThrow("ARCHIVE_TREE_MISMATCH");
 });
 it("only the exact recovery merge on main push may deploy, with unchanged app and exact delivery delta",()=>{
  const head="a".repeat(40),target="b".repeat(40);
  const msg="chore(release): archive reviewed tree recovery (issue 509)\n\nApproved-Head: "+head;
  const paths=["docs/03_APPLICATION_ARCHITECTURE.md",".github/workflows/life-log-ci.yml","scripts/drink-optional-uat-release.mjs","tests/drink-optional-uat-release.test.mjs"];
  const env={GITHUB_REPOSITORY:"ha-rookie/life-log",GITHUB_REF:"refs/heads/main",GITHUB_RUN_ATTEMPT:"1",GITHUB_ACTOR:"ha-rookie",GITHUB_TRIGGERING_ACTOR:"ha-rookie",CONFIRMATION:ARCHIVE_CONFIRMATION,TARGET_SHA:target,GITHUB_EVENT_NAME:"push"};
  const fake=args=>args[0]==="rev-parse"?target:args[0]==="merge-base"?ARCHIVE_BASE:args[0]==="log"?msg:args[0]==="show"?ARCHIVE_RECOVERY_BASE+" "+head:args[0]==="diff"&&args[2]===head?"":args[0]==="diff"?paths.join("\n"):"";
  expect(archiveAuthorization(env,fake)).toBe(target);
  expect(()=>archiveAuthorization({...env,GITHUB_RUN_ATTEMPT:"2"},fake)).toThrow("ARCHIVE_AUTH");
  expect(()=>archiveAuthorization(env,args=>args[0]==="log"?"ordinary push":fake(args))).toThrow("ARCHIVE_APPROVAL_MESSAGE");
  expect(()=>archiveAuthorization(env,args=>args[0]==="show"?ARCHIVE_BASE+" "+head:fake(args))).toThrow("ARCHIVE_PARENTS");
  expect(()=>archiveAuthorization(env,args=>args[0]==="diff"&&args[2]===ARCHIVE_RECOVERY_BASE?paths.slice(1).join("\n"):fake(args))).toThrow("ARCHIVE_RECOVERY_DELTA");
  expect(()=>archiveAuthorization(env,args=>args[0]==="diff"&&args[2]===ARCHIVE_BASE?"src/worker/index.ts":fake(args))).toThrow("ARCHIVE_DELTA");
 });

 it("retries only bounded metadata GETs with fresh signals, never POST or permanent errors",async()=>{
  let calls=0;const signals=[],waits=[],reports=[];
  const ok=archiveGet(async(_url,opts)=>{
   calls++;signals.push(opts.signal);
   if(calls===1)throw Error("synthetic network");
   if(calls===2)return new Response("",{status:503});
   return new Response("ok");
  },async ms=>{waits.push(ms)},m=>reports.push(m));
  expect((await ok("https://example.invalid")).status).toBe(200);
  expect(calls).toBe(3);expect(new Set(signals).size).toBe(3);expect(waits).toEqual([1000,3000]);expect(reports.length).toBe(2);
  await expect(ok("https://example.invalid",{method:"POST"})).rejects.toThrow("ARCHIVE_RETRY_GET_ONLY");expect(calls).toBe(3);
  let exhausted=0;
  const bad=archiveGet(async()=>{exhausted++;throw Error("synthetic")},async()=>{});
  await expect(bad("https://example.invalid")).rejects.toThrow("ARCHIVE_GET_TRANSPORT_EXHAUSTED");expect(exhausted).toBe(3);
  for(const status of [401,403,429]){
   let n=0;const getter=archiveGet(async()=>{n++;return new Response("",{status,headers:{"Retry-After":"60"}})},async()=>{throw Error("must not wait")});
   expect((await getter("https://example.invalid")).status).toBe(status);expect(n).toBe(1);
  }
 });

 it("accepts only successful PR workflows on the exact approved head and repository",async()=>{
  const head="a".repeat(40),env={GITHUB_REPOSITORY:"ha-rookie/life-log",GH_TOKEN:"synthetic"};
  const fixture=(url)=>({path:".github/workflows/"+url.split("/workflows/")[1].split("/")[0],head_sha:head,event:"pull_request",repository:{full_name:env.GITHUB_REPOSITORY},head_repository:{full_name:env.GITHUB_REPOSITORY},status:"completed",conclusion:"success"});
  let requests=0;
  const good=async url=>{requests++;expect(url).toContain("head_sha="+head);return Response.json({total_count:1,workflow_runs:[fixture(url)]})};
  expect(await verifyArchivePrCi(head,env,good)).toBe(true);expect(requests).toBe(2);
  for(const patch of [{head_sha:"b".repeat(40)},{conclusion:"failure"},{event:"push"},{head_repository:{full_name:"other/repo"}},{path:"wrong"}]){
   await expect(verifyArchivePrCi(head,env,async url=>Response.json({total_count:1,workflow_runs:[{...fixture(url),...patch}]}))).rejects.toThrow("ARCHIVE_PR_CI_NOT_SUCCESS");
  }
  for(const count of [0,2])await expect(verifyArchivePrCi(head,env,async url=>Response.json({total_count:count,workflow_runs:Array.from({length:count},()=>fixture(url))}))).rejects.toThrow("ARCHIVE_PR_CI_AMBIGUOUS");
 });

});

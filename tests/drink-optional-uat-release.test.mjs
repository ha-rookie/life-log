import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {MIGRATIONS,OPTIONAL_MIGRATION,PERSONAL_MIGRATION,CORE_MIGRATIONS,ALL_CORE_MIGRATIONS,HEALTH_MIGRATION,classifyOptionalSchema,classifyCoreSchema,classifyFullCoreSchema,planOptionalRelease} from "../scripts/drink-optional-uat-release.mjs";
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

import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {classifySchema,LC_MIGRATIONS,planHouseholdRelease} from "../scripts/life-capital-first-release.mjs";
const ledger=n=>LC_MIGRATIONS.slice(0,n).map(name=>({name}));
const objects=["life_capital_ledger","idx_lc_owner_month","life_capital_provenance_no_downgrade","life_capital_compact_insert_guard","life_capital_compact_immutable"].map(name=>({name}));
const columns=["owner_id","batch_id","source","local_month","revision","source_revision","digest","metrics_json","provenance_json","accepted_receipt_digest","compact_json"].map(name=>({name}));
describe("first household release scope",()=>{
 it("selects exactly missing household migrations and skips complete schema",()=>{
  expect(classifySchema(ledger(9),[],[])).toEqual(LC_MIGRATIONS.slice(9));
  expect(classifySchema(ledger(10),objects.slice(0,3),columns.slice(0,9))).toEqual(LC_MIGRATIONS.slice(10));
  expect(classifySchema(ledger(11),objects,columns)).toEqual([]);
 });
 it("rejects inconsistent or unexpected migration state",()=>{
  expect(()=>classifySchema(ledger(8),[],[])).toThrow("MIGRATION_PREFIX");
  expect(()=>classifySchema(ledger(9),objects,columns)).toThrow("LC_OBJECTS");
  expect(()=>classifySchema(ledger(11),objects,columns.slice(0,10))).toThrow("LC_COLUMNS");
  expect(()=>classifySchema([...ledger(11),{name:"unexpected.sql"}],objects,columns)).toThrow("MIGRATION_PREFIX");
 });
 it("adds only household flags, retains existing passkey, R1 flags and secret names",()=>{
  const bindings=[{name:"PASSWORD_ONLY_UAT",type:"plain_text",text:"true"},
   {name:"STEP_IMAGE_REMOTE_WRITE_ENABLED",type:"plain_text",text:"true"},{name:"DRINK_DAY_REVIEW_KEY",type:"secret_text"}];
  const state={bindings,runtime:{date:"2026-11-04",flags:[]}};
  const result=planHouseholdRelease(state,readFileSync("wrangler.jsonc","utf8"));
  expect(result.cfg.keep_vars).toBe(true);
  expect(result.cfg.env.uat.vars).toEqual({LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:"https://life-log-uat.ha-rookie.workers.dev",LC_FIRST_LOCAL_ONLY:"false",LC_FIRST_READ_ENABLED:"true",LC_FIRST_WRITE_ENABLED:"true"});
  expect(result.expected.bindings).toEqual(expect.arrayContaining(bindings));
  expect(()=>planHouseholdRelease({bindings:[]},readFileSync("wrangler.jsonc","utf8"))).toThrow("AUTH_TYPE");
 });
});

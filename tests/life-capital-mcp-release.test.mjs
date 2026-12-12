import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {planMcpRelease,verifyMcpTransport} from "../scripts/life-capital-mcp-release.mjs";
const service="a".repeat(64),grant="b".repeat(64),origin="https://life-log-uat.ha-rookie.workers.dev";
const config=readFileSync("wrangler.jsonc","utf8");
const state={bindings:[...Object.entries({PASSWORD_ONLY_UAT:"true",LC_FIRST_REMOTE_TARGET:"uat",LC_FIRST_REMOTE_ORIGIN:origin,LC_FIRST_LOCAL_ONLY:"false",LC_FIRST_READ_ENABLED:"true",LC_FIRST_WRITE_ENABLED:"true",STEP_IMAGE_REMOTE_WRITE_ENABLED:"true"}).map(([name,text])=>({name,type:"plain_text",text})),{name:"DB",type:"d1",id:"existing"},{name:"DRINK_DAY_REVIEW_KEY",type:"secret_text"}],runtime:{date:"2026-11-04",flags:[]}};
describe("Connector deploy-only activation",()=>{
 it("sets only two MCP flags and injects independent missing keys without exposing them in config",()=>{
  const p=planMcpRelease(state,config,service,()=>grant);
  expect(p.cfg.env.uat.vars).toEqual({LC_MCP_READ_ENABLED:"true",LC_MCP_WRITE_ENABLED:"true"});
  expect(p.cfg.keep_vars).toBe(true);
  expect(p.secrets).toEqual({LC_MCP_SERVICE_KEY:service,LC_MCP_GRANT_KEY:grant});
  expect(JSON.stringify(p.cfg)).not.toContain(service);
  expect(JSON.stringify(p.expected)).not.toContain(grant);
  expect(p.expected.bindings).toEqual(expect.arrayContaining(state.bindings));
 });
 it("retains existing keys and rejects absent shared key, invalid grant, wrong auth or disabled initial feature",()=>{
  const existing={...state,bindings:[...state.bindings,{name:"LC_MCP_SERVICE_KEY",type:"secret_text"},{name:"LC_MCP_GRANT_KEY",type:"secret_text"}]};
  expect(planMcpRelease(existing,config,service,()=>{throw Error("NO_ROTATION")}).secrets).toEqual({});
  expect(()=>planMcpRelease(state,config,"",()=>grant)).toThrow("SERVICE_KEY_REQUIRED");
  expect(()=>planMcpRelease(state,config,service,()=>service)).toThrow("GRANT_KEY_INVALID");
  expect(()=>planMcpRelease({...state,bindings:state.bindings.filter(b=>b.name!=="PASSWORD_ONLY_UAT")},config,service)).toThrow("FIRST_HOUSEHOLD_NOT_ACTIVE");
 });
 it("uses only empty invalid requests and checks exact auth outcomes, without retry",async()=>{
  const calls=[];
  const mock=async(url,options)=>{
   calls.push({url,options});
   if(url.endsWith("/month"))return new Response("",{status:403});
   const code=!options.headers.Authorization?"MCP_SERVICE_REQUIRED":url.endsWith("/receipt")?"MCP_SCOPE_ONLY":"MCP_INVALID_REQUEST";
   return Response.json({status:"rejected",code},{status:options.headers.Authorization?400:403});
  };
  await verifyMcpTransport(service,mock);
  expect(calls).toHaveLength(4);
  expect(calls.slice(0,3).every(c=>c.options.body==="{}"&&c.options.redirect==="error")).toBe(true);
  expect(calls[0].options.headers.Authorization).toBeUndefined();
  expect(calls[1].options.headers.Authorization).toBe("Bearer "+service);
  let n=0;
  await expect(verifyMcpTransport(service,async()=>{n++;return new Response("",{status:200})})).rejects.toThrow("MCP_TRANSPORT_STATUS");
  expect(n).toBe(1);
 });
});

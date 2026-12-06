#!/usr/bin/env node
/** LC4 #402: local-only, actual isolated D1, one request per CDP profile. Never deploy or claim billed CPU. */
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
// Available in the pinned Wrangler lockfile; local inspector transport only.
import WebSocket from "ws";

const HOST = "127.0.0.1", PORT = 8898, INSPECTOR = 9298;
const BASE = "http://" + HOST + ":" + PORT;
const PROFILE_COUNT = 20;
function fail(message) { throw Error("LC4_LOCAL_PROFILE: " + message); }
function sampleCpu(profile) {
  if (!profile || !Array.isArray(profile.nodes) ||
      !Array.isArray(profile.samples) ||
      !Array.isArray(profile.timeDeltas) ||
      profile.samples.length !== profile.timeDeltas.length ||
      profile.samples.length === 0) fail("INVALID_INSPECTOR_PROFILE");
  const names = new Map(profile.nodes.map(n => [n.id, n.callFrame?.functionName ?? ""]));
  let activeUs = 0, activeSamples = 0, totalUs = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i], delay = profile.timeDeltas[i];
    if (!Number.isFinite(delay) || delay < 0 || !names.has(id))
      fail("INVALID_PROFILE_SAMPLE");
    totalUs += delay;
    const name = names.get(id);
    if (!/^\((idle|root|program)\)$/u.test(name)) {
      activeUs += delay;
      activeSamples++;
    }
  }
  if (activeUs < 0 || !Number.isFinite(activeUs))
    fail("NO_NONIDLE_CPU_SAMPLES");
  return {
    activeMs: activeUs / 1000,
    samples: profile.samples.length,
    activeSamples,
    sampledSpanMs: totalUs / 1000
  };
}
function quantile(input, q) {
  if (!input.length || input.some(v => !Number.isFinite(v) || v < 0))
    fail("INVALID_CPU_DISTRIBUTION");
  const sorted = [...input].sort((a,b) => a-b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
}
function selfTest() {
  const synthetic = sampleCpu({
    nodes: [
      {id: 1, callFrame: {functionName: "(idle)"}},
      {id: 2, callFrame: {functionName: "syntheticWork"}}
    ], samples: [2,1,2], timeDeltas: [1000, 3000, 2000]
  });
  if (synthetic.activeMs !== 3 || synthetic.activeSamples !== 2 ||
      synthetic.sampledSpanMs !== 6 ||
      quantile([3,2,5,1,4], 0.95) !== 5)
    fail("SELF_TEST_FAILED");
  console.log("LC4_CPU_PROFILE_PARSER_SELF_TEST_SUCCESS");
}
async function fetchLocal(path) {
  const response = await fetch(BASE + path, {signal: AbortSignal.timeout(30000)});
  if (!response.ok) fail("LOCAL_WORKER_REQUEST_FAILED_" + response.status);
  const value = await response.json();
  if (!value || typeof value !== "object" || "error" in value)
    fail("INVALID_LOCAL_WORKER_RESPONSE");
  return value;
}
async function findInspector() {
  for (const path of ["/json/list", "/json"]) {
    try {
      const response = await fetch("http://" + HOST + ":" + INSPECTOR + path,
        {signal: AbortSignal.timeout(1500)});
      if (!response.ok) continue;
      const entries = await response.json();
      if (!Array.isArray(entries)) continue;
      for (const target of entries) {
        if (typeof target.webSocketDebuggerUrl !== "string") continue;
        const url = new URL(target.webSocketDebuggerUrl);
        if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
          fail("NONLOCAL_INSPECTOR_ENDPOINT");
        url.hostname = HOST;
        return url.href;
      }
    } catch { /* DevTools may still be initializing. */ }
  }
  return null;
}
async function waitUntilReady(child) {
  let ws = null;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) fail("LOCAL_WORKER_EXITED");
    try {
      const r = await fetchLocal("/ready");
      if (r.ready) ws = await findInspector();
    } catch { /* Local Workerd is still starting. */ }
    if (ws) return ws;
    await sleep(200);
  }
  fail("LOCAL_WORKER_INSPECTOR_UNAVAILABLE");
}
async function connect(url) {
  const ws = new WebSocket(url, {
    headers: {"Origin":"http://" + HOST + ":" + INSPECTOR}
  });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("INSPECTOR_OPEN_TIMEOUT")), 5000);
    ws.once("open", () => { clearTimeout(timeout); resolve(); });
    ws.once("unexpected-response", (_request,response) => {
      clearTimeout(timeout);
      const status = response?.statusCode ?? 0;
      response?.resume();
      reject(Error("INSPECTOR_UPGRADE_STATUS_" + status));
    });
    ws.once("error", error => {
      clearTimeout(timeout);
      reject(Error("INSPECTOR_OPEN_FAILED_" + String(error?.code || error?.message ||
        "UNKNOWN").slice(0,120)));
    });
  });
  const pending = new Map();
  let next = 0;
  ws.on("message", data => {
    let message;
    try { message = JSON.parse(String(data)); } catch { return; }
    if (!Number.isInteger(message.id)) return;
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timeout);
    if (message.error) item.reject(Error("INSPECTOR_COMMAND_REJECTED"));
    else item.resolve(message.result);
  });
  const call = (method, params = {}) => new Promise((resolve,reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(Error("INSPECTOR_DISCONNECTED"));
    const id = ++next;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(Error("INSPECTOR_COMMAND_TIMEOUT"));
    }, 12000);
    pending.set(id, {resolve,reject,timeout});
    ws.send(JSON.stringify({id,method,params}));
  });
  return {call,close:()=>ws.close()};
}

const registrationMode=process.argv.includes("--registration");
const compactMode=registrationMode||process.argv.includes("--compact");
const shapes=registrationMode?["compact_write"]:compactMode?["compact_annual","compact_write"]:["single","monthly","annual","manifest","near_cap_page","finalize"];
async function profileShape(client,shape){
 const cpu=[],wall=[],counts=[];let evidence=null;
 for(let i=0;i<PROFILE_COUNT;i++){
  const ready=await fetchLocal("/prepare?shape="+shape);if(!ready.ready)fail("PREPARE_FAILED");
  await client.call("Profiler.start");
  const start=performance.now();let response,completed;
  try{response=await fetchLocal("/profile?shape="+shape)}
  finally{const elapsed=performance.now()-start;wall.push(elapsed);completed=await client.call("Profiler.stop")}
  if(response.shape!==shape||response.outcome!=="verified_local_d1"||!Number.isInteger(response.queries)||(shape==="compact_write"?(response.queries<1||response.queries>50):response.queries!==1)||!Number.isInteger(response.selectedRows)||response.selectedRows<1||response.selectedRows>108||!Number.isInteger(response.payloadBytes)||response.payloadBytes>2_000_000)fail("INVALID_WORKLOAD_EVIDENCE");
  const next={queries:response.queries,selectedRows:response.selectedRows,provenanceBytes:response.provenanceBytes,payloadBytes:response.payloadBytes};
  if(!evidence)evidence=next;else if(JSON.stringify(evidence)!==JSON.stringify(next))fail("NONDETERMINISTIC_WORKLOAD");
  const profile=completed?.profile;
  if(!profile||!Array.isArray(profile.samples)||profile.samples.length===0){counts.push(0);continue}
  const sample=sampleCpu(profile);counts.push(sample.activeSamples);
  if(sample.activeSamples>=3)cpu.push(sample.activeMs);
 }
 const sufficient=cpu.length===PROFILE_COUNT;
 const dist=a=>({p50:quantile(a,0.5),p95:quantile(a,0.95),max:Math.max(...a)});
 const measured=sufficient?dist(cpu):null;
 return {shape,...evidence,profiles:PROFILE_COUNT,invocationsPerProfile:1,warmOnly:true,activeSamples:counts,usableProfiles:cpu.length,cpuEstimateMs:measured,wallMs:dist(wall),gate:!measured?"INCONCLUSIVE":measured.max>10||measured.p95>8?"BLOCKED_CPU_TARGET":"LOCAL_ESTIMATE_WITHIN_TARGET"};
}
async function main(){
 if(process.argv.includes("--self-test"))return selfTest();
 const temp=await mkdtemp(join(process.cwd(),".lc4-cpu-local-")),config=join(temp,"wrangler.jsonc"),state=join(temp,"state");
 const binary=join(process.cwd(),"node_modules",".bin",process.platform==="win32"?"wrangler.cmd":"wrangler");
 const env={...process.env,CLOUDFLARE_API_TOKEN:"",CLOUDFLARE_ACCOUNT_ID:"",CLOUDFLARE_API_KEY:"",CLOUDFLARE_EMAIL:"",WRANGLER_SEND_METRICS:"false",CI:"true"};
 await writeFile(config,JSON.stringify({name:"lc4-dense-local-profile",main:"../tests/fixtures/life-capital-dense-cpu-worker.ts",compatibility_date:"2026-11-04",d1_databases:[{binding:"DB",database_name:"lc4-profile-synthetic",database_id:"00000000-0000-4000-8000-000000000402",remote:false}]},null,2));
 let child,inspector;let stderr="";
 try{
  for(const path of ["migrations/0001_initial.sql","migrations/0010_life_capital_ledger.sql",...(compactMode?["migrations/0011_life_capital_accepted_compact.sql"]:[])])execFileSync(binary,["d1","execute","lc4-profile-synthetic","--config",config,"--local","--persist-to",state,"--file",join(process.cwd(),path)],{cwd:process.cwd(),env,stdio:"pipe",timeout:30000});
  child=spawn(binary,["dev","--config",config,"--local","--ip",HOST,"--port",String(PORT),"--inspector-port",String(INSPECTOR),"--persist-to",state,"--log-level","error"],{cwd:process.cwd(),stdio:["ignore","pipe","pipe"],env});
  child.stdout.on("data",()=>{});child.stderr.on("data",c=>{stderr=(stderr+String(c)).slice(-1000)});
  const endpoint=await waitUntilReady(child);
  for(let i=0;i<12&&!inspector;i++){try{inspector=await connect(endpoint)}catch{await sleep(250)}}
  if(!inspector)fail("INSPECTOR_OPEN_FAILED");
  for(const kind of registrationMode?[]:compactMode?["compact"]:["sparse","dense"])for(let m=1;m<=12;m++){const r=await fetchLocal("/seed?kind="+kind+"&month="+m);if(!r.ready)fail("SEED_FAILED")}
  await inspector.call("Profiler.enable");
  let intervalUs=null;try{await inspector.call("Profiler.setSamplingInterval",{interval:1000});intervalUs=1000}catch{}
  const records=[];
  for(const shape of shapes)records.push(await profileShape(inspector,shape));
  const report={issue:registrationMode?406:compactMode?404:402,environment:"local actual Workerd D1 isolated synthetic",method:"CDP non-idle sampling estimate, one request/profile, warm only",samplingIntervalUs:intervalUs,productionCpuProof:false,records};
  console.log((registrationMode?"LC4_REGISTRATION_WORKERD_CPU_PROFILE ":compactMode?"LC4_COMPACT_WORKERD_CPU_PROFILE ":"LC4_LOCAL_WORKERD_CPU_PROFILE ")+JSON.stringify(report));
  if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,"### LC4 local Workerd CPU sample evidence\n\n"+records.map(r=>"- "+r.shape+": "+r.gate+"; "+r.usableProfiles+"/20 usable; wall p95 "+r.wallMs.p95.toFixed(2)+"ms").join("\n")+"\n");
 }catch(e){console.error("LC4_LOCAL_CPU_PROFILE_INCOMPLETE",e instanceof Error?e.message.slice(0,200):"UNKNOWN");if(/LOCAL_WORKER_(EXITED|INSPECTOR_UNAVAILABLE)/.test(String(e)))console.error(stderr.replace(/Bearer\s+\S+/giu,"[REDACTED]"));process.exitCode=1}
 finally{inspector?.close();if(child&&child.exitCode===null)child.kill("SIGTERM");await sleep(300);await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:200})}
}
await main();

#!/usr/bin/env node
// Real Chromium -> real local Workerd -> synthetic local D1.
// Virtual CTAP2 authenticator is a test device, NOT a physical Android passkey.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import WorkerSocket from "ws"; // pinned Wrangler transitive dependency, local inspector only

const [cookieFile,eclearFile,conflictFile,normalFile]=process.argv.slice(2);
assert(cookieFile&&eclearFile&&conflictFile&&normalFile,"synthetic fixture paths required");
const origin="https://localhost:8787";
const dir=await mkdtemp(join(tmpdir(),"lifelog-virtual-passkey-"));
let chrome,ws,id=0,chromeExit=null,chromeError=null,chromeStderr="";
const pending=new Map(),requests=[],syntheticConfirms=new Map();
function cmd(method,params={}){
  return new Promise((resolve,reject)=>{
    const current=++id;
    pending.set(current,{resolve,reject});
    ws.send(JSON.stringify({id:current,method,params}));
    setTimeout(()=>{
      const entry=pending.get(current);
      if(entry){pending.delete(current);entry.reject(Error("CDP timeout "+method));}
    },15000).unref();
  });
}
async function js(expression){
  const result=await cmd("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});
  if(result.exceptionDetails)throw Error("Chromium JS exception: "+result.exceptionDetails.text);
  return result.result.value;
}
async function wait(check,label,max=14000){
  const start=Date.now();
  while(Date.now()-start<max){if(await check())return;await sleep(140);}
  // Chrome startup can expire before the DevTools WebSocket exists.
  // Keep the real timeout reason instead of throwing on undefined ws.send.
  const body=ws?await js("document.body?.innerText").catch(()=>"<CDP disconnected>"):"<CDP not connected>";
  throw Error("Timed out "+label+"; UI="+String(body).slice(-900));
}
const contains=text=>js("document.body?.innerText.includes("+JSON.stringify(text)+")");
async function click(text){
  const found=await js("(()=>{const t="+JSON.stringify(text)+";const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().includes(t));if(!b||b.disabled)return false;b.click();return true;})()");
  assert.equal(found,true,"clickable control: "+text);
}
async function openDetails(heading){
  const found=await js("(()=>{const t="+JSON.stringify(heading)+";const d=[...document.querySelectorAll('details')].find(x=>x.querySelector('summary')?.textContent.includes(t));if(!d)return false;d.open=true;return true;})()");
  assert.equal(found,true,"details: "+heading);
}
async function navigate(path){
  await cmd("Page.navigate",{url:origin+path});
}
async function upload(file){
  const {root}=await cmd("DOM.getDocument");
  const {nodeId}=await cmd("DOM.querySelector",{nodeId:root.nodeId,selector:'input[type="file"]'});
  assert(nodeId,"file selection control");
  await cmd("DOM.setFileInputFiles",{files:[file],nodeId});
  await wait(()=>contains("ECLEARの読み込みが完了しました"),"ECLEAR CSV parsed");
}
async function preview(){
  await click("体組成の不足項目だけ補完");
  await click("不足項目を確認する");
  await wait(()=>contains("補完対象"),"ECLEAR server-side preview");
}
// Workerd inspector is separate from Chromium CDP. The sampled non-idle
// estimate is local runner evidence, not Cloudflare billable CPU.
async function workerProfiler(){
 const host="127.0.0.1",port=9298;
 let endpoint=null;
 for(let i=0;i<20&&!endpoint;i++){
  try{
   const res=await fetch("http://"+host+":"+port+"/json/list",{signal:AbortSignal.timeout(1500)});
   const entries=await res.json();
   const target=entries.find(x=>typeof x.webSocketDebuggerUrl==="string"&&x.type==="node")??entries.find(x=>typeof x.webSocketDebuggerUrl==="string");
   if(target){const u=new URL(target.webSocketDebuggerUrl);assert(["127.0.0.1","localhost","[::1]"].includes(u.hostname),"nonlocal inspector");assert.equal(u.port,String(port));u.hostname=host;endpoint=u.href;}
  }catch{}
  if(!endpoint)await sleep(200);
 }
 if(!endpoint)throw Error("LOCAL_INSPECTOR_UNAVAILABLE");
 const conn=new WorkerSocket(endpoint,{headers:{Origin:"http://"+host+":"+port}});
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error("LOCAL_INSPECTOR_TIMEOUT")),5000);
  conn.once("open",()=>{clearTimeout(timer);resolve();});
  conn.once("error",()=>{clearTimeout(timer);reject(Error("LOCAL_INSPECTOR_OPEN_FAILED"));});
  conn.once("unexpected-response",(_req,res)=>{clearTimeout(timer);res.resume();reject(Error("LOCAL_INSPECTOR_UPGRADE_FAILED"));});
 }).catch(e=>{conn.terminate();throw e;});
 let seq=0;const waiting=new Map();
 conn.on("message",raw=>{const msg=JSON.parse(String(raw)),p=waiting.get(msg.id);if(!p)return;waiting.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error("LOCAL_INSPECTOR_COMMAND_FAILED")):p.resolve(msg.result);});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{waiting.delete(id);reject(Error("LOCAL_INSPECTOR_COMMAND_TIMEOUT"));},12000);waiting.set(id,{resolve,reject,timer});conn.send(JSON.stringify({id,method,params}));});
 try{await send("Profiler.enable");}catch(e){conn.terminate();throw e;}
 let intervalUs=null;try{await send("Profiler.setSamplingInterval",{interval:1000});intervalUs=1000;}catch{/* local runtime may not support it; sample count remains explicit */}
 return {send,intervalUs,close:()=>conn.close()};
}
function sampleProfile(profile){
 assert(Array.isArray(profile?.nodes)&&Array.isArray(profile.samples)&&Array.isArray(profile.timeDeltas)&&profile.samples.length===profile.timeDeltas.length&&profile.samples.length>0,"invalid Workerd CPU sample");
 const names=new Map(profile.nodes.map(n=>[n.id,n.callFrame?.functionName??""]));
 const parents=new Map();for(const n of profile.nodes)for(const child of n.children??[])parents.set(child,n.id);
 const categories=["d1","json","crypto","history","aggregate","writePlan","auth","other","idle"];
 const phases=Object.fromEntries(categories.map(k=>[k,{samples:0,deltaUs:0}]));
 // Exclusive nearest recognizable stack frame. Native or minified frames may
 // be unidentifiable; never redistribute unknown samples.
 const phase=id=>{
  const seen=new Set();
  for(let cur=id;cur!==undefined&&!seen.has(cur);cur=parents.get(cur)){
   seen.add(cur);const n=names.get(cur)??"";
   if(/^\((idle|root|program)\)$/.test(n)&&cur===id)return "idle";
   if(/^(?:JSON\.)?(?:parse|stringify)$|^json$|^csvSafe$/.test(n))return "json";
   if(/^(?:digest|hash|hex|mac|sign|verify|key|requestDigest|snapshotDigest|sourceFingerprint)$/.test(n))return "crypto";
   if(/^(?:D1Database|D1PreparedStatement|_send|_sendOrThrow|_sendBatch|batch|prepare|bind|first|all|run)(?:\.|$)/.test(n))return "d1";
   if(/^(?:validateEvent|replayEvents|projectEffective|decodeDateBatches|loadAmendmentState|readC2Snapshot|transition|rowToEvent|eventPayload|initialEffective)$/.test(n))return "history";
   if(/^(?:comparePeriod|experimentEvidence|resolveDateEvidence|groupDateBatches|buildAnalysisMetrics|buildLagAnalysis|evidence|exportCsv)$/.test(n))return "aggregate";
   if(/^(?:commit|plan|snapshotGuard|assertion|normalize|canonical)$/.test(n))return "writePlan";
   if(/^(?:sessionHash|session|active|featurePost|authenticate|authorize)$/.test(n))return "auth";
  }
  return "other";
 };
 let activeUs=0,activeSamples=0;
 for(let i=0;i<profile.samples.length;i++){
  const id=profile.samples[i],us=profile.timeDeltas[i];
  assert(names.has(id),"invalid Workerd CPU sample node");
  assert(Number.isFinite(us)&&us>=0,"invalid Workerd CPU delta");
  const category=phase(id);phases[category].samples++;phases[category].deltaUs+=us;
  if(category!=="idle"){activeUs+=us;activeSamples++;}
 }
 return {activeMs:activeSamples?activeUs/1000:null,activeSamples,totalSamples:profile.samples.length,phases};
}
async function profileRoutes(routes,invoke){
 let inspector;
 try{
  inspector=await workerProfiler();
  const output=[];
  for(const route of routes){
   const requestsPerProfile=route.requestsPerProfile??15;
   const cpu=[],wall=[],counts=[],invalidProfiles=[],phaseTotals={};let validRequests=0;
   const maxAttempts=route.prepare?3:5; // fresh writes never retried for profiler faults
   for(let pass=0;pass<maxAttempts&& (route.prepare||cpu.length<3);pass++){
    const prepared=route.prepare?await route.prepare(pass,requestsPerProfile):null;
    await inspector.send("Profiler.start");const start=performance.now();
    try{for(let k=0;k<requestsPerProfile;k++)await invoke(route,prepared?.[k]);}catch(e){await inspector.send("Profiler.stop").catch(()=>{});throw e;}
    const elapsed=performance.now()-start;
    const profile=(await inspector.send("Profiler.stop")).profile;
    wall.push(elapsed/requestsPerProfile);
    // Only malformed measurement data is isolated; HTTP/receipt/readback failures still throw.
    try{
     const p=sampleProfile(profile);
     counts.push(p.activeSamples);
     if(p.activeMs===null)throw Error("no active Workerd CPU samples");
     cpu.push(p.activeMs/requestsPerProfile);validRequests+=requestsPerProfile;
     for(const [k,v] of Object.entries(p.phases)){const t=phaseTotals[k]??={samples:0,deltaUs:0};t.samples+=v.samples;t.deltaUs+=v.deltaUs;}
    }catch(e){
     invalidProfiles.push({pass:pass+1,reason:String(e?.message??"UNKNOWN").slice(0,120)});
     console.log("STEP_C2_WORKERD_INVALID_PROFILE",JSON.stringify({name:route.name,...invalidProfiles.at(-1)}));
    }
   }
   const stats=a=>{const x=[...a].sort((x,y)=>x-y);return x.length?{p50:x[Math.ceil(x.length/2)-1],max:x.at(-1)}:null;};
   const record={name:route.name,cpuEstimateMs:stats(cpu),wallMs:stats(wall),activeSamples:counts,profiles:3,attemptedProfiles:wall.length,requestsPerProfile,requestedIntervalUs:inspector.intervalUs,validProfiles:cpu.length,invalidProfiles,notBillableCpu:true};
   output.push(record);console.log("STEP_C2_WORKERD_CPU",JSON.stringify(record));
   console.log("STEP_C2_WORKERD_PHASES",JSON.stringify({name:route.name,validRequests,requestedIntervalUs:inspector.intervalUs,phases:phaseTotals,nominalSamplingOnly:true,deltaIncludesSchedulingAndWait:true,notBillableCpu:true}));
  }
  console.log("STEP_C2_WORKERD_PROFILE_STATUS",output.length===routes.length&&output.every(x=>x.validProfiles===3)?"complete":"incomplete-sample-coverage");
 }catch(e){
  console.log("STEP_C2_WORKERD_PROFILE_STATUS incomplete",String(e?.message??"UNKNOWN").slice(0,140));
  if(routes.some(r=>r.prepare))throw e;
 }finally{inspector?.close();}
}
function countRequests(path){
  return requests.filter(x=>x.method==="POST"&&x.path===path).length;
}
try{
  chrome=spawn(process.env.CHROME_BIN||"/usr/bin/google-chrome",[
    "--headless=new","--no-sandbox","--disable-gpu","--disable-dev-shm-usage",
    "--disable-background-networking","--no-first-run","--no-default-browser-check",
    "--no-proxy-server","--ignore-certificate-errors","--remote-debugging-port=0",
    "--user-data-dir="+join(dir,"chrome"),"about:blank"
  ],{stdio:["ignore","ignore","pipe"]});
  chrome.on("error",e=>{chromeError=e.message;});
  chrome.on("exit",(code,signal)=>{chromeExit={code,signal};});
  chrome.stderr.on("data",chunk=>{chromeStderr=(chromeStderr+String(chunk)).slice(-2000);});
  let port=0;
  await wait(async()=>{
    if(chromeError||chromeExit)throw Error("Chrome startup failed: "+JSON.stringify({chromeError,chromeExit}));
    try{
      port=Number((await readFile(join(dir,"chrome","DevToolsActivePort"),"utf8")).split("\n")[0]);
      return port>0;
    }catch{return false;}
  },"Chrome DevTools",45000);
  const tabs=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
  ws=new WebSocket(tabs.find(x=>x.type==="page").webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    ws.addEventListener("open",resolve,{once:true});
    ws.addEventListener("error",reject,{once:true});
  });
  ws.addEventListener("message",event=>{
    const msg=JSON.parse(event.data);
    if(msg.id){
      const task=pending.get(msg.id);
      if(!task)return;pending.delete(msg.id);
      msg.error?task.reject(Error(JSON.stringify(msg.error))):task.resolve(msg.result??{});
    }else if(msg.method==="Network.requestWillBeSent"){
      const url=new URL(msg.params.request.url);
      if(url.protocol==="https:"||url.protocol==="http:"){
        assert.equal(url.origin,origin,"browser must never request a remote host");
        requests.push({path:url.pathname,method:msg.params.request.method});
        if(["/api/steps-image/confirm","/api/drink-day/confirm","/api/drink-day-amend/confirm"].includes(url.pathname)&&msg.params.request.method==="POST"&&msg.params.request.postData){
          syntheticConfirms.set(url.pathname,JSON.parse(msg.params.request.postData)); // synthetic in-memory only; never log
        }
      }
    }
  });
  await cmd("Page.enable");
  await cmd("Runtime.enable");
  await cmd("Network.enable");
  await cmd("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await cmd("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
  await cmd("WebAuthn.enable",{enableUI:false});
  const authenticator=await cmd("WebAuthn.addVirtualAuthenticator",{
    options:{
      protocol:"ctap2",transport:"internal",
      hasResidentKey:true,hasUserVerification:true,isUserVerified:true,
      automaticPresenceSimulation:true
    }
  });
  assert(authenticator.authenticatorId,"virtual authenticator was not created");
  const bootstrapCookie=(await readFile(cookieFile,"utf8")).trim();
  assert(/^[0-9a-f]{64}$/.test(bootstrapCookie));
  const cookie=await cmd("Network.setCookie",{
    name:"__Host-life_log_session",value:bootstrapCookie,url:origin+"/",
    path:"/",secure:true,httpOnly:true,sameSite:"Strict"
  });
  assert.equal(cookie.success,true,"synthetic bootstrap Owner session cookie");
  await navigate("/#data");
  await wait(()=>contains("CSVを取り込む"),"authenticated private React asset");
  assert.equal(await js("window.innerWidth"),390);
  await openDetails("ログイン・パスキー設定");
  await wait(()=>contains("パスキーを登録する"),"passkey registration eligible");
  await click("パスキーを登録する");
  await wait(()=>contains("パスキーを登録しました"),"real virtual passkey registration",20000);
  const stored=await cmd("WebAuthn.getCredentials",{authenticatorId:authenticator.authenticatorId});
  assert.equal(stored.credentials?.length,1,"one created resident credential");
  await wait(()=>js("[...document.querySelectorAll('button')].some(x=>x.textContent.includes('ログアウトしてパスキーでログイン')&&!x.disabled)"),"logout button ready after registration");
  await click("ログアウトしてパスキーでログイン");
  await wait(()=>contains("パスキーでログインしてください"),"logged out login screen");
  const anonymous=await js("(async()=>{const r=await fetch('/api/dashboard');return r.status})()");
  assert.equal(anonymous,403,"no unauthorized dashboard access after logout");
  await click("パスキーでログイン");
  await wait(()=>contains("今日の状況"),"real WebAuthn login and private SPA",22000);
  const sessionStatus=await js("(async()=>{const r=await fetch('/api/auth/passkey/status',{method:'POST',headers:{'Content-Type':'application/json','X-Life-Log-Intent':'passkey-v1'},body:'{}'});return (await r.json()).passkeySession===true})()");
  assert.equal(sessionStatus,true,"real Worker issued an authenticated passkey session");
  await navigate("/#data");
  await wait(()=>contains("CSVを取り込む"),"data page after passkey login");
  await upload(eclearFile);
  await preview();
  await wait(()=>contains("補完する項目"),"server-side counts");
  assert(await contains("5項目"),"five missing ECLEAR fields, not a mocked preview");
  await js("document.querySelector('.eclear-ack input').click()");
  await click("確認して不足項目を保存する");
  await wait(()=>contains("保存結果を再照合しました"),"real Worker confirm + DB readback",25000);
  assert.equal(countRequests("/api/eclear/enrichment/confirm"),1,"single confirmation");
  // Re-uploading exactly the same CSV cannot create extra measurements.
  await upload(eclearFile);
  await preview();
  assert(await contains("0項目"),"no missing cells on second preview");
  await js("document.querySelector('.eclear-ack input').click()");
  await click("確認して不足項目を保存する");
  await wait(()=>contains("保存結果を再照合しました"),"idempotent unchanged confirm");
  await upload(conflictFile);
  await preview();
  await wait(()=>contains("既存の数値とCSVの数値が異なります"),"real DB conflict");
  assert.equal(await js("[...document.querySelectorAll('button')].some(x=>x.textContent.includes('確認して不足項目を保存する')&&!x.disabled)"),false);
  await upload(normalFile);
  assert(await contains("体重・体脂肪率を通常取込"));
  await click("確認して登録する");
  await wait(()=>contains("登録完了：追加 1件"),"real Worker existing normal import",24000);
  assert.equal(countRequests("/api/import/confirm"),1);
  assert.equal(await js("document.documentElement.scrollWidth>window.innerWidth"),false,"390px overflow");
  {
  // Actual A1 React screen -> authenticated local Worker -> durable D1 receipt -> consumers.
  const dates=await js("[2,1].map(n=>new Date(Date.now()+9*3600000-n*86400000).toISOString().slice(0,10))");
  const raw=JSON.stringify({version:1,source:"screenshot_transcription",rows:[{date:dates[0],steps:0},{date:dates[1],steps:8765}]});
  const panel="document.querySelector('#step-registration-title').closest('section')";
  const setText=async(selector,value)=>js("(()=>{const x="+selector+";Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(x,"+JSON.stringify(value)+");x.dispatchEvent(new Event('input',{bubbles:true}));return true})()");
  await wait(()=>js("!!document.querySelector('#step-registration-title')"),"local registration panel");
  await setText(panel+".querySelector('textarea')",raw);
  const clickLabel=async(t)=>assert.equal(await js("(()=>{const l=[..."+panel+".querySelectorAll('label')].find(x=>x.textContent.includes("+JSON.stringify(t)+"));const c=l?.querySelector('input');if(!c||c.disabled)return false;c.click();return true})()"),true);
  await clickLabel("日付・年・画像転記の出典");
  await click("候補を確認する");
  await wait(()=>contains(dates[1]+" を対象にする"),"A1 candidate rows");
  assert.equal(countRequests("/api/steps-image/confirm"),0);

  await click("既存値と照合する");
  await wait(()=>js("!![..."+panel+".querySelectorAll('label')].find(x=>x.textContent.includes('照合結果を確認し、登録を承認する'))"),"A1 server review");
  assert.equal(countRequests("/api/steps-image/confirm"),0,"no write before explicit confirm");
  const before=await js("fetch('/api/steps/trend?from="+dates[0]+"&to="+dates[1]+"').then(r=>r.json())");
  assert.equal(before.observedDays,0);
  await clickLabel("照合結果を確認し、登録を承認する");
  await click("確認して一括登録");
  await wait(()=>contains("確定済み：追加 2件"),"A1 durable receipt");
  assert.equal(countRequests("/api/steps-image/confirm"),1);
  await click("登録結果を照会");
  await wait(()=>contains("確定済み：追加 2件"),"A1 receipt lookup");
  const trend=await js("fetch('/api/steps/trend?from="+dates[0]+"&to="+dates[1]+"').then(r=>r.json())");
  assert.deepEqual(trend.days.map(x=>[x.steps,x.source]),[[0,"画像転記"],[8765,"画像転記"]]);
  const dash=await js("fetch('/api/dashboard').then(r=>r.json())");
  assert.equal(dash.latestSteps,8765);assert.equal(dash.stepsSource,"screenshot:steps");
  const metrics=await js("fetch('/api/mvp/metrics').then(r=>r.json())");
  assert.equal(metrics.daily.find(x=>x.day===dates[0]).steps,0);
  assert.equal(metrics.daily.find(x=>x.day===dates[1]).stepsSource,"screenshot:steps");
  await js("location.hash='home'");
  await wait(()=>js("document.querySelector('[aria-labelledby=overview-steps]')?.innerText.includes('画像転記')"),"dashboard source label");
  await js("document.querySelector('.progress-switch button:last-child').click()");
  await wait(()=>js("!!document.querySelector('.progress-steps svg rect')"),"actual steps chart bars");
  assert(await js("[...document.querySelectorAll('.progress-steps svg rect title')].some(x=>x.textContent.includes('8,765'))"),"registered value appears in chart");
  await js("location.hash='data'");
  await wait(()=>contains("共有機能を準備"),"private share controls");
  // Actual authenticated SW registration and controlled same-origin POST, no app CSV import.
  await click("共有機能を準備");
  await wait(()=>js("!!navigator.serviceWorker.controller"),"private SW control",20000);
  const synthetic=await readFile(eclearFile,"utf8");
  const shareStatus=await js("(async()=>{const f=new FormData();f.append('file',new File(["+JSON.stringify(synthetic)+"],'synthetic.csv',{type:'text/csv'}));const r=await fetch('/share/csv',{method:'POST',mode:'same-origin',body:f});return r.status})()");
  assert.equal(shareStatus,200,"private SW accepted authenticated synthetic multipart");
  await click("共有CSVを確認する");
  await wait(()=>contains("ECLEARの読み込みが完了しました"),"private share -> existing CSV preview");
  assert.equal(countRequests("/api/import/confirm"),1,"share never auto-imports");
  await click("共有CSVを確認する");
  await wait(()=>contains("受信済みCSVがありません"),"private share one-use replay refusal");
  assert.equal(await js("caches.keys().then(x=>x.length)"),0);
  assert.equal(await js("document.documentElement.scrollWidth>window.innerWidth"),false);
  console.log("PASS STEP_IMAGE_AND_PRIVATE_SHARE_BROWSER_INTEGRATION: UI receipt/trend/metrics; Owner SW CSV preview/no auto import");
  }
  await js("location.hash='record'");
  await wait(()=>js("!!document.querySelector('[data-selected-day]')"),"calendar mounted");
  const initial=await js("document.querySelector('[data-selected-day]').dataset.selectedDay");
  const day=await js("new Date(Date.now()+9*3600000-60*86400000).toISOString().slice(0,10)");
  const month=day.slice(0,7);
  await wait(()=>js("!!document.querySelector('[data-record-day]')&&!document.querySelector('.record-calendar [role=status]')"),"month loaded");
  const setInput=async(selector,value)=>js("(()=>{const x=document.querySelector("+JSON.stringify(selector)+");const proto=x.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(x,"+JSON.stringify(value)+");x.dispatchEvent(new Event(x.tagName==='SELECT'?'change':'input',{bubbles:true}));return true})()");
  await setInput("#drink-clock-new","19:00");
  await wait(()=>js("document.querySelector('#drink-clock-new').value==='19:00'"),"dirty input");
  await js("window.__confirmCalls=0;window.confirm=()=>{window.__confirmCalls++;return false};[...document.querySelectorAll('.calendar-nav button')].find(b=>b.textContent==='前日').click()");
  assert.equal(await js("document.querySelector('[data-selected-day]').dataset.selectedDay"),initial);
  assert.equal(await js("window.__confirmCalls"),1);
  assert.equal(await js("document.querySelector('#drink-clock-new').value"),"19:00");
  await js("window.confirm=()=>{window.__confirmCalls++;return true}");
  for(let i=0;i<4;i++){if(await js("!!document.querySelector('[data-record-day=\""+day+"\"]')"))break;await js("document.querySelector('[aria-label=前月]').click()");await sleep(150);}
  assert(await js("!!document.querySelector('[data-record-day=\""+day+"\"]')"),"old day visible");
  await js("document.querySelector('[data-record-day=\""+day+"\"]').click()");
  await wait(()=>js("['#steps-day','#meal-day','#outing-day','#drink-day-new','#drink-history-to','#manual-history-to'].every(s=>document.querySelector(s)?.value==="+JSON.stringify(day)+")"),"old day propagated");
  assert.equal(await js("document.querySelector('#drink-clock-new').value"),"");
  await wait(()=>js("!document.querySelector('[aria-labelledby=meals-title] select').disabled"),"old month meal history loaded");
  await setInput("[aria-labelledby=meals-title] select","home");
  await click("食事区分を保存・訂正");
  await wait(()=>js("(document.querySelector('[data-record-day=\""+day+"\"]')?.getAttribute('aria-label')??'').includes('記録あり')"),"calendar refreshed after save");
  const monthData=await js("fetch('/api/mvp/record-month?month="+month+"').then(r=>r.json())");
  assert.equal(monthData.days.find(d=>d.day===day).meals.lunch,"home");
  await js("[...document.querySelectorAll('.calendar-nav button')].find(b=>b.textContent==='翌日').click()");
  await wait(()=>js("document.querySelector('#meal-day').value!=="+JSON.stringify(day)),"move away");
  await js("document.querySelector('[data-record-day=\""+day+"\"]').click()");
  await wait(()=>js("document.querySelector('[aria-labelledby=meals-title] select').value==='home'"),"old meal read back");
  assert.equal(await js("document.documentElement.scrollWidth>window.innerWidth"),false);
  console.log("PASS RECORD_CALENDAR_INTEGRATION: real Owner/D1 month, dirty cancellation, prior month, save refresh and history readback");
  // Use a fixed historical date carrying an existing precise observation.
  const c2day="2025-01-02";
  for(let i=0;i<48;i++){if(await js("!!document.querySelector('[data-record-day=\""+c2day+"\"]')"))break;await js("document.querySelector('[aria-label=前月]').click()");await sleep(110);}
  await js("document.querySelector('[data-record-day=\""+c2day+"\"]').click()");
  await wait(()=>contains(c2day+" ／ 実際の時刻が不明"),"C2 selected day");
  const panel="document.querySelector('[aria-labelledby=drink-day-title]')";
  // Actual user defect: document overflow alone did not detect cell wrapping or row drift.
  for(const width of [360,390,430]){
    await cmd("Emulation.setDeviceMetricsOverride",{width,height:844,deviceScaleFactor:2,mobile:true});
    await wait(()=>js("innerWidth==="+width),"mobile viewport "+width);
    const layout=await js(`(()=>{
      const calendar=document.querySelector(".record-calendar .calendar-grid"),days=[...calendar.querySelectorAll("button")],rect=x=>x.getBoundingClientRect(),near=(a,b)=>Math.abs(a-b)<=1;
      const rows=[...document.querySelectorAll(".drink-batch-row[data-drink-kind]")];
      const cols=row=>[...row.children].slice(1).map(x=>rect(x).left);
      const first=cols(rows[0]);
      return {days:days.length,uniform:days.every(x=>near(rect(x).height,56)),fit:days.every(x=>[...x.querySelectorAll(".calendar-status")].every(s=>s.scrollWidth<=s.clientWidth+1&&rect(s).height<=15&&rect(s).width<=rect(x).width-2)),future:days.filter(x=>x.disabled).every(x=>!x.querySelector(".calendar-status")),gridHeight:rect(calendar).height,rows:rows.length,aligned:rows.every(x=>cols(x).every((v,i)=>near(v,first[i]))),controls:rows.every(x=>[...x.children].slice(1).every(c=>rect(c).height>=44&&rect(c).right<=rect(x).right+1)&&parseFloat(getComputedStyle(x.querySelector("input:not([type=checkbox])")).fontSize)>=16),overflow:document.documentElement.scrollWidth>innerWidth};
    })()`);
    assert(layout.days>=28&&layout.uniform&&layout.fit&&layout.future&&layout.gridHeight<=385,"calendar geometry "+width+" "+JSON.stringify(layout));
    assert(layout.rows===10&&layout.aligned&&layout.controls&&!layout.overflow,"drink geometry "+width+" "+JSON.stringify(layout));
  }
  await cmd("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await wait(()=>js("innerWidth===390"),"restore 390px");
  console.log("PASS DAILY_MOBILE_LAYOUT: 360/390/430px uniform calendar cells, one-line status, fixed drink columns, 44px controls, no overflow");

  await js(panel+".querySelector('[aria-label=ビールを増やす]').click()");
  await js(panel+".querySelector('[aria-label=ビールを増やす]').click()");
  await js(panel+".querySelector('[data-drink-kind=highball] input[type=checkbox]').click()");
  await js("[..."+panel+".querySelectorAll('label')].find(x=>x.innerText.includes('既存記録に含まれない')).querySelector('input').click()");
  await click("既存飲酒履歴と照合");
  await wait(()=>contains("時刻付き：3杯"),"existing timed cups");
  assert.equal(countRequests("/api/drink-day/confirm"),0);
  await js("[..."+panel+".querySelectorAll('label')].find(x=>x.innerText.includes('照合結果を確認しました')).querySelector('input').click()");
  const op=await js("[..."+panel+".querySelectorAll('label')].find(x=>x.innerText.includes('操作ID')).querySelector('input').value");
  await click("まとめて確定する");
  await wait(()=>contains("日付のみの記録を確定しました"),"C2 durable confirm");
  assert.equal(countRequests("/api/drink-day/confirm"),1);
  await click("まとめ入力の結果を照会");
  await wait(()=>js("!"+panel+".querySelector('button[aria-label=ビールを増やす]').disabled===false"),"receipt state");
  const result=await js("fetch('/api/drink-day/receipt',{method:'POST',headers:{'Content-Type':'application/json','X-Life-Log-Intent':'drink-day-v1'},body:JSON.stringify({operationId:"+JSON.stringify(op)+"})}).then(r=>r.json())");
  assert.equal(result.day,c2day);assert.equal(result.state,"drank");assert.deepEqual(result.rows.map(x=>[x.kind,x.cups]),[["beer",2],["highball",null]]);
  assert.equal(await js("document.documentElement.scrollWidth>window.innerWidth"),false);
  const view=await js("fetch('/api/mvp/record-month?month=2025-01').then(r=>r.json())");
  assert.deepEqual(view.days.find(d=>d.day===c2day).drinks,{state:"unknown-cups",cups:null,timedCups:3,dailyCups:null,dateOnlyKnownCups:2,dateOnlyUnknownCount:1,dateOnlyConflict:false});
  const history=await js("fetch('/api/mvp/drinks?from=2025-01-01&to=2025-01-02').then(r=>r.json())");
  assert.equal(history.dateOnly.length,1);assert.equal(history.entries.length,1);
  const compare=await js("fetch('/api/mvp/compare?aFrom=2025-01-01&aTo=2025-01-02&bFrom=2025-01-03&bTo=2025-01-04').then(r=>r.json())");
  assert.equal(compare.a.drinking.recordedAlcoholCups,5);assert.equal(compare.a.drinking.dateOnlyUnknownCount,1);
  const csv=await js("fetch('/api/mvp/export?from=2025-01-01&to=2025-01-02').then(r=>r.text())");
  const csvRows=csv.replace(/^\uFEFF/,"").trimEnd().split(/\r?\n/).map(line=>[...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(m=>m[1].replaceAll('""','"')));
  assert(csvRows.some(r=>r[0]==="drink_day_cups"&&r[1]===c2day&&r[2]==="2"&&r[4]==="manual:drink-day"&&r[6]==="present"));
  assert(csvRows.some(r=>r[0]==="drink_day_cups"&&r[1]===c2day&&r[2]===""&&r[4]==="manual:drink-day"&&r[6]==="null"));
  assert(csvRows.some(r=>r[0]==="drink"&&r[1]==="2025-01-02T20:00:00+09:00"&&r[2]==="3"));
  assert(csvRows.filter(r=>r[0].startsWith("drink_day_")).every(r=>r[1]===c2day));
  // Recent date: actual authenticated Worker requests from browser, no synthetic API interception.
  const recent=await js("new Date(Date.now()+9*3600000-2*86400000).toISOString().slice(0,10)");
  const call=async(path,data,intent)=>{const response=await js("(async()=>{const r=await fetch("+JSON.stringify(path)+",{method:'POST',headers:{'Content-Type':'application/json','X-Life-Log-Intent':"+JSON.stringify(intent)+"},body:"+JSON.stringify(JSON.stringify(data))+"});return {status:r.status,body:await r.json()}})()");assert.equal(response.status,200,JSON.stringify(response));return response.body;};
  const get=async(path)=>js("fetch("+JSON.stringify(path)+").then(async r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json()})");
  const candidate={version:1,day:recent,state:"drank",additional:true,rows:[{kind:"beer",cups:2,volumeMl:350,abvPct:5}]};
  const pre=await call("/api/drink-day/preview",{candidate},"drink-day-v1");
  const reg=await call("/api/drink-day/confirm",{candidate,operationId:pre.operationId,reviewToken:pre.reviewToken,confirmed:true},"drink-day-v1");
  const metric=async()=>{const v=await get("/api/mvp/metrics?asOf="+recent);return v.daily.find(d=>d.day===recent);};
  assert.equal((await metric()).dateOnlyKnownCups,2);assert.equal((await metric()).drinkingStatus,"yes");
  const importBody={source:"lifestyle",csv:"local_day,drinking_presence,drink_cups,steps\n"+recent+",1,3,\n"};
  const imp=await call("/api/import/preview",importBody,"manual-write-v1");assert.equal(imp.errors.length,0);
  await call("/api/import/confirm",{...importBody,confirmed:true,hash:imp.hash},"manual-write-v1");
  assert.equal((await metric()).dateOnlyConflict,true);assert.equal((await metric()).alcoholG,null);
  const monthView=async()=>{const v=await get("/api/mvp/record-month?month="+recent.slice(0,7));return v.days.find(d=>d.day===recent).drinks;};
  assert.equal((await monthView()).state,"conflict");
  await js("[...document.querySelectorAll('.calendar-nav button')].find(b=>b.textContent==='今月').click()");
  await wait(()=>js("!!document.querySelector('[data-record-day=\""+recent+"\"]')"),"recent calendar day");
  await js("document.querySelector('[data-record-day=\""+recent+"\"]').click()");
  const amendPanel="document.querySelector('[aria-labelledby=drink-day-amend-title]')";
  const amend=async(action,rev,replacement,coverage)=>{
    await wait(()=>js("!!"+amendPanel+"?.querySelector('option[value=\""+reg.operationId+"\"]')"),"amendment target loaded");
    await setInput("[aria-label='変更対象']",reg.operationId);
    await setInput("[aria-label='変更内容']",action);
    if(action==="coverage")await setInput("[aria-label='重複判定']",coverage);
    if(action==="replace")await setInput("[aria-label='ビールの訂正杯数']",String(replacement.rows[0].cups));
    await setInput("[aria-label='変更理由']","synthetic UI acceptance "+rev);
    const count=countRequests("/api/drink-day-amend/confirm");
    await click("変更内容を照合");
    await wait(()=>contains("変更前："),"amendment preview");
    assert.equal(countRequests("/api/drink-day-amend/confirm"),count);
    assert.equal(await js("[..."+amendPanel+".querySelectorAll('button')].find(b=>b.textContent==='変更を確定する').disabled"),true);
    await js("[..."+amendPanel+".querySelectorAll('label')].find(x=>x.innerText.includes('変更前後を確認しました')).querySelector('input').click()");
    await click("変更を確定する");
    await wait(()=>contains("変更を確定しました。原本は保持されています。"),"amendment UI confirmed");
    assert.equal(countRequests("/api/drink-day-amend/confirm"),count+1);
    await click("変更結果を照会");
    await wait(()=>contains("変更結果を確認しました。"),"amendment receipt UI");
  };
  await amend("coverage",0,null,"additional");
  assert.equal((await monthView()).cups,5);assert.equal((await metric()).dateOnlyConflict,false);assert.equal((await metric()).alcoholG,null);
  // Actual source change after a coverage decision; previously reviewed decision must expire.
  const staleCandidate={targetId:reg.operationId,day:recent,expectedRevision:1,action:"coverage",reason:"synthetic stale review",replacement:null,coverage:"included"};
  const stale=await call("/api/drink-day-amend/preview",{candidate:staleCandidate},"drink-day-amend-v1");
  await call("/api/mvp/drinks",{key:"dcb58bad-72a5-4316-91d7-43ea267815af",kind:"non_alcohol",observedAt:recent+"T21:00:00+09:00",cups:1},"manual-write-v1");
  assert.equal((await monthView()).state,"conflict");assert.equal((await metric()).dateOnlyConflict,true);
  const changed=await get("/api/mvp/drinks?from="+recent+"&to="+recent);
  assert.equal(changed.dateOnly[0].projection.sourceChanged,true);assert.equal(changed.dateOnly[0].projection.coverage,"unresolved");
  const staleBody={candidate:staleCandidate,operationId:stale.operationId,reviewToken:stale.reviewToken,confirmed:true};
  assert.equal(await js("fetch('/api/drink-day-amend/confirm',{method:'POST',headers:{'Content-Type':'application/json','X-Life-Log-Intent':'drink-day-amend-v1'},body:"+JSON.stringify(JSON.stringify(staleBody))+"}).then(r=>r.status)"),409);
  await click("履歴・出典を再取得");
  await wait(()=>contains("出典変更・再確認必要"),"changed source visible in amendment UI");
  console.log("PASS C2_SOURCE_CHANGE: actual timed source invalidates coverage and pending review");
  await amend("replace",1,{state:"drank",rows:[{kind:"beer",cups:4,volumeMl:350,abvPct:5}]},null);
  assert.equal((await monthView()).state,"conflict");
  await amend("coverage",2,null,"included");
  assert.equal((await monthView()).cups,3);assert.equal((await metric()).dateOnlyKnownCups,0);
  const history2=await get("/api/mvp/drinks?from="+recent+"&to="+recent);assert.equal(history2.dateOnly[0].projection.original.rows[0].cups,2);assert.equal(history2.dateOnly[0].rows[0].cups,4);
  await amend("retract",3,null,null);
  assert.equal((await monthView()).cups,3);assert.equal((await metric()).dateOnlyKnownCups,0);
  const last=await get("/api/mvp/drinks?from="+recent+"&to="+recent);assert.equal(last.dateOnly[0].projection.active,false);assert.equal(last.dateOnly[0].projection.events.length,4);
  const output=await js("fetch('/api/mvp/export?from="+recent+"&to="+recent+"').then(r=>r.text())");assert(output.includes('"drink_day_effective_state","'+recent+'","retracted"'));assert(output.includes('"drink_day_cups","'+recent+'","2"'));assert(output.includes('"drink_day_amendment"'));
  const combined=await metric();assert.equal(combined.steps,0);assert.equal(combined.stepsSource,"screenshot:steps");assert.equal(combined.dateOnlyKnownCups,0);
  const sameMonth=await get("/api/mvp/record-month?month="+recent.slice(0,7));assert.equal(sameMonth.days.find(d=>d.day===recent).steps.value,0);assert.equal(sameMonth.days.find(d=>d.day===recent).steps.source,"screenshot:steps");
  console.log("PASS C2_AMENDMENT_UI: selected date, target, coverage, replacement, cancellation, explicit confirmation and receipt");
  console.log("PASS STEP_C2_SAME_DAY: screenshot zero and amended drinking evidence coexist");
  console.log("PASS C2_AMENDMENT_RECENT_E2E: real registration, CSV import conflict, additional, correction invalidation, included, retraction, metrics and original audit");
  console.log("PASS C2_CONSUMERS_BROWSER: month/history/compare/CSV day precision and unknown");
  console.log("PASS C2_BROWSER_INTEGRATION: calendar, two kinds, existing history, explicit confirm and durable receipt");
  // #448: actual optional UI -> local Workerd/D1; capture only opaque synthetic
  // operation UUID in ephemeral test memory and simulate response loss after commit.
  await click("日別の追加情報（任意）");
  await wait(()=>js("!!document.querySelector('select[aria-label=二日酔いの程度]')"),"real optional day loaded");
  await js(`(()=>{const original=window.fetch.bind(window);window.__optionalFetch=original;window.fetch=async(input,init)=>{const res=await original(input,init);if(String(input)==="/api/drink-day-optional"&&init?.method==="POST"&&res.ok){window.fetch=original;return new Response(null,{status:503});}return res;};})()`);
  await setInput("select[aria-label=二日酔いの程度]","0");await click("任意情報を保存");
  await wait(()=>contains("登録結果は未確認です"),"real committed response lost");
  const recoveryOperation=await js("document.querySelector('input[aria-label=未確認の操作ID]').value");assert.match(recoveryOperation,/^[a-f0-9-]{36}$/);
  await click("登録Receiptを確認");await wait(()=>contains("登録結果を確認しました"),"real receipt confirmation");
  assert.equal(await js("document.querySelector('select[aria-label=二日酔いの程度]').value"),"0");
  // Reload the page after receipt settlement, select same day, recover historical receipt.
  // Wait for the new document, not the outgoing DOM during Page.reload.
  await js("window.__optionalRecoveryOldDocument=true");
  await cmd("Page.reload",{ignoreCache:true});
  await wait(()=>js("window.__optionalRecoveryOldDocument!==true&&document.readyState==='complete'&&!!document.querySelector('.record-calendar [data-selected-day]')&&!document.querySelector('.record-calendar [role=status]')"),"new recovery document and loaded calendar");
  const recoveryDaySelector="[data-record-day="+JSON.stringify(recent)+"]";
  // The initial date can be in a different month across JST month boundaries.
  // Each click is scoped and guarded; wait for new calendar data before proceeding.
  for(let i=0;i<2;i++){
   if(await js("!!document.querySelector("+JSON.stringify(recoveryDaySelector)+")"))break;
   const priorMonth=await js("document.querySelector('.record-calendar .calendar-nav strong')?.textContent");
   assert(await js("(()=>{const b=document.querySelector('.record-calendar button[aria-label=前月]');if(!b||b.disabled)return false;b.click();return true})()"),"recovery previous month action");
   await wait(()=>js("document.querySelector('.record-calendar .calendar-nav strong')?.textContent!=="+JSON.stringify(priorMonth)+"&&!document.querySelector('.record-calendar [role=status]')"),"recovery previous month loaded");
  }
  await wait(()=>js("!!document.querySelector("+JSON.stringify(recoveryDaySelector)+")"),"recovery day present");
  assert(await js("(()=>{const e=document.querySelector("+JSON.stringify(recoveryDaySelector)+");if(!e||e.disabled)return false;e.click();return true;})()"),"recovery day selection");
  await wait(()=>js("document.querySelector('.record-calendar [data-selected-day]')?.dataset.selectedDay==="+JSON.stringify(recent)),"recovery selected day confirmed");
  await click("日別の追加情報（任意）");await wait(()=>js("!!document.querySelector('select[aria-label=二日酔いの程度]')"),"real recovered day loaded");
  await js("document.querySelector('.optional-day-panel details').open=true");
  await setInput("input[aria-label=復旧する操作ID]",recoveryOperation);await click("過去のReceiptを確認");
  await wait(()=>contains("過去の登録Receiptを確認しました"),"real historical receipt recovery");
  assert.equal(await js("document.querySelector('select[aria-label=二日酔いの程度]').value"),"0");
  await click("日別の追加情報（任意）");
  await navigate("/#insights");await wait(()=>contains("飲酒・交流の横断分析"),"real cross panel");
  await click("飲酒・交流の横断分析");await click("横断分析を取得");
  await wait(()=>contains("飲酒の観測状況"),"real cross aggregate");
  assert(await contains("明示的な非飲酒"));assert(await contains("欠測"));
  console.log("PASS #448 REAL_OPTIONAL_AND_CROSS_UI: local Workerd receipt, reload recovery and aggregate");
  // Profile after functional assertions. Confirm requests are exact committed
  // replays only; the fresh-write path is measured in the synthetic D1 test.
  // Preserve the original D1 row-count assertions in the shell harness.
  await sleep(500);
  const routeList=[];
  for(const prefix of ["/api/steps-image","/api/drink-day","/api/drink-day-amend"]){
   const saved=syntheticConfirms.get(prefix+"/confirm");
   if(!saved?.operationId){console.log("STEP_C2_WORKERD_PROFILE_STATUS incomplete missing synthetic replay payload");continue;}
   const intent=prefix.includes("steps-image")?"step-image-v1":prefix.includes("amend")?"drink-day-amend-v1":"drink-day-v1";
   routeList.push({name:prefix+"/confirm-replay",path:prefix+"/confirm",data:saved,intent});
   routeList.push({name:prefix+"/receipt",path:prefix+"/receipt",data:{operationId:saved.operationId},intent});
   if(!prefix.includes("amend"))routeList.push({name:prefix+"/preview",path:prefix+"/preview",data:{candidate:saved.candidate},intent});
  }
  // Audit API on actual local Workerd, using existing passkey browser session.
  const denseAuditEnd=new Date(Date.parse(recent+"T00:00:00Z")-7*86400000).toISOString().slice(0,10);
  const denseAuditFrom=new Date(Date.parse(denseAuditEnd+"T00:00:00Z")-29*86400000).toISOString().slice(0,10);
  const auditPath="/api/step-drink-audit/index?kind=drink&from="+denseAuditFrom+"&to="+denseAuditEnd;
  const auditFirst=await get(auditPath);assert.equal(auditFirst.items.length,20);assert.deepEqual(auditFirst.next,auditFirst.items.at(-1));
  const auditSecond=await get(auditPath+"&afterDay="+auditFirst.next.day+"&afterId="+auditFirst.next.operationId);assert.equal(auditSecond.items.length,10);assert.equal(auditSecond.next,null);
  const auditOp=await get("/api/step-drink-audit/operation?kind=drink&operationId="+auditFirst.items[0].operationId);
  assert.equal(auditOp.rows.length,2);assert.equal(auditOp.events.length,3);assert(auditOp.rows.some(x=>x.cups===null));assert.match(auditOp.header.request_digest,/^[a-f0-9]{64}$/);
  const stepSaved=syntheticConfirms.get("/api/steps-image/confirm");
  assert(stepSaved?.operationId);const stepAudit=await get("/api/step-drink-audit/operation?kind=step&operationId="+stepSaved.operationId);
  assert.equal(stepAudit.rows.length,2);assert.match(stepAudit.header.review_digest,/^[a-f0-9]{64}$/);
  const badAudit=await js("fetch('/api/step-drink-audit/index?kind=drink&from=2025-01-01&to=2025-02-01').then(r=>r.status)");assert.equal(badAudit,400);
  console.log("PASS DAILY_AUDIT_E2E: real passkey, 30 operations across two pages, full stored digests and unknown cups");
  // Actual Chromium download to ephemeral test directory, not a mocked Blob.
  await cmd("Page.setDownloadBehavior",{behavior:"allow",downloadPath:dir});
  await navigate("/#data");
  await wait(()=>contains("CSVを書き出す"),"data tab");
  await openDetails("CSVを書き出す");
  await wait(()=>contains("歩数・飲酒の監査原本"),"daily audit panel");
  const auditPanel="[aria-labelledby=step-drink-audit-title]";
  await setInput(auditPanel+" select","drink");
  await setInput(auditPanel+" label:nth-of-type(3) input",denseAuditEnd);
  // The first date input and end date are in separate labels.
  await setInput(auditPanel+" label:nth-of-type(2) input",denseAuditFrom);
  await click("監査原本JSONを取得");
  const file=join(dir,"life-log-audit-drink-"+denseAuditFrom+"-"+denseAuditEnd+".json");
  let archive;
  await wait(async()=>{try{archive=JSON.parse(await readFile(file,"utf8"));return true;}catch{return false;}},"audit JSON downloaded",60000);
  assert.equal(archive.operationCount,30);assert.equal(archive.notGlobalSnapshot,true);
  assert.deepEqual(archive.operations[0],auditOp);assert.equal(archive.manifest.length,30);
  assert(archive.manifest.every(x=>/^[a-f0-9]{64}$/.test(x.sha256)));
  assert.equal(await js("document.documentElement.scrollWidth<=innerWidth"),true);
  console.log("PASS DAILY_AUDIT_DOWNLOAD: actual Chromium file, 30 operations and exact stored payload, 390px");

  const firstBatch=history.dateOnly[0];
  if(firstBatch?.operationId)routeList.push({name:"/api/drink-day-amend/preview",path:"/api/drink-day-amend/preview",data:{candidate:{targetId:firstBatch.operationId,day:c2day,expectedRevision:0,action:"replace",reason:"synthetic profiling only",replacement:{state:firstBatch.state,rows:firstBatch.rows},coverage:null}},intent:"drink-day-amend-v1"});
  routeList.push({name:"/api/drink-day-amend/inspect",path:"/api/drink-day-amend/inspect",data:{day:recent},intent:"drink-day-amend-v1"});
  for(const path of ["/api/step-drink-capabilities","/api/mvp/record-month?month=2025-01","/api/mvp/drinks?from=2025-01-01&to=2025-01-02","/api/mvp/metrics?asOf="+recent,"/api/mvp/lag?asOf="+recent,"/api/mvp/compare?aFrom=2025-01-01&aTo=2025-01-02&bFrom=2025-01-03&bTo=2025-01-04"]){routeList.push({name:path.split("?")[0],path});}
  for(const n of [30,90,366]){const from=new Date(Date.parse(recent+"T00:00:00Z")-(n-1)*86400000).toISOString().slice(0,10);routeList.push({name:"/api/mvp/export "+n+"d recent mixed",path:"/api/mvp/export?from="+from+"&to="+recent});}
  const denseEnd=new Date(Date.parse(recent+"T00:00:00Z")-7*86400000).toISOString().slice(0,10);
  const fromDense=n=>new Date(Date.parse(denseEnd+"T00:00:00Z")-(n-1)*86400000).toISOString().slice(0,10);
  const denseHistory=await get("/api/mvp/drinks?from="+fromDense(30)+"&to="+denseEnd);
  assert.equal(denseHistory.dateOnly.length,30);
  assert(denseHistory.dateOnly.every(b=>b.projection?.events.length===3&&b.projection.coverage==="additional"&&b.rows.some(x=>x.cups===null)),"dense audit/unknown/coverage");
  const exp="/api/mvp/experiments/evidence?id=d372ffff-0000-4000-8000-000000000001";
  const evidence=await get(exp);assert.equal(evidence.status,"finished");assert(evidence.before&&evidence.during);
  const denseCsv=await js("fetch('/api/mvp/export?from="+fromDense(366)+"&to="+denseEnd+"').then(r=>r.text())");
  assert.equal(denseCsv.split("\n").filter(x=>x.startsWith('"drink_day_amendment",')).length,1098,"complete 366-day audit export");
  for(const n of [30,90,366]){
   routeList.push({name:"/api/mvp/export "+n+"d dense",path:"/api/mvp/export?from="+fromDense(n)+"&to="+denseEnd});
  }
  routeList.push({name:"/api/mvp/experiments/evidence dense 90+90d",path:exp});
  const oldDay=(offset,base)=>new Date(Date.parse(base+"T00:00:00Z")+offset*86400000).toISOString().slice(0,10);
  const freshKinds=["beer","green_tea_high","highball","lemon_sour","non_alcohol","other_alcohol","sake","shochu","tequila_shot","wine"];
  for(const feature of ["step","drink"]){
   const prefix=feature==="step"?"/api/steps-image":"/api/drink-day",intent=feature==="step"?"step-image-v1":"drink-day-v1";
   routeList.push({name:prefix+"/confirm-fresh-max",path:prefix+"/confirm",intent,requestsPerProfile:5,prepare:async(pass,count)=>{
    const payloads=[];
    for(let k=0;k<count;k++){
     const i=pass*count+k;
     const candidate=feature==="step"?{version:1,source:"screenshot_transcription",confirmedDate:true,confirmedSource:true,rows:Array.from({length:7},(_,j)=>({date:oldDay(i*7+j,"2023-01-01"),steps:j===0?0:8765}))}:{version:1,day:oldDay(i,"2023-06-01"),state:"drank",additional:true,rows:freshKinds.map(kind=>({kind,cups:kind==="highball"?null:2,volumeMl:null,abvPct:null}))};
     const pre=await call(prefix+"/preview",{candidate},intent);
     payloads.push({candidate,operationId:pre.operationId,reviewToken:pre.reviewToken,confirmed:true});
    }
    return payloads;
   }});
  }
  await profileRoutes(routeList,async (route,prepared)=>{
   const data=prepared??route.data;
   const result=await js("(async()=>{const r=await fetch("+JSON.stringify(route.path)+","+JSON.stringify(data?{method:"POST",headers:{"Content-Type":"application/json","X-Life-Log-Intent":route.intent},body:JSON.stringify(data),cache:"no-store"}:{cache:"no-store"})+");const text=await r.text();return {status:r.status,body:"+JSON.stringify(!!prepared)+"?JSON.parse(text):null}})()");
   assert.equal(result.status,200,"synthetic profile route "+route.name);
   if(prepared){assert.equal(result.body.status,"confirmed");assert.equal(result.body.operationId,prepared.operationId);if(route.path.includes("steps-image"))assert.equal(result.body.inserted,7);else assert.equal(result.body.rows.length,10);}

  });
  console.log(JSON.stringify({
    result:"PASS",realBrowser:true,realLocalWorker:true,realLocalD1:true,
    syntheticCredential:true,chromiumWidth:390,remoteD1:0,
    paths:["register WebAuthn","logout 403","login WebAuthn","passkey-session",
      "enrich five cells","readback","duplicate no-op","conflict blocked","normal import"],
    postCalls:requests.filter(x=>x.method==="POST").length
  }));
}catch(error){
  console.error("Worker+D1+virtual passkey browser E2E failed:",error);
  if(!ws)console.error("Chrome startup diagnostic",JSON.stringify({chromeExit,chromeError,stderr:chromeStderr.replace(/[a-f0-9]{64}/gi,"[redacted]")}));
  process.exitCode=1;
}finally{
  try{ws?.close();}catch{}
  chrome?.kill();
  await sleep(550);
  try{await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150});}
  catch(error){console.error("Non-fatal Chromium profile cleanup:",String(error));}
}

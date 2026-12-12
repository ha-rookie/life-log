import {it,expect} from "vitest";
import {spawn} from "node:child_process";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {createServer} from "node:net";
import {setTimeout as sleep} from "node:timers/promises";
import {once} from "node:events";
const getPort=async()=>{const s=createServer();s.listen(0,"127.0.0.1");await once(s,"listening");const p=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return p};
it("actual isolated SQLite DO: atomic claims, exact CAS, persistent restart, no unresolved takeover",async()=>{
 const dir=await mkdtemp(join(process.cwd(),".health-coord-local-")),config=join(dir,"wrangler.jsonc"),persist=join(dir,"state");
 const port=await getPort(),inspector=await getPort(),base="http://127.0.0.1:"+port;
 const bin=join(process.cwd(),"node_modules",".bin","wrangler");
 let child,output="";
 const env={...process.env,CI:"true",WRANGLER_SEND_METRICS:"false",CLOUDFLARE_API_TOKEN:"",CLOUDFLARE_ACCOUNT_ID:""};
 const stop=async()=>{if(!child||child.exitCode!==null||child.signalCode!==null)return;const p=once(child,"exit");child.kill("SIGTERM");await Promise.race([p,sleep(5000)]);if(child.exitCode===null&&child.signalCode===null){child.kill("SIGKILL");await p;}};
 async function start(){
  child=spawn(bin,["dev","--config",config,"--local","--ip","127.0.0.1","--port",String(port),"--inspector-port",String(inspector),"--persist-to",persist,"--log-level","error"],{cwd:process.cwd(),env,stdio:["ignore","pipe","pipe"]});
  child.stdout.on("data",b=>{output=(output+b.toString()).slice(-3000)});child.stderr.on("data",b=>{output=(output+b.toString()).slice(-3000)});
  for(let n=0;n<120;n++){if(child.exitCode!==null)throw Error("LOCAL_EXIT "+output);try{const r=await fetch(base+"/ready",{signal:AbortSignal.timeout(500)});if(r.ok)return}catch{}await sleep(250)}throw Error("LOCAL_NOT_READY "+output);
 }
 async function call(action,target,data={}){
  const r=await fetch(base+"/"+action,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({target,...data}),signal:AbortSignal.timeout(10000)});
  return {status:r.status,value:r.ok?await r.json():null};
 }
 const scope="synthetic_alpha",second="synthetic_beta",uninit="synthetic_uninitialized",day="2026-12-10",later="2026-12-11",future="2026-12-12";
 const claim=(target,d,gen,mode="publish",maxAttempts=3)=>call("claim",target,{request:{scopeKey:target,slot:"a2-ops-v1:"+target+":"+d,mode,generationId:gen,maxAttempts}});
 const transition=(target,expected,next)=>call("transition",target,{expected,next});
 const next=(r,phase,intent=null)=>({...r,version:r.version+1,phase,intent});
 const intent=(r,d)=>{const end=Date.parse(d+"T00:00:00Z")-86400000;return {generationId:r.generationId,digest:"a".repeat(64),from:new Date(end-29*86400000).toISOString().slice(0,10),to:new Date(end).toISOString().slice(0,10),generatedAtUtc:d+"T00:00:00.000Z",prior:null}};
 try{
  await writeFile(config,JSON.stringify({name:"health-coordination-local",main:"../tests/fixtures/ai-sync-coordination-worker.ts",compatibility_date:"2026-11-04",durable_objects:{bindings:[{name:"COORD",class_name:"SyntheticCoordination"}]},migrations:[{tag:"local-only-v1",new_sqlite_classes:["SyntheticCoordination"]}]}),{mode:0o600});
  await start();
  expect((await claim(uninit,day,"generation_uninit")).status).toBe(503);
  expect(await call("seed",scope,{ceiling:3})).toEqual({status:200,value:true});
  expect((await call("seed",scope,{ceiling:3})).status).toBe(409);
  expect(await call("seed",second,{ceiling:3})).toEqual({status:200,value:true});
  const contenders=await Promise.all([claim(scope,day,"generation_one"),claim(scope,day,"generation_two")]);
  expect(contenders.map(x=>x.status)).toEqual([200,200]);const winners=contenders.filter(x=>x.value!==null);expect(winners).toHaveLength(1);const a=winners[0].value;
  expect((await claim(scope,later,"generation_later")).value).toBeNull();
  expect((await claim(second,day,a.generationId)).value).toMatchObject({scopeKey:second,attempt:1});
  expect((await transition(scope,{...a,fence:"bad_fence"},next(a,"definitive-no-submit"))).value).toBe(false);
  expect((await transition(scope,a,next(a,"verified",intent(a,day)))).value).toBe(false);
  expect((await transition(scope,a,next(a,"definitive-no-submit"))).value).toBe(true);
  expect((await claim(scope,day,a.generationId)).value).toBeNull();
  const b=(await claim(scope,day,"generation_retry")).value;expect(b.attempt).toBe(2);expect(b.version).toBeGreaterThan(a.version);expect(b.fence).not.toBe(a.fence);
  expect((await transition(scope,b,next(b,"definitive-no-submit"))).value).toBe(true);
  const c=(await claim(scope,day,"generation_third")).value;expect(c.attempt).toBe(3);
  expect((await transition(scope,c,next(c,"definitive-no-submit"))).value).toBe(true);
  expect((await claim(scope,day,"generation_fourth")).value).toBeNull();
  const d=(await claim(scope,later,"generation_next_day")).value;expect(d.attempt).toBe(1);
  const submitted=next(d,"submit-possible",intent(d,later));expect((await transition(scope,d,submitted)).value).toBe(true);
  await stop();await start();
  expect((await claim(scope,future,"generation_future")).value).toBeNull();
  expect((await claim(scope,future,null,"reconcile")).value).toBeNull();
  expect((await claim(second,later,"generation_other_later")).value).toBeNull();
  expect((await transition(scope,submitted,next(submitted,"verified",{...submitted.intent,digest:"b".repeat(64)}))).value).toBe(false);
  expect((await transition(scope,submitted,next(submitted,"verified",submitted.intent))).value).toBe(true);
  expect((await transition(scope,submitted,next(submitted,"verified",submitted.intent))).value).toBe(false);
  await stop();await start();
  expect((await claim(scope,future,a.generationId)).value).toBeNull();
  expect((await claim(scope,future,"generation_wrong_ceiling","publish",2)).value).toBeNull();
  const e=(await claim(scope,future,"generation_future")).value;expect(e).toMatchObject({attempt:1,phase:"claimed",scopeKey:scope});
  expect(e.version).toBeGreaterThan(submitted.version);
  expect((await claim(scope,day,"generation_old")).value).toBeNull();
 }finally{await stop();await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200})}
},120000);

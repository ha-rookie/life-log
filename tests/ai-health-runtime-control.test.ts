import {describe,it,expect} from "vitest";
import {handleHealthControl,healthControlCapabilities,HEALTH_CONTROL_PREFIX,HEALTH_OBJECT_NAME,type HealthControlConfig} from "../src/worker/ai-health-runtime-control";
const origin="https://life-log-uat.example.test",id="a".repeat(64),book="synthetic_workbook_123456789",now=Date.parse("2026-12-12T00:00:00Z"),cutoff=new Date(now-86400000).toISOString(),jobId="11111111-1111-4111-8111-111111111111";
function fixture(){
 const calls:string[]=[],names:string[]=[];
 let state={enabled:false,job:null as null|{id:string;kind:"read";started:number;possibleResultsWrite:boolean},lastOutcome:"initialized",nextRead:now,nextCommands:now,cpuSampleMs:null,cpuEvidence:"platform-enforced-unmeasured"};
 const ns={idFromName(name:string){names.push(name);return {toString:()=>id}},get(object:{toString():string}){expect(object.toString()).toBe(id);return {async fetch(req:Request){
  const u=new URL(req.url);expect(u.origin).toBe("https://health-runtime.internal");expect(req.method).toBe("POST");calls.push(u.pathname);
  const data=await req.json();
  if(u.pathname==="/start"){expect(data).toEqual({confirmation:"START FIXED HEALTH SYNC"});state={...state,enabled:true,lastOutcome:"scheduled"}}
  if(u.pathname==="/stop"){expect(data).toEqual({confirmation:"STOP HEALTH SYNC"});state={...state,enabled:false,lastOutcome:"stopped"}}
  if(u.pathname==="/recover"){expect(data).toEqual({confirmation:"DRAIN VERIFIED; READBACK ONLY",jobId});state={...state,job:null,lastOutcome:"reconciled"}}
  return Response.json(u.pathname==="/status"?state:{status:"ok"});
 }}}};
 const config:HealthControlConfig={read:"true",start:"true",target:"uat",origin,passkey:true,namespace:ns,runtimeEnabled:"true",runtimeConfig:JSON.stringify({objectId:id,workbook:book,pauseCutoffMs:Date.parse(cutoff)}),health:{read:"true",write:"false",target:"uat",origin,passkey:true,workbookId:book,pauseCutoff:cutoff}};
 const call=(path:string,body?:unknown,c=config,owner="owner",more:Record<string,string>={})=>handleHealthControl(new Request(origin+HEALTH_CONTROL_PREFIX+path,{method:body===undefined?"GET":"POST",headers:{"Sec-Fetch-Site":"same-origin","X-Life-Log-Intent":"ai-health-control-v1","Origin":origin,"Content-Type":"application/json",...more},...(body===undefined?{}:{body:JSON.stringify(body)})}),owner,c,now);
 return {calls,names,config,call,hold:()=>{state={...state,enabled:false,job:{id:jobId,kind:"read",started:now,possibleResultsWrite:false},lastOutcome:"unresolved"}}};
}
describe("private fixed health runtime control",()=>{
 it("target metadata never calls an object; deny other owner, disabled, cross-origin, passkey and arbitrary path",async()=>{
  const f=fixture(),c=f.config;
  expect(await (await f.call("target",undefined,{...c,runtimeConfig:undefined})).json()).toEqual({objectId:id});
  expect(f.calls).toEqual([]);expect(f.names).toEqual([HEALTH_OBJECT_NAME]);
  for(const r of [await f.call("status",undefined,c,"other"),await f.call("status",undefined,{...c,read:"false"}),await f.call("status",undefined,{...c,passkey:false}),await f.call("status",undefined,c,"owner",{"Sec-Fetch-Site":"cross-site"}),await f.call("stop",{confirmation:"STOP HEALTH SYNC"},c,"owner",{Origin:"https://wrong.example"}),await f.call("reset",{confirmation:"STOP HEALTH SYNC"}),await f.call("status?objectId=wrong")])expect(r.status).toBe(403);
  expect(f.calls).toEqual([]);
 });
 it("initialization and start require exact configuration; status and stop independent of command write and runtime enabled",async()=>{
  const f=fixture(),c=f.config;
  expect((await f.call("initialize",{confirmation:"INITIALIZE FIXED HEALTH TARGET"},{...c,start:"false"})).status).toBe(403);
  expect((await f.call("start",{confirmation:"START FIXED HEALTH SYNC"},{...c,runtimeConfig:JSON.stringify({objectId:"b".repeat(64)})})).status).toBe(409);
  expect((await f.call("start",{confirmation:"START FIXED HEALTH SYNC"},{...c,health:{...c.health,workbookId:"other_synthetic_book"}})).status).toBe(403);
  expect((await f.call("start",{confirmation:"START FIXED HEALTH SYNC",target:id})).status).toBe(400);
  expect(f.calls).toEqual([]);
  expect((await f.call("initialize",{confirmation:"INITIALIZE FIXED HEALTH TARGET"})).status).toBe(200);
  expect(await (await f.call("start",{confirmation:"START FIXED HEALTH SYNC"})).json()).toMatchObject({enabled:true,lastOutcome:"scheduled",cpuSampleMs:null});
  const stopped=await f.call("stop",{confirmation:"STOP HEALTH SYNC"},{...c,start:"false",runtimeEnabled:"false",health:{...c.health,read:"false",write:"false"}});
  expect(await stopped.json()).toMatchObject({enabled:false,lastOutcome:"stopped"});
  expect(f.calls).toEqual(["/initialize","/status","/start","/status","/stop","/status"]);
 });
 it("browser cannot self-authorize recovery, exact operator grant and held job required, no grant reuse",async()=>{
  const f=fixture(),c=f.config;f.hold();
  const body={confirmation:"DRAIN VERIFIED; READBACK ONLY",jobId};
  expect(await (await f.call("status")).json()).toMatchObject({recoveryReady:false});
  expect((await f.call("recover",body)).status).toBe(403);
  expect((await f.call("recover",body,{...c,recoveryJobId:"22222222-2222-4222-8222-222222222222"})).status).toBe(403);
  const grant={...c,recoveryJobId:jobId};
  expect(await (await f.call("status",undefined,grant)).json()).toMatchObject({recoveryReady:true});
  expect(await (await f.call("recover",body,grant)).json()).toMatchObject({enabled:false,job:null,recoveryReady:false,lastOutcome:"reconciled"});
  expect((await f.call("recover",body,grant)).status).toBe(409);
  expect(f.calls.filter(p=>p==="/recover")).toHaveLength(1);
 });
});

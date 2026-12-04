import {describe,it,expect,vi} from "vitest";
import {privateShareSession,privateShareAssetAllowed} from "../src/worker/private-share-auth";
import type {AuthDb} from "../src/worker/password-auth";
const challenge="12345678-1234-4123-8123-123456789012",origin="http://127.0.0.1:8787",cookie="a".repeat(64);
const db=(active=true)=>({prepare:vi.fn(()=>({bind:()=>({first:async()=>active?{owner_id:"owner"}:null,run:async()=>({})})}))}) as unknown as AuthDb;
const req=(host=origin,raw=cookie,headers:Record<string,string>={},body:unknown={challenge})=>new Request(host+"/api/private-share/session",{method:"POST",headers:{Origin:host,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json","X-Life-Log-Intent":"private-share-v1",Cookie:"__Host-life_log_session="+raw,...headers},body:JSON.stringify(body)});
describe("private share session-bound proof (local only)",()=>{
 it("is stable for same challenge/session and distinct for different session or challenge",async()=>{
  const d=db();const first=await privateShareSession(req(),d,"true",true);expect(first.status).toBe(200);
  const {proof}=await first.json() as {proof:string};expect(proof).toMatch(/^[0-9a-f]{64}$/);expect(proof).not.toBe(cookie);
  expect(await (await privateShareSession(req(),d,"true",true)).json()).toEqual({proof});
  expect(await (await privateShareSession(req(origin,"b".repeat(64)),d,"true",true)).json()).not.toEqual({proof});
  expect(await (await privateShareSession(req(origin,cookie,{}, {challenge:"22345678-1234-4123-8123-123456789012"}),d,"true",true)).json()).not.toEqual({proof});
 });
 it("denies remote, disabled, nonowner, wrong origin, intent, revoked, invalid or oversized challenge",async()=>{
  for(const [r,enabled,owner] of [[req("https://remote.invalid"),"true",true],[req(),undefined,true],[req(),"true",false],[req(origin,cookie,{Origin:"https://other.invalid"}),"true",true],[req(origin,cookie,{"X-Life-Log-Intent":"bad"}),"true",true]] as const){const d=db();expect((await privateShareSession(r,d,enabled,owner)).status).toBe(403);expect(d.prepare).not.toHaveBeenCalled();}
  expect((await privateShareSession(req(),db(false),"true",true)).status).toBe(403);
  expect((await privateShareSession(req(origin,cookie,{}, {challenge:"x".repeat(200)}),db(),"true",true)).status).toBe(403);
  expect(await privateShareAssetAllowed(new Request(origin+"/share-sw.js",{headers:{Cookie:"__Host-life_log_session="+cookie}}),db(),"true",true)).toBe(true);
  expect(await privateShareAssetAllowed(new Request("https://remote.invalid/share-sw.js"),db(),"true",true)).toBe(false);
 });
});
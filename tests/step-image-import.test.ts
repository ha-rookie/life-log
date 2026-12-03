import {afterAll,beforeAll,beforeEach,describe,expect,it} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import sessions from "../migrations/0002_owner_auth.sql?raw";
import passkey from "../migrations/0003_owner_passkey.sql?raw";
import receipts from "../migrations/0007_step_image_receipts.sql?raw";
import {createHandler,type Env} from "../src/worker/index";
import type {ImportDb,Statement} from "../src/worker/import";
interface LocalStmt extends Statement{bind(...v:unknown[]):LocalStmt;run():Promise<unknown>}
interface LocalDb extends ImportDb{prepare(s:string):LocalStmt}
const origin="http://127.0.0.1:8787",cookie="a".repeat(64),second="b".repeat(64);
const key="synthetic-step-image-test-only-not-secret-000001";
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,"0")).join("");
const candidate=(rows:unknown[]=[{date:"2025-01-01",steps:0},{date:"2025-01-02",steps:300000}])=>({version:1,source:"screenshot_transcription",confirmedDate:true,confirmedSource:true,rows});
type Preview={operationId:string;reviewToken:string;rows:{date:string;decision:string}[]};
const handler=createHandler(async()=>"owner");
describe("A1 core: isolated synthetic D1, no remote configuration",()=>{
 let proxy:Awaited<ReturnType<typeof getPlatformProxy<{DB:LocalDb}>>>,db:LocalDb;
 async function migrate(sql:string){for(const s of sql.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n").split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(s).run();}
 beforeAll(async()=>{
   proxy=await getPlatformProxy<{DB:LocalDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});
   db=proxy.env.DB;
   for(const sql of [initial,sessions,passkey,receipts])await migrate(sql);
 },100000);
 afterAll(async()=>{await proxy?.dispose();},60000);
 async function session(raw:string,owner="owner",pass=true){
   const h=await digest(raw),now=Math.floor(Date.now()/1000);
   await db.prepare("INSERT INTO owner_sessions VALUES(?,?,?,?)").bind(h,owner,now+600,now).run();
   if(pass)await db.prepare("INSERT INTO owner_passkey_sessions VALUES(?)").bind(h).run();
 }
 beforeEach(async()=>{
   for(const t of ["step_image_asserts","step_image_receipt_rows","step_image_receipts","activity_daily","lifestyle_days","owner_passkey_sessions","owner_sessions","owners"])await db.prepare("DELETE FROM "+t).run();
   await db.prepare("INSERT INTO owners VALUES('owner','2025-01-01'),('other','2025-01-01')").run();
   await session(cookie);await session(second);
 });
 function req(path:string,data:unknown,headers:Record<string,string>={},where=origin,raw=cookie){
   return new Request(where+"/api/steps-image/"+path,{method:"POST",headers:{Origin:where,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json","X-Life-Log-Intent":"step-image-v1",Cookie:"__Host-life_log_session="+raw,...headers},body:JSON.stringify(data)});
 }
 function send(request:Request,changes:Partial<Env>={},database:ImportDb=db){
   return handler.fetch(request,{DB:database as unknown as Env["DB"],ASSETS:{fetch:async()=>new Response("private")},PASSWORD_ONLY_UAT:"true",STEP_IMAGE_LOCAL_ONLY:"true",STEP_IMAGE_REVIEW_KEY:key,...changes});
 }
 async function preview(c=candidate(),raw=cookie){
   const response=await send(req("preview",{candidate:c},{},origin,raw));expect(response.status).toBe(200);return response.json() as Promise<Preview>;
 }
 const confirmation=(p:Preview,c=candidate())=>({candidate:c,operationId:p.operationId,reviewToken:p.reviewToken,confirmed:true});
 const count=async(t:string)=>(await db.prepare("SELECT count(*) AS n FROM "+t).first<{n:number}>())?.n;
 async function add(date:string,steps:number,source="fit",owner="owner"){
   await db.prepare("INSERT INTO activity_daily(id,owner_id,local_day,steps,source_id,source_row_key) VALUES(?,?,?,?,?,?)").bind(owner+":"+source+":"+date,owner,date,steps,source,date).run();
 }
 it("denies remote, disabled, CSRF, missing owner/passkey and wrong intent; preview makes no changes",async()=>{
   const data={candidate:candidate()};
   expect((await send(req("preview",data),{STEP_IMAGE_LOCAL_ONLY:undefined})).status).toBe(403);
   expect((await send(req("preview",data,{}, "https://remote.invalid"))).status).toBe(403);
   expect((await send(req("preview",data,{Origin:"https://other.invalid"}))).status).toBe(403);
   expect((await send(req("preview",data,{"Sec-Fetch-Site":"cross-site"}))).status).toBe(403);
   expect((await send(req("preview",data,{"X-Life-Log-Intent":"wrong"}))).status).toBe(403);
   expect((await send(req("preview",data,{},origin,"c".repeat(64)))).status).toBe(403);
   await session("d".repeat(64),"other");expect((await send(req("preview",data,{},origin,"d".repeat(64)))).status).toBe(403);
   await session("e".repeat(64),"owner",false);expect((await send(req("preview",data,{},origin,"e".repeat(64)))).status).toBe(403);
   await preview();expect(await count("activity_daily")).toBe(0);expect(await count("step_image_receipts")).toBe(0);
 });
 it("rejects malformed, current/future, null, duplicates, out-of-range and source/date not confirmed",async()=>{
   const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
   for(const rows of [[{date:today,steps:1}],[{date:"9999-01-01",steps:1}],[{date:"2025-02-30",steps:1}],[{date:"2025-01-01",steps:null}],[{date:"2025-01-01",steps:300001}],[{date:"2025-01-01",steps:1.5}],[{date:"2025-01-01",steps:-1}],[{date:"2025-01-01",steps:1,owner:"other"}],Array(2).fill({date:"2025-01-01",steps:1}),Array(8).fill({date:"2025-01-01",steps:1})]){
     expect((await send(req("preview",{candidate:candidate(rows)}))).status).toBe(422);
   }
   expect((await send(req("preview",{candidate:{...candidate(),source:"fit"}}))).status).toBe(422);
   expect((await send(req("preview",{candidate:{...candidate(),confirmedDate:false}}))).status).toBe(422);
   expect((await send(req("preview",{candidate:{...candidate(),confirmedSource:false}}))).status).toBe(422);
   expect(await count("step_image_receipts")).toBe(0);
 });
 it("commits 7 selected dates atomically with durable receipts, same request retry, different request conflict",async()=>{
   const c=candidate(Array.from({length:7},(_,i)=>({date:"2025-01-0"+(i+1),steps:i===6?300000:i})));
   const p=await preview(c),payload=confirmation(p,c);
   expect((await send(req("confirm",{...payload,confirmed:false}))).status).toBe(400);
   const res=await send(req("confirm",payload));expect(res.status).toBe(200);const saved=await res.json();
   expect(saved).toMatchObject({status:"confirmed",inserted:7,skipped:0});
   expect(await count("activity_daily")).toBe(7);expect(await count("step_image_receipt_rows")).toBe(7);
   expect(await count("step_image_asserts")).toBe(0);
   expect(await (await send(req("receipt",{operationId:p.operationId}))).json()).toEqual(saved);
   expect(await (await send(req("confirm",{...payload,reviewToken:"1."+"0".repeat(64)}))).json()).toEqual(saved);
   expect((await send(req("confirm",{...payload,candidate:candidate()}))).status).toBe(409);
   expect(await count("step_image_receipts")).toBe(1);
 });
 it("keeps Fit/manual/legacy values; same skips and differing holds; other owner isolated",async()=>{
   await add("2025-01-01",0,"fit");await add("2025-01-02",300000,"manual:steps");
   await add("2025-01-03",9,"fit","other");
   const c=candidate([{date:"2025-01-01",steps:0},{date:"2025-01-02",steps:300000},{date:"2025-01-03",steps:3}]);
   const p=await preview(c);expect(p.rows.map(x=>x.decision)).toEqual(["skipped","skipped","inserted"]);
   expect(await (await send(req("confirm",confirmation(p,c)))).json()).toMatchObject({inserted:1,skipped:2});
   const conflict=candidate([{date:"2025-01-01",steps:1}]),cp=await preview(conflict);
   expect(cp.rows[0].decision).toBe("conflict");expect((await send(req("confirm",confirmation(cp,conflict)))).status).toBe(409);
   await db.prepare("INSERT INTO lifestyle_days(owner_id,local_day,steps,source_id,source_row_key) VALUES('owner','2025-01-04',6,'legacy','key')").run();
   const legacy=candidate([{date:"2025-01-04",steps:7}]);expect((await preview(legacy)).rows[0].decision).toBe("conflict");
   expect(await count("step_image_receipts")).toBe(1);
   const duplicate=await preview(c);
   expect((await (await send(req("confirm",confirmation(duplicate,c)))).json())).toMatchObject({inserted:0,skipped:3});
   expect(await count("activity_daily")).toBe(4);
 });
 it("rejects stale review, changed session, forged or expired token; no writes",async()=>{
   const p=await preview();await add("2025-01-02",5);
   expect((await send(req("confirm",confirmation(p)))).status).toBe(409);
   await db.prepare("DELETE FROM activity_daily").run();
   const p2=await preview();
   expect((await send(req("confirm",confirmation(p2),{},origin,second))).status).toBe(409);
   expect((await send(req("confirm",{...confirmation(p2),reviewToken:"1."+"0".repeat(64)}))).status).toBe(409);
   await db.prepare("DELETE FROM owner_passkey_sessions WHERE token_hash=?").bind(await digest(cookie)).run();
   expect((await send(req("confirm",confirmation(p2)))).status).toBe(403);
   expect(await count("step_image_receipts")).toBe(0);expect(await count("activity_daily")).toBe(0);
 });
 it("in-transaction stale guard rolls back after concurrent source insertion",async()=>{
   const p=await preview();let injected=false;
   const wrapped:ImportDb={prepare:s=>db.prepare(s),batch:async ops=>{
     if(ops.length>7&&!injected){injected=true;await add("2025-01-02",5);}
     return db.batch(ops);
   }};
   const response=await send(req("confirm",confirmation(p)),{},wrapped);
   expect(response.status).toBe(503);expect(injected).toBe(true);
   expect(await count("activity_daily")).toBe(1);expect(await count("step_image_receipts")).toBe(0);expect(await count("step_image_receipt_rows")).toBe(0);
 });
 it("rejects stale review on existing source update or deletion and preserves the source",async()=>{
   const c=candidate([{date:"2025-01-01",steps:42}]);
   await add("2025-01-01",42);
   const p=await preview(c);
   await db.prepare("UPDATE activity_daily SET steps=43 WHERE owner_id='owner' AND local_day='2025-01-01'").run();
   expect((await send(req("confirm",confirmation(p,c)))).status).toBe(409);
   expect(await count("step_image_receipts")).toBe(0);
   const c2=candidate([{date:"2025-01-01",steps:43}]),p2=await preview(c2);
   await db.prepare("DELETE FROM activity_daily WHERE owner_id='owner' AND local_day='2025-01-01'").run();
   expect((await send(req("confirm",confirmation(p2,c2)))).status).toBe(409);
   expect(await count("activity_daily")).toBe(0);expect(await count("step_image_receipt_rows")).toBe(0);
 });
 it("revocation immediately before atomic batch rolls back the complete confirmation",async()=>{
   const p=await preview();let revoked=false;
   const wrapped:ImportDb={prepare:s=>db.prepare(s),batch:async ops=>{
     if(ops.length>7&&!revoked){revoked=true;await db.prepare("DELETE FROM owner_passkey_sessions WHERE token_hash=?").bind(await digest(cookie)).run();}
     return db.batch(ops);
   }};
   expect((await send(req("confirm",confirmation(p)),{},wrapped)).status).toBe(403);
   expect(revoked).toBe(true);expect(await count("activity_daily")).toBe(0);
   expect(await count("step_image_receipts")).toBe(0);expect(await count("step_image_asserts")).toBe(0);
 });
 it("rejects a corrupt durable receipt without retrying the write",async()=>{
   const p=await preview();expect((await send(req("confirm",confirmation(p)))).status).toBe(200);
   await db.prepare("UPDATE step_image_receipt_rows SET steps=17 WHERE owner_id='owner' AND local_day='2025-01-01'").run();
   for(const request of [req("receipt",{operationId:p.operationId}),req("confirm",confirmation(p))]){
     const res=await send(request);expect(res.status).toBe(503);expect(await res.json()).toEqual({error:"RECEIPT_UNVERIFIED"});
   }
   expect(await count("activity_daily")).toBe(2);expect(await count("step_image_receipts")).toBe(1);
 });
 it("bounds reviewed source rows and holds ambiguous legacy values without changing records",async()=>{
   for(let i=0;i<13;i++)await add("2025-01-01",0,"fit:"+i);
   const res=await send(req("preview",{candidate:candidate()}));
   expect(res.status).toBe(503);expect(await count("step_image_receipts")).toBe(0);
   expect(await count("activity_daily")).toBe(13);
   await db.prepare("DELETE FROM activity_daily").run();
   await add("2025-01-01",0,"fit");await add("2025-01-01",1,"manual:steps");
   const p=await preview();expect(p.rows[0].decision).toBe("conflict");
   expect((await send(req("confirm",confirmation(p)))).status).toBe(409);
   expect(await count("activity_daily")).toBe(2);expect(await count("step_image_receipts")).toBe(0);
 });
 it("mid-batch constraint failure rolls back all rows and audit",async()=>{
   const p=await preview();
   const wrapped:ImportDb={prepare:s=>db.prepare(s),batch:async ops=>{
     if(ops.length>7){const copy=[...ops];copy.splice(Math.floor(copy.length/2),0,db.prepare("INSERT INTO step_image_asserts VALUES('owner','forced',99,0)").bind());return db.batch(copy);}
     return db.batch(ops);
   }};
   expect((await send(req("confirm",confirmation(p)),{},wrapped)).status).toBe(503);
   expect(await count("activity_daily")).toBe(0);expect(await count("step_image_receipts")).toBe(0);expect(await count("step_image_receipt_rows")).toBe(0);expect(await count("step_image_asserts")).toBe(0);
 });
 it("parallel identical confirmation and lost acknowledgment recover exact receipt",async()=>{
   const p=await preview(),payload=confirmation(p);
   const responses=await Promise.all([send(req("confirm",payload)),send(req("confirm",payload))]);
   expect(responses.map(r=>r.status)).toEqual([200,200]);
   expect(await count("activity_daily")).toBe(2);expect(await count("step_image_receipts")).toBe(1);
   const c=candidate([{date:"2025-01-03",steps:3}]),p2=await preview(c);let lost=false;
   const wrapped:ImportDb={prepare:s=>db.prepare(s),batch:async ops=>{
     const result=await db.batch(ops);if(ops.length>7){lost=true;throw Error("synthetic lost ACK");}return result;
   }};
   const res=await send(req("confirm",confirmation(p2,c)),{},wrapped);
   expect(lost).toBe(true);expect(res.status).toBe(200);
   expect(await (await send(req("receipt",{operationId:p2.operationId}))).json()).toMatchObject({inserted:1});
   expect(await count("activity_daily")).toBe(3);expect(await count("step_image_receipts")).toBe(2);
 });
});

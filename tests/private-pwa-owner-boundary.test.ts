import {afterAll,beforeAll,describe,expect,it} from "vitest";
import {getPlatformProxy} from "wrangler";
import initial from "../migrations/0001_initial.sql?raw";
import sessions from "../migrations/0002_owner_auth.sql?raw";
import passkey from "../migrations/0003_owner_passkey.sql?raw";
import {createHandler,type Env} from "../src/worker/index";
import {issuePasskeySession,type AuthDb} from "../src/worker/password-auth";
import type {ImportDb,Statement} from "../src/worker/import";
interface LocalStmt extends Statement{bind(...v:unknown[]):LocalStmt;run():Promise<unknown>}
interface LocalDb extends ImportDb{prepare(s:string):LocalStmt}
describe("private PWA Owner integration boundary: local synthetic D1 and asset fixture",()=>{
 let proxy:Awaited<ReturnType<typeof getPlatformProxy<{DB:LocalDb}>>>,db:LocalDb;
 beforeAll(async()=>{
   proxy=await getPlatformProxy<{DB:LocalDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});
   db=proxy.env.DB;
   for(const sql of [initial,sessions,passkey]){
     for(const s of sql.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n").split(";").map(x=>x.trim()).filter(Boolean))await db.prepare(s).run();
   }
   await db.prepare("INSERT INTO owners VALUES('owner','2025-01-01')").run();
 },100000);
 afterAll(async()=>{await proxy?.dispose();},60000);
 it("keeps synthetic manifest/SW/icon private and refuses network POST before and after session revocation",async()=>{
   // Direct in-process handler call only: the existing status API pins this origin.
   // No network request or deployed environment is accessed.
   const origin="https://life-log-uat.ha-rookie.workers.dev",paths=["/manifest.webmanifest","/share-sw.js","/icons/app-192.png","/icons/app-512.png","/index.html"];
   const called:string[]=[];
   const env:Env={DB:db as unknown as Env["DB"],PASSWORD_ONLY_UAT:"true",ASSETS:{fetch:async req=>{
     const path=new URL(req.url).pathname;called.push(path);
     if(!paths.includes(path))return new Response("not found",{status:404});
     // Only stand-in responses, no actual icon or executable SW.
     return new Response("synthetic "+path,{headers:{"Cache-Control":"public,max-age=3600"}});
   }}};
   const handler=createHandler(async()=>{throw Error("Access fallback must not run in Owner session mode");});
   const send=(path:string,headers:Record<string,string>={},method="GET",body?:string)=>handler.fetch(new Request(origin+path,{method,headers,body}),env);
   const issued=await issuePasskeySession(db as unknown as AuthDb);
   const cookie=issued.headers.get("Set-Cookie")!.split(";")[0];
   expect(issued.headers.get("Set-Cookie")).toContain("HttpOnly");
   expect(issued.headers.get("Set-Cookie")).toContain("SameSite=Strict");
   for(const path of paths){
     expect((await send(path)).status).toBe(403);
     expect((await send(path,{"Cf-Access-Authenticated-User-Email":"spoof@example.invalid"})).status).toBe(403);
     expect((await send(path,{Cookie:"__Host-life_log_session="+"f".repeat(64)})).status).toBe(403);
   }
   expect(called).toEqual([]);
   for(const path of paths){
     const res=await send(path,{Cookie:cookie});expect(res.status).toBe(200);
     expect(res.headers.get("Cache-Control")).toBe("private, no-store");
   }
   expect(called).toEqual(paths);
   expect((await send("/share/csv",{Cookie:cookie,Origin:origin},"POST","synthetic")).status).toBe(405);
   expect((await send("/share/csv",{},"POST","synthetic")).status).toBe(403);
   expect(called).toEqual(paths);
   const status=()=>send("/api/auth/passkey/status",{Cookie:cookie,Origin:origin,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json","X-Life-Log-Intent":"passkey-v1"},"POST","{}");
   const res=await status();expect(res.status).toBe(200);expect(await res.json()).toMatchObject({passkeySession:true});
   await db.prepare("UPDATE owner_sessions SET expires_at=0").run();
   expect((await send("/share-sw.js",{Cookie:cookie})).status).toBe(403);
   expect((await status()).status).toBe(401);
   await db.prepare("UPDATE owner_sessions SET expires_at=unixepoch()+600").run();
   const logout=await send("/api/auth/logout",{Cookie:cookie,Origin:origin,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json","X-Life-Log-Intent":"register-v1"},"POST","{}");
   expect(logout.status).toBe(200);
   for(const path of paths)expect((await send(path,{Cookie:cookie})).status).toBe(403);
   expect((await status()).status).toBe(401);
   expect(called).toEqual(paths);
 });
});

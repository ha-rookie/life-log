import {it,expect} from "vitest";
import {AiHealthRuntime,type RuntimeEnv,type RuntimeStorage} from "../src/worker/ai-health-runtime";
import {HEADERS,type Layout,type Tab} from "../src/worker/ai-sheet-snapshot";
import {COMMAND_HEADERS} from "../src/worker/ai-health-commands";
import {GOOGLE_TOKEN_ENDPOINT,GOOGLE_DRIVE_FILE_SCOPE} from "../src/worker/ai-google-auth";
const book="synthetic_health_book_123456",id="a".repeat(64),now=Date.parse("2026-12-12T00:00:00Z"),tabs=Object.keys(HEADERS) as Tab[];
const layout=Object.fromEntries(tabs.map((t,i)=>[t,{sheetId:20+i,rowCapacity:100,columnCapacity:20}])) as Layout;
const resultsHeader=["contract_version","command_id","payload_digest","state","record_key","committed_at_utc","last_checked_at_utc","error_code"];
type Sqlite={prepare(sql:string):{all(...args:unknown[]):Record<string,unknown>[];run(...args:unknown[]):unknown};exec(sql:string):void;close():void};
async function fixture(){
 // Real local SQLite transaction/storage; Alarm delivery is simulated, not live Workerd evidence.
 const moduleName="node:sqlite";
 const {DatabaseSync}=await import(moduleName) as {DatabaseSync:new(path:string)=>Sqlite};
 const db=new DatabaseSync(":memory:");
 let alarmAt:number|null=null,time=now,posts=0,calls=0,lose:"read"|"commands"|null=null,wrong=false;
 const storage:RuntimeStorage={
  sql:{exec<T extends Record<string,unknown>>(sql:string,...args:unknown[]){const stmt=db.prepare(sql);let rows:Record<string,unknown>[]=[];if(/^\s*SELECT/i.test(sql))rows=stmt.all(...args);else stmt.run(...args);return {toArray:()=>rows as T[]}}},
  transactionSync<T>(fn:()=>T){db.exec("BEGIN");try{const v=fn();db.exec("COMMIT");return v}catch(e){db.exec("ROLLBACK");throw e}},
  async sync(){},async setAlarm(at){alarmAt=at},async deleteAlarm(){alarmAt=null}
 };
 const matrices=new Map<string,unknown[][]>([...tabs.map(t=>[t,[[...HEADERS[t]]]] as [string,unknown[][]]),["Commands",[[...COMMAND_HEADERS]]],["Results",[[...resultsHeader]]]]);
 const key=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},false,["sign","verify"]);
 const identity={clientEmail:"synthetic@fixture.iam.gserviceaccount.com",privateKey:key.privateKey,scope:GOOGLE_DRIVE_FILE_SCOPE};
 const sqlStatement={async all<T>(){return {results:[] as T[]}},async first<T>(){return null as T|null},async run(){return {}}};
 const env:RuntimeEnv={HEALTH_RUNTIME_ENABLED:"true",HEALTH_RUNTIME_CONFIG:JSON.stringify({objectId:id,scopeKey:"synthetic_health",workbook:book,pauseCutoffMs:now-86400000,clientEmail:identity.clientEmail,googleScope:identity.scope,readLayout:layout,commandLayout:{commandsId:100,resultsId:101,resultsRows:100}}),DB:{prepare:()=>({bind:()=>sqlStatement}),batch:async (stmts:unknown[])=>stmts.map(()=>({results:[]}))} as unknown as NonNullable<RuntimeEnv["DB"]>};
 const sheetProps=[...tabs.map(t=>({title:t,sheetId:layout[t].sheetId,sheetType:"GRID",gridProperties:{rowCount:100,columnCount:20}})),{title:"Commands",sheetId:100,sheetType:"GRID",gridProperties:{rowCount:100,columnCount:9}},{title:"Results",sheetId:101,sheetType:"GRID",gridProperties:{rowCount:100,columnCount:8}}];
 const values=(range:string)=>{const t=range.split("!")[0];return {range,majorDimension:"ROWS",values:matrices.get(t)!.map(row=>{const a=row.map(x=>x??"");while(a.at(-1)==="")a.pop();return a})}};
 const transport=async(url:string,init?:RequestInit)=>{
  calls++;if(url===GOOGLE_TOKEN_ENDPOINT)return Response.json({access_token:"synthetic_token",expires_in:600,token_type:"Bearer"});
  if(url.endsWith(":batchUpdate")){
   posts++;const body=JSON.parse(String(init?.body));const kind=body.requests.length===7?"read":"commands";
   for(const r of body.requests){const u=r.updateCells,t=sheetProps.find(s=>s.sheetId===u.range.sheetId)!.title;
    matrices.set(t,u.rows.map((row:{values:{userEnteredValue?:{stringValue?:string;numberValue?:number}}[]})=>row.values.map(cell=>cell.userEnteredValue?.stringValue??cell.userEnteredValue?.numberValue??null)))}
   if(lose===kind){lose=null;if(wrong)matrices.get(kind==="read"?"Meta":"Results")!.push(["tampered"]);throw Error("LOST_ACK")}
   return Response.json({spreadsheetId:book});
  }
  const u=new URL(url);if(u.searchParams.has("fields"))return Response.json({spreadsheetId:book,sheets:sheetProps.map(properties=>({properties}))});
  if(u.pathname.endsWith("/values:batchGet"))return Response.json({spreadsheetId:book,valueRanges:u.searchParams.getAll("ranges").map(values)});
  return Response.json(values(decodeURIComponent(u.pathname.split("/values/")[1])));
 };
 class Runtime extends AiHealthRuntime{
  protected now(){return time}
  protected async identity(){return identity}
  protected transport=transport;
 }
 const instance=()=>new Runtime({storage,id:{toString:()=>id}},env);
 let runtime=instance();
 const control=(path:string,value:unknown={})=>runtime.fetch(new Request("https://health-runtime.internal/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)}));
 const status=async()=>await (await control("status")).json() as {enabled:boolean;job:{id:string;kind:string;possibleResultsWrite:boolean}|null;lastOutcome:string;nextRead:number;nextCommands:number;cpuSampleMs:number|null;cpuEvidence:string};
 const init=async()=>{
  expect((await control("initialize",{confirmation:"INITIALIZE FIXED HEALTH TARGET"})).status).toBe(200);
  expect((await control("start",{confirmation:"START FIXED HEALTH SYNC"})).status).toBe(200);
 };
 return {init,status,control,alarm:()=>runtime.alarm(),advance:(n:number)=>{time+=n},restart:()=>{runtime=instance()},counts:()=>({posts,calls,alarmAt}),loss:(kind:"read"|"commands",tamper=false)=>{lose=kind;wrong=tamper},env,db};
}
it("DO runtime bootstraps READ, commands and one alarm without synthetic CPU measurement",async()=>{
 const f=await fixture();try{
  await f.init();expect((await f.status()).cpuSampleMs).toBeNull();expect((await f.status()).cpuEvidence).toBe("platform-enforced-unmeasured");
  expect((await f.control("initialize",{confirmation:"INITIALIZE FIXED HEALTH TARGET"})).status).toBe(503);
  await f.alarm();expect((await f.status()).lastOutcome).toBe("sheet_copy_verified");expect(f.counts().posts).toBe(1);
  f.advance(1000);await f.alarm();expect(f.counts().posts).toBe(2);expect((await f.status()).job).toBeNull();
  expect(f.counts().alarmAt).toBeGreaterThan(now);
  await f.alarm();expect(f.counts().posts).toBe(2);
  expect((await f.control("stop",{confirmation:"STOP HEALTH SYNC"})).status).toBe(200);expect(f.counts().alarmAt).toBeNull();
  f.advance(86400000);await f.alarm();expect(f.counts().posts).toBe(2);
 }finally{f.db.close()}
});
it("lost READ acknowledgement stops durable execution across restart; explicit drained readback never posts",async()=>{
 const f=await fixture();try{
  await f.init();f.loss("read");await f.alarm();
  const held=await f.status();expect(held.enabled).toBe(false);expect(held.job?.kind).toBe("read");expect(f.counts().posts).toBe(1);expect(f.counts().alarmAt).toBeNull();
  f.restart();await f.alarm();expect(f.counts().posts).toBe(1);
  expect((await f.control("start",{confirmation:"START FIXED HEALTH SYNC"})).status).toBe(409);
  expect((await f.control("recover",{confirmation:"DRAIN VERIFIED; READBACK ONLY",jobId:"wrong"})).status).toBe(409);
  expect((await f.control("recover",{confirmation:"DRAIN VERIFIED; READBACK ONLY",jobId:held.job!.id})).status).toBe(200);
  expect((await f.status()).enabled).toBe(false);expect((await f.status()).job).toBeNull();expect(f.counts().posts).toBe(1);
 }finally{f.db.close()}
});
it("lost Results acknowledgement stores digest and recovers only exact copy; mismatch stays blocked",async()=>{
 for(const tamper of [false,true]){
  const f=await fixture();try{
   await f.init();await f.alarm();f.advance(1000);f.loss("commands",tamper);await f.alarm();
   const held=await f.status();expect(held.enabled).toBe(false);expect(held.job).toMatchObject({kind:"commands",possibleResultsWrite:true});expect(f.counts().posts).toBe(2);
   f.restart();await f.alarm();expect(f.counts().posts).toBe(2);
   const r=await f.control("recover",{confirmation:"DRAIN VERIFIED; READBACK ONLY",jobId:held.job!.id});
   expect(r.status).toBe(tamper?409:200);expect(f.counts().posts).toBe(2);expect((await f.status()).enabled).toBe(false);
   expect((await f.status()).job===null).toBe(!tamper);
  }finally{f.db.close()}
 }
});
it("fixed target mismatch and disabled environment fail closed",async()=>{
 const f=await fixture();try{
  await f.init();f.env.HEALTH_RUNTIME_ENABLED="false";await f.alarm();expect(f.counts().calls).toBe(0);
  expect((await f.control("start",{confirmation:"START FIXED HEALTH SYNC"})).status).toBe(503);
  f.env.HEALTH_RUNTIME_ENABLED="true";const c=JSON.parse(f.env.HEALTH_RUNTIME_CONFIG!);c.workbook="different_synthetic_book";f.env.HEALTH_RUNTIME_CONFIG=JSON.stringify(c);
  await f.alarm();expect(f.counts().calls).toBe(0);expect((await f.control("start",{confirmation:"START FIXED HEALTH SYNC"})).status).toBe(503);
 }finally{f.db.close()}
});

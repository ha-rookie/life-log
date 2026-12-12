import {beforeAll,afterAll,beforeEach,describe,it,expect} from "vitest";
import {handleLifeCapitalApi,LIFE_CAPITAL_API_PREFIX} from "../src/worker/life-capital-api-route";
import {handleLifeCapitalBrowser,LC_BROWSER_PREFIX} from "../src/worker/life-capital-browser-route";
import {handleFirstHouseholdImport,firstHouseholdCapabilities} from "../src/worker/life-capital-first-import-route";
import {FIRST_MCP_PREFIX,handleFirstHouseholdMcp,householdMcpCapabilities} from "../src/worker/life-capital-first-mcp-route";
import authDDL from "../migrations/0002_owner_auth.sql?raw";
import passkeyDDL from "../migrations/0003_owner_passkey.sql?raw";
import {createHandler} from "../src/worker/index";
import {getPlatformProxy} from "wrangler";
import {createImportBundle,createImportBundleFromJson,previewImportBundle,executeImportBundle,IMPORT_BUNDLE_MAX_BYTES} from "../src/worker/life-capital-import-bundle";
import initial from "../migrations/0001_initial.sql?raw";
import adoption from "../migrations/0010_life_capital_ledger.sql?raw";
import compactDDL from "../migrations/0011_life_capital_accepted_compact.sql?raw";
import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS,ATTENDANCE_HEADERS} from "../src/shared/life-capital-master-extractor";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {beginMonthlyImport,type MonthlyImportInput,type ImportConfirmation} from "../src/worker/life-capital-monthly-import";
import {readAcceptedLifeCapitalPeriod} from "../src/worker/life-capital-accepted-read";
import {readVerifiedLifeCapitalPeriod} from "../src/worker/life-capital-verified-read";
import {readProvenanceReceipt,lookupAcceptedReceipt} from "../src/worker/life-capital-provenance-ledger";
import type {LedgerDb} from "../src/worker/life-capital-ledger";
const owner="owner",other="other",asOf="2026-12",now="2026-12-03T00:00:00.000Z",month="2026-11",date="2026-11-05";
const context={month,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete" as const,definitionVersion:"v1"};
const countContext={...context,expectedCount:1};
type CellMap=Record<number,unknown>;
function table(header:readonly string[],data:CellMap[]){
 return {header,rows:data.map(v=>Array.from({length:header.length},(_,i)=>v[i]??null))};
}
const d=(table:string,row:number,key:string,kind:string)=>({table,row,key,kind});
function household(yen=1200,revision=1):Extract<MonthlyImportInput,{source:"household"}>{
 return {source:"household",context:{...context,sourceRevision:revision,expectedRevision:revision-1},
 detail:table(HOUSEHOLD_HEADERS,[{0:1,1:date,8:0,9:"raw-expense",11:month,21:yen}]),
 monthly:table(HOUSEHOLD_MONTH_HEADERS,[{0:month,12:yen}]),
 decisions:[{id:"raw-expense",key:"opaque_expense",kind:"reconciled_outflow",classification:{revision:1,primary:"home",tags:[],ruleVersion:"v1",evidence:"source_rule",reasonCode:"synthetic"}}]};
}
function golf(key="opaque_aa",revision=1):MonthlyImportInput{
 return {source:"golf",context:{...countContext,sourceRevision:revision,expectedRevision:revision-1},tables:{rounds:table(COUNT_HEADERS.golf.rounds,[{0:date,1:"synthetic-course",2:90}])},decisions:[d("rounds",0,key,"played")]};
}
function examples():MonthlyImportInput[]{
 const h=COUNT_HEADERS;
 return [
 household(),
 {source:"attendance",context,regime:"ordinary",confirmedNoWork:false,table:table(ATTENDANCE_HEADERS,[{2:month,3:2026,4:11,20:"10:30",21:"160:30",22:160.5}])},
 {source:"amazon",context:countContext,tables:{official:table(h.amazon.official,[{0:date,1:"raw-order",2:"asin-a",4:1},{0:date,1:"raw-order",2:"asin-b",4:2}]),mail:table(h.amazon.mail,[{0:date,2:"raw-order"}]),returns:table(h.amazon.returns,[{1:"2026-12-01",2:"raw-order"}])},decisions:[d("official",0,"opaque_aa","confirmed_order"),d("official",1,"opaque_aa","confirmed_order"),d("mail",0,"opaque_aa","confirmed_order"),d("returns",0,"opaque_aa","return_reference")]},
 {source:"rakuten",context:countContext,tables:{mail:table(h.rakuten.mail,[{0:date,1:"raw-order"}])},decisions:[d("mail",0,"opaque_aa","confirmed_order")]},
 {source:"travel",context:countContext,tables:{segments:table(h.travel.segments,[{0:date,2:"rail",3:"a",6:"b"}])},decisions:[d("segments",0,"opaque_aa","utilized")]},
 {source:"dining",context:countContext,tables:{food:table(h.dining.food,[{0:date,1:2026,2:11,3:"synthetic-shop"}]),all:table(h.dining.all,[{0:date,1:2026,2:11,3:"synthetic-shop"}])},decisions:[d("food",0,"opaque_aa","confirmed_food_visit"),d("all",0,"opaque_aa","confirmed_food_visit")]},
 {source:"uber",context:countContext,tables:{orders:table(h.uber.orders,[{0:date,1:2026,2:11,3:"synthetic-shop"},{0:date,1:2026,2:11,3:"synthetic-shop"}])},decisions:[d("orders",0,"opaque_aa","fulfilled"),d("orders",1,"opaque_aa","refund_record")]},
 {source:"kobo",context:countContext,tables:{items:table(h.kobo.items,[{0:date,1:2026,4:"synthetic-book",8:"raw-order"}]),groups:table(h.kobo.groups,[{0:date,1:"raw-order",2:1,3:1,4:0}])},decisions:[d("items",0,"opaque_aa","purchased_item"),d("groups",0,"group_001","group_summary")]},
 golf()
 ];
}
type Session=Exclude<Awaited<ReturnType<typeof beginMonthlyImport>>,{status:"blocked"}>;
function ready(s:Awaited<ReturnType<typeof beginMonthlyImport>>):Session{
 if(s.status==="blocked")throw Error(s.code);return s;
}
const approval=(s:Session,who=owner):ImportConfirmation=>({owner:who,source:s.preview.source,month:s.preview.month,commandId:s.preview.commandId,expectedRevision:s.preview.diff.expectedRevision});
describe("LC4 nine-source monthly import and accepted registration",()=>{
 let platform:Awaited<ReturnType<typeof getPlatformProxy<{DB:LedgerDb}>>>|undefined,db:LedgerDb;
 beforeAll(async()=>{
  platform=await getPlatformProxy<{DB:LedgerDb}>({configPath:"wrangler.jsonc",remoteBindings:false,persist:false});db=platform.env.DB;
  const clean=(s:string)=>s.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
  for(const q of clean(initial).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  for(const ddl of [authDDL,passkeyDDL])for(const q of clean(ddl).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
  for(const raw of [adoption,compactDDL]){
   const [head,...triggers]=raw.split("-- next-statement");for(const q of clean(head).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
   for(const t of triggers)await db.prepare(clean(t).trim()).run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES ('owner','2026-01-01'),('other','2026-01-01')").run();
 },60000);
 afterAll(async()=>{await platform?.dispose()},60000);
 beforeEach(async()=>{await db.prepare("DELETE FROM life_capital_ledger").run()});
 const count=async()=> (await db.prepare("SELECT COUNT(*) AS n FROM life_capital_ledger").first<{n:number}>())!.n;
 const start=(input:MonthlyImportInput,who=owner,connection=db)=>beginMonthlyImport(connection,who,asOf,now,input);
 const july=():Extract<MonthlyImportInput,{source:"household"}>=>({...household(),context:{...context,month:"2026-07"},
  detail:table(HOUSEHOLD_HEADERS,[{0:1,1:"2026-07-05",8:0,9:"raw-expense",11:"2026-07",21:1200}]),
  monthly:table(HOUSEHOLD_MONTH_HEADERS,[{0:"2026-07",12:1200}])});
 const origin="https://life-log-uat.example.test",path="/api/life-capital/first-household/";
 const config={read:"true",write:"true",target:"uat",origin,passkey:true};
 const request=(action:string,data?:unknown,headers:Record<string,string>={})=>new Request(origin+path+action,{
  method:data===undefined?"GET":"POST",headers:{"Sec-Fetch-Site":"same-origin",...(data===undefined?{}:{Origin:origin,"Content-Type":"application/json","X-Life-Log-Intent":"first-household-v1"}),...headers},
  ...(data===undefined?{}:{body:JSON.stringify(data)})});
 const route=(action:string,data?:unknown,c=config,who=owner,headers:Record<string,string>={})=>handleFirstHouseholdImport(request(action,data,headers),db,who,c,Date.parse(now));

 const serviceKey="a".repeat(64),grantKey="b".repeat(64),token="c".repeat(64);
 const mcpConfig={read:"true",write:"true",firstRead:"true",firstWrite:"true",target:"uat",origin,passkeyOnly:"true",serviceKey,grantKey};
 const mcpReq=(action:string,data:unknown,headers:Record<string,string>={Authorization:"Bearer "+serviceKey})=>new Request(origin+FIRST_MCP_PREFIX+action,{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(data)});
 const mcp=(action:string,data:unknown,headers?:Record<string,string>,c=mcpConfig,clock=Date.parse(now))=>handleFirstHouseholdMcp(mcpReq(action,data,headers),db,c,clock);
 const ownerHeaders={Cookie:"__Host-life_log_session="+token,Origin:origin,"Sec-Fetch-Site":"same-origin","X-Life-Log-Intent":"first-household-mcp-v1"};
 const ownerHash=async()=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,"0")).join("");
 async function activateTestSession(){
  const hash=await ownerHash(),sec=Math.floor(Date.parse(now)/1000);
  await db.prepare("INSERT INTO owner_sessions(token_hash,owner_id,expires_at,created_at) VALUES(?,?,?,?)").bind(hash,owner,sec+3600,sec).run();
  await db.prepare("INSERT INTO owner_passkey_sessions(token_hash) VALUES(?)").bind(hash).run();
  return hash;
 }
 async function removeTestSession(hash:string){
  await db.prepare("DELETE FROM owner_passkey_sessions WHERE token_hash=?").bind(hash).run();
  await db.prepare("DELETE FROM owner_sessions WHERE token_hash=?").bind(hash).run();
 }
 it("MCP default off, distinct service key and exact machine endpoint; no general Owner identity",async()=>{
  const raw=await createImportBundle(july(),asOf,now);
  expect(householdMcpCapabilities(mcpReq("preview",{bundle:raw}),{...mcpConfig,read:"false"})).toEqual({read:false,write:false});
  expect(householdMcpCapabilities(mcpReq("preview",{bundle:raw}),{...mcpConfig,grantKey:serviceKey})).toEqual({read:true,write:false});
  for(const response of [
   await mcp("preview",{bundle:raw},{},mcpConfig),
   await mcp("preview",{bundle:raw},{Authorization:"Bearer "+grantKey}),
   await mcp("preview",{bundle:raw},{Authorization:"Bearer "+serviceKey,Cookie:"test=1"}),
   await mcp("preview",{bundle:raw},{Authorization:"Bearer "+serviceKey,Origin:origin}),
   await mcp("preview",{bundle:raw},undefined,{...mcpConfig,passkeyOnly:"false"}),
   await mcp("preview",{bundle:raw},undefined,{...mcpConfig,origin:"https://wrong.example.test"}),
   await mcp("confirm",{bundle:raw},undefined,{...mcpConfig,write:"false"}),
   await mcp("approve",{bundle:raw},{Authorization:"Bearer "+serviceKey}),
   await createHandler(async()=>null).fetch(mcpReq("preview",{bundle:raw}),{DB:db} as never),
   await createHandler(async()=>null).fetch(new Request(origin+"/api/dashboard",{headers:{Authorization:"Bearer "+serviceKey}}),{DB:db,PASSWORD_ONLY_UAT:"true",LC_MCP_SERVICE_KEY:serviceKey} as never)
  ])expect(response.status).toBe(403);
  const wrong=await createImportBundle(household(),asOf,now);
  expect((await mcp("preview",{bundle:wrong})).status).toBe(400);
  expect(await count()).toBe(0);
 });
 it("MCP preview, active passkey approval, expiry/revocation and one verified first registration",async()=>{
  const raw=await createImportBundle(july(),asOf,now);
  const response=await mcp("preview",{bundle:raw});expect(response.status).toBe(200);
  const p=await response.json() as {status:string;operationRef:string;basisDigest:string;receiptLocator:unknown};
  expect(p.status).toBe("ready");expect(p.operationRef).toMatch(/^op_[a-f0-9]{64}$/);
  expect(JSON.stringify(p)).not.toContain("raw-expense");
  const approval={bundle:raw,basisDigest:p.basisDigest,confirmed:true,mapRetained:true,locatorRetained:true};
  expect((await mcp("approve",approval,ownerHeaders)).status).toBe(403);
  const hash=await activateTestSession();
  try{
   expect((await mcp("approve",{...approval,mapRetained:false},ownerHeaders)).status).toBe(400);
   expect((await mcp("approve",{...approval,basisDigest:"f".repeat(64)},ownerHeaders)).status).toBe(409);
   expect((await mcp("approve",approval,{...ownerHeaders,Origin:"https://wrong.example.test"})).status).toBe(403);
   const a=await (await mcp("approve",approval,ownerHeaders)).json() as {status:string;operationRef:string;basisDigest:string;approvalRef:string};
   expect(a.status).toBe("approved");expect(a.operationRef).toBe(p.operationRef);expect(a.approvalRef.length).toBeLessThanOrEqual(128);
   const cmd={bundle:raw,operationRef:a.operationRef,basisDigest:a.basisDigest,approvalRef:a.approvalRef};
   expect((await mcp("confirm",{...cmd,approvalRef:"invalid"})).status).toBe(403);
   expect((await mcp("confirm",{...cmd,operationRef:"op_"+"f".repeat(64)})).status).toBe(409);
   expect((await mcp("confirm",cmd,undefined,mcpConfig,Date.parse(now)+300000)).status).toBe(403);
   await db.prepare("DELETE FROM owner_passkey_sessions WHERE token_hash=?").bind(hash).run();
   expect((await mcp("confirm",cmd)).status).toBe(403);expect(await count()).toBe(0);
   await db.prepare("INSERT INTO owner_passkey_sessions(token_hash) VALUES(?)").bind(hash).run();
   const done=await mcp("confirm",cmd);
   expect(done.status).toBe(200);expect(await done.json()).toMatchObject({status:"verified",receipt:{revision:1,currentRevision:1,visibility:"current"}});
   const receipt=await mcp("receipt",p.receiptLocator);expect(await receipt.json()).toMatchObject({status:"verified",revision:1,currentRevision:1});
   const retry=await mcp("confirm",cmd);expect(retry.status).toBe(409);expect(await retry.json()).toMatchObject({status:"receipt_only"});
   expect(await count()).toBe(1);
   expect((await mcp("receipt",{...(p.receiptLocator as object),month:"2026-08"})).status).toBe(400);
  }finally{await removeTestSession(hash)}
 });
 it("P1 owner/passkey, separate default-off gates and exact browser origin before ledger",async()=>{
  const raw=await createImportBundle(july(),asOf,now);
  expect(firstHouseholdCapabilities(request("month"),{...config,read:"false"})).toEqual({read:false,write:false});
  expect(firstHouseholdCapabilities(request("month"),config)).toEqual({read:true,write:true});
  expect(firstHouseholdCapabilities(request("month"),{...config,write:"false"})).toEqual({read:true,write:false});
  for(const response of [
   await route("preview",{bundle:raw},{...config,passkey:false}),await route("preview",{bundle:raw},config,other),
   await route("preview",{bundle:raw},{...config,read:"false"}),
   await route("preview",{bundle:raw},config,owner,{Origin:"https://other.example.test"}),
   await route("preview",{bundle:raw},config,owner,{"Sec-Fetch-Site":"cross-site"}),
   await route("confirm",{bundle:raw},{...config,write:"false"}),
   await createHandler(async()=>null).fetch(request("preview",{bundle:raw}),{DB:db} as never),
   await createHandler(async()=>"owner").fetch(request("preview",{bundle:raw}),{DB:db,LC_FIRST_READ_ENABLED:"true"} as never)
  ])expect(response.status).toBe(403);
  expect(await count()).toBe(0);
 });
 it("P1 exact July preview, explicit confirm, independent read-only receipt, duplicate and stored month",async()=>{
  const raw=await createImportBundle(july(),asOf,now);
  const p=await (await route("preview",{bundle:raw})).json() as {status:string;basis:{digest:string};receiptLocator:unknown};
  expect(p.status).toBe("ready");expect(await count()).toBe(0);
  const confirm={bundle:raw,basis:p.basis,acceptDigest:p.basis.digest,confirmed:true,mapRetained:true,locatorRetained:true};
  expect((await route("confirm",{...confirm,mapRetained:false})).status).toBe(400);
  expect((await route("confirm",{...confirm,acceptDigest:"a".repeat(64)})).status).toBe(409);
  expect(await count()).toBe(0);
  expect(await (await route("receipt",{locator:p.receiptLocator})).json()).toMatchObject({status:"not_found"});
  const done=await (await route("confirm",confirm)).json();
  expect(done).toMatchObject({status:"verified",receipt:{status:"verified",source:"household",month:"2026-07",revision:1,currentRevision:1}});
  expect(await count()).toBe(1);
  expect(await (await route("receipt",{locator:p.receiptLocator},{...config,write:"false"})).json()).toMatchObject({status:"verified",revision:1});
  expect(await (await route("preview",{bundle:raw})).json()).toMatchObject({status:"duplicate"});
  expect(await (await route("confirm",confirm)).json()).toMatchObject({status:"verified"});
  expect(await count()).toBe(1);
  const period=await (await route("month")).json();
  expect(period).toMatchObject({month:"2026-07",source:"household",slots:[{state:"verified",revision:1}]});
  expect(JSON.stringify(period)).not.toContain("raw-expense");
 });
 it("P1 rejects wrong month/source, partial/mutation/revision and oversized request before write",async()=>{
  const raw=await createImportBundle(july(),asOf,now);
  const bads=[await createImportBundle(household(),asOf,now),await createImportBundle(golf(),asOf,now)];
  for(const change of ["revision","coverage","mutation"]){
   const v=JSON.parse(raw);if(change==="revision")v.body.projection.batch.expectedRevision=1;
   if(change==="coverage")v.body.summary.requestedCoverage="partial";
   if(change==="mutation")v.body.mutation={operation:"cancel"};bads.push(JSON.stringify(v));
  }
  for(const b of bads)expect((await route("preview",{bundle:b})).status).toBe(400);
  expect((await route("preview",{bundle:"x".repeat(550000)})).status).toBe(413);
  expect((await route("receipt",{locator:{version:1,source:"golf",month:"2026-07",batchId:"lc4_"+"a".repeat(64),receiptDigest:"b".repeat(64)}})).status).toBe(400);
  expect(await count()).toBe(0);
 });
 it("all nine sources preview without writes, exact confirmation and compact/audit equivalence",async()=>{
  const sessions:Session[]=[];
  for(const input of examples()){
   const s=ready(await start(input));sessions.push(s);expect(s.status).toBe("ready");
   expect(s.preview.source).toBe(input.source);expect(s.preview.diff.expectedRevision).toBe(0);
   expect(JSON.stringify(s.preview)).not.toMatch(/raw-expense|raw-order|synthetic-shop|opaque_aa/);
   expect(await s.reconcile(approval(s))).toMatchObject({status:"rejected",code:"CONFIRMATION_REQUIRED"});
  }
  expect(await count()).toBe(0);
  expect(sessions.find(s=>s.preview.source==="amazon")?.preview).toMatchObject({inputRows:4,groupedOrDuplicateRows:2,referenceRows:1,counts:{confirmed:1}});
  for(const s of sessions){
   expect(await s.confirm({...approval(s),owner:other})).toMatchObject({status:"rejected",code:"CONFIRMATION_MISMATCH"});
   expect(await s.confirm({...approval(s),month:"2026-10"})).toMatchObject({status:"rejected",code:"CONFIRMATION_MISMATCH"});
   expect(await s.confirm(approval(s))).toMatchObject({status:"applied",evidence:{revision:1,visibility:"current"}});
   expect(await s.reconcile(approval(s))).toMatchObject({status:"duplicate"});
  }
  expect(await count()).toBe(9);
  const accepted=await readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month});
  expect(accepted.slots).toEqual((await readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month})).slots);
  expect(accepted.slots).toHaveLength(9);
  expect((await readAcceptedLifeCapitalPeriod(db,other,asOf,now,{year:2026,month})).slots).toEqual([]);
 });
 it("explicit zero, partial/unknown, mismatch and closed month validation",async()=>{
  const empty=(coverage:"complete"|"partial"|"unknown",expectedCount:number|null):MonthlyImportInput=>({source:"golf",context:{...context,coverage,expectedCount},tables:{rounds:table(COUNT_HEADERS.golf.rounds,[])},decisions:[]});
  expect((await start(empty("complete",1)))).toMatchObject({status:"blocked",code:"COUNT_NOT_RECONCILED"});
  const zero=ready(await start(empty("complete",0)));
  expect(zero.preview.diff.metrics[0]).toMatchObject({before:null,after:0,coverage:"complete"});
  for(const coverage of ["partial","unknown"] as const){const s=ready(await start(empty(coverage,null)));expect(s.preview.diff.metrics[0]).toMatchObject({after:null,coverage:"unknown"})}
  const bad=household();expect(await start({...bad,monthly:table(HOUSEHOLD_MONTH_HEADERS,[{0:month,12:999}])})).toMatchObject({status:"blocked",code:"MONTH_NOT_RECONCILED"});
  expect(await start({...bad,context:{...context,month:asOf}})).toMatchObject({status:"blocked"});
  expect(await count()).toBe(0);
 });
 it("known first write uses three SQL, replay is exact and stale preview cannot overwrite",async()=>{
  let queries=0;const measured:LedgerDb={prepare(sql){queries++;return db.prepare(sql)}};
  const s=ready(await start(golf(),owner,measured)),rival=ready(await start(golf("opaque_bb")));
  queries=0;expect(await s.confirm(approval(s))).toMatchObject({status:"applied"});
  expect(queries).toBe(3);
  expect(await rival.confirm(approval(rival))).toMatchObject({status:"conflict",code:"STALE_REVISION"});
  expect(await s.confirm(approval(s))).toMatchObject({status:"duplicate"});
  const replay=ready(await start(golf()));expect(replay.status).toBe("duplicate");
  expect(await replay.confirm(approval(replay))).toMatchObject({status:"duplicate"});
  expect(await count()).toBe(1);
  console.log("LC4_IMPORT_FIRST_WRITE_SQL 3");
 });
 it("omitted confirmed event and implicit amount change blocked; exact correction with revised totals",async()=>{
  const first=ready(await start(golf()));await first.confirm(approval(first));
  expect(await start(golf("opaque_bb",2))).toMatchObject({status:"blocked",code:"SOURCE_REMOVAL_REQUIRES_RECONCILIATION"});
  const h=ready(await start(household()));const result=await h.confirm(approval(h));if(result.status!=="applied")throw Error("SEED_FAILED");
  expect(await start(household(1500,2))).toMatchObject({status:"blocked",code:"EXPLICIT_AMOUNT_CORRECTION_REQUIRED"});
  const revised=household(1500,2);
  const s=ready(await start({...revised,mutation:{operation:"correct_amount",source:"household",month,key:"opaque_expense",metric:"outflow_yen",expectedProjectionRevision:1,expectedReceiptDigest:result.evidence.digest,expectedClassificationRevision:1,oldYen:1200,newYen:1500,sourceAsOf:now,observedTotalYen:1500,expectedTotalYen:1500,reasonCode:"synthetic_reconciliation",authority:"owner_confirmed"}}));
  expect(s.preview.diff).toMatchObject({added:0,changed:1,removed:0,metrics:[{before:1200,after:1500,delta:300}]});
  expect(await s.confirm(approval(s))).toMatchObject({status:"applied",evidence:{revision:2}});
  expect(await h.reconcile(approval(h))).toMatchObject({status:"duplicate",evidence:{visibility:"superseded",currentRevision:2}});
  expect((await readProvenanceReceipt(db,owner,asOf,now,h.preview.commandId))?.numeric.metrics[0].value).toBe(1200);
 });
 it("caller changes after preview do not change confirmed command; lost ACK recovers same id",async()=>{
  const input=household();const faulty:LedgerDb={prepare(sql){const st=db.prepare(sql);if(!sql.startsWith("INSERT INTO life_capital_ledger"))return st;
   const wrap=(x:ReturnType<LedgerDb["prepare"]>):ReturnType<LedgerDb["prepare"]>=>({bind(...args:unknown[]){return wrap(x.bind(...args))},first<T>(){return x.first<T>()},all<T>(){return x.all<T>()},async run(){await x.run();throw Error("SYNTHETIC_ACK_LOST")}});
   return wrap(st)}};
  const s=ready(await start(input,owner,faulty));
  (input.detail.rows[0] as unknown[])[21]=9999;
  expect(await s.confirm(approval(s))).toMatchObject({status:"duplicate",evidence:{batchId:s.preview.commandId,revision:1}});
  expect(await s.reconcile(approval(s))).toMatchObject({status:"duplicate"});
  expect((await readProvenanceReceipt(db,owner,asOf,now,s.preview.commandId))?.numeric.metrics[0].value).toBe(1200);
  expect(await count()).toBe(1);
 });
 it("one-snapshot readback rejects tampered receipt and does not declare uncertain success",async()=>{
  let inserted=false;const corrupt=(v:unknown)=>typeof v==="object"&&v!==null&&"provenance_json" in v?{...v,provenance_json:"{}"}:v;
  const faulty:LedgerDb={prepare(sql){const st=db.prepare(sql);
   const wrap=(x:ReturnType<LedgerDb["prepare"]>):ReturnType<LedgerDb["prepare"]>=>({bind(...args:unknown[]){return wrap(x.bind(...args))},async first<T>(){const r=await x.first<T>();return inserted?corrupt(r) as T:r},async all<T>(){const r=await x.all<T>();return inserted?{results:r.results.map(v=>corrupt(v) as T)}:r},async run(){const r=await x.run();if(sql.startsWith("INSERT INTO life_capital_ledger"))inserted=true;return r}});
   return wrap(st)}};
  const s=ready(await start(golf(),owner,faulty));expect(await s.confirm(approval(s))).toMatchObject({status:"retryable_failure"});
  expect(await count()).toBe(1);
  const retry=ready(await start(golf()));expect(await retry.confirm(approval(retry))).toMatchObject({status:"duplicate",evidence:{revision:1}});
 });
 it("serializes all nine sources and reconstructs confirmation without a session",async()=>{
  const exported=await Promise.all(examples().map(input=>createImportBundleFromJson(JSON.stringify(input),asOf,now)));
  for(const raw of exported){
   expect(raw).not.toMatch(/raw-expense|raw-order|synthetic-shop|synthetic-course|注文番号|ラウンド日/);
   const p=await previewImportBundle(db,owner,asOf,now,raw);if(p.status==="blocked")throw Error(p.code);
   const basis=JSON.stringify(p.basis),d=p.basis.digest;
   expect(await executeImportBundle(db,owner,asOf,now,raw,basis,d,"receipt")).toMatchObject({status:"retryable_failure",code:"RECEIPT_NOT_FOUND"});
   expect(await executeImportBundle(db,owner,asOf,now,raw,basis,"0".repeat(64),"confirm")).toMatchObject({status:"rejected",code:"CONFIRMATION_MISMATCH"});
   expect(await executeImportBundle(db,other,asOf,now,raw,basis,d,"confirm")).toMatchObject({status:"rejected",code:"CONFIRMATION_MISMATCH"});
  }
  expect(await count()).toBe(0);
  for(const raw of exported){
   const p=await previewImportBundle(db,owner,asOf,now,raw);if(p.status==="blocked")throw Error(p.code);
   const basis=JSON.stringify(p.basis),d=p.basis.digest;
   expect(await executeImportBundle(db,owner,asOf,now,raw,basis,d,"confirm")).toMatchObject({status:"applied"});
   const restored=await previewImportBundle(db,owner,asOf,now,raw);expect(restored).toMatchObject({status:"duplicate",basis:p.basis});
   expect(await executeImportBundle(db,owner,asOf,now,raw,basis,d,"receipt")).toMatchObject({status:"duplicate"});
   expect(await executeImportBundle(db,owner,asOf,now,raw,basis,d,"confirm")).toMatchObject({status:"duplicate"});
  }
  expect(await count()).toBe(9);
  expect((await readAcceptedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month})).slots).toEqual((await readVerifiedLifeCapitalPeriod(db,owner,asOf,now,{year:2026,month})).slots);
 });
 it("rejects changed bundle, basis, header and stale revisions; exact old receipt survives newer revision",async()=>{
  const a=await createImportBundle(golf(),asOf,now),b=await createImportBundle(golf("opaque_bb"),asOf,now);
  const pa=await previewImportBundle(db,owner,asOf,now,a),pb=await previewImportBundle(db,owner,asOf,now,b);
  if(pa.status==="blocked"||pb.status==="blocked")throw Error("PREVIEW_FAILED");
  const basis=JSON.stringify(pa.basis),d=pa.basis.digest;
  expect(await executeImportBundle(db,owner,asOf,now,b,basis,d,"confirm")).toMatchObject({status:"rejected",code:"CONFIRMATION_MISMATCH"});
  const tampered=JSON.parse(a);tampered.body.headerVersion="unknown";
  expect(await previewImportBundle(db,owner,asOf,now,JSON.stringify(tampered))).toMatchObject({status:"blocked",code:"INVALID_IMPORT_BUNDLE"});
  expect(await previewImportBundle(db,owner,asOf,now,"x".repeat(IMPORT_BUNDLE_MAX_BYTES+1))).toMatchObject({status:"blocked",code:"IMPORT_TOO_LARGE"});
  const t=JSON.parse(basis);t.body.expectedRevision=1;
  expect(await executeImportBundle(db,owner,asOf,now,a,JSON.stringify(t),d,"confirm")).toMatchObject({status:"rejected",code:"CONFIRMATION_MISMATCH"});
  expect(await executeImportBundle(db,owner,asOf,now,a,basis,d,"confirm")).toMatchObject({status:"applied"});
  expect(await executeImportBundle(db,owner,asOf,now,b,JSON.stringify(pb.basis),pb.basis.digest,"confirm")).toMatchObject({status:"conflict",code:"STALE_REVISION"});
  const later=await createImportBundle(golf("opaque_aa",2),asOf,now);
  const pl=await previewImportBundle(db,owner,asOf,now,later);if(pl.status==="blocked")throw Error(pl.code);
  expect(pl.basis.body.priorReceiptDigest).toMatch(/^[a-f0-9]{64}$/);
  expect(await executeImportBundle(db,owner,asOf,now,later,JSON.stringify(pl.basis),pl.basis.digest,"confirm")).toMatchObject({status:"applied",evidence:{revision:2}});
  expect(await executeImportBundle(db,owner,asOf,now,a,basis,d,"receipt")).toMatchObject({status:"duplicate",evidence:{visibility:"superseded",currentRevision:2}});
  expect(await count()).toBe(2);
 });
 it("restored bundle recovers lost ACK by exact ID, without a process-local approval flag",async()=>{
  const raw=await createImportBundle(household(),asOf,now);
  const p=await previewImportBundle(db,owner,asOf,now,raw);if(p.status==="blocked")throw Error(p.code);
  const faulty:LedgerDb={prepare(sql){const st=db.prepare(sql);if(!sql.startsWith("INSERT INTO life_capital_ledger"))return st;
   const wrap=(x:ReturnType<LedgerDb["prepare"]>):ReturnType<LedgerDb["prepare"]>=>({bind(...args:unknown[]){return wrap(x.bind(...args))},first<T>(){return x.first<T>()},all<T>(){return x.all<T>()},async run(){await x.run();throw Error("SYNTHETIC_ACK_LOST")}});
   return wrap(st)}};
  const basis=JSON.stringify(p.basis);
  expect(await executeImportBundle(faulty,owner,asOf,now,raw,basis,p.basis.digest,"confirm")).toMatchObject({status:"duplicate",evidence:{batchId:p.preview.commandId}});
  expect(await executeImportBundle(db,owner,asOf,now,raw,basis,p.basis.digest,"receipt")).toMatchObject({status:"duplicate"});
  expect(await count()).toBe(1);
 });

 it("checks a portable expected receipt without reloading a source bundle or writing",async()=>{
  const raw=await createImportBundle(golf(),asOf,now),p=await previewImportBundle(db,owner,asOf,now,raw);
  if(p.status==="blocked")throw Error(p.code);
  const locator=JSON.parse(JSON.stringify(p.receiptLocator));
  expect(Object.keys(locator)).toEqual(["version","source","month","batchId","receiptDigest"]);
  expect(await lookupAcceptedReceipt(db,owner,asOf,now,locator)).toMatchObject({status:"not_found"});
  expect(await count()).toBe(0);
  const result=await executeImportBundle(db,owner,asOf,now,raw,JSON.stringify(p.basis),p.basis.digest,"confirm");
  expect(result).toMatchObject({status:"applied",evidence:{digest:locator.receiptDigest}});
  let reads=0;const readOnly:LedgerDb={prepare(sql){reads++;expect(sql).toMatch(/^WITH current_row AS /);return db.prepare(sql)}};
  expect(await lookupAcceptedReceipt(readOnly,owner,asOf,now,locator)).toMatchObject({status:"verified",revision:1,currentRevision:1,visibility:"current"});
  expect(reads).toBe(1);
  expect(await lookupAcceptedReceipt(db,other,asOf,now,locator)).toMatchObject({status:"not_found"});
  expect(await lookupAcceptedReceipt(db,owner,asOf,now,{...locator,receiptDigest:"0".repeat(64)})).toMatchObject({status:"mismatch"});
  expect(await lookupAcceptedReceipt(db,owner,asOf,now,{...locator,source:"uber"})).toMatchObject({status:"unavailable"});
  expect(await lookupAcceptedReceipt(db,owner,asOf,now,{...locator,month:asOf})).toMatchObject({status:"rejected"});
  expect(await lookupAcceptedReceipt(db,owner,asOf,now,{...locator,owner})).toMatchObject({status:"rejected"});
  const later=await createImportBundle(golf("opaque_aa",2),asOf,now),pl=await previewImportBundle(db,owner,asOf,now,later);
  if(pl.status==="blocked")throw Error(pl.code);
  expect(await executeImportBundle(db,owner,asOf,now,later,JSON.stringify(pl.basis),pl.basis.digest,"confirm")).toMatchObject({status:"applied",evidence:{digest:pl.receiptLocator.receiptDigest}});
  expect(await lookupAcceptedReceipt(db,owner,asOf,now,locator)).toMatchObject({status:"verified",revision:1,currentRevision:2,visibility:"superseded"});
  expect(await lookupAcceptedReceipt({prepare(){throw Error("DB unavailable")}},owner,asOf,now,locator)).toMatchObject({status:"unavailable"});
  expect(await count()).toBe(2);
 });


 it("non-MCP browser supports every reviewed source, exact approval, independent receipt and bounded period",async()=>{
  const request=(action:string,data?:unknown,c=config,who=owner,more:Record<string,string>={})=>handleLifeCapitalBrowser(new Request(origin+LC_BROWSER_PREFIX+action,{method:data===undefined?"GET":"POST",headers:{"Sec-Fetch-Site":"same-origin","X-Life-Log-Intent":"life-capital-browser-v1",Origin:origin,"Content-Type":"application/json",...more},...(data===undefined?{}:{body:JSON.stringify(data)})}),db,who,c,Date.parse(now));
  const bundle=await createImportBundle(golf(),asOf,now);
  expect((await request("preview",{bundle},{...config,read:"false"})).status).toBe(403);
  expect((await request("preview",{bundle},config,"other")).status).toBe(403);
  expect((await request("preview",{bundle},config,owner,{Origin:"https://wrong.example"})).status).toBe(403);
  expect((await request("period?year=2026&month=2026-12")).status).toBe(400);
  expect((await request("period?year=2026&year=2025")).status).toBe(400);
  for(const input of examples()){
   const raw=await createImportBundle(input,asOf,now),p=await (await request("preview",{bundle:raw})).json();
   expect(p.status).toBe("ready");
   const confirm={bundle:raw,basis:p.basis,acceptDigest:p.basis.digest,confirmed:true,mapRetained:true,locatorRetained:true};
   expect((await request("confirm",confirm,{...config,write:"false"})).status).toBe(403);
   expect((await request("confirm",{...confirm,mapRetained:false})).status).toBe(400);
   expect(await (await request("confirm",confirm)).json()).toMatchObject({status:"verified",receipt:{source:input.source,month,revision:1,visibility:"current"}});
   expect(await (await request("receipt",{locator:p.receiptLocator},{...config,write:"false"})).json()).toMatchObject({status:"verified",source:input.source,month});
  }
  expect(await count()).toBe(9);
  const model=await (await request("period?year=2026&month=2026-11")).json();expect(model.slots).toHaveLength(9);expect(model.evidence.selectedRows).toBe(9);
  const p=await (await request("preview",{bundle})).json();expect(p.status).toBe("duplicate");
  expect(await count()).toBe(9);
 });

 it("API First: all nine sources, authenticated period, approved create/correct and independent receipt",async()=>{
  const apiConfig={...mcpConfig,domainRead:"true",domainWrite:"true"};
  const request=(action:string,data?:unknown,headers:Record<string,string>={Authorization:"Bearer "+serviceKey})=>new Request(origin+LIFE_CAPITAL_API_PREFIX+action,{method:data===undefined?"GET":"POST",headers:{"Content-Type":"application/json",...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});
  const api=(action:string,data?:unknown,headers?:Record<string,string>,c=apiConfig)=>handleLifeCapitalApi(request(action,data,headers),db,c,Date.parse(now));
  const approvalHeaders={...ownerHeaders,"X-Life-Log-Intent":"life-capital-api-v1"};
  const raw=await createImportBundle(golf(),asOf,now);
  expect((await api("preview",{bundle:raw},{})).status).toBe(403);
  expect((await api("preview",{bundle:raw},undefined,{...apiConfig,read:"false"})).status).toBe(403);
  expect((await api("period?year=2026&year=2025")).status).toBe(400);
  expect((await createHandler(async()=>null).fetch(request("period?year=2026"),{DB:db} as never)).status).toBe(403);
  const hash=await activateTestSession();
  try{
   const locators:unknown[]=[];
   for(const input of examples()){
    const bundle=await createImportBundle(input,asOf,now);
    const p=await (await api("preview",{bundle})).json();
    expect(p).toMatchObject({status:"ready",preview:{source:input.source,month}});
    const a={bundle,basisDigest:p.basisDigest,confirmed:true,mapRetained:true,locatorRetained:true};
    expect((await api("approve",a)).status).toBe(403);
    const grant=await (await api("approve",a,approvalHeaders)).json();
    expect(grant.status).toBe("approved");
    const command={bundle,operationRef:p.operationRef,basisDigest:p.basisDigest,approvalRef:grant.approvalRef};
    expect((await api("confirm",{...command,approvalRef:"bad"})).status).toBe(403);
    expect(await (await api("confirm",command)).json()).toMatchObject({status:"verified",receipt:{source:input.source,revision:1}});
    expect((await api("confirm",command)).status).toBe(409);
    expect(await (await api("receipt",{locator:p.receiptLocator})).json()).toMatchObject({status:"verified",revision:1});
    locators.push(p.receiptLocator);
   }
   expect(await count()).toBe(9);
   expect((await (await api("period?year=2026&month=2026-11")).json()).slots).toHaveLength(9);
   const correction=await createImportBundle(household(1500,2),asOf,now);
   const p=await (await api("preview",{bundle:correction})).json();
   expect(p).toMatchObject({status:"ready",preview:{diff:{expectedRevision:1}}});
   const a=await (await api("approve",{bundle:correction,basisDigest:p.basisDigest,confirmed:true,mapRetained:true,locatorRetained:true},approvalHeaders)).json();
   expect(a.status).toBe("approved");
   const c={bundle:correction,operationRef:p.operationRef,basisDigest:p.basisDigest,approvalRef:a.approvalRef};
   expect(await (await api("confirm",c)).json()).toMatchObject({status:"verified",receipt:{source:"household",revision:2}});
   expect(await (await api("receipt",{locator:locators[0]})).json()).toMatchObject({status:"verified",revision:1,currentRevision:2,visibility:"superseded"});
   expect(await count()).toBe(10);
  }finally{await removeTestSession(hash)}
 });
});

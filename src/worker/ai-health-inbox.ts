import {applyHealthCommand,approveHealthCommand,decodeHealthCommand,healthCommandDigest,reviewHealthCommand,healthScopeAllowed,readHealthReceipt,COMMAND_HEADERS,type HealthCommand,type HealthDb,type HealthScope} from "./ai-health-commands";
import {requestSyntheticGoogleToken,GOOGLE_TOKEN_ENDPOINT,type ServiceIdentity} from "./ai-google-auth";
const LIMIT=500,NEW_LIMIT=10,MAX_BYTES=512*1024;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
const empty=(v:unknown)=>v===null||v==="";
const resultHeaders=["contract_version","command_id","payload_digest","state","record_key","committed_at_utc","last_checked_at_utc","error_code"];
type InboxRow={command_id:string;workbook_id:string;payload_digest:string;command_json:string;requested_at_ms:number;first_seen_ms:number;blocked:number};
type ReceiptRow={command_id:string;payload_digest:string;record_key:string;committed_at:string};
export type InboxItem={command:HealthCommand;digest:string};
const cols="command_id,workbook_id,payload_digest,command_json,requested_at_ms,first_seen_ms,blocked";
const cutoff=(s:HealthScope,now:number)=>Math.max(s.pauseCutoffMs,now-86400000);
const canonicalCells=(c:HealthCommand)=>["ai-sheets-v1",c.id,c.requestedAt,c.operation,"manual_"+c.kind,c.target,c.expected,JSON.stringify(c.payload),"chatgpt_sheets"];
async function decodeStored(r:InboxRow,scope:HealthScope,now:number):Promise<InboxItem|null>{
 if(r.workbook_id!==scope.spreadsheetId||r.blocked!==0||r.first_seen_ms<cutoff(scope,now)||r.requested_at_ms<cutoff(scope,now))return null;
 const raw:unknown=JSON.parse(r.command_json);
 if(!Array.isArray(raw))throw Error("INBOX_CORRUPT");
 const command=decodeHealthCommand(COMMAND_HEADERS,raw,now);
 if(!command||command.id!==r.command_id||Date.parse(command.requestedAt)!==r.requested_at_ms||await healthCommandDigest(command)!==r.payload_digest||JSON.stringify(canonicalCells(command))!==r.command_json)throw Error("INBOX_CORRUPT");
 return {command,digest:r.payload_digest};
}
async function allInbox(db:HealthDb,scope:HealthScope){
 const r=(await db.prepare("SELECT "+cols+" FROM sync_health_inbox WHERE owner_id='owner' AND workbook_id=? ORDER BY first_seen_ms,command_id LIMIT ?").bind(scope.spreadsheetId,LIMIT+1).all<InboxRow>()).results;
 if(r.length>LIMIT)throw Error("INBOX_LIMIT");return r;
}
/** The full bounded Commands tab must be read before staging; never silently truncate. */
export async function stageHealthInbox(db:HealthDb,scope:HealthScope,workbook:string,matrix:unknown,now=Date.now()){
 if(!healthScopeAllowed(scope,workbook,now)||!Array.isArray(matrix)||matrix.length<1||matrix.length>LIMIT+1||JSON.stringify(matrix[0])!==JSON.stringify(COMMAND_HEADERS))throw Error("COMMANDS_LAYOUT");
 const seen=new Map<string,unknown[][]>();let invalid=0;
 for(const v of matrix.slice(1)){
  if(!Array.isArray(v)||v.length>9)throw Error("COMMANDS_LAYOUT");
  const cells=Array.from({length:9},(_,i)=>v[i]??null);
  if(cells.every(empty))continue;
  const id=cells[1];if(typeof id!=="string"||!UUID.test(id)){invalid++;continue}
  const a=seen.get(id)??[];a.push(cells);seen.set(id,a);
 }
 const existing=await allInbox(db,scope),byId=new Map(existing.map(r=>[r.command_id,r]));
 let staged=0,blocked=0,deferred=0;
 const statements:ReturnType<ReturnType<HealthDb["prepare"]>["bind"]>[]=[];
 for(const r of existing){
  if(r.blocked!==0||r.first_seen_ms<cutoff(scope,now)||r.requested_at_ms<cutoff(scope,now))continue;
  const rows=seen.get(r.command_id),c=rows?.length===1?decodeHealthCommand(COMMAND_HEADERS,rows[0],now):null;
  if(!c||await healthCommandDigest(c)!==r.payload_digest){
   blocked++;statements.push(db.prepare("UPDATE sync_health_inbox SET blocked=1 WHERE owner_id='owner' AND workbook_id=? AND command_id=? AND payload_digest=?").bind(workbook,r.command_id,r.payload_digest));
  }
 }
 for(const [id,rows] of seen){
  if(byId.has(id))continue;
  const c=rows.length===1?decodeHealthCommand(COMMAND_HEADERS,rows[0],now):null;
  if(!c||Date.parse(c.requestedAt)<cutoff(scope,now)){invalid++;continue}
  if(staged>=NEW_LIMIT||existing.length+staged>=LIMIT){deferred++;continue}
  const digest=await healthCommandDigest(c);
  statements.push(db.prepare("INSERT INTO sync_health_inbox(owner_id,command_id,workbook_id,payload_digest,command_json,requested_at_ms,first_seen_ms) VALUES('owner',?,?,?,?,?,?) ON CONFLICT(owner_id,command_id) DO UPDATE SET blocked=1 WHERE payload_digest<>excluded.payload_digest OR workbook_id<>excluded.workbook_id").bind(id,workbook,digest,JSON.stringify(canonicalCells(c)),Date.parse(c.requestedAt),now));staged++;
 }
 // Small bounded chunks. Each row is independently staged; no business write.
 for(let i=0;i<statements.length;i+=25)await db.batch(statements.slice(i,i+25));
 return {stagedCandidates:staged,blocked,invalid,deferred};
}
export async function pendingHealthInbox(db:HealthDb,scope:HealthScope,now=Date.now()){
 if(!healthScopeAllowed(scope,scope.spreadsheetId,now))throw Error("SCOPE");
 const rows=(await db.prepare("SELECT "+cols+" FROM sync_health_inbox i WHERE owner_id='owner' AND workbook_id=? AND blocked=0 AND requested_at_ms>=? AND first_seen_ms>=? AND NOT EXISTS(SELECT 1 FROM sync_command_ledger l WHERE l.owner_id=i.owner_id AND l.command_id=i.command_id) ORDER BY first_seen_ms,command_id LIMIT 11").bind(scope.spreadsheetId,cutoff(scope,now),cutoff(scope,now)).all<InboxRow>()).results;
 const pending=[];for(const r of rows.slice(0,10)){const c=await decodeStored(r,scope,now);if(c)pending.push({...c,review:await reviewHealthCommand(db,c.command,now)})}
 const receipts=(await db.prepare("SELECT l.command_id,l.payload_digest,l.record_key,l.committed_at FROM sync_command_ledger l JOIN sync_health_inbox i ON i.owner_id=l.owner_id AND i.command_id=l.command_id WHERE l.owner_id='owner' AND i.workbook_id=? ORDER BY l.committed_at DESC,l.command_id LIMIT 30").bind(scope.spreadsheetId).all<ReceiptRow>()).results;
 return {pending,more:rows.length>10,receipts};
}
const markConflict=async(db:HealthDb,scope:HealthScope,id:string,digest:string)=>db.prepare("UPDATE sync_health_inbox SET blocked=1 WHERE owner_id='owner' AND workbook_id=? AND command_id=? AND payload_digest=? AND NOT EXISTS(SELECT 1 FROM sync_command_ledger WHERE owner_id='owner' AND command_id=?)").bind(scope.spreadsheetId,id,digest,id).run();
export async function confirmHealthInbox(db:HealthDb,scope:HealthScope,session:string,id:string,digest:string,now=Date.now()){
 if(!healthScopeAllowed(scope,scope.spreadsheetId,now)||!UUID.test(id)||!HEX.test(digest))return {status:"rejected" as const,code:"REQUEST"};
 const stored=await db.prepare("SELECT "+cols+" FROM sync_health_inbox WHERE owner_id='owner' AND command_id=? AND workbook_id=?").bind(id,scope.spreadsheetId).first<InboxRow>();
 if(!stored||stored.payload_digest!==digest)return {status:"conflict" as const,code:"INBOX_CHANGED"};
 const prior=await readHealthReceipt(db,session,id,digest,now);if(prior)return {status:"duplicate" as const,receipt:prior};
 const p=await decodeStored(stored,scope,now);if(!p)return {status:"conflict" as const,code:"INBOX_EXPIRED_OR_BLOCKED"};
 const cells=canonicalCells(p.command),s={...scope,requireStaged:true};
 if(!await approveHealthCommand(db,s,s.spreadsheetId,COMMAND_HEADERS,cells,session,digest,now))return {status:"rejected" as const,code:"CONSENT_REQUIRED"};
 const r=await applyHealthCommand(db,s,s.spreadsheetId,COMMAND_HEADERS,cells,now);
 if(r.status==="conflict")await markConflict(db,s,id,digest);
 return r;
}
async function recoverApproved(db:HealthDb,scope:HealthScope,now:number){
 const rows=(await db.prepare("SELECT "+cols.split(",").map(k=>"i."+k).join(",")+" FROM sync_health_inbox i JOIN sync_health_approvals a ON a.owner_id=i.owner_id AND a.command_id=i.command_id AND a.payload_digest=i.payload_digest AND a.workbook_id=i.workbook_id WHERE i.owner_id='owner' AND i.workbook_id=? AND i.blocked=0 AND i.requested_at_ms>=? AND i.first_seen_ms>=? AND a.expires_at>? ORDER BY i.first_seen_ms,i.command_id LIMIT 10").bind(scope.spreadsheetId,cutoff(scope,now),cutoff(scope,now),Math.floor(now/1000)).all<InboxRow>()).results;
 for(const r of rows){
  const p=await decodeStored(r,scope,now);if(!p)continue;
  const result=await applyHealthCommand(db,{...scope,requireStaged:true},scope.spreadsheetId,COMMAND_HEADERS,canonicalCells(p.command),now);
  if(result.status==="conflict")await markConflict(db,scope,r.command_id,r.payload_digest);
 }
}
async function resultMatrix(db:HealthDb,scope:HealthScope,now:number){
 const inbox=await allInbox(db,scope),receipts=(await db.prepare("SELECT l.command_id,l.payload_digest,l.record_key,l.committed_at FROM sync_command_ledger l JOIN sync_health_inbox i ON i.owner_id=l.owner_id AND i.command_id=l.command_id WHERE l.owner_id='owner' AND i.workbook_id=? ORDER BY l.committed_at,l.command_id LIMIT ?").bind(scope.spreadsheetId,LIMIT+1).all<ReceiptRow>()).results;
 if(receipts.length>LIMIT)throw Error("RESULTS_LIMIT");
 const byId=new Map(receipts.map(r=>[r.command_id,r])),at=new Date(now).toISOString();
 return [resultHeaders,...inbox.map(r=>{
  const x=byId.get(r.command_id);if(x?.payload_digest===r.payload_digest)return ["ai-sheets-v1",r.command_id,r.payload_digest,"applied",x.record_key,x.committed_at,at,""];
  const expired=r.first_seen_ms<cutoff(scope,now)||r.requested_at_ms<cutoff(scope,now);
  return ["ai-sheets-v1",r.command_id,r.payload_digest,r.blocked?"conflict":expired?"rejected":"queued","","",at,r.blocked?"INBOX_OR_SOURCE_CONFLICT":expired?"COMMAND_EXPIRED":""];
 })];
}
export type HealthSheetLayout={commandsId:number;resultsId:number;resultsRows:number};
const root="https://sheets.googleapis.com/v4/spreadsheets/";
async function boundedJson(r:Response,max=MAX_BYTES):Promise<unknown>{
 if(!r.ok)throw Error("GOOGLE_UNAVAILABLE");
 const stream=r.body?.getReader();if(!stream)throw Error("GOOGLE_BODY");
 let n=0;const chunks:Uint8Array[]=[];
 try{for(;;){const x=await stream.read();if(x.done)break;n+=x.value.byteLength;if(n>max){await stream.cancel();throw Error("GOOGLE_BODY_LIMIT")}chunks.push(x.value)}}finally{stream.releaseLock()}
 const bytes=new Uint8Array(n);let pos=0;for(const x of chunks){bytes.set(x,pos);pos+=x.length}
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
}
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
export type ResultsControl={beforePublish:(digest:string)=>Promise<void>;reconcileDigest?:string};
const matrixDigest=async(v:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(v)))),b=>b.toString(16).padStart(2,"0")).join("");
const normalizeResults=(rows:unknown[],capacity:number)=>{
 if(rows.length<1||rows.length>capacity)throw Error("RESULTS_LAYOUT");
 return rows.map(row=>{if(!Array.isArray(row)||row.length>8||row.some(v=>v!==null&&typeof v!=="string"))throw Error("RESULTS_LAYOUT");return Array.from({length:8},(_,i)=>row[i]??"")});
};
const record=(x:unknown):Record<string,unknown>=>{if(!x||typeof x!=="object"||Array.isArray(x))throw Error("GOOGLE_SCHEMA");return x as Record<string,unknown>};
/** Explicit server-side entrypoint, not wired to Cron or public routes. Real Google REST protocol; fetch injected for offline tests. */
export async function syncHealthInbox(db:HealthDb,scope:HealthScope,layout:HealthSheetLayout,identity:ServiceIdentity,fetcher:Fetcher,now=Date.now(),control?:ResultsControl){
 let phase:"preflight"|"staging"|"publication"="preflight";
 try{
  if(!healthScopeAllowed(scope,scope.spreadsheetId,now)||!Number.isSafeInteger(layout.commandsId)||layout.commandsId<0||!Number.isSafeInteger(layout.resultsId)||layout.resultsId<0||layout.commandsId===layout.resultsId||!Number.isSafeInteger(layout.resultsRows)||layout.resultsRows<2||layout.resultsRows>LIMIT+1)throw Error("SCOPE_LAYOUT");
  const token=await requestSyntheticGoogleToken(identity,{async exchange(req){
   if(req.endpoint!==GOOGLE_TOKEN_ENDPOINT)throw Error("TOKEN_ENDPOINT");
   const r=await fetcher(req.endpoint,{method:"POST",headers:{"Content-Type":req.contentType},body:req.body,redirect:"error",signal:AbortSignal.timeout(10000)});
   return {status:r.status,json:r.ok?await boundedJson(r,16384):null};
  }},now);
  const base=root+scope.spreadsheetId,auth={Authorization:"Bearer "+token.accessToken};
  async function get(path:string){return record(await boundedJson(await fetcher(base+path,{headers:auth,redirect:"error",signal:AbortSignal.timeout(10000)})))}
  const meta=await get("?fields=spreadsheetId,sheets(properties(sheetId,title,sheetType,gridProperties(rowCount,columnCount)))");
  if(meta.spreadsheetId!==scope.spreadsheetId||!Array.isArray(meta.sheets)||meta.sheets.length>50)throw Error("WORKBOOK_LAYOUT");
  const sheets=meta.sheets.map(x=>record(record(x).properties));
  const commands=sheets.filter(x=>x.title==="Commands"),results=sheets.filter(x=>x.title==="Results");
  if(commands.length!==1||results.length!==1||commands[0].sheetId!==layout.commandsId||results[0].sheetId!==layout.resultsId||commands[0].sheetType!=="GRID"||results[0].sheetType!=="GRID"||Number(record(commands[0].gridProperties).columnCount)<9||record(results[0].gridProperties).rowCount!==layout.resultsRows||Number(record(results[0].gridProperties).columnCount)<8)throw Error("WORKBOOK_LAYOUT");
  const getValues=async(tab:"Commands"|"Results",col:string)=>{
   const r=await get("/values/"+encodeURIComponent(tab+"!A:"+col)+"?majorDimension=ROWS&valueRenderOption=FORMULA");
   if(r.majorDimension!=="ROWS"||!Array.isArray(r.values)||r.values.length>LIMIT+1||typeof r.range!=="string"||!r.range.startsWith(tab+"!"))throw Error("VALUES_LAYOUT");
   return r.values;
  };
  const existing=await getValues("Results","H");
  if(JSON.stringify(existing[0])!==JSON.stringify(resultHeaders))throw Error("RESULTS_LAYOUT");
  if(control?.reconcileDigest!==undefined){
   phase="publication";
   if(!HEX.test(control.reconcileDigest)||await matrixDigest(normalizeResults(existing,layout.resultsRows))!==control.reconcileDigest)throw Error("RESULTS_UNVERIFIED");
   return {status:"sheet_copy_verified" as const,stage:null,authority:"sheet-copy-only" as const};
  }
  const input=await getValues("Commands","I");
  phase="staging";
  const stage=await stageHealthInbox(db,{...scope,requireStaged:true},scope.spreadsheetId,input,now);
  await recoverApproved(db,scope,now);
  const matrix=await resultMatrix(db,scope,now);
  if(matrix.length>layout.resultsRows)throw Error("RESULTS_CAPACITY");
  phase="publication";
  const body={requests:[{updateCells:{range:{sheetId:layout.resultsId,startRowIndex:0,endRowIndex:layout.resultsRows,startColumnIndex:0,endColumnIndex:8},rows:matrix.map(row=>({values:row.map(v=>v===""?{}:{userEnteredValue:{stringValue:v}})})),fields:"userEnteredValue"}}]};
  const encoded=JSON.stringify(body);if(new TextEncoder().encode(encoded).length>2_000_000)throw Error("RESULTS_BODY_LIMIT");
  if(control)await control.beforePublish(await matrixDigest(matrix));
  const r=await fetcher(base+":batchUpdate",{method:"POST",headers:{...auth,"Content-Type":"application/json"},body:encoded,redirect:"error",signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error("RESULTS_UNVERIFIED");
  const readback=await getValues("Results","H");
  const normalized=normalizeResults(readback,layout.resultsRows);
  if(JSON.stringify(normalized)!==JSON.stringify(matrix))throw Error("RESULTS_UNVERIFIED");
  return {status:"sheet_copy_verified" as const,stage,authority:"sheet-copy-only" as const};
 }catch{return {status:phase==="preflight"?"rejected" as const:"unknown" as const,phase,authority:"sheet-copy-only" as const}}
}

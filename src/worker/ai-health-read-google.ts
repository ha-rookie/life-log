import {HEADERS,READ_TABS,INITIAL_DAILY_PROFILE,type Tab,type Layout,type Matrix,type Cell} from "./ai-sheet-snapshot";
import {GOOGLE_TOKEN_ENDPOINT,requestSyntheticGoogleToken,type TokenTransport,type TokenExchangeRequest} from "./ai-google-auth";
import {operationalDaily,SHEETS_BATCH_ENDPOINT,type ScheduledReadContext,type OperationalAuthority,type OperationalCoordinationPort,type InjectedSheetGateway,type SheetSubmit} from "./ai-sync-scheduled";
import {healthScopeAllowed,type HealthScope} from "./ai-health-commands";
type Fetcher=(url:string,init?:RequestInit)=>Promise<Response>;
type Input=Omit<ScheduledReadContext,"sheet"|"tokenTransport"|"pause">;
const TABS:readonly Tab[]=[...READ_TABS,"Sync_Status","Meta"];
const MAX_RESPONSE=2_000_000;
const record=(x:unknown):Record<string,unknown>=>{if(!x||typeof x!=="object"||Array.isArray(x))throw Error("GOOGLE_SCHEMA");return x as Record<string,unknown>};
async function boundedJson(r:Response,cap=MAX_RESPONSE):Promise<unknown>{
 if(!r.ok||!r.body)throw Error("GOOGLE_UNAVAILABLE");
 const reader=r.body.getReader(),chunks:Uint8Array[]=[];let n=0;
 try{for(;;){const v=await reader.read();if(v.done)break;n+=v.value.byteLength;if(n>cap){await reader.cancel();throw Error("RESPONSE_LIMIT")}chunks.push(v.value)}}finally{reader.releaseLock()}
 const bytes=new Uint8Array(n);let i=0;for(const v of chunks){bytes.set(v,i);i+=v.length}
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
}
function checkedLayout(raw:Layout):Layout{
 const ly=structuredClone(raw),ids=new Set<number>();
 if(Object.keys(ly).length!==TABS.length)throw Error("LAYOUT");
 for(const t of TABS){
  const p=ly[t];if(!p||!Number.isSafeInteger(p.sheetId)||p.sheetId<0||ids.has(p.sheetId)||!Number.isSafeInteger(p.rowCapacity)||p.rowCapacity<2||p.rowCapacity>10001||!Number.isSafeInteger(p.columnCapacity)||p.columnCapacity<HEADERS[t].length||p.columnCapacity>18278)throw Error("LAYOUT");
  ids.add(p.sheetId);
 }
 return ly;
}
function a1(t:Tab,ly:Layout){return t+"!A1:"+String.fromCharCode(64+HEADERS[t].length)+ly[t].rowCapacity}
function matrix(v:unknown,t:Tab,ly:Layout):Matrix{
 const r=record(v),range=a1(t,ly),quoted="'"+t+"'"+range.slice(t.length),width=HEADERS[t].length;
 if(r.range!==range&&r.range!==quoted||r.majorDimension!=="ROWS"||!Array.isArray(r.values)||r.values.length>ly[t].rowCapacity)throw Error("VALUES_LAYOUT");
 return r.values.map((row:unknown)=>{
  if(!Array.isArray(row)||row.length>width)throw Error("ROW_WIDTH");
  return Array.from({length:width},(_,i):Cell=>{
   const x:unknown=row[i];if(x===undefined||x===null)return t==="Meta"||t==="Sync_Status"?"":null;
   if(typeof x==="string"||typeof x==="number"&&Number.isFinite(x))return x;throw Error("CELL");
  });
 });
}
function validateBatch(req:SheetSubmit,ly:Layout){
 if(!Array.isArray(req.body.requests)||req.body.requests.length!==TABS.length||Object.keys(req.body).length!==1)throw Error("BATCH");
 for(let i=0;i<TABS.length;i++){
  const t=TABS[i],r=req.body.requests[i],u=r.updateCells,range=u.range;
  if(Object.keys(r).length!==1||Object.keys(u).length!==3||u.fields!=="userEnteredValue"||Object.keys(range).length!==5||range.sheetId!==ly[t].sheetId||range.startRowIndex!==0||range.endRowIndex!==ly[t].rowCapacity||range.startColumnIndex!==0||range.endColumnIndex!==HEADERS[t].length||u.rows.length>ly[t].rowCapacity)throw Error("BATCH_SCOPE");
  for(const row of u.rows){
   if(Object.keys(row).length!==1||row.values.length!==HEADERS[t].length)throw Error("BATCH_ROW");
   for(const cell of row.values){
    const c=record(cell);if(!Object.keys(c).length)continue;
    if(Object.keys(c).length!==1)throw Error("BATCH_CELL");const val=record(c.userEnteredValue);
    if(Object.keys(val).length!==1||!(typeof val.stringValue==="string"&&!/^\s*[=+@-]/u.test(val.stringValue)||typeof val.numberValue==="number"&&Number.isFinite(val.numberValue)))throw Error("BATCH_CELL");
   }
  }
 }
}
function transport(c:Input,ly:Layout,fetcher:Fetcher){
 const base=SHEETS_BATCH_ENDPOINT+c.spreadsheetId;
 let httpRequests=0,exchangeBody:string|undefined,exchangeResult:Promise<{status:number;json:unknown}>|undefined,token:Promise<string>|undefined,metadata:Promise<void>|undefined;
 async function http(url:string,init:RequestInit,timeout=10000){
  if(++httpRequests>26)throw Error("HTTP_BUDGET");
  return fetcher(url,{...init,redirect:"error",signal:AbortSignal.timeout(timeout)});
 }
 const exchange:TokenTransport={exchange(req:TokenExchangeRequest){
  if(req.endpoint!==GOOGLE_TOKEN_ENDPOINT||req.contentType!=="application/x-www-form-urlencoded")throw Error("TOKEN_ENDPOINT");
  if(exchangeResult){if(exchangeBody!==req.body)throw Error("TOKEN_CHANGED");return exchangeResult}
  exchangeBody=req.body;
  exchangeResult=(async()=>{const r=await http(GOOGLE_TOKEN_ENDPOINT,{method:"POST",headers:{"Content-Type":req.contentType},body:req.body});
   return {status:r.status,json:r.ok?await boundedJson(r,16384):null};
  })();
  return exchangeResult;
 }};
 const access=()=>token??=(async()=>{const v=await requestSyntheticGoogleToken(c.identity,exchange,c.trustedNowMs);if(v.expiresAtMs<=c.trustedNowMs+60000)throw Error("SHORT_TOKEN");return "Bearer "+v.accessToken})();
 async function get(path:string){return boundedJson(await http(base+path,{method:"GET",headers:{Authorization:await access()}}))}
 const checkMeta=()=>metadata??=(async()=>{
  const r=record(await get("?fields=spreadsheetId,sheets(properties(sheetId,title,sheetType,gridProperties(rowCount,columnCount)))"));
  if(r.spreadsheetId!==c.spreadsheetId||!Array.isArray(r.sheets)||r.sheets.length>50)throw Error("WORKBOOK_LAYOUT");
  const sheets=r.sheets.map(x=>record(record(x).properties));
  for(const t of TABS){
   const matches=sheets.filter(x=>x.title===t);if(matches.length!==1)throw Error("WORKBOOK_LAYOUT");
   const x=matches[0],g=record(x.gridProperties),p=ly[t];
   if(x.sheetId!==p.sheetId||sheets.filter(s=>s.sheetId===p.sheetId).length!==1||x.sheetType!=="GRID"||g.rowCount!==p.rowCapacity||g.columnCount!==p.columnCapacity)throw Error("WORKBOOK_LAYOUT");
  }
 })();
 const opts="majorDimension=ROWS&valueRenderOption=FORMULA";
 async function read(t:Tab){await checkMeta();return matrix(await get("/values/"+encodeURIComponent(a1(t,ly))+"?"+opts),t,ly)}
 const headerOnly=(t:Tab,m:Matrix)=>m.length===1&&JSON.stringify(m[0])===JSON.stringify(HEADERS[t]);
 const sheet:InjectedSheetGateway={
  async probe(){
   try{
    const meta=await read("Meta");
    if(JSON.stringify(meta[0])!==JSON.stringify(HEADERS.Meta))return "unknown";
    if(!headerOnly("Meta",meta))return "occupied";
    const rest=TABS.filter(t=>t!=="Meta"),query=rest.map(t=>"ranges="+encodeURIComponent(a1(t,ly))).join("&");
    const r=record(await get("/values:batchGet?"+query+"&"+opts));
    if(r.spreadsheetId!==c.spreadsheetId||!Array.isArray(r.valueRanges)||r.valueRanges.length!==rest.length)return "unknown";
    return rest.every((t,i)=>headerOnly(t,matrix((r.valueRanges as unknown[])[i],t,ly)))?"empty":"unknown";
   }catch{return "unknown"}
  },
  reader:{readMeta:()=>read("Meta"),readTab:(t)=>read(t)},
  async submit(req){
   if(req.endpoint!==base+":batchUpdate"||req.authorization!==await access()||!Number.isSafeInteger(req.timeoutMs)||req.timeoutMs<100||req.timeoutMs>180000)throw Error("SUBMIT_SCOPE");
   validateBatch(req,ly);const body=JSON.stringify(req.body);
   if(new TextEncoder().encode(body).length>2_000_000)throw Error("BODY_LIMIT");
   const r=await http(base+":batchUpdate",{method:"POST",headers:{Authorization:req.authorization,"Content-Type":"application/json"},body},req.timeoutMs);
   // Provider acknowledgment is not evidence. Existing operational readback verifies.
   await r.body?.cancel();return {status:r.status};
  }
 };
 return {sheet,exchange,httpRequests:()=>httpRequests};
}
/** Trusted server-only callable. Actual schedule, exclusive writer, identity and CPU authority
 * must be supplied by a separately approved runtime; no production route or binding is registered. */
export async function runHealthReadGoogle(c:Input,scope:HealthScope,authority:OperationalAuthority,port:OperationalCoordinationPort|undefined,fetcher:Fetcher,mode:"publish"|"reconcile"="publish"){
 let api:ReturnType<typeof transport>|undefined;
 try{
  if(!healthScopeAllowed(scope,c.spreadsheetId,c.trustedNowMs)||scope.owner!==c.trustedOwner||authority.owner!==scope.owner||authority.spreadsheetId!==scope.spreadsheetId||c.profile!==INITIAL_DAILY_PROFILE||!port||typeof fetcher!=="function")throw Error("SCOPE");
  const max=c.limits?.maxSubrequests??50;
  if(!Number.isSafeInteger(max)||max<21||max>50)throw Error("BUDGET");
  const ly=checkedLayout(c.layout);api=transport(c,ly,fetcher);
  const report=await operationalDaily({...c,layout:ly,limits:{...c.limits,maxSubrequests:max-3},sheet:api.sheet,tokenTransport:api.exchange,pause:async()=>{throw Error("NO_RETRY")}},authority,port,mode);
  return {status:report.status,reason:report.reason,report,httpRequests:api.httpRequests(),authority:"sheet-copy-only" as const};
 }catch{return {status:"rejected" as const,reason:"GOOGLE_SCOPE_OR_LAYOUT",report:null,httpRequests:api?.httpRequests()??0,authority:"sheet-copy-only" as const}}
}

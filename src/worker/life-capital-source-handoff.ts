import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS,ATTENDANCE_HEADERS} from "../shared/life-capital-master-extractor";
import {COUNT_HEADERS,type CountSource} from "../shared/life-capital-count-extractor";
import {normalizeMasterDate,normalizeMasterValues,type ValueMode} from "../shared/life-capital-master-values";
import {LC_REGISTRY,type Source} from "../shared/life-capital-projection";
import {createImportBundle,validateImportBundle,IMPORT_SOURCE_MAX_BYTES,IMPORT_BUNDLE_MAX_BYTES} from "./life-capital-import-bundle";
export const HANDOFF_MAX_BYTES=4*IMPORT_SOURCE_MAX_BYTES;
const rec=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
function fail(code:string):never{throw Error(code)}
function exact(v:unknown,keys:readonly string[]):v is Record<string,unknown>{return rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k))}
const int=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const safe=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const anchorOK=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=256&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const opaque=(v:unknown):v is string=>typeof v==="string"&&/^id_[0-9a-f]{32}$/.test(v);
const json=(v:unknown)=>JSON.stringify(v);
const bytes=(v:string)=>new TextEncoder().encode(v).byteLength;
const iso=(v:unknown):v is string=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
type Entry={basis:"native_id"|"reviewed_reference";anchor:string;occurrence:string;key:string};
type IdentityMap={version:1;ownerScope:string;source:Source;entries:Entry[]};
type Selected={table:string;row:number;cells:unknown[];review:Record<string,unknown>};
type TableResult={header:readonly string[];rows:unknown[][]};
type Coverage="complete"|"partial"|"unknown";
function headers(source:Source):Readonly<Record<string,readonly string[]>>{
 if(source==="household")return {detail:HOUSEHOLD_HEADERS,monthly:HOUSEHOLD_MONTH_HEADERS};
 if(source==="attendance")return {attendance:ATTENDANCE_HEADERS};
 return COUNT_HEADERS[source as CountSource];
}
function parse(raw:string,limit=HANDOFF_MAX_BYTES):unknown{
 if(typeof raw!=="string"||raw.length>limit||bytes(raw)>limit)fail("HANDOFF_TOO_LARGE");
 try{return JSON.parse(raw)}catch{return fail("INVALID_HANDOFF_JSON")}
}
const tuple=(e:Pick<Entry,"basis"|"anchor"|"occurrence">)=>json([e.basis,e.anchor,e.occurrence]);
function identityMap(raw:unknown,ownerScope:string,source:Source,expectedRevision:number){
 if(!exact(raw,["version","ownerScope","source","entries"])||raw.version!==1||raw.ownerScope!==ownerScope||raw.source!==source||!Array.isArray(raw.entries)||raw.entries.length>20000)fail("INVALID_IDENTITY_MAP");
 const entries:Entry[]=[],byId=new Map<string,string>(),keys=new Set<string>();
 for(const e of raw.entries){
  if(!exact(e,["basis","anchor","occurrence","key"])||!(e.basis==="native_id"||e.basis==="reviewed_reference")||!anchorOK(e.anchor)||!anchorOK(e.occurrence)||!opaque(e.key)||e.anchor===e.key||e.occurrence===e.key)fail("INVALID_IDENTITY_MAP");
  const v:Entry={basis:e.basis,anchor:e.anchor,occurrence:e.occurrence,key:e.key},id=tuple(v);
  if(byId.has(id)||keys.has(v.key))fail("IDENTITY_MAP_CONFLICT");
  entries.push(v);byId.set(id,v.key);keys.add(v.key);
 }
 if(expectedRevision>0&&!entries.length&&source!=="attendance")fail("PRIOR_IDENTITY_MAP_REQUIRED");
 const get=(id:Omit<Entry,"key">,allowNew:boolean)=>{
  const t=tuple(id),old=byId.get(t);if(old)return old;
  if(!allowNew)fail("UNRESOLVED_STABLE_ID");
  let key="";do{key="id_"+crypto.randomUUID().replaceAll("-","")}while(keys.has(key)||id.anchor===key||id.occurrence===key);
  if(entries.length>=20000)fail("IDENTITY_MAP_TOO_LARGE");
  entries.push({...id,key});byId.set(t,key);keys.add(key);return key;
 };
 const result=():IdentityMap=>({version:1,ownerScope,source,entries:entries.slice().sort((a,b)=>tuple(a).localeCompare(tuple(b)))});
 return {get,result};
}
function nativeColumn(source:Source,t:string):number|null{
 if(source==="household"&&t==="detail")return 9;
 if(source==="amazon")return t==="official"?1:2;
 if(source==="rakuten")return 1;
 if(source==="kobo")return t==="items"?8:1;
 return null;
}
function identity(source:Source,t:string,cells:unknown[],v:unknown):Omit<Entry,"key">{
 if(!exact(v,["basis","anchor","occurrence"])||!(v.basis==="native_id"||v.basis==="reviewed_reference")||!anchorOK(v.anchor)||!anchorOK(v.occurrence))fail("UNRESOLVED_STABLE_ID");
 const col=nativeColumn(source,t);
 if(col!==null){
  if(v.basis!=="native_id"||v.anchor!==cells[col])fail("NATIVE_ID_MISMATCH");
  const occurrence=source==="household"?"single":source==="amazon"||source==="rakuten"?"order":t==="groups"?"group":null;
  if(occurrence!==null&&v.occurrence!==occurrence)fail("IDENTITY_OCCURRENCE_MISMATCH");
  if(source==="kobo"&&t==="items"&&!v.occurrence.startsWith("item:"))fail("IDENTITY_OCCURRENCE_MISMATCH");
 }else if(v.basis!=="reviewed_reference")fail("UNRESOLVED_STABLE_ID");
 return {basis:v.basis,anchor:v.anchor,occurrence:v.occurrence};
}
function rowMonth(source:Source,t:string,row:unknown[],mode:ValueMode){
 const index=source==="household"?t==="detail"?1:0:source==="attendance"?2:source==="amazon"&&t==="returns"?1:0;
 const kind=source==="household"&&t==="monthly"||source==="attendance"?"month":"datetime";
 return normalizeMasterDate(row[index],mode,kind).slice(0,7);
}
function pageRows(v:unknown,header:readonly string[],snapshot:string,source:Source,t:string,mode:ValueMode,month:string){
 if(!exact(v,["header","scope","snapshotBefore","snapshotAfter","extent","end","pages"])||json(v.header)!==json(header)||
 !(v.scope==="whole_table"||v.scope==="bounded")||v.snapshotBefore!==snapshot||v.snapshotAfter!==snapshot||
 !(v.extent===null||int(v.extent))||!(v.end==="source_end"||v.end==="continuation"||v.end==="unknown")||!Array.isArray(v.pages)||v.pages.length>100)fail("INVALID_SOURCE_SCOPE");
 let offset=0;const rows:{cells:unknown[];review:unknown;month:string}[]=[];
 for(const p of v.pages){
  if(!exact(p,["offset","snapshot","rows"])||p.offset!==offset||p.snapshot!==snapshot||!Array.isArray(p.rows)||p.rows.length===0||p.rows.length>1000)fail("SOURCE_PAGE_GAP_OR_SNAPSHOT");
  for(const r of p.rows){
   if(!exact(r,["cells","review"])||!Array.isArray(r.cells)||r.cells.length>header.length||r.cells.length===0||r.cells.some(c=>c!==null&&!["string","number","boolean"].includes(typeof c)))fail("INVALID_SOURCE_ROW");
   if(++offset>10000)fail("SOURCE_SCOPE_TOO_LARGE");
   const rawCells=r.cells;
   const cells=Array.from({length:header.length},(_,i)=>rawCells[i]??null);
   rows.push({cells,review:r.review,month:rowMonth(source,t,cells,mode)});
  }
 }
 if(v.extent!==null&&offset>v.extent)fail("SOURCE_EXTENT_MISMATCH");
 if(v.end==="source_end"&&(v.extent===null||offset!==v.extent))fail("SOURCE_EXTENT_MISMATCH");
 const complete=v.scope==="whole_table"&&v.end==="source_end"&&v.extent!==null&&offset===v.extent;
 return {rows,complete,report:{table:t,scanned:offset,inMonth:rows.filter(r=>r.month===month).length,selected:0,outOfScope:0,complete}};
}
type Target={metric:string;value:number};
function targets(raw:unknown,source:Source,coverage:Coverage){
 if(!exact(raw,["basis","metrics"])||!(raw.basis==="independent_source_total"||raw.basis==="owner_confirmed_independent_total"||raw.basis==="unavailable")||!Array.isArray(raw.metrics))fail("INVALID_INDEPENDENT_TOTAL");
 const names=Object.keys(LC_REGISTRY[source]),seen=new Set<string>(),values:Target[]=[];
 for(const m of raw.metrics){
  if(!exact(m,["metric","value"])||typeof m.metric!=="string"||!names.includes(m.metric)||seen.has(m.metric)||!int(m.value))fail("INVALID_INDEPENDENT_TOTAL");
  seen.add(m.metric);values.push({metric:m.metric,value:m.value});
 }
 if(raw.basis==="unavailable"&&values.length!==0)fail("INVALID_INDEPENDENT_TOTAL");
 if(coverage==="complete"&&(raw.basis==="unavailable"||values.length!==names.length))fail("INDEPENDENT_TOTAL_REQUIRED");
 return {basis:raw.basis,values};
}
/** Trusted local source-side preparation. Page/extent and independent totals are explicit evidence assertions, not source authentication. */
export async function prepareSourceHandoff(raw:unknown,asOf:string,now:string){
 if(!exact(raw,["version","ownerScope","source","mode","snapshot","context","tables","identityMap","allowNewIdentities","independent","attendance","mutation"])||raw.version!==1||!safe(raw.ownerScope)||typeof raw.source!=="string"||!Object.prototype.hasOwnProperty.call(LC_REGISTRY,raw.source)||!(raw.mode==="display_text"||raw.mode==="sheets_serial"||raw.mode==="excel_1900")||!iso(raw.snapshot)||!rec(raw.context)||!rec(raw.tables)||typeof raw.allowNewIdentities!=="boolean")fail("INVALID_HANDOFF");
 const source=raw.source as Source,mode=raw.mode as ValueMode,ctx=raw.context;
 if(!exact(ctx,["month","sourceRevision","expectedRevision","sourceAsOf","coverage","definitionVersion"])||typeof ctx.month!=="string"||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(ctx.month)||ctx.month>=asOf||!int(ctx.sourceRevision)||ctx.sourceRevision===0||!int(ctx.expectedRevision)||!iso(ctx.sourceAsOf)||ctx.sourceAsOf>now||raw.snapshot>ctx.sourceAsOf||!safe(ctx.definitionVersion)||!(ctx.coverage==="complete"||ctx.coverage==="partial"||ctx.coverage==="unknown"))fail("INVALID_HANDOFF_CONTEXT");
 const month=ctx.month,coverage=ctx.coverage,hs=headers(source),names=Object.keys(hs),scope=raw.tables;
 if(json(Object.keys(scope).sort())!==json(names.slice().sort()))fail("INVALID_SOURCE_TABLES");
 const pages=names.map(t=>pageRows(scope[t],hs[t],raw.snapshot as string,source,t,mode,month));
 if(pages.reduce((n,p)=>n+p.rows.length,0)>10000)fail("SOURCE_SCOPE_TOO_LARGE");
 const complete=pages.every(p=>p.complete);
 if(coverage==="complete"&&!complete)fail("COMPLETE_SCOPE_NOT_CONFIRMED");
 const independent=targets(raw.independent,source,coverage);
 const map=identityMap(raw.identityMap,raw.ownerScope,source,ctx.expectedRevision);
 const selectedOrders=new Set<string>();
 if(source==="amazon")for(let i=0;i<names.length;i++)if(names[i]!=="returns")for(const r of pages[i].rows)if(r.month===month){
  const native=r.cells[nativeColumn(source,names[i])!];if(!anchorOK(native))fail("UNRESOLVED_STABLE_ID");selectedOrders.add(native);
 }
 const tables:Record<string,TableResult>={},selected:Selected[]=[];
 for(let i=0;i<names.length;i++){
  const t=names[i],p=pages[i],rows:unknown[][]=[];
  for(const r of p.rows){
   let include=r.month===month;
   if(source==="amazon"&&t==="returns"){
    const native=r.cells[2];if(!anchorOK(native))fail("UNRESOLVED_RETURN_ID");
    include=selectedOrders.has(native);
   }
   if(!include){if(r.review!==null)fail("OUT_OF_SCOPE_REVIEW");p.report.outOfScope++;continue}
   if(!rec(r.review))fail("UNREVIEWED_SOURCE_ROW");
   const row=rows.length;rows.push(r.cells);selected.push({table:t,row,cells:r.cells,review:r.review});
  }
  p.report.selected=rows.length;tables[t]={header:hs[t],rows};
 }
 const reviews:unknown[]=[],decisions:unknown[]=[];const household=new Map<string,string>();
 for(const {table:t,row,cells,review:r} of selected){
  const needsId=source!=="attendance"&&!(source==="household"&&t==="monthly");
  const required=["kind","statuses","basis","identity","allowNew","classification"];
  if(!exact(r,required)||typeof r.kind!=="string"||!Array.isArray(r.statuses)||!(r.basis==="source_evidence"||r.basis==="owner_confirmed"||r.basis==="unresolved")||typeof r.allowNew!=="boolean")fail("INVALID_SOURCE_REVIEW");
  reviews.push({table:t,row,kind:r.kind,statuses:r.statuses,basis:r.basis});
  if(!needsId){if(r.identity!==null||r.allowNew||r.classification!==null)fail("UNEXPECTED_IDENTITY_REVIEW");continue}
  const id=identity(source,t,cells,r.identity);
  if(r.allowNew&&(!raw.allowNewIdentities||r.basis==="unresolved"||ctx.expectedRevision>0&&r.basis!=="owner_confirmed"))fail("NEW_IDENTITY_NOT_CONFIRMED");
  const key=map.get(id,r.allowNew&&raw.allowNewIdentities);
  if(source==="household"){
   const d={id:id.anchor,key,kind:r.kind,...(r.classification===null?{}:{classification:r.classification})};
   const old=household.get(id.anchor);if(old!==undefined&&old!==json(d))fail("IDENTITY_DECISION_CONFLICT");
   if(old===undefined){household.set(id.anchor,json(d));decisions.push(d)}
  }else{if(r.classification!==null)fail("UNEXPECTED_CLASSIFICATION");decisions.push({table:t,row,key,kind:r.kind})}
 }
 const context={...ctx,...(source==="household"||source==="attendance"?{}:{expectedCount:independent.values[0]?.value??null})};
 let input:unknown;
 if(source==="household"){
  if(raw.attendance!==null)fail("UNEXPECTED_ATTENDANCE_CONTEXT");
  input={source,context,detail:tables.detail,monthly:tables.monthly,decisions};
 }else if(source==="attendance"){
  if(!exact(raw.attendance,["regime","confirmedNoWork"])||!safe(raw.attendance.regime)||typeof raw.attendance.confirmedNoWork!=="boolean"||raw.attendance.confirmedNoWork&&coverage!=="complete")fail("INVALID_ATTENDANCE_CONTEXT");
  input={source,context,table:tables.attendance,regime:raw.attendance.regime,confirmedNoWork:raw.attendance.confirmedNoWork};
 }else{if(raw.attendance!==null)fail("UNEXPECTED_ATTENDANCE_CONTEXT");input={source,context,tables,decisions}}
 if(raw.mutation!==null)input={...(input as object),mutation:raw.mutation};
 const normalized=normalizeMasterValues({version:1,mode,scope:complete&&coverage==="complete"?"independently_reconciled":"bounded_sample",input,reviews});
 const bundle=await createImportBundle(normalized,asOf,now);
 const projection=JSON.parse(bundle).body.projection as {batch:{batchId:string;metrics:readonly {metric:string;value:number|null;coverage:Coverage}[]}};
 const reconciled=independent.values.map(t=>({metric:t.metric,matches:projection.batch.metrics.find(m=>m.metric===t.metric)?.value===t.value}));
 if(coverage==="complete"&&(!projection.batch.metrics.every(m=>m.coverage==="complete")||reconciled.some(m=>!m.matches)))fail("INDEPENDENT_TOTAL_MISMATCH");
 const report={version:1,source,month,requestedCoverage:coverage,scopeComplete:complete,independentBasis:independent.basis,metrics:projection.batch.metrics.map(m=>({metric:m.metric,coverage:m.coverage,reconciled:reconciled.find(t=>t.metric===m.metric)?.matches??null})),tables:pages.map(p=>p.report),commandId:projection.batch.batchId};
 return {version:1,report,identityMap:map.result(),bundle};
}
export async function prepareSourceHandoffFromJson(raw:string,asOf:string,now:string){
 const result=await prepareSourceHandoff(parse(raw),asOf,now);
 const text=json(result);if(bytes(text)>HANDOFF_MAX_BYTES)fail("HANDOFF_TOO_LARGE");return result;
}
/** Export only the canonical bundle; existing preview independently revalidates it. Never export map/rows. */
export async function exportHandoffBundle(raw:string,asOf:string,now:string){
 const p=parse(raw);if(!exact(p,["version","report","identityMap","bundle"])||p.version!==1||typeof p.bundle!=="string"||bytes(p.bundle)>IMPORT_BUNDLE_MAX_BYTES)fail("INVALID_HANDOFF_PACKAGE");
 const b=parse(p.bundle,IMPORT_BUNDLE_MAX_BYTES);if(!exact(b,["body","digest"])||!rec(b.body)||!rec(b.body.projection)||!rec(b.body.projection.batch)||!rec(p.report)||p.report.commandId!==b.body.projection.batch.batchId||p.report.source!==b.body.projection.batch.source||p.report.month!==b.body.projection.batch.month)fail("HANDOFF_BUNDLE_MISMATCH");
 await validateImportBundle(p.bundle,asOf,now);
 return p.bundle;
}

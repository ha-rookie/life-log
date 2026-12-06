import {HOUSEHOLD_HEADERS,HOUSEHOLD_MONTH_HEADERS} from "../shared/life-capital-master-extractor";
import {COUNT_HEADERS,type CountSource} from "../shared/life-capital-count-extractor";
import {normalizeMasterDate,type ValueMode} from "../shared/life-capital-master-values";
import {HANDOFF_MAX_BYTES} from "./life-capital-source-handoff";

const record=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const iso=(v:unknown):v is string=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function fail(code:string):never{throw Error(code)}
const bytes=(v:string)=>new TextEncoder().encode(v).byteLength;
const blank=(v:unknown)=>v===null||v===undefined||v==="";
const cell=(v:unknown)=>v===null||typeof v==="string"||typeof v==="boolean"||typeof v==="number"&&Number.isFinite(v);
function column(n:number){let s="";while(n>0){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26)}return s}
function mapped(source:string,t:string):readonly string[]{
 if(source==="household"){if(t==="detail")return HOUSEHOLD_HEADERS;if(t==="monthly")return HOUSEHOLD_MONTH_HEADERS}
 if(Object.prototype.hasOwnProperty.call(COUNT_HEADERS,source)){
  const tables:Readonly<Record<string,readonly string[]>>=COUNT_HEADERS[source as CountSource];
  if(Object.prototype.hasOwnProperty.call(tables,t))return tables[t];
 }
 return fail("INVALID_CAPTURE_TABLE");
}
type Row={cells:unknown[];review:Record<string,unknown>|null};
/** Convert trusted caller's bounded provider responses; no source authentication or metric evidence inferred. */
export function captureSheetTableFromJson(raw:string){
 if(typeof raw!=="string"||raw.length>HANDOFF_MAX_BYTES||bytes(raw)>HANDOFF_MAX_BYTES)fail("CAPTURE_TOO_LARGE");
 let v:unknown;try{v=JSON.parse(raw)}catch{return fail("INVALID_CAPTURE_JSON")}
 if(!exact(v,["version","source","table","sheetName","header","headerRow","gridRows","gridColumns","mode","snapshotBefore","snapshotAfter","scope","pages","reviews"])||v.version!==1||typeof v.source!=="string"||typeof v.table!=="string"||typeof v.sheetName!=="string"||v.sheetName.length===0||v.sheetName.length>100||/[\x00-\x1f\x7f]/.test(v.sheetName)||
 !integer(v.headerRow)||v.headerRow<1||!integer(v.gridRows)||v.gridRows<v.headerRow||v.gridRows-v.headerRow>10000||!integer(v.gridColumns)||v.gridColumns<1||v.gridColumns>100||
 !(v.mode==="display_text"||v.mode==="sheets_serial")||!iso(v.snapshotBefore)||v.snapshotAfter!==v.snapshotBefore||!(v.scope==="whole_grid"||v.scope==="bounded")||!Array.isArray(v.pages)||v.pages.length>100||!Array.isArray(v.reviews)||v.reviews.length>10000)fail("INVALID_CAPTURE");
 const header=mapped(v.source,v.table),mode=v.mode as ValueMode,snapshot=v.snapshotBefore,width=v.gridColumns;
 if(width<header.length||JSON.stringify(v.header)!==JSON.stringify(header))fail("CAPTURE_HEADER_MISMATCH");
 const reviews=new Map<number,Record<string,unknown>>();
 for(const r of v.reviews){
  if(!exact(r,["physicalRow","review"])||!integer(r.physicalRow)||r.physicalRow<=v.headerRow||r.physicalRow>v.gridRows||!record(r.review)||reviews.has(r.physicalRow))fail("INVALID_CAPTURE_REVIEW");
  reviews.set(r.physicalRow,r.review);
 }
 const rows:Row[]=[];let next=v.headerRow+1,empty=0,scanned=0;
 const tab=v.sheetName,quoted="'"+tab.replaceAll("'","''")+"'";
 const dateIndex=v.source==="household"&&v.table==="detail"?1:v.source==="amazon"&&v.table==="returns"?1:0;
 const dateKind=v.source==="household"&&v.table==="monthly"?"month":"datetime";
 for(const p of v.pages){
  if(!exact(p,["startRow","endRow","requestedRange","returnedRange","modifiedTime","responseComplete","values"])||p.startRow!==next||!integer(p.endRow)||p.endRow<next||p.endRow>v.gridRows||p.endRow-next+1>1000||p.modifiedTime!==snapshot||p.responseComplete!==true||!Array.isArray(p.values)||p.values.length>p.endRow-next+1)fail("CAPTURE_PAGE_GAP_OR_SNAPSHOT");
  const range="A"+next+":"+column(width)+p.endRow;
  if(p.requestedRange!==range||!(p.returnedRange===quoted+"!"+range||p.returnedRange===tab+"!"+range))fail("CAPTURE_RANGE_MISMATCH");
  for(let n=next;n<=p.endRow;n++){
   const cells=p.values[n-next]??[];
   if(!Array.isArray(cells)||cells.length>width||!cells.every(cell))fail("INVALID_CAPTURE_CELLS");
   scanned++;
   if(cells.every(blank)){if(reviews.has(n))fail("CAPTURE_REVIEW_ON_BLANK");empty++;continue}
   if(blank(cells[dateIndex]))fail("CAPTURE_UNDATED_ROW");
   // Invalid dates even outside the target month cannot be silently excluded.
   normalizeMasterDate(cells[dateIndex],mode,dateKind);
   const review=reviews.get(n)??null;reviews.delete(n);
   rows.push({cells:Array.from({length:header.length},(_,i)=>cells[i]??null),review});
  }
  next=p.endRow+1;
 }
 if(reviews.size)fail("CAPTURE_UNUSED_REVIEW");
 const whole=v.scope==="whole_grid";
 if(whole&&next!==v.gridRows+1)fail("CAPTURE_INCOMPLETE_GRID");
 const pages:{offset:number;snapshot:string;rows:Row[]}[]=[];
 for(let offset=0;offset<rows.length;offset+=1000)pages.push({offset,snapshot,rows:rows.slice(offset,offset+1000)});
 const table={header,scope:whole?"whole_table":"bounded",snapshotBefore:snapshot,snapshotAfter:snapshot,extent:whole?rows.length:null,end:whole?"source_end":"continuation",pages};
 const result={table,report:{version:1,source:v.source,table:v.table,physicalRowsScanned:scanned,blankRows:empty,logicalRows:rows.length,gridComplete:whole}};
 if(bytes(JSON.stringify(result))>HANDOFF_MAX_BYTES)fail("CAPTURE_TOO_LARGE");
 return result;
}

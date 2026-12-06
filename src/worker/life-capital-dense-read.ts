import {isMonth,isYear,monthKeys,SOURCES} from "../shared/life-capital-analysis";
import type {Source} from "../shared/life-capital-projection";
import type {VerifiedPeriod,VerifiedSlot} from "../shared/life-capital-verified-model";
import {validateProvenanceContext,type ProvenanceRow} from "./life-capital-provenance-ledger";
import {decodeVerifiedSlot,type Selection} from "./life-capital-verified-read";
import type {LedgerDb} from "./life-capital-ledger";
export const DENSE_PAGE_BYTES=131072,DENSE_PAGE_ROWS=4;
type Meta=Readonly<{source:Source;local_month:string;batch_id:string;revision:number;source_revision:number;digest:string;envelope_digest:string|null;bytes:number}>;
type ManifestSlot=Readonly<{source:Source;month:string;receipt:Meta|null}>;
type SizedRow=ProvenanceRow&{bytes:number;total_bytes:number;envelope_digest:string|null};
const json=(v:unknown)=>JSON.stringify(v);
const sha=async(v:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(json(v)))),x=>x.toString(16).padStart(2,"0")).join("");
const hex=(s:unknown):s is string=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const positive=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
const values=(n:number)=>Array.from({length:n},()=>"(?)").join(",");
function scope(asOf:string,selection:Selection){
 if(!selection||!isYear(selection.year)||selection.year>Number(asOf.slice(0,4))||
 (selection.month!==undefined&&(!isMonth(selection.month)||!selection.month.startsWith(selection.year+"-")||selection.month>=asOf))||
 (selection.source!==undefined&&!SOURCES.includes(selection.source)))throw Error("INVALID_PERIOD");
 const months=monthKeys(selection.year).filter(m=>m<asOf&&(!selection.month||selection.month===m)),sources=selection.source?[selection.source]:[...SOURCES].sort();
 return {months,sources,selection:Object.freeze({year:selection.year,...(selection.month?{month:selection.month}:{}),...(selection.source?{source:selection.source}:{})})};
}
function canonicalMeta(row:Meta):Meta{
 if(!SOURCES.includes(row.source)||!isMonth(row.local_month)||typeof row.batch_id!=="string"||!/^[A-Za-z0-9_-]{8,80}$/.test(row.batch_id)||
 !positive(row.revision)||!positive(row.source_revision)||!hex(row.digest)||!Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>DENSE_PAGE_BYTES||
 (row.bytes===0?(row.envelope_digest!==null||row.batch_id.startsWith("lc4_")):!hex(row.envelope_digest)))throw Error("INVALID_MANIFEST_ROW");
 return Object.freeze({source:row.source,local_month:row.local_month,batch_id:row.batch_id,revision:row.revision,source_revision:row.source_revision,digest:row.digest,envelope_digest:row.envelope_digest,bytes:row.bytes});
}
async function manifest(db:LedgerDb,owner:string,sc:ReturnType<typeof scope>){
 const {months,sources}=sc;if(!months.length)return Object.freeze([]) as readonly ManifestSlot[];
 const sql="WITH months(m) AS (VALUES "+values(months.length)+"), sources(s) AS (VALUES "+values(sources.length)+") "+
 "SELECT l.source,l.local_month,l.batch_id,l.revision,l.source_revision,l.digest,COALESCE(length(CAST(l.provenance_json AS BLOB)),0) AS bytes,json_extract(l.provenance_json,'$.digest') AS envelope_digest "+
 "FROM months CROSS JOIN sources JOIN life_capital_ledger l ON l.owner_id=? AND l.local_month=months.m AND l.source=sources.s "+
 "AND l.revision=(SELECT MAX(n.revision) FROM life_capital_ledger n WHERE n.owner_id=? AND n.local_month=months.m AND n.source=sources.s) LIMIT 109";
 const result=await db.prepare(sql).bind(...months,...sources,owner,owner).all<Meta>();
 if(result.results.length>months.length*sources.length)throw Error("INVALID_MANIFEST_ROWS");
 const map=new Map<string,Meta>(),ids=new Set<string>();
 for(const raw of result.results){const r=canonicalMeta(raw),key=r.local_month+":"+r.source;if(!months.includes(r.local_month)||!sources.includes(r.source)||map.has(key)||ids.has(r.batch_id))throw Error("INVALID_MANIFEST_ROWS");map.set(key,r);ids.add(r.batch_id)}
 return Object.freeze(months.flatMap(month=>sources.map(source=>Object.freeze({source,month,receipt:map.get(month+":"+source)??null}))));
}
function pagesFor(slots:readonly ManifestSlot[]){
 const pages:Meta[][]=[];let page:Meta[]=[],size=0;
 for(const {receipt:r} of slots){if(!r)continue;if(page.length&&(page.length>=DENSE_PAGE_ROWS||size+r.bytes>DENSE_PAGE_BYTES)){pages.push(page);page=[];size=0}page.push(r);size+=r.bytes}
 if(page.length)pages.push(page);return pages;
}
async function readPinned(db:LedgerDb,owner:string,asOf:string,now:string,page:readonly Meta[]){
 if(!page.length||page.length>DENSE_PAGE_ROWS||page.reduce((n,r)=>n+r.bytes,0)>DENSE_PAGE_BYTES)throw Error("INVALID_PAGE");
 const sql="WITH selected AS (SELECT batch_id,source,local_month,revision,source_revision,digest,metrics_json,provenance_json,COALESCE(length(CAST(provenance_json AS BLOB)),0) AS bytes,json_extract(provenance_json,'$.digest') AS envelope_digest FROM life_capital_ledger WHERE owner_id=? AND batch_id IN ("+page.map(()=>"?").join(",")+")), sized AS (SELECT *,SUM(bytes) OVER () AS total_bytes FROM selected) "+
 "SELECT batch_id,source,local_month,revision,source_revision,digest,metrics_json,bytes,total_bytes,envelope_digest,CASE WHEN total_bytes<=? THEN provenance_json ELSE NULL END AS provenance_json FROM sized";
 const result=await db.prepare(sql).bind(owner,...page.map(r=>r.batch_id),DENSE_PAGE_BYTES).all<SizedRow>();
 const size=page.reduce((n,r)=>n+r.bytes,0),map=new Map(result.results.map(r=>[r.batch_id,r]));
 if(result.results.length!==page.length||map.size!==page.length)throw Error("PINNED_ROW_MISSING");
 const output:VerifiedSlot[]=[];
 for(const expected of page){const row=map.get(expected.batch_id);
  if(!row||row.total_bytes!==size||json(canonicalMeta(row))!==json(expected))throw Error("PINNED_ROW_MISMATCH");
  output.push(await decodeVerifiedSlot(row,asOf,now));
 }
 return output;
}
/** Trusted process-local session. No cursor serialization, raw identifiers, transport or partial aggregate. */
export async function beginDenseRead(db:LedgerDb,owner:string,asOf:string,now:string,selection:Selection){
 validateProvenanceContext(owner,asOf,now);
 const sc=scope(asOf,selection),pinned=await manifest(db,owner,sc),pages=pagesFor(pinned),generation=await sha([1,owner,asOf,sc.selection,pinned]);
 const compact:VerifiedSlot[]=[];let next=0,queries=sc.months.length?1:0,busy=false,closed=false,lastClock=now;
 const bytes=pages.flat().reduce((n,r)=>n+r.bytes,0);
 function enter(at:string){
  if(closed||busy)throw Error("DENSE_SESSION_CLOSED_OR_BUSY");
  validateProvenanceContext(owner,asOf,at);if(at<lastClock)throw Error("STALE_CLOCK");lastClock=at;busy=true;
 }
 return Object.freeze({
  generation,totalPages:pages.length,eligibleSlots:pinned.length,provenanceBytes:bytes,
  async readNext(expectedPage:number,at=now){
   enter(at);
   try{
    if(expectedPage!==next||next>=pages.length)throw Error("INVALID_PAGE_ORDER");
    queries++;const page=pages[next],out=await readPinned(db,owner,asOf,at,page);compact.push(...out);next++;
    return Object.freeze({generation,completedPages:next,totalPages:pages.length,selectedRows:out.length,provenanceBytes:page.reduce((n,r)=>n+r.bytes,0)});
   }catch(e){closed=true;compact.length=0;throw e}finally{busy=false}
  },
  async finalize(at=now):Promise<VerifiedPeriod>{
   enter(at);
   try{
    if(next!==pages.length)throw Error("INCOMPLETE_GENERATION");
    if(sc.months.length)queries++;
    const latest=await manifest(db,owner,sc);
    if(await sha([1,owner,asOf,sc.selection,latest])!==generation)throw Error("STALE_GENERATION");
    if(compact.length!==pages.flat().length)throw Error("INCOMPLETE_GENERATION");
    return Object.freeze({asOf,...sc.selection,slots:Object.freeze([...compact]),evidence:Object.freeze({queryCount:queries,selectedRows:compact.length,provenanceBytes:bytes})});
   }finally{closed=true;compact.length=0;busy=false}
  }
 });
}

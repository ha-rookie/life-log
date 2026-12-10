import {isMonth,isYear,monthKeys,SOURCES} from "../shared/life-capital-analysis";
import {decodeAcceptedCompact,COMPACT_MAX_BYTES} from "../shared/life-capital-accepted-compact";
import type {Source} from "../shared/life-capital-projection";
import type {VerifiedPeriod,VerifiedSlot} from "../shared/life-capital-verified-model";
import {validateProvenanceContext} from "./life-capital-provenance-ledger";
import type {LedgerDb} from "./life-capital-ledger";
import type {Selection} from "./life-capital-verified-read";
type Row={source:Source;local_month:string;batch_id:string;revision:number;source_revision:number;digest:string;metrics_json:string;has_provenance:number;accepted_receipt_digest:string|null;compact_json:string|null;bytes:number};
const MAX=108*COMPACT_MAX_BYTES;
const positive=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
/** Single latest snapshot; never transfers raw provenance. Acceptance-time evidence, not a full re-audit. */
export async function readAcceptedLifeCapitalPeriod(db:LedgerDb,owner:string,asOf:string,now:string,selection:Selection):Promise<VerifiedPeriod>{
 validateProvenanceContext(owner,asOf,now);
 if(!selection||!isYear(selection.year)||selection.year>Number(asOf.slice(0,4))||(selection.month!==undefined&&(!isMonth(selection.month)||!selection.month.startsWith(selection.year+"-")||selection.month>=asOf))||(selection.source!==undefined&&!SOURCES.includes(selection.source)))throw Error("INVALID_PERIOD");
 const months=monthKeys(selection.year).filter(m=>m<asOf&&(!selection.month||selection.month===m)),sources=selection.source?[selection.source]:SOURCES;
 let slots:readonly VerifiedSlot[]=[],size=0,selectedRows=0;
 if(months.length){
  const values=(n:number)=>Array.from({length:n},()=>"(?)").join(",");
  const sql="WITH months(m) AS (VALUES "+values(months.length)+"), sources(s) AS (VALUES "+values(sources.length)+") "+
   "SELECT l.source,l.local_month,l.batch_id,l.revision,l.source_revision,l.digest,l.metrics_json,(l.provenance_json IS NOT NULL) AS has_provenance,l.accepted_receipt_digest,l.compact_json,COALESCE(length(CAST(l.compact_json AS BLOB)),0) AS bytes "+
   "FROM months CROSS JOIN sources JOIN life_capital_ledger l ON l.owner_id=? AND l.local_month=months.m AND l.source=sources.s "+
   "AND l.revision=(SELECT MAX(n.revision) FROM life_capital_ledger n WHERE n.owner_id=? AND n.local_month=months.m AND n.source=sources.s) ORDER BY l.local_month,l.source LIMIT 109";
  const result=await db.prepare(sql).bind(...months,...sources,owner,owner).all<Row>();
  selectedRows=result.results.length;if(selectedRows>months.length*sources.length)throw Error("INVALID_PERIOD_ROWS");
  const seen=new Set<string>(),ids=new Set<string>();
  for(const r of result.results){
   const k=r.source+":"+r.local_month;
   if(!months.includes(r.local_month)||!sources.includes(r.source)||seen.has(k)||ids.has(r.batch_id)||!positive(r.revision)||!positive(r.source_revision)||!hex(r.digest)||typeof r.batch_id!=="string"||!(/^[A-Za-z0-9_-]{8,80}$/).test(r.batch_id)||typeof r.metrics_json!=="string"||r.metrics_json.length>2048||!Number.isSafeInteger(r.bytes)||r.bytes<0||r.bytes>COMPACT_MAX_BYTES||!(r.has_provenance===0||r.has_provenance===1))throw Error("INVALID_COMPACT_ROWS");
   seen.add(k);ids.add(r.batch_id);size+=r.bytes;
  }
  if(size>MAX)throw Error("COMPACT_BUDGET_EXCEEDED");
  slots=await Promise.all(result.results.map(async r=>{
   const identity={source:r.source,month:r.local_month,revision:r.revision,sourceRevision:r.source_revision};
   if(r.compact_json===null){
    if(r.accepted_receipt_digest!==null||r.bytes!==0||(!r.has_provenance&&r.batch_id.startsWith("lc4_")))throw Error("COMPACT_BINDING_MISMATCH");
    return Object.freeze({...identity,state:r.has_provenance?"acceptance_unavailable" as const:"legacy_numeric_only" as const});
   }
   if(!r.has_provenance||!hex(r.accepted_receipt_digest)||new TextEncoder().encode(r.compact_json).byteLength!==r.bytes)throw Error("COMPACT_BINDING_MISMATCH");
   return decodeAcceptedCompact(r.compact_json,{owner,batchId:r.batch_id,source:r.source,month:r.local_month,revision:r.revision,sourceRevision:r.source_revision,numericDigest:r.digest,receiptDigest:r.accepted_receipt_digest,metricsJson:r.metrics_json},asOf,now);
  }));
 }
 return Object.freeze({asOf,year:selection.year,...(selection.month?{month:selection.month}:{}),...(selection.source?{source:selection.source}:{}),slots:Object.freeze(slots),evidence:Object.freeze({queryCount:months.length?1:0,selectedRows,provenanceBytes:0,verification:"accepted_at_write" as const,compactBytes:size})});
}

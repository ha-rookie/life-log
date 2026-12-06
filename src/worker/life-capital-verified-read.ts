import {isYear,isMonth,monthKeys,SOURCES,allocateLifeCapital} from "../shared/life-capital-analysis";
import {stageLifeCapital,type Source,type Staged,type Metric} from "../shared/life-capital-projection";
import type {VerifiedPeriod,VerifiedSlot} from "../shared/life-capital-verified-model";
import {decodeProvenanceRow,validateProvenanceContext,type ProvenanceRow} from "./life-capital-provenance-ledger";
import type {LedgerDb} from "./life-capital-ledger";
export const VERIFIED_PROVENANCE_BUDGET=1048576;
export type Selection=Readonly<{year:number;month?:string;source?:Source}>;
type SizedRow=ProvenanceRow&{bytes:number;total_bytes:number};
/** One read snapshot, no live route. Explicit budget error instead of truncating or combining snapshots. */
export async function readVerifiedLifeCapitalPeriod(db:LedgerDb,owner:string,asOf:string,now:string,selection:Selection):Promise<VerifiedPeriod>{
 validateProvenanceContext(owner,asOf,now);
 if(!selection||!isYear(selection.year)||selection.year>Number(asOf.slice(0,4))||
 (selection.month!==undefined&&(!isMonth(selection.month)||!selection.month.startsWith(selection.year+"-")||selection.month>=asOf))||
 (selection.source!==undefined&&!SOURCES.includes(selection.source)))throw Error("INVALID_PERIOD");
 const months=monthKeys(selection.year).filter(m=>m<asOf&&(!selection.month||selection.month===m));
 const sources=selection.source?[selection.source]:SOURCES;
 const slots:VerifiedSlot[]=[];
 let size=0,rows=0;
 if(months.length){
  const values=(n:number)=>Array.from({length:n},()=>"(?)").join(",");
  const sql="WITH months(m) AS (VALUES "+values(months.length)+"), sources(s) AS (VALUES "+values(sources.length)+"), "+
   "latest AS (SELECT l.batch_id,l.source,l.local_month,l.revision,l.source_revision,l.digest,l.metrics_json,l.provenance_json "+
   "FROM months CROSS JOIN sources JOIN life_capital_ledger l ON l.owner_id=? AND l.local_month=months.m AND l.source=sources.s "+
   "AND l.revision=(SELECT MAX(n.revision) FROM life_capital_ledger n WHERE n.owner_id=? AND n.local_month=months.m AND n.source=sources.s) LIMIT 109), "+
   "sized AS (SELECT *,COALESCE(length(CAST(provenance_json AS BLOB)),0) AS bytes FROM latest), "+
   "totals AS (SELECT *,SUM(bytes) OVER () AS total_bytes FROM sized) "+
   "SELECT batch_id,source,local_month,revision,source_revision,digest,metrics_json,bytes,total_bytes, "+
   "CASE WHEN total_bytes<=? THEN provenance_json ELSE NULL END AS provenance_json FROM totals ORDER BY local_month,source";
  const r=await db.prepare(sql).bind(...months,...sources,owner,owner,VERIFIED_PROVENANCE_BUDGET).all<SizedRow>();
  rows=r.results.length;if(rows>months.length*sources.length)throw Error("INVALID_PERIOD_ROWS");
  const seen=new Set<string>(),total=r.results[0]?.total_bytes??0;
  if(!Number.isSafeInteger(total)||total<0)throw Error("INVALID_PROVENANCE_SIZE");
  if(total>VERIFIED_PROVENANCE_BUDGET)throw Error("PROVENANCE_BUDGET_EXCEEDED");
  for(const row of r.results){
   const key=row.source+":"+row.local_month;
   if(!months.includes(row.local_month)||!sources.includes(row.source)||seen.has(key)||!Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>131072||row.total_bytes!==total||
   !Number.isSafeInteger(row.revision)||row.revision<1||!Number.isSafeInteger(row.source_revision)||row.source_revision<1)throw Error("INVALID_PERIOD_ROWS");
   seen.add(key);size+=row.bytes;
   slots.push(await decodeVerifiedSlot(row,asOf,now));
  }
  if(size!==total)throw Error("INVALID_PROVENANCE_SIZE");
 }
 return Object.freeze({asOf,year:selection.year,...(selection.month?{month:selection.month}:{}),...(selection.source?{source:selection.source}:{}),slots:Object.freeze(slots),evidence:Object.freeze({queryCount:months.length?1 as const:0 as const,selectedRows:rows,provenanceBytes:size})});
}

/** Exact canonical compact decoder shared by snapshot and pinned pages. */
export async function decodeVerifiedSlot(row:ProvenanceRow&{bytes:number},asOf:string,now:string):Promise<VerifiedSlot>{
   const identity={source:row.source,month:row.local_month,revision:row.revision,sourceRevision:row.source_revision};
   if(row.provenance_json===null){
    if(row.bytes!==0||row.batch_id.startsWith("lc4_"))throw Error("MISSING_PROVENANCE");
    // Validate numeric legacy receipt but do not promote it to verified source evidence.
    if(typeof row.metrics_json!=="string"||row.metrics_json.length>2048)throw Error("CORRUPT_RECEIPT");
    const metrics=JSON.parse(row.metrics_json) as Metric[];
    const p:Staged={...identity,batchId:row.batch_id,digest:row.digest,metrics};
    await stageLifeCapital({version:1,source:p.source,month:p.month,sourceRevision:p.sourceRevision,batchId:p.batchId,expectedRevision:p.revision-1,metrics:p.metrics},asOf,p);
    return Object.freeze({...identity,state:"legacy_numeric_only"});
   }
   if(new TextEncoder().encode(row.provenance_json).byteLength!==row.bytes)throw Error("INVALID_PROVENANCE_SIZE");
   const receipt=await decodeProvenanceRow(row,asOf,now),p=receipt.body.projection;
   const definitions=Object.freeze(Object.fromEntries(p.definitions.map(d=>[d.metric,Object.freeze({id:d.definitionVersion,...(d.regime?{regime:d.regime}:{})})])));
   // decodeProvenanceRow already verified the canonical envelope, source projection,
   // numeric binding and change. Do not rebuild/hash that projection a second time.
   const metric=p.batch.metrics.find(m=>m.metric==="outflow_yen"||m.metric==="work_minutes");
   let allocation:ReturnType<typeof allocateLifeCapital>=null;
   if(metric&&metric.coverage==="complete"&&metric.value!==null){
    const confirmed=p.rows.filter(r=>r.metric===metric.metric&&r.status==="confirmed");
    if(confirmed.every(r=>r.classification!==undefined))
     allocation=allocateLifeCapital({unit:metric.unit==="yen"?"yen":"minutes",total:metric.value,complete:true,rows:confirmed.map(r=>({key:r.key,primary:r.classification!.primary,value:r.value!,tags:r.classification!.tags,ruleVersion:r.classification!.ruleVersion,evidence:"confirmed"}))});
   }
   return Object.freeze({...identity,state:"verified",metrics:receipt.numeric.metrics,sourceAsOf:p.sourceAsOf,definitions,allocation});
}

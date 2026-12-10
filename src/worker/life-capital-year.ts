import {stageLifeCapital,type Source,type Metric,type Staged} from "../shared/life-capital-projection";
import {isYear,isMonth,monthKeys,SOURCES,type MonthSlot} from "../shared/life-capital-analysis";
import type {LedgerDb} from "./life-capital-ledger";
type Row={batch_id:string;source:Source;local_month:string;revision:number;source_revision:number;digest:string;metrics_json:string};
/** One bounded SQL statement. No runtime route; owner and clock supplied by trusted local context. */
export async function readLifeCapitalYear(db:LedgerDb,owner:string,asOf:string,year:number):Promise<readonly MonthSlot[]>{
 if(typeof owner!=="string"||!owner||owner.length>256||/\s/.test(owner)||!isMonth(asOf)||!isYear(year)||year>Number(asOf.slice(0,4)))throw Error("INVALID_CONTEXT");
 const months=monthKeys(year).filter(m=>m<asOf);
 if(!months.length)return [];
 // Fixed nine sources and <=12 months. Correlated latest revision uses owner/month/source index.
 const values=(n:number)=>Array.from({length:n},()=>"(?)").join(",");
 const query="WITH months(m) AS (VALUES "+values(months.length)+"), sources(s) AS (VALUES "+values(SOURCES.length)+") "+
 "SELECT l.batch_id,l.source,l.local_month,l.revision,l.source_revision,l.digest,l.metrics_json FROM months CROSS JOIN sources JOIN life_capital_ledger l "+
 "ON l.owner_id=? AND l.local_month=months.m AND l.source=sources.s AND l.revision=(SELECT MAX(n.revision) FROM life_capital_ledger n WHERE n.owner_id=? AND n.local_month=months.m AND n.source=sources.s) LIMIT 109";
 const result=await db.prepare(query).bind(...months,...SOURCES,owner,owner).all<Row>();
 if(result.results.length>months.length*SOURCES.length)throw Error("INVALID_YEAR_STATE");
 const seen=new Set<string>(),out:MonthSlot[]=[];
 for(const row of result.results){
  if(!months.includes(row.local_month)||!SOURCES.includes(row.source)||!Number.isSafeInteger(row.revision)||row.revision<1||
   !Number.isSafeInteger(row.source_revision)||row.source_revision<1||typeof row.metrics_json!=="string"||row.metrics_json.length>2048||
   typeof row.digest!=="string"||!/^[a-f0-9]{64}$/.test(row.digest))throw Error("CORRUPT_RECEIPT");
  const metrics=JSON.parse(row.metrics_json) as Metric[];
  const p:Staged={source:row.source,month:row.local_month,revision:row.revision,sourceRevision:row.source_revision,batchId:row.batch_id,digest:row.digest,metrics};
  await stageLifeCapital({version:1,source:p.source,month:p.month,sourceRevision:p.sourceRevision,batchId:p.batchId,expectedRevision:p.revision-1,metrics:p.metrics},asOf,p);
  const key=p.source+":"+p.month;if(seen.has(key))throw Error("DUPLICATE_ROW");seen.add(key);
  out.push(Object.freeze({source:p.source,month:p.month,revision:p.revision,sourceRevision:p.sourceRevision,metrics:Object.freeze(metrics.map(m=>Object.freeze(m)))}));
 }
 return Object.freeze(out);
}

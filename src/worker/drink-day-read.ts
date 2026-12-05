import {validDateItem,type DateBatch,type DateItem} from "../shared/drink-day-evidence";
import {parseDay} from "../shared/weight-trend";
type ReadDb={prepare(s:string):{bind(...v:unknown[]):{all<T>():Promise<{results:T[]}>}}};
type Row={operation_id:string;local_day:string;revision:number;state:DateBatch["state"];recorded_at:string;request_digest:string;candidate_json:string;expected_rows:number;kind:DateItem["kind"]|null;cups:number|null;volume_ml:number|null;abv_pct:number|null};
export const dateBatchSql="SELECT b.operation_id,b.local_day,b.revision,b.state,b.recorded_at,b.request_digest,b.candidate_json,b.expected_rows,r.kind,r.cups,r.volume_ml,r.abv_pct FROM drink_day_batches b LEFT JOIN drink_day_batch_rows r ON b.owner_id=r.owner_id AND b.operation_id=r.operation_id WHERE b.owner_id=? AND b.local_day>=? AND b.local_day<=? ORDER BY b.local_day,b.revision,r.kind LIMIT 10001";
export async function loadDateBatches(db:ReadDb,owner:string,from:string,to:string):Promise<DateBatch[]>{
 if(owner!=="owner"||parseDay(from)===null||parseDay(to)===null||from>to)throw Error("RANGE");
 const {results}=await db.prepare(dateBatchSql).bind(owner,from,to).all<Row>();
 return decodeDateBatches(results);
}
export async function decodeDateBatches(results:Row[]):Promise<DateBatch[]>{
 if(!Array.isArray(results))throw Error("RESULT");
 if(results.length>10000)throw Error("TOO_MANY");
 const map=new Map<string,{head:Row;batch:DateBatch}>();
 for(const r of results){let item=map.get(r.operation_id);if(!item){item={head:r,batch:{operationId:r.operation_id,day:r.local_day,revision:r.revision,state:r.state,recordedAt:r.recorded_at,rows:[]}};map.set(r.operation_id,item);}
 if(r.kind!==null){const row={kind:r.kind,cups:r.cups,volumeMl:r.volume_ml,abvPct:r.abv_pct};if(!validDateItem(row))throw Error("ROW");item.batch.rows.push(row);}}
 const entries=[...map.values()],encoder=new TextEncoder(),hex="0123456789abcdef";
 // All originals still verified; cap concurrent independent native digest calls.
 for(let i=0;i<entries.length;i+=8)await Promise.all(entries.slice(i,i+8).map(async ({head,batch})=>{
 const candidate={version:1,day:batch.day,state:batch.state,additional:true,rows:batch.rows};
 const raw=JSON.stringify(candidate),bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(raw)));let hash="";for(const b of bytes)hash+=hex[b>>>4]+hex[b&15];
 if(raw!==head.candidate_json||hash!==head.request_digest||batch.rows.length!==head.expected_rows||!Number.isSafeInteger(batch.revision)||batch.revision<1||!Number.isFinite(Date.parse(batch.recordedAt))||!["drank","none","non_alcohol_only"].includes(batch.state)||batch.state==="none"&&batch.rows.length!==0||batch.state!=="none"&&!batch.rows.length)throw Error("RECEIPT");
 }));
 return entries.map(x=>x.batch);
}
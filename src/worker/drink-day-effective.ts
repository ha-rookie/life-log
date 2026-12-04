import {loadDateBatches} from "./drink-day-read";
import {replayEvents,eventQuery,sourceFingerprint} from "./drink-day-amend";
import {queries} from "./drink-day-batch";
import type {DateBatch} from "../shared/drink-day-evidence";
type ReadDb=Parameters<typeof loadDateBatches>[0];
type Event=Parameters<typeof replayEvents>[1][number];
type SnapshotRow={local_day:string;timed:string;daily:string;events:string};
function correlated(sql:string,values:string[]){let n=0;const result=sql.replace(/\?/g,()=>values[n++]);if(n!==values.length)throw Error("QUERY");return result;}
const lower="unixepoch(d.local_day||'T00:00:00+09:00')";
const timed=correlated(queries[0],["d.owner_id",lower,lower+"+86400"]);
const daily=correlated(queries[1],["d.owner_id","d.local_day"]);
const events=correlated(eventQuery,["d.owner_id","d.local_day"]);
export async function loadEffectiveBatches(db:ReadDb,owner:string,from:string,to:string):Promise<DateBatch[]>{
 const originals=await loadDateBatches(db,owner,from,to);
 // One bounded statement, no per-day request fanout. Same exact fingerprint SQL as Core.
 const {results}=await db.prepare("WITH d AS (SELECT DISTINCT owner_id,local_day FROM drink_day_amendments WHERE owner_id=? AND local_day>=? AND local_day<=? LIMIT 367) SELECT d.local_day,("+timed+") timed,("+daily+") daily,("+events+") events FROM d").bind(owner,from,to).all<SnapshotRow>();
 if(results.length>366)throw Error("CAP");
 const result=new Map(originals.map(b=>[b.operationId,b]));
 for(const s of results){
  const rows=JSON.parse(s.events) as unknown[][],t=JSON.parse(s.timed),l=JSON.parse(s.daily);
  if(!Array.isArray(rows)||!Array.isArray(t)||!Array.isArray(l)||rows.length>100||t.length>50||l.length>50)throw Error("CAP");
  const es=rows.map(r=>Object.fromEntries(["operation_id","target_id","local_day","revision","action","reason","request_json","request_digest","before_json","after_json","source_digest","recorded_at","receipt_digest"].map((k,i)=>[k,r[i]])) as Event);
  const bs=originals.filter(b=>b.day===s.local_day);
  if(es.some(e=>!bs.some(b=>b.operationId===e.target_id)))throw Error("ORPHAN");
  const fp=await sourceFingerprint(s);
  for(const b of bs){const chain=es.filter(e=>e.target_id===b.operationId);if(!chain.length)continue;
   const {current,revision}=await replayEvents(b,chain),valid=current.sourceDigest!==null&&current.sourceDigest===fp;
   result.set(b.operationId,{...b,state:current.state,rows:current.rows,projection:{active:current.active,revision,coverage:valid?current.coverage:"unresolved",sourceChanged:current.sourceDigest!==null&&!valid,original:{state:b.state,rows:b.rows},events:chain.map(e=>({operationId:e.operation_id,revision:e.revision,action:e.action,reason:e.reason,recordedAt:e.recorded_at,before:e.before_json,after:e.after_json,sourceDigest:e.source_digest}))}});
  }
 }
 return [...result.values()];
}

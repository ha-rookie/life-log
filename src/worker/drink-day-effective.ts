import {loadDateBatches,dateBatchSql,decodeDateBatches} from "./drink-day-read";
import {parseDay} from "../shared/weight-trend";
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
const effectiveSql="WITH d AS (SELECT DISTINCT owner_id,local_day FROM drink_day_amendments WHERE owner_id=? AND local_day>=? AND local_day<=? LIMIT 367) SELECT d.local_day,("+timed+") timed,("+daily+") daily,("+events+") events FROM d";
export async function readC2Snapshot(db:ReadDb,owner:string,from:string,to:string,extra:readonly unknown[]=[]):Promise<{extra:unknown[];dateOnly:DateBatch[]}>{
 if(owner!=="owner"||parseDay(from)===null||parseDay(to)===null||from>to||Date.parse(to)-Date.parse(from)>365*86400000)throw Error("RANGE");
 const binding=db as unknown as {batch?:(statements:unknown[])=>Promise<unknown[]>};
 if(typeof binding.batch!=="function")throw Error("SNAPSHOT_UNAVAILABLE");
 const output=await binding.batch([...extra,db.prepare(dateBatchSql).bind(owner,from,to),db.prepare(effectiveSql).bind(owner,from,to)]) as {results:unknown[]}[];
 if(!Array.isArray(output)||output.length!==extra.length+2||output.some(x=>!x||!Array.isArray(x.results)))throw Error("SNAPSHOT_RESULT");
 const originals=await decodeDateBatches(output[extra.length].results as Parameters<typeof decodeDateBatches>[0]);
 const dateOnly=await projectEffective(originals,output[extra.length+1].results as SnapshotRow[]);
 return {extra:output.slice(0,extra.length),dateOnly};
}
export async function loadEffectiveBatches(db:ReadDb,owner:string,from:string,to:string):Promise<DateBatch[]>{return (await readC2Snapshot(db,owner,from,to)).dateOnly;}
async function projectEffective(originals:DateBatch[],results:SnapshotRow[]):Promise<DateBatch[]>{
 if(results.length>366)throw Error("CAP");
 const result=new Map(originals.map(b=>[b.operationId,b]));
 const byDay=new Map<string,DateBatch[]>();for(const b of originals){let day=byDay.get(b.day);if(!day){day=[];byDay.set(b.day,day);}day.push(b);}
 // Snapshot is already captured. Only independent days run concurrently;
 // each chain retains sequential replay and every digest/transition check.
 const projectDay=async(s:SnapshotRow)=>{
  const rows=JSON.parse(s.events) as unknown[][],t=JSON.parse(s.timed),l=JSON.parse(s.daily);
  if(!Array.isArray(rows)||!Array.isArray(t)||!Array.isArray(l)||rows.length>100||t.length>50||l.length>50)throw Error("CAP");
  const es=rows.map(r=>Object.fromEntries(["operation_id","target_id","local_day","revision","action","reason","request_json","request_digest","before_json","after_json","source_digest","recorded_at","receipt_digest"].map((k,i)=>[k,r[i]])) as Event);
  const bs=byDay.get(s.local_day)??[],chains=new Map(bs.map(b=>[b.operationId,[] as Event[]]));
  for(const e of es){const chain=chains.get(e.target_id);if(!chain)throw Error("ORPHAN");chain.push(e);}
  const patches:DateBatch[]=[];
  const fp=await sourceFingerprint(s);
  for(const b of bs){const chain=chains.get(b.operationId)!;if(!chain.length)continue;
   const {current,revision}=await replayEvents(b,chain),valid=current.sourceDigest!==null&&current.sourceDigest===fp;
   patches.push({...b,state:current.state,rows:current.rows,projection:{active:current.active,revision,coverage:valid?current.coverage:"unresolved",sourceChanged:current.sourceDigest!==null&&!valid,original:{state:b.state,rows:b.rows},events:chain.map(e=>({operationId:e.operation_id,revision:e.revision,action:e.action,reason:e.reason,recordedAt:e.recorded_at,before:e.before_json,after:e.after_json,sourceDigest:e.source_digest}))}});
  }
  return patches;
 };
 for(let i=0;i<results.length;i+=8){const groups=await Promise.all(results.slice(i,i+8).map(projectDay));for(const patches of groups)for(const b of patches)result.set(b.operationId,b);}
 return [...result.values()];
}

/** Private, synthetic-only local journal. The CLI verifies the isolated state before calling. */
import {mkdir,readdir,lstat,readFile,open,link,unlink} from "node:fs/promises";
import {join} from "node:path";
import {createHash,randomUUID} from "node:crypto";
const MAX_GENERATIONS=32,MAX_TOTAL=64*1024*1024,MAX_SESSION=16*1024*1024,MAX_ENTRY=MAX_SESSION+8192;
const SOURCES=["household","amazon","rakuten","travel","dining","uber","kobo","attendance","golf"];
const fail=code=>{throw Error(code)};
const rec=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const safe=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const idOK=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(v);
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const command=v=>typeof v==="string"&&/^lc4_[a-f0-9]{64}$/.test(v);
const month=v=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
const hash=v=>createHash("sha256").update(v,"utf8").digest("hex");
const file=n=>"g-"+String(n).padStart(6,"0")+".json";
const location=state=>join(state,"lc4-private-journal");
const json=v=>JSON.stringify(v);
function checkedSession(s){
 if(!exact(s,["version","ownerScope","month","report","carryForward"])||s.version!==1||!safe(s.ownerScope)||!month(s.month)||!Array.isArray(s.report)||s.report.length!==SOURCES.length||
 !exact(s.carryForward,["version","ownerScope","packages"])||s.carryForward.version!==1||s.carryForward.ownerScope!==s.ownerScope||!Array.isArray(s.carryForward.packages)||s.carryForward.packages.length>SOURCES.length)fail("JOURNAL_INVALID_SESSION");
 const seen=new Set();
 for(const r of s.report){
  if(!exact(r,["source","status","coverage","commandId","code"])||!SOURCES.includes(r.source)||seen.has(r.source)||!["prepared","unavailable","blocked"].includes(r.status)||!["complete","partial","unknown"].includes(r.coverage)||
  (r.status==="prepared"?(!command(r.commandId)||r.code!==null):(r.commandId!==null||r.coverage!=="unknown"||!safe(r.code))))fail("JOURNAL_INVALID_SESSION");
  seen.add(r.source);
 }
 if(Buffer.byteLength(json(s))>MAX_SESSION)fail("JOURNAL_LIMIT");
 return s;
}
async function syncDir(path){const fd=await open(path,"r");try{await fd.sync()}finally{await fd.close()}}
async function directory(state,create){
 const dir=location(state);
 if(create){try{await mkdir(dir,{mode:0o700});await syncDir(state)}catch(e){if(e.code!=="EEXIST")throw e}}
 let s;try{s=await lstat(dir)}catch(e){if(e.code==="ENOENT"&&!create)return null;throw e}
 if(!s.isDirectory()||(s.mode&0o077)!==0)fail("JOURNAL_UNSAFE_DIRECTORY");
 return dir;
}
/** No mutable current pointer. Missing middle generation or corrupt committed bytes blocks. */
async function history(state){
 const dir=await directory(state,false);if(dir===null)return {entries:[],total:0};
 const names=(await readdir(dir)).filter(n=>!/^\.tmp-[a-f0-9-]{36}$/.test(n)).sort();
 if(names.length>MAX_GENERATIONS)fail("JOURNAL_LIMIT");
 const entries=[],ids=new Set();let total=0,previous=null,owner=null;
 for(let i=0;i<names.length;i++){
  const name=names[i];if(name!==file(i+1))fail("JOURNAL_HISTORY_GAP");
  const path=join(dir,name),s=await lstat(path);
  if(!s.isFile()||(s.mode&0o077)!==0||s.size>MAX_ENTRY||(total+=s.size)>MAX_TOTAL)fail("JOURNAL_INVALID_FILE");
  const raw=await readFile(path,"utf8");if(Buffer.byteLength(raw)!==s.size)fail("JOURNAL_INVALID_FILE");
  let v;try{v=JSON.parse(raw)}catch{fail("JOURNAL_CORRUPT")}
  if(!exact(v,["body","digest"])||!hex(v.digest)||!exact(v.body,["version","generation","previousDigest","requestId","requestDigest","session"])||v.body.version!==1||v.body.generation!==i+1||v.body.previousDigest!==previous||!idOK(v.body.requestId)||ids.has(v.body.requestId)||!hex(v.body.requestDigest)||hash(json(v.body))!==v.digest||json(v)!==raw)fail("JOURNAL_CORRUPT");
  const session=checkedSession(v.body.session);
  if(owner!==null&&session.ownerScope!==owner)fail("JOURNAL_SCOPE_CONFLICT");
  owner=session.ownerScope;previous=v.digest;ids.add(v.body.requestId);entries.push(v);
 }
 return {entries,total};
}
const summary=(entry,currentGeneration,status)=>({status,requestId:entry.body.requestId,generation:entry.body.generation,currentGeneration,month:entry.body.session.month,report:entry.body.session.report.map(r=>({source:r.source,status:r.status,coverage:r.coverage,commandId:r.commandId,code:r.code}))});
function replay(h,id,digest,expected){
 const prior=h.entries.find(x=>x.body.requestId===id);
 if(!prior)return null;
 if(prior.body.requestDigest!==digest||prior.body.generation!==expected+1)fail("JOURNAL_REQUEST_CONFLICT");
 return summary(prior,h.entries.length,"replayed");
}
async function publish(state,entry,raw){
 const dir=await directory(state,true),tmp=join(dir,".tmp-"+randomUUID()),target=join(dir,file(entry.body.generation));
 let fd;
 try{
  fd=await open(tmp,"wx",0o600);await fd.writeFile(raw,"utf8");await fd.sync();await fd.close();fd=undefined;
  try{await link(tmp,target)}catch(e){if(e.code==="EEXIST")return false;throw e}
  await syncDir(dir);return true;
 }finally{try{await fd?.close()}finally{await unlink(tmp).catch(e=>{if(e.code!=="ENOENT")throw e})}}
}

const highWater=h=>h.entries.reduce((m,e)=>e.body.session.month>m?e.body.session.month:m,"");
const iso=v=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function reviewedRequest(raw,asOf){
 if(typeof raw!=="string"||Buffer.byteLength(raw)>MAX_SESSION)fail("JOURNAL_INVALID_REQUEST");
 let v;try{v=JSON.parse(raw)}catch{fail("JOURNAL_INVALID_REQUEST")}
 if(!exact(v,["version","ownerScope","month","sources"])||v.version!==1||!safe(v.ownerScope)||!month(v.month)||asOf!==undefined&&(!month(asOf)||v.month>=asOf)||!Array.isArray(v.sources)||v.sources.length!==SOURCES.length)fail("JOURNAL_INVALID_REQUEST");
 const seen=new Set();
 for(const s of v.sources){
  if(!exact(s,["source","request"])||!SOURCES.includes(s.source)||seen.has(s.source))fail("JOURNAL_INVALID_REQUEST");
  seen.add(s.source);
  if(s.request===null)continue;
  const r=s.request;
  if(!exact(r,["version","mode","snapshot","context","tables","allowNewIdentities","independent","attendance","mutation"])||r.version!==1||!iso(r.snapshot)||!exact(r.context,["month","sourceRevision","expectedRevision","sourceAsOf","coverage","definitionVersion"])||r.context.month!==v.month||!Number.isSafeInteger(r.context.sourceRevision)||r.context.sourceRevision<=0||!Number.isSafeInteger(r.context.expectedRevision)||r.context.expectedRevision<0||!iso(r.context.sourceAsOf)||r.snapshot>r.context.sourceAsOf)fail("JOURNAL_INVALID_REQUEST");
 }
 return v;
}
function scope(h,v){
 if(h.entries.length&&h.entries[0].body.session.ownerScope!==v.ownerScope)fail("JOURNAL_SCOPE_CONFLICT");
}
function latestTarget(h,source,target){
 for(let i=h.entries.length-1;i>=0;i--){
  const s=h.entries[i].body.session;
  if(s.month!==target||!s.report.some(r=>r.source===source&&r.status==="prepared"))continue;
  const p=s.carryForward.packages.find(p=>p.source===source)?.package;
  if(!p||p.report?.month!==target||p.report?.source!==source)fail("JOURNAL_CORRUPT");
  const projection=JSON.parse(p.bundle).body.projection,b=projection.batch;
  if(b.source!==source||b.month!==target||!Number.isSafeInteger(b.sourceRevision)||!iso(projection.sourceAsOf))fail("JOURNAL_CORRUPT");
  return {sourceRevision:b.sourceRevision,sourceAsOf:projection.sourceAsOf};
 }
 return null;
}
function classify(h,v,s,historical){
 if(s.request===null)return "unavailable";
 const c=s.request.context,p=latestTarget(h,s.source,v.month);
 if(historical&&(!p||c.expectedRevision===0))return "historical_target_required";
 if(!p)return c.expectedRevision===0?"candidate":"prior_target_required";
 if(c.sourceRevision<p.sourceRevision||c.sourceAsOf<p.sourceAsOf)return "stale";
 if(c.sourceRevision===p.sourceRevision)return "review_required";
 return "candidate";
}
/** Read-only planning against prepared history, not accepted ledger state. Same revision never proves content equality. */
export async function planJournal(state,raw,asOf){
 const h=await history(state),v=reviewedRequest(raw,asOf);scope(h,v);
 const historical=v.month<highWater(h);
 const report=v.sources.map(s=>({source:s.source,status:classify(h,v,s,historical)}));
 const request=report.some(r=>r.status==="candidate")?json({...v,sources:v.sources.map((s,i)=>({source:s.source,request:report[i].status==="candidate"?s.request:null}))}):null;
 return {status:"planned",currentGeneration:h.entries.length,operation:historical?"correct":"prepare",month:v.month,report,request};
}

/** Byte-exact replay; previous committed session is the only source of the carry-forward map. */
export async function prepareJournal(state,requestId,expectedGeneration,raw,prepare,correction=false){
 if(typeof correction!=="boolean"||!idOK(requestId)||!Number.isSafeInteger(expectedGeneration)||expectedGeneration<0||typeof raw!=="string"||Buffer.byteLength(raw)>MAX_SESSION||typeof prepare!=="function")fail("JOURNAL_INVALID_REQUEST");
 const digest=hash(correction?"correction\0"+raw:raw),h=await history(state),old=replay(h,requestId,digest,expectedGeneration);
 if(old)return old;
 if(expectedGeneration!==h.entries.length)fail("JOURNAL_STALE_GENERATION");
 if(h.entries.length>=MAX_GENERATIONS)fail("JOURNAL_LIMIT");
 const v=reviewedRequest(raw);scope(h,v);
 const historical=v.month<highWater(h);
 if(correction!==historical)fail(correction?"JOURNAL_NOT_HISTORICAL":"JOURNAL_HISTORICAL_REQUIRES_CORRECTION");
 if(correction){
  const selected=v.sources.filter(s=>s.request!==null);
  if(!selected.length||selected.some(s=>classify(h,v,s,true)!=="candidate"))fail("JOURNAL_HISTORICAL_TARGET_CONFLICT");
 }
 const previous=h.entries.at(-1),session=checkedSession(await prepare(raw,previous?json(previous.body.session):null));
 if(session.ownerScope!==v.ownerScope||session.month!==v.month)fail("JOURNAL_SCOPE_CONFLICT");
 const body={version:1,generation:expectedGeneration+1,previousDigest:previous?.digest??null,requestId,requestDigest:digest,session};
 const entry={body,digest:hash(json(body))},encoded=json(entry),size=Buffer.byteLength(encoded);
 if(size>MAX_ENTRY||h.total+size>MAX_TOTAL)fail("JOURNAL_LIMIT");
 if(await publish(state,entry,encoded))return summary(entry,body.generation,"prepared");
 const winner=await history(state),same=replay(winner,requestId,digest,expectedGeneration);
 if(same)return same;
 fail("JOURNAL_STALE_GENERATION");
}
/** Historical request selection is read-only. Current-generation requirement is a local snapshot, not a D1 transaction. */
export async function journalRequest(state,requestId,latestOnly=false){
 if(!idOK(requestId))fail("JOURNAL_INVALID_REQUEST");
 const h=await history(state),entry=h.entries.find(x=>x.body.requestId===requestId);
 if(!entry)fail("JOURNAL_REQUEST_NOT_FOUND");
 if(latestOnly&&entry.body.generation!==h.entries.length)fail("JOURNAL_STALE_GENERATION");
 return {session:json(entry.body.session),status:summary(entry,h.entries.length,"found")};
}

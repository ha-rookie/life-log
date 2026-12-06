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
 const entries=[],ids=new Set();let total=0,previous=null,owner=null,priorMonth=null;
 for(let i=0;i<names.length;i++){
  const name=names[i];if(name!==file(i+1))fail("JOURNAL_HISTORY_GAP");
  const path=join(dir,name),s=await lstat(path);
  if(!s.isFile()||(s.mode&0o077)!==0||s.size>MAX_ENTRY||(total+=s.size)>MAX_TOTAL)fail("JOURNAL_INVALID_FILE");
  const raw=await readFile(path,"utf8");if(Buffer.byteLength(raw)!==s.size)fail("JOURNAL_INVALID_FILE");
  let v;try{v=JSON.parse(raw)}catch{fail("JOURNAL_CORRUPT")}
  if(!exact(v,["body","digest"])||!hex(v.digest)||!exact(v.body,["version","generation","previousDigest","requestId","requestDigest","session"])||v.body.version!==1||v.body.generation!==i+1||v.body.previousDigest!==previous||!idOK(v.body.requestId)||ids.has(v.body.requestId)||!hex(v.body.requestDigest)||hash(json(v.body))!==v.digest||json(v)!==raw)fail("JOURNAL_CORRUPT");
  const session=checkedSession(v.body.session);
  if(owner!==null&&(session.ownerScope!==owner||session.month<priorMonth))fail("JOURNAL_SCOPE_CONFLICT");
  owner=session.ownerScope;priorMonth=session.month;previous=v.digest;ids.add(v.body.requestId);entries.push(v);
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
/** Byte-exact replay; previous committed session is the only source of the carry-forward map. */
export async function prepareJournal(state,requestId,expectedGeneration,raw,prepare){
 if(!idOK(requestId)||!Number.isSafeInteger(expectedGeneration)||expectedGeneration<0||typeof raw!=="string"||Buffer.byteLength(raw)>MAX_SESSION||typeof prepare!=="function")fail("JOURNAL_INVALID_REQUEST");
 const digest=hash(raw),h=await history(state),old=replay(h,requestId,digest,expectedGeneration);
 if(old)return old;
 if(expectedGeneration!==h.entries.length)fail("JOURNAL_STALE_GENERATION");
 if(h.entries.length>=MAX_GENERATIONS)fail("JOURNAL_LIMIT");
 const previous=h.entries.at(-1),session=checkedSession(await prepare(raw,previous?json(previous.body.session):null));
 if(previous&&(session.ownerScope!==previous.body.session.ownerScope||session.month<previous.body.session.month))fail("JOURNAL_SCOPE_CONFLICT");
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

/** First household source-side handoff only. No network, D1, connector or raw logging. */
import {open,realpath,stat,link,unlink} from "node:fs/promises";
import {constants} from "node:fs";
import {join,relative,isAbsolute} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {createHash,randomUUID} from "node:crypto";
import {createServer} from "vite";
const root=await realpath(fileURLToPath(new URL("../",import.meta.url)));
const PACKAGE="household-2026-07.private.json",BUNDLE="household-2026-07.bundle.json",SOURCE="source.json";
const MAX=8*1024*1024,hash=s=>createHash("sha256").update(s).digest("hex");
const fail=code=>{throw Error(code)};
export async function privateDirectory(path){
 if(typeof process.getuid!=="function"||!path||!isAbsolute(path))fail("PRIVATE_POSIX_DIRECTORY_REQUIRED");
 const dir=await realpath(path),rel=relative(root,dir),info=await stat(dir);
 if(!rel||(!rel.startsWith(".."+(process.platform==="win32"?"\\":"/"))&&rel!==".."&&!isAbsolute(rel))||
 !info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077)!==0)fail("PRIVATE_DIRECTORY_REQUIRED");
 return dir;
}
async function readPrivate(dir,name,limit=MAX){
 const fd=await open(join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const info=await fd.stat();if(!info.isFile()||info.uid!==process.getuid()||(info.mode&0o077)!==0||info.size>limit)fail("PRIVATE_FILE_REQUIRED");
  const buffer=Buffer.alloc(limit+1);let n=0;
  while(n<buffer.length){const r=await fd.read(buffer,n,buffer.length-n,null);if(!r.bytesRead)break;n+=r.bytesRead}
  if(n>limit)fail("PRIVATE_FILE_TOO_LARGE");
  return new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,n));
 }finally{await fd.close()}
}
async function syncDir(dir){const fd=await open(dir,"r");try{await fd.sync()}finally{await fd.close()}}
/** Exclusive same-directory publication. A failed acknowledgement is not permission to regenerate. */
export async function publishExclusive(directory,name,raw){
 const dir=await privateDirectory(directory);
 if(![PACKAGE,BUNDLE].includes(name)||typeof raw!=="string"||Buffer.byteLength(raw)>MAX)fail("INVALID_PRIVATE_ARTIFACT");
 const tmp=join(dir,".handoff-"+randomUUID());let fd;
 try{
  fd=await open(tmp,"wx",0o600);await fd.writeFile(raw,"utf8");await fd.sync();await fd.close();fd=undefined;
  await link(tmp,join(dir,name));await syncDir(dir);
  if(await readPrivate(dir,name)!==raw)fail("PRIVATE_READBACK_MISMATCH");
 }finally{await fd?.close();await unlink(tmp).catch(()=>{});}
}
function inputScope(raw){
 const v=JSON.parse(raw);
 if(v?.source!=="household"||v?.context?.month!=="2026-07"||v.context.expectedRevision!==0||
 v.context.sourceRevision!==1||v.context.coverage!=="complete"||v.mutation!==null)fail("FIRST_SCOPE_ONLY");
}
function envelope(raw){
 const v=JSON.parse(raw);
 if(!v||Object.keys(v).length!==2||typeof v.package!=="string"||hash(v.package)!==v.digest)fail("PRIVATE_ARTIFACT_CORRUPT");
 const p=JSON.parse(v.package);
 if(p?.report?.source!=="household"||p.report.month!=="2026-07"||p.report.requestedCoverage!=="complete"||
 p.report.scopeComplete!==true||!Array.isArray(p.report.metrics)||!p.report.metrics.length||
 !p.report.metrics.every(m=>m.coverage==="complete"&&m.reconciled===true)||p.identityMap?.source!=="household")fail("FIRST_SCOPE_ONLY");
 return v.package;
}
export async function firstHandoff(mode,directory,now=new Date().toISOString()){
 if(mode!=="prepare"&&mode!=="export")fail("EXPLICIT_PREPARE_OR_EXPORT_REQUIRED");
 const dir=await privateDirectory(directory),asOf=new Date(Date.parse(now)+9*3600000).toISOString().slice(0,7);
 if(asOf<="2026-07")fail("FIRST_MONTH_NOT_CLOSED");
 // Never re-generate if committed artifact exists (even if corrupt).
 if(mode==="prepare"){
  try{await stat(join(dir,PACKAGE));fail("FIRST_ARTIFACT_EXISTS")}catch(e){if(e?.code!=="ENOENT")throw e}
  // A prior bundle without its private map means continuity is lost.
  try{await stat(join(dir,BUNDLE));fail("FIRST_ARTIFACT_EXISTS")}catch(e){if(e?.code!=="ENOENT")throw e}
 }
 const server=await createServer({root,configFile:false,server:{middlewareMode:true,hmr:false,watch:null},appType:"custom"});
 try{
  const api=await server.ssrLoadModule("/src/worker/life-capital-source-handoff.ts");
  const scope=await server.ssrLoadModule("/src/worker/life-capital-first-import-route.ts");
  if(mode==="prepare"){
   const raw=await readPrivate(dir,SOURCE);inputScope(raw);
   const p=await api.prepareSourceHandoffFromJson(raw,asOf,now);
   scope.assertFirstBundle(p.bundle);
   const pkg=JSON.stringify(p),artifact=JSON.stringify({package:pkg,digest:hash(pkg)});
   envelope(artifact);
   await publishExclusive(dir,PACKAGE,artifact);
   return {status:"private_artifact_saved",source:"household",month:"2026-07"};
  }
  const pkg=envelope(await readPrivate(dir,PACKAGE));
  const bundle=await api.exportHandoffBundle(pkg,asOf,now);scope.assertFirstBundle(bundle);
  try{await publishExclusive(dir,BUNDLE,bundle)}
  catch(e){if(e?.code!=="EEXIST"||await readPrivate(dir,BUNDLE)!==bundle)throw e}
  return {status:"bundle_saved",source:"household",month:"2026-07"};
 }finally{await server.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const [mode,flag,directory,...extra]=process.argv.slice(2);
  if(flag!=="--owner-private-first"||extra.length)fail("EXPLICIT_OWNER_FIRST_REQUIRED");
  console.log(JSON.stringify(await firstHandoff(mode,directory)));
 }catch(e){console.error(JSON.stringify({status:"blocked",code:e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"FIRST_HANDOFF_UNAVAILABLE"}));process.exitCode=1}
}

/** Explicit synthetic-only CLI; never loads project Wrangler configuration or deployed routes. */
import {mkdtemp,realpath,readFile,writeFile,stat,rm,lstat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname,basename,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {createServer} from "vite";
import {getPlatformProxy} from "wrangler";
import {prepareJournal,journalRequest,planJournal} from "./life-capital-private-journal.mjs";
import {decodeToolOperation,executeMasterUpdate,executeTransferBatch} from "./life-capital-tool-operation.mjs";
const root=fileURLToPath(new URL("../",import.meta.url));
const owner="synthetic_import_owner",prefix="lc4-import-synthetic-";
const config=JSON.stringify({name:"lc4-local-import-synthetic",compatibility_date:"2026-11-04",d1_databases:[{binding:"DB",database_name:"lc4-import-synthetic",database_id:"00000000-0000-4000-8000-000000000408",remote:false}]});
const args=process.argv.slice(2),mode=args.shift(),synthetic=args.shift();
const fail=code=>{throw Error(code)};
const out=v=>console.log(JSON.stringify(v));
async function readBounded(path,limit){
 if(!path)fail("FILE_REQUIRED");
 if((await stat(path)).size>limit)fail("IMPORT_TOO_LARGE");
 const raw=await readFile(path,"utf8");if(Buffer.byteLength(raw)>limit)fail("IMPORT_TOO_LARGE");return raw;
}
async function save(path,text){if(!path)fail("OUTPUT_REQUIRED");await writeFile(path,text,{flag:"wx",mode:0o600})}
const tmp=await realpath(tmpdir());
async function statePath(path){
 if(!path)fail("STATE_REQUIRED");
 const p=await realpath(resolve(path));
 if(dirname(p)!==tmp||!basename(p).startsWith(prefix)||await readBounded(join(p,"wrangler.json"),4096)!==config||await readBounded(join(p,"synthetic.marker"),128)!=="LC4_SYNTHETIC_ONLY_V1")fail("INVALID_SYNTHETIC_STATE");
 return p;
}
async function connect(p){return getPlatformProxy({configPath:join(p,"wrangler.json"),remoteBindings:false,persist:{path:join(p,"d1")}})}
async function initialize(){
 const p=await mkdtemp(join(tmp,prefix));let platform;
 try{
  await save(join(p,"wrangler.json"),config);
  platform=await connect(p);const db=platform.env.DB;
  const clean=s=>s.split("\n").filter(l=>!l.trimStart().startsWith("--")).join("\n");
  for(const file of ["0001_initial.sql","0010_life_capital_ledger.sql","0011_life_capital_accepted_compact.sql"]){
   const [head,...triggers]=(await readFile(join(root,"migrations",file),"utf8")).split("-- next-statement");
   for(const q of clean(head).split(";").map(s=>s.trim()).filter(Boolean))await db.prepare(q).run();
   for(const q of triggers)await db.prepare(clean(q).trim()).run();
  }
  await db.prepare("INSERT INTO owners(id,created_at) VALUES (?,?)").bind(owner,new Date().toISOString()).run();
  await platform.dispose();platform=undefined;
  await save(join(p,"synthetic.marker"),"LC4_SYNTHETIC_ONLY_V1");
  out({status:"initialized",state:p});
 }catch(e){await platform?.dispose();await rm(p,{recursive:true,force:true});throw e}
}
let server,platform;
try{
 if(synthetic!=="--synthetic")fail("EXPLICIT_SYNTHETIC_MODE_REQUIRED");
 if(mode==="init"){if(args.length)fail("INVALID_ARGUMENTS");await initialize()}
 else{
  const arity={tool:2,prepare:2,"prepare-values":2,"prepare-handoff":2,"export-handoff":2,"capture-table":2,"prepare-month":3,"export-month":3,"journal-prepare":4,"journal-correct":4,"journal-plan":3,"journal-status":2,"journal-preview":4,"journal-confirm":5,"journal-receipt":5,preview:3,confirm:4,receipt:4}[mode];
  if(!arity||args.length!==arity)fail("INVALID_ARGUMENTS");
  const now=new Date().toISOString(),asOf=new Date(Date.parse(now)+9*3600000).toISOString().slice(0,7);
  server=await createServer({root,configFile:false,server:{middlewareMode:true,hmr:false,watch:null},appType:"custom"});
  const api=await server.ssrLoadModule("/src/worker/life-capital-import-bundle.ts");
  if(mode==="tool"){
   const state=await statePath(args[0]),op=decodeToolOperation(await readBounded(args[1],16*1024*1024));
   const session=await server.ssrLoadModule("/src/worker/life-capital-monthly-session.ts");
   if(op.action==="master-updated"){
    const result=await executeMasterUpdate(op,asOf,{
     find:id=>journalRequest(state,id),
     plan:raw=>planJournal(state,raw,asOf),
     prepare:(id,generation,raw,correction)=>prepareJournal(state,id,generation,raw,(input,prior)=>session.prepareMonthSessionFromJson(input,prior,asOf,now,true),correction)
    });
    out(result);if(result.transferStatus==="blocked")process.exitCode=2;
   }else if(op.action==="transfer-batch"){
    const result=await executeTransferBatch(op,{
     find:(id,latest)=>journalRequest(state,id,latest),
     invoke:async(raw,entry,phase)=>{
      const bundle=await session.exportMonthSessionBundle(raw,entry.source,asOf,now,true);
      platform??=await connect(state);const db=platform.env.DB;
      return phase==="preview"?api.previewImportBundle(db,owner,asOf,now,bundle):api.executeImportBundle(db,owner,asOf,now,bundle,JSON.stringify(entry.basis),entry.basisDigest,phase);
     }
    });
    out(result);if(result.status==="partial"||result.status==="blocked")process.exitCode=2;
   }else if(op.action==="plan"){
    const {request,...report}=await planJournal(state,JSON.stringify(op.request),asOf);
    if(request!==null)await save(join(state,op.candidateName),request);
    out({...report,candidateWritten:request!==null});
   }else if(op.action==="prepare"||op.action==="correct"){
    const path=join(state,op.candidateName),info=await lstat(path);
    if(!info.isFile()||(info.mode&0o077)!==0)fail("INVALID_TOOL_CANDIDATE");
    const raw=await readBounded(path,session.MONTH_SESSION_MAX_BYTES);
    const result=await prepareJournal(state,op.requestId,op.expectedGeneration,raw,(input,prior)=>session.prepareMonthSessionFromJson(input,prior,asOf,now,true),op.action==="correct");
    out(result);
   }else{
    const request=await journalRequest(state,op.requestId,op.action==="preview"||op.action==="confirm");
    if(op.action==="status")out(request.status);
    else{
     const bundle=await session.exportMonthSessionBundle(request.session,op.source,asOf,now,true);
     platform=await connect(state);const db=platform.env.DB;
     if(op.action==="preview"){
      const result=await api.previewImportBundle(db,owner,asOf,now,bundle);
      out(result);if(result.status==="blocked")process.exitCode=2;
     }else{
      const result=await api.executeImportBundle(db,owner,asOf,now,bundle,JSON.stringify(op.basis),op.basisDigest,op.action);
      out(result);if(result.status!=="applied"&&result.status!=="duplicate")process.exitCode=2;
     }
    }
   }
  }else if(mode.startsWith("journal-")){
   const state=await statePath(args[0]),id=args[1];
   const session=await server.ssrLoadModule("/src/worker/life-capital-monthly-session.ts");
   if(mode==="journal-plan"){
    const raw=await readBounded(args[1],session.MONTH_SESSION_MAX_BYTES);
    const {request,...report}=await planJournal(state,raw,asOf);
    if(request!==null)await save(args[2],request);
    out({...report,candidateWritten:request!==null});
   }else if(mode==="journal-prepare"||mode==="journal-correct"){
    if(!/^(0|[1-9][0-9]*)$/.test(args[2]))fail("JOURNAL_INVALID_REQUEST");
    const raw=await readBounded(args[3],session.MONTH_SESSION_MAX_BYTES);
    const result=await prepareJournal(state,id,Number(args[2]),raw,(input,prior)=>session.prepareMonthSessionFromJson(input,prior,asOf,now,true),mode==="journal-correct");
    out(result);
   }else{
    const request=await journalRequest(state,id,mode==="journal-preview"||mode==="journal-confirm");
    if(mode==="journal-status")out(request.status);
    else{
     const bundle=await session.exportMonthSessionBundle(request.session,args[2],asOf,now,true);
     platform=await connect(state);const db=platform.env.DB;
     if(mode==="journal-preview"){
      const result=await api.previewImportBundle(db,owner,asOf,now,bundle);
      if(result.status!=="blocked")await save(args[3],JSON.stringify(result.basis));
      out(result);if(result.status==="blocked")process.exitCode=2;
     }else{
      const basis=await readBounded(args[3],8192);
      const result=await api.executeImportBundle(db,owner,asOf,now,bundle,basis,args[4],mode==="journal-confirm"?"confirm":"receipt");
      out(result);if(result.status!=="applied"&&result.status!=="duplicate")process.exitCode=2;
     }
    }
   }
  }else if(mode==="capture-table"){
   const capture=await server.ssrLoadModule("/src/worker/life-capital-sheet-capture.ts");
   const handoff=await server.ssrLoadModule("/src/worker/life-capital-source-handoff.ts");
   const raw=await readBounded(args[0],handoff.HANDOFF_MAX_BYTES);
   const result=capture.captureSheetTableFromJson(raw);
   await save(args[1],JSON.stringify(result));out({status:"captured",report:result.report});
  }else if(mode==="prepare-month"||mode==="export-month"){
   const session=await server.ssrLoadModule("/src/worker/life-capital-monthly-session.ts");
   const raw=await readBounded(args[0],session.MONTH_SESSION_MAX_BYTES);
   if(mode==="prepare-month"){
    const prior=args[1]==="-"?null:await readBounded(args[1],session.MONTH_SESSION_MAX_BYTES);
    const result=await session.prepareMonthSessionFromJson(raw,prior,asOf,now);
    await save(args[2],JSON.stringify(result));out({status:"prepared",month:result.month,report:result.report});
   }else{
    const bundle=await session.exportMonthSessionBundle(raw,args[1],asOf,now);
    await save(args[2],bundle);out({status:"exported",bytes:Buffer.byteLength(bundle)});
   }
  }else if(mode==="prepare-handoff"||mode==="export-handoff"){
   const handoff=await server.ssrLoadModule("/src/worker/life-capital-source-handoff.ts");
   const raw=await readBounded(args[0],handoff.HANDOFF_MAX_BYTES);
   if(mode==="prepare-handoff"){
    const result=await handoff.prepareSourceHandoffFromJson(raw,asOf,now);await save(args[1],JSON.stringify(result));out({status:"prepared",report:result.report});
   }else{const bundle=await handoff.exportHandoffBundle(raw,asOf,now);await save(args[1],bundle);out({status:"exported",bytes:Buffer.byteLength(bundle)})}
  }else if(mode==="prepare"||mode==="prepare-values"){
   const raw=await readBounded(args[0],api.IMPORT_SOURCE_MAX_BYTES);
   const bundle=await (mode==="prepare-values"?api.createImportBundleFromValuesJson(raw,asOf,now):api.createImportBundleFromJson(raw,asOf,now));await save(args[1],bundle);
   out({status:"prepared",bytes:Buffer.byteLength(bundle)});
  }else{
   platform=await connect(await statePath(args[0]));
   const db=platform.env.DB,bundle=await readBounded(args[1],api.IMPORT_BUNDLE_MAX_BYTES);
   if(mode==="preview"){
    const result=await api.previewImportBundle(db,owner,asOf,now,bundle);
    if(result.status!=="blocked")await save(args[2],JSON.stringify(result.basis));
    out(result);if(result.status==="blocked")process.exitCode=2;
   }else{
    const basis=await readBounded(args[2],8192);
    const result=await api.executeImportBundle(db,owner,asOf,now,bundle,basis,args[3],mode);
    out(result);if(result.status!=="applied"&&result.status!=="duplicate")process.exitCode=2;
   }
  }
 }
}catch(e){
 const code=e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"LOCAL_IMPORT_FAILED";
 out({status:"blocked",code});process.exitCode=1;
}finally{try{await platform?.dispose()}finally{await server?.close()}}

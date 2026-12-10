/** Synthetic tool-facing envelope for explicit caller-driven imports. No external I/O or authority inferred. */
const SOURCES=["household","amazon","rakuten","travel","dining","uber","kobo","attendance","golf"];
const rec=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const fail=code=>{throw Error(code)};
const opaque=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,128}$/.test(v);
const requestId=v=>opaque(v)&&v.length<=80;
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const candidate=v=>typeof v==="string"&&/^candidate-[A-Za-z0-9_-]{8,80}\.json$/.test(v);
const shapes={
 "master-updated":["receipt","request","expectedGeneration","correction"],
 "transfer-batch":["requestId","phase","entries"],
 plan:["request","candidateName"],
 prepare:["requestId","expectedGeneration","candidateName"],
 correct:["requestId","expectedGeneration","candidateName"],
 status:["requestId"],
 preview:["requestId","source"],
 confirm:["requestId","source","basis","basisDigest","confirmed"],
 receipt:["requestId","source","basis","basisDigest"]
};
export function decodeToolOperation(raw){
 if(typeof raw!=="string"||Buffer.byteLength(raw)>16*1024*1024)fail("INVALID_TOOL_OPERATION");
 let v;try{v=JSON.parse(raw)}catch{fail("INVALID_TOOL_OPERATION")}
 if(!rec(v)||v.version!==1||typeof v.action!=="string"||!Object.prototype.hasOwnProperty.call(shapes,v.action)||!exact(v,["version","action",...shapes[v.action]]))fail("INVALID_TOOL_OPERATION");
 if(v.action==="master-updated"){validateMasterUpdate(v);return v;}
 if(v.action==="transfer-batch"){validateTransferBatch(v);return v;}
 if("requestId" in v&&!requestId(v.requestId)||"source" in v&&!SOURCES.includes(v.source)||"candidateName" in v&&!candidate(v.candidateName)||"expectedGeneration" in v&&(!Number.isSafeInteger(v.expectedGeneration)||v.expectedGeneration<0)||"request" in v&&!rec(v.request)||"basis" in v&&(!rec(v.basis)||Buffer.byteLength(JSON.stringify(v.basis))>8192)||"basisDigest" in v&&!hex(v.basisDigest)||v.action==="confirm"&&v.confirmed!==true)fail("INVALID_TOOL_OPERATION");
 return v;
}

const month=v=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
const uuid=v=>typeof v==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
function validateMasterUpdate(op){
 const r=op.receipt;
 if(!exact(r,["status","operationId","changes"])||!["succeeded","failed","unknown"].includes(r.status)||!uuid(r.operationId)||!Array.isArray(r.changes)||r.changes.length>1000||
 !Number.isSafeInteger(op.expectedGeneration)||op.expectedGeneration<0||typeof op.correction!=="boolean"||
 (op.request!==null&&!rec(op.request)))fail("INVALID_MASTER_UPDATE");
 if(r.status!=="succeeded"&&(r.changes.length||op.request!==null))fail("INVALID_MASTER_UPDATE");
 for(const c of r.changes){
  if(!exact(c,["source","beforeMonth","afterMonth"])||!SOURCES.includes(c.source)||
   (c.beforeMonth!==null&&!month(c.beforeMonth))||(c.afterMonth!==null&&!month(c.afterMonth))||
   (c.beforeMonth===null&&c.afterMonth===null))fail("INVALID_MASTER_UPDATE");
 }
}
/** Caller attestation only; does not authenticate an external write. All injected operations are existing local journal operations. */
export async function executeMasterUpdate(op,asOf,{find,plan,prepare}){
 validateMasterUpdate(op);
 if(!month(asOf))fail("INVALID_MASTER_UPDATE");
 const {receipt,request,expectedGeneration,correction}=op;
 const masterStatus=receipt.status;
 if(masterStatus!=="succeeded")return {masterStatus,transferStatus:"not_started"};
 const byMonth=new Map();
 for(const c of receipt.changes)for(const m of [c.beforeMonth,c.afterMonth]){
  if(m===null)continue;
  if(!byMonth.has(m))byMonth.set(m,new Set());
  byMonth.get(m).add(c.source);
 }
 const scope=[...byMonth].sort(([a],[b])=>a.localeCompare(b)).map(([month,sources])=>({month,sources:[...sources].sort(),status:month<asOf?"closed":"pending"}));
 const result={masterStatus,scope};
 if(!scope.length||request===null)return {...result,transferStatus:"pending"};
 const target=scope.find(s=>s.month===request.month);
 if(!target)return {...result,transferStatus:"blocked",code:"MASTER_SCOPE_MISMATCH"};
 if(target.status==="pending")return {...result,transferStatus:"pending"};
 const requestId="update_"+receipt.operationId+"_"+target.month;
 try{
  if(!Array.isArray(request.sources)||request.sources.length!==SOURCES.length)fail("MASTER_SCOPE_MISMATCH");
  const seen=new Set();
  for(const s of request.sources){
   if(!exact(s,["source","request"])||!SOURCES.includes(s.source)||seen.has(s.source)||
    (target.sources.includes(s.source)?!rec(s.request):s.request!==null))fail("MASTER_SCOPE_MISMATCH");
   seen.add(s.source);
   if(s.request!==null&&receipt.changes.some(c=>c.source===s.source&&c.beforeMonth===target.month&&c.afterMonth!==target.month)&&
    s.request.context?.expectedRevision>0&&!rec(s.request.mutation))fail("MASTER_MUTATION_EVIDENCE_REQUIRED");
  }
  const raw=JSON.stringify(request);
  let existing=false;
  try{await find(requestId);existing=true}catch(e){if(e?.message!=="JOURNAL_REQUEST_NOT_FOUND")throw e}
  if(!existing){
   const p=await plan(raw);
   if(p.currentGeneration!==expectedGeneration)fail("JOURNAL_STALE_GENERATION");
   if(p.operation!==(correction?"correct":"prepare")||target.sources.some(source=>!p.report.some(r=>r.source===source&&r.status==="candidate")))fail("MASTER_PLAN_BLOCKED");
  }
  const prepared=await prepare(requestId,expectedGeneration,raw,correction);
  const allPrepared=target.sources.every(source=>prepared.report.some(r=>r.source===source&&r.status==="prepared"));
  return {...result,requestId,transferStatus:allPrepared?(prepared.status==="replayed"?"replayed":"prepared"):"blocked",...(allPrepared?{}:{code:"MASTER_SOURCE_PREPARATION_BLOCKED"}),journal:prepared};
 }catch(e){
  const code=e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"MASTER_TRANSFER_FAILED";
  return {...result,requestId,transferStatus:"blocked",code};
 }
}

function validateTransferBatch(op){
 if(!requestId(op.requestId)||!["preview","confirm","receipt"].includes(op.phase)||!Array.isArray(op.entries)||op.entries.length<1||op.entries.length>SOURCES.length)fail("INVALID_TRANSFER_BATCH");
 const seen=new Set();
 for(const e of op.entries){
  const keys=op.phase==="preview"?["source"]:op.phase==="confirm"?["source","basis","basisDigest","confirmed"]:["source","basis","basisDigest"];
  if(!exact(e,keys)||!SOURCES.includes(e.source)||seen.has(e.source))fail("INVALID_TRANSFER_BATCH");
  seen.add(e.source);
  if(op.phase!=="preview"&&(!rec(e.basis)||Buffer.byteLength(JSON.stringify(e.basis))>8192||!hex(e.basisDigest)||e.basis.digest!==e.basisDigest||!rec(e.basis.body)||e.basis.body.source!==e.source||op.phase==="confirm"&&e.confirmed!==true))fail("INVALID_TRANSFER_BATCH");
 }
}
const transferError=e=>e instanceof Error&&/^[A-Z][A-Z0-9_]{1,79}$/.test(e.message)?e.message:"TRANSFER_SOURCE_FAILED";
/** One explicitly selected, bounded phase. Source outcomes are independent, never a cross-source transaction. */
export async function executeTransferBatch(op,{find,invoke}){
 validateTransferBatch(op);
 const {requestId,phase,entries}=op;
 const request=await find(requestId,phase!=="receipt");
 const report=request.status.report,month=request.status.month;
 const prepared=new Map(report.filter(r=>r.status==="prepared").map(r=>[r.source,r]));
 const selected=new Set(entries.map(e=>e.source));
 // Validate every selected slot and saved basis scope before invoking even the first source.
 for(const e of entries){
  const slot=prepared.get(e.source);
  if(!slot)fail("TRANSFER_SOURCE_NOT_PREPARED");
  if(phase!=="preview"&&(e.basis.body.month!==month||e.basis.body.commandId!==slot.commandId))fail("TRANSFER_BASIS_SCOPE_MISMATCH");
 }
 const results=[];
 for(const e of entries){
  let result;
  try{
   result=await invoke(request.session,e,phase);
   if(!rec(result)||typeof result.status!=="string")fail("TRANSFER_INVALID_RESULT");
   if(phase!=="preview"&&["applied","duplicate"].includes(result.status)){
    const v=result.evidence;
    if(!rec(v)||v.batchId!==prepared.get(e.source).commandId||!Number.isSafeInteger(v.revision)||v.revision<1||!Number.isSafeInteger(v.currentRevision)||v.currentRevision<v.revision||v.visibility!==(v.currentRevision===v.revision?"current":"superseded"))fail("TRANSFER_RECEIPT_INVALID");
   }
  }catch(e){result={status:"blocked",code:transferError(e)}}
  results.push({source:e.source,result});
 }
 const good=results.filter(r=>phase==="preview"?["ready","duplicate"].includes(r.result.status):["applied","duplicate"].includes(r.result.status)).length;
 return {requestId,month,phase,status:good===entries.length?(phase==="preview"?"all_ready":"all_receipts"):good?"partial":"blocked",results,unselectedPrepared:[...prepared.keys()].filter(s=>!selected.has(s))};
}

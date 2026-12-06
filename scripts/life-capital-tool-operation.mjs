/** Synthetic tool-facing envelope and source observation. No external I/O or authority inferred. */
const SOURCES=["household","amazon","rakuten","travel","dining","uber","kobo","attendance","golf"];
const rec=v=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const exact=(v,keys)=>rec(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const fail=code=>{throw Error(code)};
const opaque=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,128}$/.test(v);
const requestId=v=>opaque(v)&&v.length<=80;
const month=v=>typeof v==="string"&&/^20\d{2}-(0[1-9]|1[0-2])$/.test(v);
const iso=v=>typeof v==="string"&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const metadata=v=>v===null||exact(v,["ref","modifiedTime"])&&opaque(v.ref)&&iso(v.modifiedTime);
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const candidate=v=>typeof v==="string"&&/^candidate-[A-Za-z0-9_-]{8,80}\.json$/.test(v);
export function observeMasterChanges(v,asOf){
 if(!month(asOf)||!exact(v,["version","sources"])||v.version!==1||!Array.isArray(v.sources)||v.sources.length!==SOURCES.length)fail("INVALID_MASTER_OBSERVATION");
 const seen=new Set(),report=[];
 for(const row of v.sources){
  if(!exact(row,["source","previous","current","impact"])||!SOURCES.includes(row.source)||seen.has(row.source)||!metadata(row.previous)||!metadata(row.current))fail("INVALID_MASTER_OBSERVATION");
  seen.add(row.source);
  const p=row.previous,c=row.current,i=row.impact;let status,closedMonths=[],deferredMonths=[];
  if(i!==null){
   if(!p||!c||p.ref!==c.ref||c.modifiedTime<=p.modifiedTime||!exact(i,["basis","before","after","months","complete"])||i.basis!=="reviewed_change_scope"||i.before!==p.modifiedTime||i.after!==c.modifiedTime||i.complete!==true||!Array.isArray(i.months)||i.months.length>120||i.months.some(m=>!month(m)||m>asOf)||new Set(i.months).size!==i.months.length)fail("INVALID_MASTER_IMPACT");
  }
  if(c===null)status="metadata_unavailable";
  else if(p===null)status="baseline_required";
  else if(c.ref!==p.ref)status="reference_changed";
  else if(c.modifiedTime<p.modifiedTime)status="stamp_regressed";
  else if(c.modifiedTime===p.modifiedTime)status="same_stamp";
  else if(i===null)status="changed_scope_unknown";
  else{
   status="changed_scope_reviewed";
   closedMonths=i.months.filter(m=>m<asOf).sort();
   deferredMonths=i.months.filter(m=>m===asOf);
  }
  report.push({source:row.source,status,closedMonths,deferredMonths});
 }
 return {status:"observed",report};
}
const shapes={
 observe:["observation"],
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
 if("requestId" in v&&!requestId(v.requestId)||"source" in v&&!SOURCES.includes(v.source)||"candidateName" in v&&!candidate(v.candidateName)||"expectedGeneration" in v&&(!Number.isSafeInteger(v.expectedGeneration)||v.expectedGeneration<0)||"request" in v&&!rec(v.request)||"basis" in v&&(!rec(v.basis)||Buffer.byteLength(JSON.stringify(v.basis))>8192)||"basisDigest" in v&&!hex(v.basisDigest)||v.action==="confirm"&&v.confirmed!==true)fail("INVALID_TOOL_OPERATION");
 return v;
}

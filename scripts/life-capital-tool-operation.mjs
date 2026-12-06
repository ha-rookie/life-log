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

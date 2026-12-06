import {it,expect} from "vitest";
import {decodeToolOperation,executeMasterUpdate,executeTransferBatch} from "../scripts/life-capital-tool-operation.mjs";
const decode=v=>decodeToolOperation(JSON.stringify({version:1,...v}));
it("unified operation accepts strict plan and explicit confirmation only",()=>{
 expect(decode({action:"plan",request:{},candidateName:"candidate-synthetic-001.json"}).action).toBe("plan");
 const c={action:"confirm",requestId:"synthetic-request",source:"golf",basis:{},basisDigest:"a".repeat(64),confirmed:true};
 expect(decode(c).action).toBe("confirm");
 expect(()=>decode({...c,confirmed:false})).toThrow("INVALID_TOOL_OPERATION");
 const {confirmed,...without}=c;expect(()=>decode(without)).toThrow("INVALID_TOOL_OPERATION");
 expect(decode({...without,action:"receipt"}).action).toBe("receipt");
});
it("rejects extra fields, unknown actions, path traversal and invalid generation/digest",()=>{
 for(const v of [{action:"__proto__"},{action:"status",requestId:"synthetic-id",autoConfirm:true},{action:"plan",request:{},candidateName:"../candidate-synthetic.json"},{action:"prepare",requestId:"synthetic-id",expectedGeneration:-1,candidateName:"candidate-synthetic.json"},{action:"receipt",requestId:"synthetic-id",source:"golf",basis:{},basisDigest:"bad"}])expect(()=>decode(v)).toThrow("INVALID_TOOL_OPERATION");
});

it("rejects removed observation and polling operations",()=>{
 for(const action of ["observe","watch","poll"])expect(()=>decode({action,observation:{}})).toThrow("INVALID_TOOL_OPERATION");
});

const operationId="12345678-1234-4234-8234-123456789abc";
const sources=["household","amazon","rakuten","travel","dining","uber","kobo","attendance","golf"];
const receipt=(status,changes=[])=>({status,operationId,changes});
const change={source:"golf",beforeMonth:"2026-09",afterMonth:"2026-10"};
const request=(month,source="golf")=>({version:1,ownerScope:"synthetic_scope",month,sources:sources.map(s=>({source:s,request:s===source?{context:{expectedRevision:0}}:null}))});
const op=(r,q=null)=>decode({action:"master-updated",receipt:r,request:q,expectedGeneration:0,correction:false});
const noCalls={find:()=>{throw Error("UNEXPECTED_CALL")},plan:()=>{throw Error("UNEXPECTED_CALL")},prepare:()=>{throw Error("UNEXPECTED_CALL")}};
it("blocks failed or unknown master outcomes and open or unknown scope without calling journal",async()=>{
 for(const status of ["failed","unknown"])expect(await executeMasterUpdate(op(receipt(status)),"2026-11",noCalls)).toEqual({masterStatus:status,transferStatus:"not_started"});
 expect(await executeMasterUpdate(op(receipt("succeeded")),"2026-11",noCalls)).toMatchObject({transferStatus:"pending",scope:[]});
 expect(await executeMasterUpdate(op(receipt("succeeded",[{...change,afterMonth:"2026-11"}]),request("2026-11")),"2026-11",noCalls)).toMatchObject({transferStatus:"pending"});
 expect(await executeMasterUpdate(op(receipt("succeeded",[change]),request("2026-08")),"2026-11",noCalls)).toMatchObject({transferStatus:"blocked",code:"MASTER_SCOPE_MISMATCH"});
 expect(await executeMasterUpdate(op(receipt("succeeded",[change]),request("2026-10","amazon")),"2026-11",noCalls)).toMatchObject({transferStatus:"blocked",code:"MASTER_SCOPE_MISMATCH"});
 expect(()=>op(receipt("failed",[change]))).toThrow("INVALID_MASTER_UPDATE");
 expect(()=>op(receipt("succeeded",[{...change,beforeMonth:null,afterMonth:null}]))).toThrow("INVALID_MASTER_UPDATE");
});
it("includes both moved months, stable request ID, exact scoped preparation and replay",async()=>{
 const q=request("2026-10"),o=op(receipt("succeeded",[change]),q);
 const calls=[];let exists=false;
 const deps={find:async id=>{calls.push(["find",id]);if(!exists)throw Error("JOURNAL_REQUEST_NOT_FOUND");},
 plan:async raw=>{calls.push(["plan",raw]);return {currentGeneration:0,operation:"prepare",report:[{source:"golf",status:"candidate"}]};},
 prepare:async(id,generation,raw,correction)=>{calls.push(["prepare",id,generation,raw,correction]);const status=exists?"replayed":"prepared";exists=true;return {status,report:[{source:"golf",status:"prepared"}]};}};
 const first=await executeMasterUpdate(o,"2026-11",deps);
 expect(first).toMatchObject({masterStatus:"succeeded",transferStatus:"prepared",scope:[{month:"2026-09",sources:["golf"],status:"closed"},{month:"2026-10",sources:["golf"],status:"closed"}]});
 expect(calls.at(-1)).toEqual(["prepare",first.requestId,0,JSON.stringify(q),false]);
 expect(await executeMasterUpdate(o,"2026-11",deps)).toMatchObject({requestId:first.requestId,transferStatus:"replayed"});
 expect(calls.filter(c=>c[0]==="plan")).toHaveLength(1);
 const deleted=request("2026-09");deleted.sources.find(s=>s.source==="golf").request.context.expectedRevision=1;
 expect(await executeMasterUpdate(op(receipt("succeeded",[change]),deleted),"2026-11",noCalls)).toMatchObject({transferStatus:"blocked",code:"MASTER_MUTATION_EVIDENCE_REQUIRED"});
});

it("preserves master success when affected source preparation is blocked",async()=>{
 const o=op(receipt("succeeded",[change]),request("2026-10"));
 const result=await executeMasterUpdate(o,"2026-11",{
  find:async()=>{throw Error("JOURNAL_REQUEST_NOT_FOUND")},
  plan:async()=>({currentGeneration:0,operation:"prepare",report:[{source:"golf",status:"candidate"}]}),
  prepare:async()=>({status:"prepared",report:[{source:"golf",status:"blocked"}]})
 });
 expect(result).toMatchObject({masterStatus:"succeeded",transferStatus:"blocked",code:"MASTER_SOURCE_PREPARATION_BLOCKED"});
});

const batchId="synthetic-batch-001",batchMonth="2026-10",digest="a".repeat(64);
const batchEntry=(source,confirmed=false)=>({source,basis:{body:{source,month:batchMonth,commandId:batchId+"-"+source},digest},basisDigest:digest,...(confirmed?{confirmed:true}:{})});
const batch=(phase,entries)=>decode({action:"transfer-batch",requestId:"synthetic-request",phase,entries});
const found={session:"private-session",status:{month:batchMonth,report:["golf","kobo","uber"].map(source=>({source,status:source==="uber"?"unavailable":"prepared",commandId:batchId+"-"+source}))}};
const ledgerReceipt=source=>({status:"duplicate",evidence:{batchId:batchId+"-"+source,revision:1,currentRevision:1,visibility:"current"}});
it("batch decoder rejects duplicate, unknown, missing confirmation and cross-source basis",()=>{
 expect(batch("preview",[{source:"golf"}]).phase).toBe("preview");
 for(const entries of [[],[{source:"golf"},{source:"golf"}],[{source:"bad"}]])expect(()=>batch("preview",entries)).toThrow("INVALID_TRANSFER_BATCH");
 expect(()=>batch("confirm",[batchEntry("golf")])).toThrow("INVALID_TRANSFER_BATCH");
 expect(()=>batch("receipt",[batchEntry("golf",true)])).toThrow("INVALID_TRANSFER_BATCH");
 expect(()=>batch("receipt",[{...batchEntry("golf"),source:"kobo"}])).toThrow("INVALID_TRANSFER_BATCH");
});
it("preflights all slots and basis scope before any source call",async()=>{
 const deps={find:async()=>found,invoke:()=>{throw Error("UNEXPECTED_CALL")}};
 await expect(executeTransferBatch(batch("preview",[{source:"golf"},{source:"uber"}]),deps)).rejects.toThrow("TRANSFER_SOURCE_NOT_PREPARED");
 const bad=batchEntry("kobo",true);bad.basis.body.commandId="other-command";
 await expect(executeTransferBatch(batch("confirm",[batchEntry("golf",true),bad]),deps)).rejects.toThrow("TRANSFER_BASIS_SCOPE_MISMATCH");
});
it("preview is not registration, confirmation reports partial evidence, receipt is historical read-only",async()=>{
 const calls=[];
 const deps={find:async(id,latest)=>{calls.push(["find",latest]);return found},invoke:async(raw,e,phase)=>{
  calls.push([raw,e.source,phase]);
  if(phase==="preview")return {status:"ready"};
  if(e.source==="kobo")throw Error("READBACK_UNAVAILABLE");
  return ledgerReceipt(e.source);
 }};
 expect(await executeTransferBatch(batch("preview",[{source:"golf"}]),deps)).toMatchObject({status:"all_ready",unselectedPrepared:["kobo"]});
 const confirmed=await executeTransferBatch(batch("confirm",[batchEntry("golf",true),batchEntry("kobo",true)]),deps);
 expect(confirmed).toMatchObject({status:"partial",results:[{source:"golf",result:{status:"duplicate"}},{source:"kobo",result:{status:"blocked",code:"READBACK_UNAVAILABLE"}}]});
 expect(await executeTransferBatch(batch("receipt",[batchEntry("golf")]),deps)).toMatchObject({status:"all_receipts",unselectedPrepared:["kobo"]});
 expect(calls.filter(c=>c[0]==="find")).toEqual([["find",true],["find",true],["find",false]]);
 expect(calls.at(-1)).toEqual(["private-session","golf","receipt"]);
 const invalid=await executeTransferBatch(batch("receipt",[batchEntry("golf")]),{find:deps.find,invoke:async()=>({status:"duplicate"})});
 expect(invalid).toMatchObject({status:"blocked",results:[{result:{code:"TRANSFER_RECEIPT_INVALID"}}]});
});

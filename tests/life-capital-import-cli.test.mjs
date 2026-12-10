import {it,expect} from "vitest";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {LC_REGISTRY} from "../src/shared/life-capital-projection";
const countContext={sourceRevision:1,expectedRevision:0,coverage:"complete",definitionVersion:"v1",expectedCount:1};
const table=(header,data)=>({header,rows:data.map(v=>Array.from({length:header.length},(_,i)=>v[i]??null))});
const d=(table,row,key,kind)=>({table,row,key,kind});
it("synthetic CLI performs prepare/preview/confirm/receipt in separate processes",async()=>{
  const folder=await mkdtemp(join(tmpdir(),"lc4-cli-test-"));let state;
  const run=async(...args)=>{
   const r=await promisify(execFile)(process.execPath,["scripts/life-capital-import-local.mjs",...args],{timeout:30000,maxBuffer:1048576});
   const line=r.stdout.trim().split("\n").filter(l=>l.startsWith("{")).at(-1);
   if(!line)throw Error("CLI_RESULT_MISSING");
   return JSON.parse(line);
  };
  try{
   const initialized=await run("init","--synthetic");expect(initialized.status).toBe("initialized");state=initialized.state;if(!state)throw Error("CLI_STATE_MISSING");
   const inputPath=join(folder,"input.json"),bundlePath=join(folder,"bundle.json"),basisPath=join(folder,"basis.json");
   const clock=new Date(),jst=new Date(clock.getTime()+9*3600000);
   const previous=new Date(Date.UTC(jst.getUTCFullYear(),jst.getUTCMonth()-1,1)).toISOString().slice(0,7);
   const input={source:"golf",context:{...countContext,month:previous,sourceAsOf:clock.toISOString()},tables:{rounds:table(COUNT_HEADERS.golf.rounds,[{0:previous+"-05",1:"synthetic-course",2:90}])},decisions:[d("rounds",0,"id_"+"1".repeat(32),"played")]};
   await writeFile(inputPath,JSON.stringify(input),{mode:0o600});
   expect((await run("prepare","--synthetic",inputPath,bundlePath)).status).toBe("prepared");
   const valuePath=join(folder,"values.json"),valueBundle=join(folder,"values-bundle.json");
   const raw=structuredClone(input);raw.tables.rounds.rows[0][0]=(Date.parse(previous+"-05T00:00:00Z")-Date.UTC(1899,11,30))/86400000;raw.tables.rounds.rows[0][2]="90";
   await writeFile(valuePath,JSON.stringify({version:1,mode:"sheets_serial",scope:"independently_reconciled",input:raw,reviews:[{table:"rounds",row:0,kind:"played",statuses:[],basis:"source_evidence"}]}),{mode:0o600});
   expect((await run("prepare-values","--synthetic",valuePath,valueBundle)).status).toBe("prepared");
   expect(await readFile(valueBundle,"utf8")).toBe(await readFile(bundlePath,"utf8"));
   const handoffPath=join(folder,"handoff-input.json"),privatePackage=join(folder,"handoff-private.json"),exported=join(folder,"handoff-bundle.json");
   const snapshot=clock.toISOString(),anchor="synthetic-reviewed-round",key=input.decisions[0].key;
   const context={...input.context};delete context.expectedCount;
   const handoff={version:1,ownerScope:"synthetic_scope",source:"golf",mode:"sheets_serial",snapshot,context,
    tables:{rounds:{header:COUNT_HEADERS.golf.rounds,scope:"whole_table",snapshotBefore:snapshot,snapshotAfter:snapshot,extent:1,end:"source_end",pages:[{offset:0,snapshot,rows:[{cells:raw.tables.rounds.rows[0],review:{kind:"played",statuses:[],basis:"source_evidence",identity:{basis:"reviewed_reference",anchor,occurrence:"event"},allowNew:false,classification:null}}]}]}},
    identityMap:{version:1,ownerScope:"synthetic_scope",source:"golf",entries:[{basis:"reviewed_reference",anchor,occurrence:"event",key}]},allowNewIdentities:false,independent:{basis:"independent_source_total",metrics:[{metric:"rounds",value:1}]},attendance:null,mutation:null};
   await writeFile(handoffPath,JSON.stringify(handoff),{mode:0o600});
   expect((await run("prepare-handoff","--synthetic",handoffPath,privatePackage)).status).toBe("prepared");
   expect((await run("export-handoff","--synthetic",privatePackage,exported)).status).toBe("exported");
   expect(await readFile(exported,"utf8")).toBe(await readFile(valueBundle,"utf8"));
   expect(await readFile(exported,"utf8")).not.toContain(anchor);
   const preview=await run("preview","--synthetic",state,exported,basisPath);expect(preview.status).toBe("ready");if(!preview.basis)throw Error("CLI_BASIS_MISSING");
   expect(await run("confirm","--synthetic",state,exported,basisPath,preview.basis.digest)).toMatchObject({status:"applied",evidence:{revision:1}});
   expect(await run("receipt","--synthetic",state,exported,basisPath,preview.basis.digest)).toMatchObject({status:"duplicate",evidence:{revision:1}});
   const journalInput=join(folder,"journal-input.json"),journalBasis=join(folder,"journal-basis.json");
   const request={...handoff,context:{...handoff.context,sourceRevision:2,expectedRevision:1}};
   delete request.ownerScope;delete request.source;delete request.identityMap;
   // Separate request uses a new closed month; first journal generation cannot bootstrap an existing revision.
   const earlier=new Date(Date.UTC(jst.getUTCFullYear(),jst.getUTCMonth()-2,1)).toISOString().slice(0,7);
   request.context={...request.context,month:earlier,sourceRevision:1,expectedRevision:0};
   request.tables=structuredClone(request.tables);request.tables.rounds.pages[0].rows[0].cells[0]=(Date.parse(earlier+"-05T00:00:00Z")-Date.UTC(1899,11,30))/86400000;
   request.tables.rounds.pages[0].rows[0].review.allowNew=true;request.allowNewIdentities=true;
   await writeFile(journalInput,JSON.stringify({version:1,ownerScope:"synthetic_scope",month:earlier,sources:Object.keys(LC_REGISTRY).map(source=>({source,request:source==="golf"?request:null}))}),{mode:0o600});
   const requestId="synthetic-cli-request-1";
   expect(await run("journal-prepare","--synthetic",state,requestId,"0",journalInput)).toMatchObject({status:"prepared",generation:1});
   expect(await run("journal-status","--synthetic",state,requestId)).toMatchObject({status:"found",generation:1});
   expect(await run("journal-prepare","--synthetic",state,requestId,"0",journalInput)).toMatchObject({status:"replayed",generation:1});
   const jp=await run("journal-preview","--synthetic",state,requestId,"golf",journalBasis);expect(jp.status).toBe("ready");
   expect(await run("journal-confirm","--synthetic",state,requestId,"golf",journalBasis,jp.basis.digest)).toMatchObject({status:"applied",evidence:{revision:1}});
   expect(await run("journal-receipt","--synthetic",state,requestId,"golf",journalBasis,jp.basis.digest)).toMatchObject({status:"duplicate",evidence:{revision:1}});
   const operationPath=join(folder,"tool-operation.json");
   const tool=async action=>{
    await writeFile(operationPath,JSON.stringify({version:1,...action}),{mode:0o600});
    return run("tool","--synthetic",state,operationPath);
   };
   const updated=JSON.parse(await readFile(journalInput,"utf8"));
   const gr=updated.sources.find(x=>x.source==="golf").request;
   gr.context.sourceRevision=2;gr.context.expectedRevision=1;
   gr.allowNewIdentities=false;gr.tables.rounds.pages[0].rows[0].review.allowNew=false;
   const receipt={status:"succeeded",operationId:"12345678-1234-4234-8234-123456789abc",changes:[{source:"golf",beforeMonth:earlier,afterMonth:earlier}]};
   const handoffOp={action:"master-updated",receipt,request:updated,expectedGeneration:1,correction:false};
   const transfer=await tool(handoffOp);
   expect(transfer).toMatchObject({masterStatus:"succeeded",transferStatus:"prepared",journal:{generation:2}});
   const rid=transfer.requestId;
   expect(await tool(handoffOp)).toMatchObject({requestId:rid,transferStatus:"replayed",journal:{generation:2}});
   const conflict=structuredClone(handoffOp);conflict.request.sources.find(s=>s.source==="golf").request.context.sourceRevision=3;
   await expect(tool(conflict)).rejects.toMatchObject({code:2,stdout:expect.stringContaining("JOURNAL_REQUEST_CONFLICT")});
   expect(await tool({action:"status",requestId:rid})).toMatchObject({status:"found",generation:2});
   const selected=await tool({action:"transfer-batch",requestId:rid,phase:"preview",entries:[{source:"golf"}]});
   expect(selected).toMatchObject({status:"all_ready",results:[{source:"golf",result:{status:"ready"}}]});
   const tp=selected.results[0].result;
   const entry={source:"golf",basis:tp.basis,basisDigest:tp.basis.digest};
   const confirmation=await tool({action:"transfer-batch",requestId:rid,phase:"confirm",entries:[{...entry,confirmed:true}]});
   expect(confirmation).toMatchObject({status:"all_receipts",results:[{source:"golf",result:{status:"applied",evidence:{revision:2}}}]});
   const receipts=await tool({action:"transfer-batch",requestId:rid,phase:"receipt",entries:[entry]});
   expect(receipts).toMatchObject({status:"all_receipts",results:[{source:"golf",result:{status:"duplicate",evidence:{revision:2}}}]});


  }finally{await rm(folder,{recursive:true,force:true});if(state)await rm(state,{recursive:true,force:true})}
 },240000);

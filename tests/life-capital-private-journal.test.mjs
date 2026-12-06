import {it,expect} from "vitest";
import {mkdtemp,writeFile,readFile,rm,readdir,rename} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {prepareJournal,journalRequest} from "../scripts/life-capital-private-journal.mjs";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {prepareMonthSessionFromJson} from "../src/worker/life-capital-monthly-session";
import {LC_REGISTRY} from "../src/shared/life-capital-projection";
const now="2026-12-03T00:00:00.000Z",asOf="2026-12",month="2026-11";
const id="synthetic-request-1",id2="synthetic-request-2";
const prepare=(raw,prior)=>prepareMonthSessionFromJson(raw,prior,asOf,now);
function input(rev=1,expected=0,allowNew=true){
 const request={version:1,mode:"display_text",snapshot:now,context:{month,sourceRevision:rev,expectedRevision:expected,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"},tables:{rounds:{header:COUNT_HEADERS.golf.rounds,scope:"whole_table",snapshotBefore:now,snapshotAfter:now,extent:1,end:"source_end",pages:[{offset:0,snapshot:now,rows:[{cells:[month+"-05","synthetic-course",90],review:{kind:"played",statuses:[],basis:"source_evidence",identity:{basis:"reviewed_reference",anchor:"synthetic-private-ref",occurrence:"event"},allowNew,classification:null}}]}]}},allowNewIdentities:allowNew,independent:{basis:"independent_source_total",metrics:[{metric:"rounds",value:1}]},attendance:null,mutation:null};
 return JSON.stringify({version:1,ownerScope:"synthetic_scope",month,sources:Object.keys(LC_REGISTRY).map(source=>({source,request:source==="golf"?request:null}))});
}
async function use(fn){const state=await mkdtemp(join(tmpdir(),"lc4-journal-test-"));try{return await fn(state)}finally{await rm(state,{recursive:true,force:true})}}
it("recovers exact request and preserves private stable key across source revisions",()=>use(async state=>{
 const a=await prepareJournal(state,id,0,input(),prepare);expect(a).toMatchObject({status:"prepared",generation:1});
 const first=await journalRequest(state,id),p=JSON.parse(first.session).carryForward.packages[0].package.identityMap;
 const b=await prepareJournal(state,id2,1,input(2,1,false),prepare);expect(b).toMatchObject({generation:2});
 const second=await journalRequest(state,id2);expect(JSON.parse(second.session).carryForward.packages[0].package.identityMap).toEqual(p);
 const replay=await prepareJournal(state,id,0,input(),()=>{throw Error("UNEXPECTED_PREPARE")});expect(replay).toMatchObject({status:"replayed",generation:1,currentGeneration:2});
 expect(JSON.stringify(replay)).not.toMatch(/identityMap|synthetic-private-ref|requestDigest/);
 await expect(journalRequest(state,id,true)).rejects.toThrow("JOURNAL_STALE_GENERATION");
 await expect(prepareJournal(state,id,0,input(2),prepare)).rejects.toThrow("JOURNAL_REQUEST_CONFLICT");
 await expect(prepareJournal(state,"synthetic-request-3",1,input(2),prepare)).rejects.toThrow("JOURNAL_STALE_GENERATION");
}));
it("concurrent identical requests commit once and return winning identity map",()=>use(async state=>{
 const a=await Promise.all([prepareJournal(state,id,0,input(),prepare),prepareJournal(state,id,0,input(),prepare)]);
 expect(a.map(x=>x.status).sort()).toEqual(["prepared","replayed"]);expect(a.map(x=>x.generation)).toEqual([1,1]);
 expect(a[0].report).toEqual(a[1].report);
 expect((await readdir(join(state,"lc4-private-journal"))).filter(x=>x.startsWith("g-"))).toHaveLength(1);
}));
it("concurrent different requests cannot overwrite the same generation",()=>use(async state=>{
 const a=await Promise.allSettled([prepareJournal(state,id,0,input(),prepare),prepareJournal(state,id2,0,input(),prepare)]);
 expect(a.filter(x=>x.status==="fulfilled")).toHaveLength(1);
 expect(a.find(x=>x.status==="rejected").reason.message).toBe("JOURNAL_STALE_GENERATION");
}));
it("ignores unpublished temporary files but fails closed on committed corruption or gap",()=>use(async state=>{
 await prepareJournal(state,id,0,input(),prepare);const dir=join(state,"lc4-private-journal"),f=join(dir,"g-000001.json");
 await writeFile(join(dir,".tmp-00000000-0000-4000-8000-000000000001"),"partial",{mode:0o600});
 expect((await journalRequest(state,id)).status.generation).toBe(1);
 const bytes=await readFile(f,"utf8");await writeFile(f,bytes.slice(0,-1),{mode:0o600});
 await expect(journalRequest(state,id)).rejects.toThrow("JOURNAL_CORRUPT");
 await writeFile(f,bytes,{mode:0o600});await rename(f,join(dir,"g-000002.json"));
 await expect(journalRequest(state,id)).rejects.toThrow("JOURNAL_HISTORY_GAP");
}));
it("read-only absent request does not initialize or recreate journal",()=>use(async state=>{
 await expect(journalRequest(state,id)).rejects.toThrow("JOURNAL_REQUEST_NOT_FOUND");expect(await readdir(state)).toEqual([]);
}));

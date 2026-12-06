import {it,expect} from "vitest";
import {mkdtemp,writeFile,readFile,rm,readdir,rename} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {prepareJournal,journalRequest,planJournal} from "../scripts/life-capital-private-journal.mjs";
import {COUNT_HEADERS} from "../src/shared/life-capital-count-extractor";
import {prepareMonthSessionFromJson,exportMonthSessionBundle} from "../src/worker/life-capital-monthly-session";
import {LC_REGISTRY} from "../src/shared/life-capital-projection";
const now="2026-12-03T00:00:00.000Z",asOf="2026-12",month="2026-11";
const id="synthetic-request-1",id2="synthetic-request-2";
const prepare=(raw,prior)=>prepareMonthSessionFromJson(raw,prior,asOf,now,true);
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

function at(target,rev=1,expected=0,allowNew=true,anchor="synthetic-private-ref"){
 const v=JSON.parse(input(rev,expected,allowNew));v.month=target;
 const r=v.sources.find(s=>s.source==="golf").request;r.context.month=target;
 const row=r.tables.rounds.pages[0].rows[0];row.cells[0]=target+"-05";row.review.identity.anchor=anchor;
 if(expected>0&&allowNew)row.review.basis="owner_confirmed";
 return JSON.stringify(v);
}
const keyMap=s=>JSON.parse(s.session).carryForward.packages.find(p=>p.source==="golf").package.identityMap;
it("historical correction retains later identities and immutable history; ordinary prepare cannot regress high-water",()=>use(async state=>{
 const older="2026-10",newer="2026-11",correction="synthetic-correct-1",forward="synthetic-forward-2";
 await prepareJournal(state,id,0,at(older),prepare);
 const original=await journalRequest(state,id);
 await prepareJournal(state,id2,1,at(newer,1,0,true,"synthetic-later-ref"),prepare);
 const later=await journalRequest(state,id2),map=keyMap(later);expect(map.entries).toHaveLength(2);
 const raw=at(older,2,1,false);
 await expect(prepareJournal(state,correction,2,raw,prepare)).rejects.toThrow("JOURNAL_HISTORICAL_REQUIRES_CORRECTION");
 expect(await prepareJournal(state,correction,2,raw,prepare,true)).toMatchObject({status:"prepared",generation:3,month:older});
 const corrected=await journalRequest(state,correction,true);
 expect(keyMap(corrected)).toEqual(map);expect((await journalRequest(state,id)).session).toBe(original.session);
 expect(JSON.parse(await exportMonthSessionBundle(corrected.session,"golf",asOf,now,true)).body.projection.batch).toMatchObject({month:older,sourceRevision:2,expectedRevision:1});
 expect(await prepareJournal(state,correction,2,raw,prepare,true)).toMatchObject({status:"replayed",generation:3});
 await expect(prepareJournal(state,correction,2,raw,prepare)).rejects.toThrow("JOURNAL_REQUEST_CONFLICT");
 await expect(prepareJournal(state,forward,3,at(older,3,2,false),prepare)).rejects.toThrow("JOURNAL_HISTORICAL_REQUIRES_CORRECTION");
 await prepareJournal(state,forward,3,at(newer,2,1,false,"synthetic-later-ref"),prepare);
 expect(keyMap(await journalRequest(state,forward))).toEqual(map);
}));
it("historical correction rejects missing prepared target, stale revision, and zero expected revision",()=>use(async state=>{
 await prepareJournal(state,id,0,at("2026-10"),prepare);
 await prepareJournal(state,id2,1,at("2026-11",1,0,false),prepare);
 for(const raw of [at("2026-09",2,1,false),at("2026-10",1,1,false),at("2026-10",2,0,false)]){
  await expect(prepareJournal(state,"synthetic-correct-2",2,raw,prepare,true)).rejects.toThrow("JOURNAL_HISTORICAL_TARGET_CONFLICT");
 }
 expect((await journalRequest(state,id2)).status.currentGeneration).toBe(2);
}));
it("delta planner produces only eligible source requests and never marks same revision unchanged",()=>use(async state=>{
 await prepareJournal(state,id,0,at("2026-10"),prepare);
 await prepareJournal(state,id2,1,at("2026-11",1,0,false),prepare);
 const plan=await planJournal(state,at("2026-10",2,1,false),asOf);
 expect(plan).toMatchObject({status:"planned",operation:"correct",currentGeneration:2,month:"2026-10"});
 expect(plan.report.find(s=>s.source==="golf").status).toBe("candidate");
 expect(JSON.parse(plan.request).sources.filter(s=>s.request!==null)).toHaveLength(1);
 expect(JSON.stringify(plan.report)).not.toMatch(/synthetic-private-ref|identityMap/);
 const same=await planJournal(state,at("2026-11",1,0,false),asOf);
 expect(same.request).toBeNull();expect(same.report.find(s=>s.source==="golf").status).toBe("review_required");
 const missing=await planJournal(state,at("2026-09",2,1,false),asOf);
 expect(missing.request).toBeNull();expect(missing.report.find(s=>s.source==="golf").status).toBe("historical_target_required");
 expect((await journalRequest(state,id2)).status.currentGeneration).toBe(2);
}));
it("historical correction keeps unrelated future packages but cannot export them for the earlier target",()=>use(async state=>{
 const older="2026-10",newer="2026-11";
 await prepareJournal(state,id,0,at(older),prepare);
 const next=JSON.parse(at(newer,1,0,false));
 const g=next.sources.find(s=>s.source==="golf");g.request=null;
 // Use a real second source with explicit independent count, avoiding attendance regime assumptions.
 const r=next.sources.find(s=>s.source==="rakuten");
 r.request={version:1,mode:"display_text",snapshot:now,context:{month:newer,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"},tables:{mail:{header:COUNT_HEADERS.rakuten.mail,scope:"whole_table",snapshotBefore:now,snapshotAfter:now,extent:0,end:"source_end",pages:[]}},allowNewIdentities:false,independent:{basis:"independent_source_total",metrics:[{metric:"orders",value:0}]},attendance:null,mutation:null};
 await prepareJournal(state,id2,1,JSON.stringify(next),prepare);
 const later=JSON.parse((await journalRequest(state,id2)).session).carryForward.packages.find(p=>p.source==="rakuten");
 expect(later).toBeDefined();
 await prepareJournal(state,"synthetic-correct-3",2,at(older,2,1,false),prepare,true);
 const corrected=await journalRequest(state,"synthetic-correct-3");
 expect(JSON.parse(corrected.session).carryForward.packages.find(p=>p.source==="rakuten")).toEqual(later);
 await expect(exportMonthSessionBundle(corrected.session,"rakuten",asOf,now,true)).rejects.toThrow("MONTH_SOURCE_NOT_PREPARED");
}));

import {describe,it,expect} from "vitest";
import {mkdtemp,readFile,writeFile,rm,chmod,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createServer} from "vite";
import {firstHandoff,privateDirectory,publishExclusive} from "../scripts/life-capital-first-handoff.mjs";
const now="2026-12-03T00:00:00.000Z",month="2026-07";
const pkg="household-2026-07.private.json",bundle="household-2026-07.bundle.json";
async function fixture(){
 const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},appType:"custom"});
 try{
  const {HOUSEHOLD_HEADERS:h,HOUSEHOLD_MONTH_HEADERS:m}=await server.ssrLoadModule("/src/shared/life-capital-master-extractor.ts");
  const row=(header,v)=>Array.from({length:header.length},(_,i)=>v[i]??null);
  const snapshot=now;
  const serial=day=>(Date.parse(day+"T00:00:00Z")-Date.UTC(1899,11,30))/86400000;
  const table=(header,cells,review)=>({header,scope:"whole_table",snapshotBefore:snapshot,snapshotAfter:snapshot,extent:1,end:"source_end",pages:[{offset:0,snapshot,rows:[{cells,review}]}]});
  return {version:1,ownerScope:"synthetic_owner",source:"household",mode:"sheets_serial",snapshot,
    context:{month,sourceRevision:1,expectedRevision:0,sourceAsOf:now,coverage:"complete",definitionVersion:"v1"},
    tables:{detail:table(h,row(h,{0:"1",1:serial("2026-07-05"),8:"0",9:"synthetic-native-id",11:serial(month+"-01"),13:"限定的",21:"1,200"}),
     {kind:"reconciled_outflow",statuses:["限定的"],basis:"owner_confirmed",identity:{basis:"native_id",anchor:"synthetic-native-id",occurrence:"single"},allowNew:true,classification:null}),
     monthly:table(m,row(m,{0:"2026/07",9:"限定的",10:"費目別分析は参考",12:1200}),{kind:"month_total",statuses:["限定的","費目別分析は参考"],basis:"owner_confirmed",identity:null,allowNew:false,classification:null})},
    identityMap:{version:1,ownerScope:"synthetic_owner",source:"household",entries:[]},allowNewIdentities:true,
    independent:{basis:"independent_source_total",metrics:[{metric:"outflow_yen",value:1200}]},attendance:null,mutation:null};
 }finally{await server.close()}
}
describe("owner-side first immutable handoff",()=>{
 it("private atomic exclusive artifact publication has one winner and readback",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"lc-first-synthetic-"));
  try{
   const result=await Promise.allSettled([publishExclusive(dir,pkg,"one"),publishExclusive(dir,pkg,"two")]);
   expect(result.filter(x=>x.status==="fulfilled")).toHaveLength(1);
   const saved=await readFile(join(dir,pkg),"utf8");expect(["one","two"]).toContain(saved);
   expect((await stat(join(dir,pkg))).mode&0o077).toBe(0);
   await expect(publishExclusive(dir,pkg,"replace")).rejects.toThrow();expect(await readFile(join(dir,pkg),"utf8")).toBe(saved);
   await chmod(dir,0o755);await expect(privateDirectory(dir)).rejects.toThrow("PRIVATE_DIRECTORY_REQUIRED");
  }finally{await rm(dir,{recursive:true,force:true})}
 },60000);
 it("actual source preparation retains stable map before export; cannot remint or export a corrupt package",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"lc-first-synthetic-"));
  try{
   const v=await fixture();await writeFile(join(dir,"source.json"),JSON.stringify(v),{mode:0o600,flag:"wx"});
   await expect(firstHandoff("export",dir,now)).rejects.toThrow();
   expect(await firstHandoff("prepare",dir,now)).toMatchObject({status:"private_artifact_saved",month});
   const original=await readFile(join(dir,pkg),"utf8"),p=JSON.parse(JSON.parse(original).package);
   expect(p.identityMap.entries).toHaveLength(1);expect(p.identityMap.entries[0].anchor).toBe("synthetic-native-id");
   await expect(firstHandoff("prepare",dir,now)).rejects.toThrow("FIRST_ARTIFACT_EXISTS");
   expect(await firstHandoff("export",dir,now)).toMatchObject({status:"bundle_saved"});
   const raw=await readFile(join(dir,bundle),"utf8");expect(raw).toBe(p.bundle);expect(raw).not.toContain("synthetic-native-id");
   await firstHandoff("export",dir,now);expect(await readFile(join(dir,pkg),"utf8")).toBe(original);
   await writeFile(join(dir,pkg),original+"x");await expect(firstHandoff("export",dir,now)).rejects.toThrow();
   expect(await readFile(join(dir,bundle),"utf8")).toBe(raw);
  }finally{await rm(dir,{recursive:true,force:true})}
 },60000);
});

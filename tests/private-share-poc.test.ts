import {describe,expect,it} from "vitest";
import {ORIGIN,PrivateSharePoc,SYNTHETIC_CSV} from "./fixtures/private-share-poc";
import {decodeOfficialCsv,detectOfficialCsvSource,normalizeOfficialCsv} from "../src/shared/source-adapter";
import {previewCsv} from "../src/shared/csv-import";
function req(files:File[]=[new File([SYNTHETIC_CSV],"synthetic.csv",{type:"text/csv"})],origin=ORIGIN,path="/share/csv"){
  const form=new FormData();for(const file of files)form.append("file",file);
  return new Request(ORIGIN+path,{method:"POST",headers:{origin},body:form});
}
describe("private share synthetic model (not a browser or auth proof)",()=>{
  it("one-use owner/client bound handoff reaches existing CSV preview",async()=>{
    const p=new PrivateSharePoc(),nonce=await p.receive(req(),"client-a",0);
    expect(nonce).toBeTruthy();
    expect(p.take("client-b",nonce!,1,true)).toBeNull();
    expect(p.take("client-a","wrong",1,true)).toBeNull();
    const file=p.take("client-a",nonce!,1,true)!;
    expect(file).toBeTruthy();
    const decoded=decodeOfficialCsv(new Uint8Array(await file.arrayBuffer()));
    expect(detectOfficialCsvSource(decoded.text)).toBe("eclear");
    const normal=normalizeOfficialCsv("eclear",decoded.text);
    const preview=await previewCsv("eclear",normal.parts[0]);
    expect(preview.errors).toEqual([]);expect(preview.rows).toHaveLength(1);
    expect(p.take("client-a",nonce!,2,true)).toBeNull();
  });
  it("rejects expired, unauthorized, cancelled and restarted slots",async()=>{
    for(const reason of ["expired","unauthorized","cancelled","restart"]){
      let p=new PrivateSharePoc();const nonce=await p.receive(req(),"a",0);
      expect(nonce).toBeTruthy();
      if(reason==="cancelled")p.cancel();
      if(reason==="restart")p=new PrivateSharePoc();
      expect(p.take("a",nonce!,reason==="expired"?60_000:1,reason!=="unauthorized")).toBeNull();
      expect(p.take("a",nonce!,1,true)).toBeNull();
    }
  });
  it("rejects wrong origin/path, no/multiple/oversized/wrong type and non-fixture content",async()=>{
    const p=new PrivateSharePoc();
    const f=new File([SYNTHETIC_CSV],"a.csv",{type:"text/csv"});
    for(const request of [req([f],"https://other.invalid"),req([f],ORIGIN,"/other"),req([]),req([f,f]),
      req([new File(["x".repeat(2_000_001)],"a.csv",{type:"text/csv"})]),
      req([new File([SYNTHETIC_CSV],"a.csv",{type:"text/plain"})]),
      req([new File(["unknown"],"a.csv",{type:"text/csv"})])]){
      expect(await p.receive(request,"a",0)).toBeNull();
    }
  });
  it("allows re-share after an expired unclaimed slot without reviving its ticket",async()=>{
    const p=new PrivateSharePoc(),old=await p.receive(req(),"a",0);
    expect(old).toBeTruthy();
    const fresh=await p.receive(req(),"a",60_000);
    expect(fresh).toBeTruthy();expect(fresh).not.toBe(old);
    expect(p.take("a",old!,60_001,true)).toBeNull();
    expect(p.take("a",fresh!,60_001,true)).toBeTruthy();
  });
  it("rejects concurrent receives and cancellation during asynchronous parsing",async()=>{
    const p=new PrivateSharePoc(),first=p.receive(req(),"a",0);
    expect(await p.receive(req(),"b",0)).toBeNull();
    p.cancel();expect(await first).toBeNull();
    const nonce=await p.receive(req(),"a",1);expect(nonce).toBeTruthy();
    expect(await p.receive(req(),"b",2)).toBeNull();
  });
});
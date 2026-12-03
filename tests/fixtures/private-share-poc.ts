// Test-only model; never import into the application or register a Service Worker.
export const ORIGIN="https://share-poc.invalid";
export const SYNTHETIC_CSV="measured_at,weight_kg,body_fat_pct\n2026-01-01T08:00:00+09:00,70,20\n";
const LIMIT=2_000_000, ENVELOPE=LIMIT+8192, TTL=60_000;
type Slot={client:string;nonce:string;expires:number;file:File};
export class PrivateSharePoc {
  private slot:Slot|null=null;
  private busy=false;
  private epoch=0;
  async receive(request:Request,client:string,now:number):Promise<string|null>{
    if(this.busy||!client||!Number.isFinite(now))return null;
    if(this.slot&&now>=this.slot.expires)this.cancel();
    if(this.slot)return null;
    const url=new URL(request.url);
    if(url.origin!==ORIGIN||url.pathname!=="/share/csv"||url.search||request.method!=="POST"||
       request.headers.get("origin")!==ORIGIN||
       !request.headers.get("content-type")?.startsWith("multipart/form-data;"))return null;
    this.busy=true;
    const epoch=this.epoch;
    try {
      const reader=request.body?.getReader();
      if(!reader)return null;
      const chunks:Uint8Array<ArrayBuffer>[]=[];
      let length=0;
      try {
        for(;;){
          const {done,value}=await reader.read();
          if(done)break;
          length+=value.byteLength;
          if(length>ENVELOPE){await reader.cancel();return null;}
          chunks.push(Uint8Array.from(value));
        }
      } finally {reader.releaseLock();}
      const form=await new Request(request.url,{method:"POST",headers:{"content-type":request.headers.get("content-type")!},body:new Blob(chunks)}).formData();
      const entries=[...form.entries()];
      if(entries.length!==1||entries[0][0]!=="file")return null;
      const file=entries[0][1];
      if(typeof file==="string"||!file.size||file.size>LIMIT||!file.name.toLowerCase().endsWith(".csv")||
         file.type!=="text/csv"||await file.text()!==SYNTHETIC_CSV||epoch!==this.epoch)return null;
      const nonce=crypto.randomUUID();
      this.slot={client,nonce,expires:now+TTL,file};
      return nonce;
    }catch{return null;}finally{this.busy=false;}
  }
  // trustedOwner is injected ONLY by the test, not a browser-message claim.
  take(client:string,nonce:string,now:number,trustedOwner:boolean):File|null{
    const slot=this.slot;
    if(!slot)return null;
    if(!Number.isFinite(now)||now>=slot.expires){this.cancel();return null;}
    if(slot.client!==client||slot.nonce!==nonce)return null;
    this.cancel();
    return trustedOwner===true?slot.file:null;
  }
  cancel(){this.epoch++;this.slot=null;}
}
// Test-only Service Worker served exclusively by loopback fixture server.
// Never place this under public/ or register it in the real app.
const CSV="measured_at,weight_kg,body_fat_pct\n2026-01-01T08:00:00+09:00,70,20\n";
const TTL=1800, MAX=2_008_192; // short synthetic test TTL, not release policy
let slot=null,busy=false,epoch=0,timer;
const clear=()=>{epoch++;slot=null;clearTimeout(timer);};
const reply=(body,status=200,type="text/plain")=>new Response(body,{status,headers:{"Content-Type":type,"Cache-Control":"no-store"}});
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
async function session(){
  try {
    const res=await fetch(new URL("/session",self.location.origin),{credentials:"include",cache:"no-store",redirect:"error"});
    if(!res.ok)return null;
    const value=await res.text();
    return /^[a-f0-9-]{36}$/.test(value)?value:null;
  }catch{return null;}
}
async function boundedForm(req){
  const reader=req.body?.getReader();if(!reader)throw Error("EMPTY");
  const chunks=[];let size=0;
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>MAX){await reader.cancel();throw Error("SIZE");}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  return new Response(new Blob(chunks),{headers:{"content-type":req.headers.get("content-type")}}).formData();
}
async function receive(event){
  const req=event.request,nav=req.mode==="navigate";
  const client=nav?event.resultingClientId:event.clientId;
  if(slot&&Date.now()>=slot.expires)clear();
  if(busy||slot||!client)return reply("REJECT_SLOT_OR_CLIENT",400);
  if(!req.headers.get("content-type")?.startsWith("multipart/form-data;"))return reply("REJECT_MULTIPART",400);
  busy=true;const started=epoch;
  try{
    const origin=req.headers.get("origin");
    // Browser-controlled fetch events may not expose the network Origin header.
    // Warm path: require same-origin fetch mode plus a real same-origin WindowClient.
    // Navigation retains the strict Origin requirement; do not infer OS origin.
    if(nav){
      if(origin!==self.location.origin)return reply("REJECT_NAV_ORIGIN",400);
    }else{
      const source=await self.clients.get(client);
      if(req.mode!=="same-origin"||source?.type!=="window"||
         new URL(source.url).origin!==self.location.origin||
         (origin!==null&&origin!==self.location.origin))return reply("REJECT_FETCH_ORIGIN",400);
    }
    const tag=await session();if(!tag)return reply("DENIED",403);
    const form=await boundedForm(req),entries=[...form.entries()];
    if(entries.length!==1||entries[0][0]!=="file")return reply("REJECT_FIELDS",400);
    const file=entries[0][1];
    if(typeof file==="string"||file.type!=="text/csv"||!file.name.endsWith(".csv")||
       file.size>2_000_000||await file.text()!==CSV||started!==epoch)return reply("REJECT_FIXTURE",400);
    const nonce=crypto.randomUUID();
    slot={client,nonce,tag,expires:Date.now()+TTL};
    timer=setTimeout(()=>{if(slot?.nonce===nonce)clear();},TTL);
    // Only the random ticket, never CSV or session tag, enters the navigation response.
    return nav?reply("<!doctype html><script>window.pocNonce="+JSON.stringify(nonce)+"</script>",200,"text/html; charset=utf-8"):reply(nonce);
  }catch{return reply("REJECT_PARSE",400);}finally{busy=false;}
}
self.addEventListener("fetch",event=>{
  const url=new URL(event.request.url);
  if(url.origin===self.location.origin&&url.pathname==="/share/csv"&&event.request.method==="POST"){
    event.respondWith(url.search?reply("REJECT",400):receive(event));
  }
});
self.addEventListener("message",event=>{
  const port=event.ports[0],source=event.source,action=event.data?.action,nonce=event.data?.nonce;
  if(!port)return;
  event.waitUntil((async()=>{
    if(slot&&Date.now()>=slot.expires)clear();
    if(!slot||!source?.id||source.id!==slot.client||nonce!==slot.nonce){port.postMessage(null);return;}
    const held=slot;clear();const claimEpoch=epoch;
    if(action!=="claim"){port.postMessage(null);return;}
    const tag=await session();
    if(epoch!==claimEpoch||Date.now()>=held.expires||tag!==held.tag){port.postMessage(null);return;}
    port.postMessage(CSV);
  })().catch(()=>port.postMessage(null)));
});

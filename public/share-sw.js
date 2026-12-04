/* Private, local opt-in share target; no offline or cache behavior. */
const TTL=60000,MAX=2008192;
let slot=null,busy=false,epoch=0,timer;
function clear(){epoch++;slot=null;clearTimeout(timer);}
function expire(){if(slot&&Date.now()>=slot.expires)clear();}
const reply=(status=400)=>new Response("Share unavailable; open the app and use the file picker.",{status,headers:{"Cache-Control":"no-store","Content-Type":"text/plain; charset=utf-8"}});
self.addEventListener("install",e=>e.waitUntil(self.skipWaiting()));
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
async function proof(challenge){
 try{
  const r=await fetch("/api/private-share/session",{method:"POST",mode:"same-origin",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json","X-Life-Log-Intent":"private-share-v1"},body:JSON.stringify({challenge})});
  if(!r.ok)return null;const p=await r.json();return typeof p.proof==="string"&&/^[0-9a-f]{64}$/.test(p.proof)?p.proof:null;
 }catch{return null;}
}
async function form(req){
 const reader=req.body?.getReader();if(!reader)throw Error("EMPTY");let n=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>MAX){await reader.cancel();throw Error("SIZE");}chunks.push(value);}}finally{reader.releaseLock();}
 return new Response(new Blob(chunks),{headers:{"Content-Type":req.headers.get("content-type")}}).formData();
}
async function receive(e){
 const req=e.request,u=new URL(req.url),nav=req.mode==="navigate",client=nav?e.resultingClientId:e.clientId;
 expire();if(busy||slot||!client||u.search||!req.headers.get("content-type")?.startsWith("multipart/form-data;"))return reply();
 busy=true;const started=epoch;
 try{
  const origin=req.headers.get("origin");
  if(nav){if(origin!==self.location.origin)return reply(403);}
  else{const source=await self.clients.get(client);if(req.mode!=="same-origin"||source?.type!=="window"||new URL(source.url).origin!==self.location.origin||(origin!==null&&origin!==self.location.origin))return reply(403);}
  const challenge=crypto.randomUUID(),tag=await proof(challenge);if(!tag)return reply(403);
  const entries=[...(await form(req)).entries()];
  if(entries.length!==1||entries[0][0]!=="file")return reply();
  const file=entries[0][1];
  if(typeof file==="string"||file.size<1||file.size>2000000||!file.name.toLowerCase().endsWith(".csv")||!["text/csv","application/vnd.ms-excel","application/octet-stream",""].includes(file.type)||started!==epoch)return reply();
  // A navigation needs the private shell, not a redirect which would replace clientId.
  const shell=nav?await fetch("/",{credentials:"same-origin",cache:"no-store",redirect:"error"}):null;
  if(nav&&(!shell?.ok||!shell.headers.get("content-type")?.includes("text/html")))return reply(403);
  if(started!==epoch||await proof(challenge)!==tag||started!==epoch)return reply(403);
  const nonce=crypto.randomUUID();slot={client,nonce,challenge,tag,file,expires:Date.now()+TTL};
  timer=setTimeout(()=>{if(slot?.nonce===nonce)clear();},TTL);
  return shell??new Response(nonce,{headers:{"Cache-Control":"no-store"}});
 }catch{return reply();}finally{busy=false;}
}
self.addEventListener("fetch",e=>{
 const u=new URL(e.request.url);
 if(u.origin===self.location.origin&&u.pathname==="/share/csv"&&e.request.method==="POST")e.respondWith(receive(e));
});
self.addEventListener("message",e=>{
 const port=e.ports[0],source=e.source;if(!port)return;
 e.waitUntil((async()=>{
  expire();
  if(!slot||!source?.id||source.type!=="window"||source.id!==slot.client||new URL(source.url).origin!==self.location.origin){port.postMessage(null);return;}
  if(e.data?.action==="ticket"){port.postMessage(slot.nonce);return;}
  if(e.data?.nonce!==slot.nonce){port.postMessage(null);return;}
  const held=slot;clear();const claimEpoch=epoch;
  if(e.data?.action!=="claim"){port.postMessage(null);return;}
  const fresh=await proof(held.challenge);
  if(fresh!==held.tag||Date.now()>=held.expires||claimEpoch!==epoch){port.postMessage(null);return;}
  port.postMessage(held.file);
 })().catch(()=>port.postMessage(null)));
});
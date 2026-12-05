import {describe,it,expect} from "vitest";
import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
const CSV="measured_at,weight_kg,body_fat_pct\n2026-01-01T08:00:00+09:00,70,20\n";
const page="<!doctype html><html><head><link rel='manifest' href='/manifest.webmanifest'></head><body>synthetic private fixture</body></html>";
const manifest={name:"Synthetic Share PoC",short_name:"PoC",start_url:"/",scope:"/",display:"standalone",share_target:{action:"/share/csv",method:"POST",enctype:"multipart/form-data",params:{files:[{name:"file",accept:["text/csv",".csv"]}]}}};
async function until(fn,label,ms=12000){
 const start=Date.now();while(Date.now()-start<ms){if(await fn())return;await sleep(50);}throw Error("TIMEOUT "+label);
}
describe("real Chromium private share synthetic fixture only",()=>{
 it("binds actual SW clients, session, one-use handoff, form navigation and no network upload",async()=>{
   const dir=await mkdtemp(join(tmpdir(),"private-share-browser-"));
   const sw=await readFile(new URL("./fixtures/private-share-browser-sw.js",import.meta.url),"utf8");
   const cookie=randomUUID();let sessionTag=randomUUID(),enabled=true,sharePosts=0,sessionReads=0;
   const server=createServer((req,res)=>{
     const send=(status,body,type="text/plain")=>{res.writeHead(status,{"Content-Type":type,"Cache-Control":"no-store"});res.end(body);};
     if(req.url==="/share/csv"){sharePosts++;send(405,"NO_NETWORK_SHARE");return;}
     if(req.method!=="GET"){send(405,"REJECT");return;}
     if(!enabled||!(req.headers.cookie??"").split(/;\s*/).includes("poc_session="+cookie)){send(403,"DENIED");return;}
     if(req.url==="/session"){sessionReads++;send(200,sessionTag);return;}
     if(req.url==="/sw.js"){send(200,sw,"text/javascript");return;}
     if(req.url==="/manifest.webmanifest"){send(200,JSON.stringify(manifest),"application/manifest+json");return;}
     if(req.url==="/"||req.url==="/frame"){send(200,page,"text/html");return;}
     send(404,"NOT_FOUND");
   });
   let chrome,ws,seq=0;
   const pending=new Map();
   try{
     await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
     const origin="http://127.0.0.1:"+server.address().port;
     for(const path of ["/","/sw.js","/manifest.webmanifest","/session"])expect((await fetch(origin+path)).status).toBe(403);
     chrome=spawn(process.env.CHROME_BIN||"google-chrome",["--headless=new","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--disable-background-networking","--disable-component-update","--disable-sync","--disable-popup-blocking","--no-first-run","--no-proxy-server","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1","--remote-debugging-port=0","--user-data-dir="+join(dir,"profile"),"about:blank"],{stdio:"ignore"});
     let launchError;chrome.on("error",e=>{launchError=e;});
     let port=0;
     await until(async()=>{if(launchError)throw launchError;try{port=Number((await readFile(join(dir,"profile","DevToolsActivePort"),"utf8")).split("\n")[0]);return port>0;}catch{return false;}},"browser startup");
     const tabs=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
     ws=new WebSocket(tabs.find(t=>t.type==="page").webSocketDebuggerUrl);
     await new Promise((resolve,reject)=>{ws.addEventListener("open",resolve,{once:true});ws.addEventListener("error",reject,{once:true});});
     ws.addEventListener("message",event=>{const msg=JSON.parse(event.data);const item=pending.get(msg.id);if(!item)return;pending.delete(msg.id);clearTimeout(item.timer);msg.error?item.reject(Error(msg.error.message)):item.resolve(msg.result);});
     const cmd=(method,params={})=>new Promise((resolve,reject)=>{
       const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error("CDP_TIMEOUT "+method));},15000);
       pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));
     });
     const js=async(expression)=>{const result=await cmd("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error("BROWSER_EVALUATION: "+result.exceptionDetails.text);return result.result.value;};
     await cmd("Page.enable");await cmd("Runtime.enable");
     expect((await cmd("Network.setCookie",{name:"poc_session",value:cookie,url:origin,httpOnly:true,sameSite:"Strict"})).success).toBe(true);
     await cmd("Page.navigate",{url:origin+"/"});
     await until(()=>js("document.body?.innerText.includes('synthetic private fixture')"),"authorized page");
     expect(await js("fetch('/manifest.webmanifest',{cache:'no-store'}).then(r=>r.json()).then(x=>x.share_target.method)")).toBe("POST");
     await js("navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(()=>true)");
     await until(()=>js("!!navigator.serviceWorker.controller"),"SW controlling page");
     // A top-level named window models a separate share target more closely
     // than a nested iframe. Confirm page arrival separately from SW control.
     expect(await js("(()=>{window.pocSecond=window.open('/frame','second');return !!window.pocSecond})()")).toBe(true);
     await until(()=>js("(()=>{try{return window.pocSecond.location.pathname==='/frame'&&window.pocSecond.document.body?.innerText.includes('synthetic private fixture')}catch{return false}})()"),"second authorized top-level page");
     try{await until(()=>js("!!window.pocSecond.navigator.serviceWorker.controller"),"second controlled client");}
     catch(error){
       console.error("Second client diagnostic",await js("({path:window.pocSecond.location.pathname,secure:window.pocSecond.isSecureContext,controller:!!window.pocSecond.navigator.serviceWorker.controller,registrations:!!window.pocSecond.navigator.serviceWorker})"));
       throw error;
     }
     const postExpr="async()=>{const data=new FormData();data.append('file',new File(["+JSON.stringify(CSV)+"],'synthetic.csv',{type:'text/csv'}));const r=await fetch('/share/csv',{method:'POST',mode:'same-origin',body:data});return {status:r.status,ticket:await r.text()}}";
     const post=()=>js("("+postExpr+")()");
     const claim=(nonce,second=false,action="claim")=>{
       const expression="new Promise(resolve=>{const ch=new MessageChannel();const timer=setTimeout(()=>resolve('TIMEOUT'),3000);ch.port1.onmessage=e=>{clearTimeout(timer);ch.port1.close();resolve(e.data)};navigator.serviceWorker.controller.postMessage({action:"+JSON.stringify(action)+",nonce:"+JSON.stringify(nonce)+"},[ch.port2])})";
       return js(second?"window.pocSecond.eval("+JSON.stringify(expression)+")":expression);
     };
     let ticket=(await post());expect(ticket.status,ticket.status===200?'received':'fixture rejection '+ticket.ticket).toBe(200);
     expect(await claim(ticket.ticket,true)).toBeNull();
     expect(await claim("bad")).toBeNull();
     expect(await claim(ticket.ticket)).toBe(CSV);
     expect(await claim(ticket.ticket)).toBeNull();
     ticket=await post();expect(ticket.status,ticket.status===200?'received':'fixture rejection '+ticket.ticket).toBe(200);
     await claim(ticket.ticket,false,"cancel");expect(await claim(ticket.ticket)).toBeNull();
     ticket=await post();expect(ticket.status,ticket.status===200?'received':'fixture rejection '+ticket.ticket).toBe(200);
     await sleep(2100);expect(await claim(ticket.ticket)).toBeNull();
     ticket=await post();expect(ticket.status,ticket.status===200?'received':'fixture rejection '+ticket.ticket).toBe(200);
     sessionTag=randomUUID();expect(await claim(ticket.ticket)).toBeNull();
     ticket=await post();expect(ticket.status,ticket.status===200?'received':'fixture rejection '+ticket.ticket).toBe(200);
     enabled=false;expect(await claim(ticket.ticket)).toBeNull();
     expect((await post()).status).toBe(403);enabled=true;
     console.log("PRIVATE_SHARE_BROWSER_WARM_PASS: browser client/session/expiry/replay checks");
     // Form POST to a real navigation target; browser supplies resultingClientId.
     await js("(()=>{const form=document.createElement('form');form.method='POST';form.action='/share/csv';form.enctype='multipart/form-data';form.target='second';const input=document.createElement('input');input.type='file';input.name='file';const dt=new DataTransfer();dt.items.add(new File(["+JSON.stringify(CSV)+"],'synthetic.csv',{type:'text/csv'}));input.files=dt.files;form.append(input);document.body.append(form);form.submit();form.remove();return true})()");
     try{await until(()=>js("typeof window.pocSecond.pocNonce==='string'"),"form navigation ticket");}
     catch(error){
       console.error("Navigation diagnostic",await js("({path:window.pocSecond.location.pathname,body:window.pocSecond.document.body?.innerText?.slice(0,80)})"));
       throw error;
     }
     const navTicket=await js("window.pocSecond.pocNonce");
     expect(await claim(navTicket)).toBeNull();
     expect(await claim(navTicket,true)).toBe(CSV);
     expect(await claim(navTicket,true)).toBeNull();
     expect(await js("caches.keys().then(x=>x.length)")).toBe(0);
     expect(await js("localStorage.length+sessionStorage.length")).toBe(0);
     expect(sharePosts).toBe(0);
     expect(sessionReads).toBeGreaterThan(5);
     console.log("PRIVATE_SHARE_BROWSER_POC_PASS controlled-fetch, form-navigation, client-binding, session, cancel, replay, expiry; no network POST; synthetic only");
   }finally{
     for(const item of pending.values())clearTimeout(item.timer);
     try{ws?.close();}catch{}
     chrome?.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
     await sleep(300);
     await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:200});
   }
 },90000);
});

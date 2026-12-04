export const shareLocal=()=>["127.0.0.1","localhost","[::1]"].includes(window.location.hostname);
export function validSharedFile(value:unknown):value is File{
 return value instanceof File&&value.size>0&&value.size<=2000000&&value.name.toLowerCase().endsWith(".csv")&&["text/csv","application/vnd.ms-excel","application/octet-stream",""].includes(value.type);
}
async function authorize(){
 const r=await fetch("/api/private-share/session",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-Life-Log-Intent":"private-share-v1"},body:JSON.stringify({challenge:crypto.randomUUID()})});
 if(!r.ok)throw Error("AUTH");
 const v=await r.json();if(typeof v.proof!=="string"||!/^[0-9a-f]{64}$/.test(v.proof))throw Error("AUTH");
}
export async function enablePrivateShare(){
 if(!shareLocal()||!("serviceWorker" in navigator))throw Error("UNAVAILABLE");
 await authorize();
 await navigator.serviceWorker.register("/share-sw.js",{scope:"/",updateViaCache:"none"});
 if(!document.querySelector('link[rel="manifest"]')){
  const link=document.createElement("link");link.rel="manifest";link.href="/manifest.webmanifest";link.crossOrigin="use-credentials";document.head.append(link);
 }
}
function exchange(action:string,nonce?:string):Promise<unknown>{
 const controller=navigator.serviceWorker.controller;if(!controller)return Promise.resolve(null);
 return new Promise(resolve=>{
  const ch=new MessageChannel(),timer=window.setTimeout(()=>{ch.port1.close();resolve(null);},3000);
  ch.port1.onmessage=e=>{window.clearTimeout(timer);ch.port1.close();resolve(e.data);};
  try{controller.postMessage({action,nonce},[ch.port2]);}catch{window.clearTimeout(timer);ch.port1.close();resolve(null);}
 });
}
export async function takePrivateShare():Promise<File|null>{
 if(!shareLocal()||!("serviceWorker" in navigator))return null;
 await authorize();
 const nonce=await exchange("ticket");
 if(typeof nonce!=="string"||!/^[0-9a-f-]{36}$/.test(nonce))return null;
 const file=await exchange("claim",nonce);
 return validSharedFile(file)?file:null;
}

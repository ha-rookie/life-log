import type {previewImportBundle} from "./life-capital-import-bundle";
export type MachineKeys={origin?:string;serviceKey?:string;grantKey?:string};
const OWNER="owner",TTL=300,enc=new TextEncoder();
const hex=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const hmac=(key:string)=>crypto.subtle.importKey("raw",enc.encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
const b64=(v:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(v))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
function decodeMac(s:string){return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0))}
export async function serviceAuthorized(req:Request,c:MachineKeys){
 // This is a separate machine credential, never a general Owner identity or cookie.
 if(req.headers.has("Cookie")||req.headers.has("Origin"))return false;
 const token=req.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
 if(!token||!hex(c.serviceKey))return false;
 const msg=enc.encode("life-log:first-household:service:v1");
 const proof=await crypto.subtle.sign("HMAC",await hmac(token),msg);
 return crypto.subtle.verify("HMAC",await hmac(c.serviceKey),proof,msg);
}
export type Ready=Exclude<Awaited<ReturnType<typeof previewImportBundle>>,{status:"blocked"}>;
export function operation(p:Ready){return "op_"+p.basis.body.bundleDigest}
function grantMessage(c:MachineKeys,p:Ready,expiry:number,session:string,purpose:string){
 return enc.encode(JSON.stringify([purpose,OWNER,c.origin,c.serviceKey,"confirm",operation(p),p.basis.digest,p.receiptLocator.receiptDigest,expiry,session]));
}
export async function issueGrant(c:MachineKeys,p:Ready,session:string,sec:number,purpose="life-log:first-household:grant:v1"){
 const expiry=sec+TTL;
 const mac=await crypto.subtle.sign("HMAC",await hmac(c.grantKey!),grantMessage(c,p,expiry,session,purpose));
 return {approvalRef:"v1_"+expiry+"_"+session+"_"+b64(mac),expiresAt:new Date(expiry*1000).toISOString()};
}
export async function grantSession(c:MachineKeys,p:Ready,raw:unknown,sec:number,purpose="life-log:first-household:grant:v1"):Promise<string|null>{
 if(typeof raw!=="string")return null;
 const m=raw.match(/^v1_([0-9]{10})_([a-f0-9]{64})_([A-Za-z0-9_-]{43})$/);
 if(!m)return null;
 const expiry=Number(m[1]),session=m[2];
 if(expiry<=sec||expiry>sec+TTL)return null;
 const valid=await crypto.subtle.verify("HMAC",await hmac(c.grantKey!),decodeMac(m[3]),grantMessage(c,p,expiry,session,purpose));
 return valid?session:null;
}

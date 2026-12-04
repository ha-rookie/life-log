import {sessionIsPasskey,type AuthDb} from "./password-auth";
export const localShareHost=(url:URL)=>["127.0.0.1","localhost","[::1]"].includes(url.hostname)&&["http:","https:"].includes(url.protocol);
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const fail=()=>Response.json({error:"PRIVATE_SHARE_DISABLED"},{status:403,headers});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export async function privateShareAssetAllowed(req:Request,db:AuthDb,enabled:string|undefined,ownerSession:boolean){
 try{return enabled==="true"&&ownerSession&&localShareHost(new URL(req.url))&&await sessionIsPasskey(req,db);}catch{return false;}
}
export async function privateShareSession(req:Request,db:AuthDb,enabled:string|undefined,ownerSession:boolean):Promise<Response>{
 const url=new URL(req.url);
 if(enabled!=="true"||!ownerSession||!localShareHost(url)||url.pathname!=="/api/private-share/session"||url.search||req.method!=="POST"||
 req.headers.get("Origin")!==url.origin||req.headers.get("Sec-Fetch-Site")!=="same-origin"||req.headers.get("X-Life-Log-Intent")!=="private-share-v1"||req.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase()!=="application/json")return fail();
 try{
  const tokens=(req.headers.get("Cookie")??"").split(";").map(x=>x.trim()).filter(x=>x.startsWith("__Host-life_log_session="));
  if(tokens.length!==1)return fail();
  const token=tokens[0].slice("__Host-life_log_session=".length);
  if(!/^[0-9a-f]{64}$/.test(token)||!await sessionIsPasskey(req,db))return fail();
  const reader=req.body?.getReader();if(!reader)return fail();
  let size=0;const chunks:Uint8Array<ArrayBuffer>[]=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>128){await reader.cancel();return fail();}chunks.push(Uint8Array.from(value));}}finally{reader.releaseLock();}
  const input:unknown=JSON.parse(await new Blob(chunks).text());
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==1||!("challenge" in input)||typeof input.challenge!=="string"||!uuid.test(input.challenge))return fail();
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(token),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const proof=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode("life-log/private-share/v1:"+url.origin+":"+input.challenge))),x=>x.toString(16).padStart(2,"0")).join("");
  return Response.json({proof},{headers});
 }catch{return fail();}
}
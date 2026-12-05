import {isSafeLocalImport} from "./import";
export type RemoteFeature={target?:string;origin?:string;read?:string;write?:string};
export type FeatureConfig={enabled?:string;reviewKey?:string;remote?:RemoteFeature};
export const localHost=(url:URL)=>["localhost","127.0.0.1","[::1]"].includes(url.hostname);
export const validReviewKey=(key:string|undefined)=>typeof key==="string"&&new TextEncoder().encode(key).length>=32;
export function remoteOrigin(req:Request,remote:RemoteFeature|undefined):boolean{
 if(remote?.target!=="uat"||!remote.origin||remote.origin.length>256)return false;
 try{const u=new URL(remote.origin);return u.protocol==="https:"&&!u.username&&!u.password&&u.pathname==="/"&&!u.search&&!u.hash&&!localHost(u)&&u.origin===remote.origin&&new URL(req.url).origin===u.origin;}catch{return false;}
}
export function featureRead(req:Request,c:FeatureConfig):boolean{
 return (c.enabled==="true"&&localHost(new URL(req.url)))||(c.remote?.read==="true"&&remoteOrigin(req,c.remote));
}
export function featureWrite(req:Request,c:FeatureConfig):boolean{
 return validReviewKey(c.reviewKey)&&((c.enabled==="true"&&localHost(new URL(req.url)))||(c.remote?.read==="true"&&c.remote.write==="true"&&remoteOrigin(req,c.remote)));
}
// Runtime opt-in and request metadata only; handlers also verify passkey,
// owner, expiry and atomic source/revision snapshot.
export function featurePost(req:Request,c:FeatureConfig,readOnly:boolean):boolean{
 const url=new URL(req.url);
 if(req.method!=="POST"||url.search||req.headers.get("Origin")!==url.origin||req.headers.get("Sec-Fetch-Site")!=="same-origin")return false;
 if(readOnly?!featureRead(req,c):!featureWrite(req,c))return false;
 return isSafeLocalImport(req,c.enabled)||(remoteOrigin(req,c.remote)&&c.remote?.read==="true"&&(readOnly||c.remote.write==="true"));
}
export const c2Consumers=new Set(["/api/mvp/record-month","/api/mvp/metrics","/api/mvp/lag","/api/mvp/compare","/api/mvp/drinks","/api/mvp/experiments/evidence","/api/mvp/export"]);

// Availability is subordinate to existing authorization. Never alter legacy or local behavior.
export function analyticsAvailable(req:Request,drink:FeatureConfig,configured:boolean,value:string|undefined){return !configured||(!remoteOrigin(req,drink.remote)&&drink.enabled==="true"&&localHost(new URL(req.url)))||(featureRead(req,drink)&&value==="true");}

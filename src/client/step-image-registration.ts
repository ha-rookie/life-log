import {parseDay} from "../shared/weight-trend";
export type Row={date:string;steps:number|null};
export type Candidate={version:1;source:"screenshot_transcription";confirmedDate:true;confirmedSource:true;rows:{date:string;steps:number}[]};
export type Review={operationId:string;reviewToken:string;rows:{date:string;steps:number;decision:"inserted"|"skipped"|"conflict";existing:{source:string;steps:number|null}[]}[]};
export type Receipt={status:"confirmed";operationId:string;confirmedAt:string;inserted:number;skipped:number;rows:{date:string;steps:number;decision:"inserted"|"skipped";reason:string;source:string}[]};
export const operationIdValid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
const validStep=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=300000;
const validDate=(v:unknown):v is string=>typeof v==="string"&&!v.startsWith("0000")&&parseDay(v)!==null;
export function parseRegistrationRows(raw:string,today:string):Row[]{
 if(new TextEncoder().encode(raw).length>8192)throw Error("SIZE");
 const v:unknown=JSON.parse(raw);
 if(!obj(v)||!exact(v,["version","source","rows"])||v.version!==1||v.source!=="screenshot_transcription"||!Array.isArray(v.rows)||v.rows.length<1||v.rows.length>7)throw Error("FORMAT");
 const seen=new Set<string>();
 return v.rows.map((x:unknown)=>{
   if(!obj(x)||!exact(x,["date","steps","weekday"])||!validDate(x.date)||x.date>today||seen.has(x.date)||!(x.steps===null||(typeof x.steps==="number"&&Number.isSafeInteger(x.steps)&&x.steps>=0&&x.steps<=1000000)))throw Error("ROW");
   if("weekday" in x&&x.weekday!==["日","月","火","水","木","金","土"][new Date(parseDay(x.date)!).getUTCDay()])throw Error("WEEKDAY");
   seen.add(x.date);return {date:x.date,steps:x.steps as number|null};
 });
}
export function registrationCandidate(rows:Row[],excluded:string[],today:string,confirmed:boolean):Candidate{
 if(!confirmed)throw Error("CONFIRM");
 const selected=rows.filter(x=>!excluded.includes(x.date));
 if(!selected.length||selected.length>7||new Set(selected.map(x=>x.date)).size!==selected.length||selected.some(x=>!validDate(x.date)||x.date>=today||!validStep(x.steps)))throw Error("ROW");
 return {version:1,source:"screenshot_transcription",confirmedDate:true,confirmedSource:true,rows:selected.map(x=>({date:x.date,steps:x.steps!})).sort((a,b)=>a.date.localeCompare(b.date))};
}
export function validReview(v:unknown,c:Candidate):v is Review{
 return obj(v)&&v.status==="preview"&&operationIdValid(v.operationId)&&typeof v.reviewToken==="string"&&/^\d{1,12}\.[0-9a-f]{64}$/.test(v.reviewToken)&&Array.isArray(v.rows)&&v.rows.length===c.rows.length&&v.rows.every((x:unknown,i:number)=>obj(x)&&x.date===c.rows[i].date&&x.steps===c.rows[i].steps&&["inserted","skipped","conflict"].includes(String(x.decision))&&Array.isArray(x.existing)&&x.existing.length<=12&&x.existing.every((e:unknown)=>obj(e)&&typeof e.source==="string"&&(e.steps===null||typeof e.steps==="number"&&Number.isSafeInteger(e.steps)&&e.steps>=0)));
}
export function validReceipt(v:unknown,op:string,c?:Candidate):v is Receipt{
 if(!obj(v)||v.status!=="confirmed"||v.operationId!==op||!operationIdValid(op)||typeof v.confirmedAt!=="string"||!Number.isFinite(Date.parse(v.confirmedAt))||!Array.isArray(v.rows)||v.rows.length<1||v.rows.length>7||!Number.isSafeInteger(v.inserted)||!Number.isSafeInteger(v.skipped))return false;
 const seen=new Set<string>();
 if(!v.rows.every((x:unknown,i:number)=>{
   if(!obj(x)||!validDate(x.date)||seen.has(x.date)||!validStep(x.steps)||typeof x.source!=="string"||!((x.decision==="inserted"&&x.reason==="new_image"&&x.source==="screenshot:steps")||(x.decision==="skipped"&&x.reason==="same_value")))return false;
   seen.add(x.date);return !c||(x.date===c.rows[i]?.date&&x.steps===c.rows[i]?.steps);
 }))return false;
 return (!c||v.rows.length===c.rows.length)&&v.rows.filter(x=>x.decision==="inserted").length===v.inserted&&v.rows.filter(x=>x.decision==="skipped").length===v.skipped;
}
export async function requestRegistration(path:"preview"|"confirm"|"receipt",payload:unknown,signal?:AbortSignal):Promise<unknown>{
 const res=await fetch("/api/steps-image/"+path,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-Life-Log-Intent":"step-image-v1"},body:JSON.stringify(payload),signal});
 if(!res.ok)throw Error("HTTP_"+res.status);
 return res.json();
}

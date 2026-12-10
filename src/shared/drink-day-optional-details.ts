export const purposes=["social","work","relaxation","celebration","meal","other"] as const;
export type Purpose=typeof purposes[number];
export type Plan={unit:"cups"|"g";quantity:number;timing:"unknown"|"retrospective"|"prospective"};
export type Details={purposes:Purpose[]|null;plan:(Plan&{recordedAt:string})|null;
 moodBefore:number|null;moodAfter:number|null;control:number|null;hangover:number|null;nextDayImpact:number|null;memo:string|null};
export type Patch=Partial<Omit<Details,"plan">&{plan:Plan|null}>;
export const emptyDetails=():Details=>({purposes:null,plan:null,moodBefore:null,moodAfter:null,control:null,hangover:null,nextDayImpact:null,memo:null});
const fields=["purposes","plan","moodBefore","moodAfter","control","hangover","nextDayImpact","memo"] as const;
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
export const isObject=object;
export const exact=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function normalizePatch(v:unknown):Patch|null{
 if(!object(v)||!Object.keys(v).length||Object.keys(v).some(k=>!fields.includes(k as typeof fields[number])))return null;
 const out:Record<string,unknown>={};
 for(const k of fields){
  if(!Object.hasOwn(v,k))continue;
  const x=v[k];if(x===null){out[k]=null;continue;}
  if(k==="purposes"){
   if(!Array.isArray(x)||x.length>purposes.length||x.some(p=>!purposes.includes(p))||new Set(x).size!==x.length)return null;
   out[k]=purposes.filter(p=>x.includes(p));continue;
  }
  if(k==="plan"){
   if(!object(x)||!exact(x,["unit","quantity","timing"])||!(x.unit==="cups"||x.unit==="g")||
      typeof x.quantity!=="number"||!Number.isFinite(x.quantity)||x.quantity<0||
      (x.unit==="cups"? !Number.isInteger(x.quantity)||x.quantity>1000:x.quantity>10000)||
      !(x.timing==="unknown"||x.timing==="retrospective"||x.timing==="prospective"))return null;
   out[k]={unit:x.unit,quantity:x.quantity,timing:x.timing};continue;
  }
  if(k==="memo"){
   if(typeof x!=="string"||!x.trim()||[...x].length>1000||new TextEncoder().encode(x).length>4000||x.includes("\u0000"))return null;
   out[k]=x;continue;
  }
  const severity=k==="hangover"||k==="nextDayImpact";
  if(typeof x!=="number"||!Number.isInteger(x)||x<(severity?0:1)||x>(severity?3:5))return null;
  out[k]=x;
 }
 return out as Patch;
}
export function applyPatch(old:Details,patch:Patch,at:string):Details{
 const {plan,...rest}=patch;
 return {...old,...rest,...(Object.hasOwn(patch,"plan")?{plan:plan===null||plan===undefined?null:
  old.plan&&old.plan.unit===plan.unit&&old.plan.quantity===plan.quantity&&old.plan.timing===plan.timing?old.plan:{...plan,recordedAt:at}}:{})};
}

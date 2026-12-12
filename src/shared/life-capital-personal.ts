import {parseDay} from "./weight-trend";
export const LABEL_LIMIT=64;
export const DOMAINS=["work","home","hobby","foundation","unclassified"] as const;
export type Domain=typeof DOMAINS[number];
export const EXCHANGES=["work","friends","solo","family","other","unclassified"] as const;
export type Exchange=typeof EXCHANGES[number];
export const CATEGORIES=["bar","izakaya","restaurant","other"] as const;
export type Category=typeof CATEGORIES[number];
export const KINDS=["activity_label","venue_label","activity_day","venue_day","work_month"] as const;
export type Kind=typeof KINDS[number];
export type LabelKind="activity_label"|"venue_label";
export type DayKind="activity_day"|"venue_day";
export type Label={name:string;icon:string;domain:Domain;category:Category|null;order:number;active:boolean};
export type DayInput={state:"present"|"absent"|"unknown";exchange:Exchange|null;memo:string|null};
export type DayValue=DayInput&{domain:Domain|null};
export type Work={total:number|null;overtime:number|null;status:"provisional"|"confirmed"|"unknown"};
export type Value=Label|DayValue|Work;
export type RecordRow<T=Value>={kind:Kind;period:string;id:string;revision:number;value:T};
export type LabelRow=RecordRow<Label>&{kind:LabelKind};
export type DayRow=RecordRow<DayValue>&{kind:DayKind};
export type WorkRow=RecordRow<Work>&{kind:"work_month"};
export const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const object=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
export const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const one=<T extends string>(a:readonly T[],v:unknown):v is T=>typeof v==="string"&&(a as readonly string[]).includes(v);
const text=(v:unknown,max:number,min=0):v is string=>typeof v==="string"&&[...v].length>=min&&[...v].length<=max&&!/[\u0000-\u001f\u007f]/.test(v)&&v===v.trim();
export const validRevision=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<Number.MAX_SAFE_INTEGER;
export const validMonth=(v:unknown):v is string=>typeof v==="string"&&/^20\d\d-(0[1-9]|1[0-2])$/.test(v);
export const validDay=(v:unknown):v is string=>typeof v==="string"&&v.length===10&&validMonth(v.slice(0,7))&&parseDay(v)!==null;
export const monthLength=(m:string)=>new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5)),0)).getUTCDate();
const builtins:[string,string,string,Domain][]=[
 ["fishing","釣り","🎣","hobby"],["hiking","登山","⛰️","hobby"],["darts","ダーツ","🎯","hobby"],["golf","ゴルフ","⛳","hobby"],["walk","散歩","🚶","foundation"],["friends","友人との交流","🤝","hobby"],["family","家族との交流","🏠","home"],["cooking","料理","🍳","home"],["reading","読書","📚","foundation"],["travel","旅行","🧳","hobby"],["housework","家事","🧹","home"],["learning","学習","✏️","foundation"],["work-social","会社の飲み会","🍽️","work"]
];
export const DEFAULT_LABELS:readonly LabelRow[]=builtins.map(([id,name,icon,domain],i)=>({kind:"activity_label",period:"",id,revision:0,value:{name,icon,domain,category:null,order:i,active:true}}));
export const labelKind=(k:DayKind):LabelKind=>k==="activity_day"?"activity_label":"venue_label";
export const isLabel=(k:Kind):k is LabelKind=>k==="activity_label"||k==="venue_label";
export const isDay=(k:Kind):k is DayKind=>k==="activity_day"||k==="venue_day";
export const builtin=(kind:LabelKind,id:string)=>kind==="activity_label"?DEFAULT_LABELS.find(x=>x.id===id):undefined;
export const validIdentity=(kind:Kind,period:unknown,id:unknown)=>typeof id==="string"&&(kind==="work_month"?id==="work"&&validMonth(period):((UUID.test(id)||!!builtin(isDay(kind)?labelKind(kind):kind,id))&&(isLabel(kind)?period==="":validDay(period))));
export function normalizeLabel(kind:LabelKind,v:unknown):Label|null{
 if(!exact(v,["name","icon","domain","category","order","active"])||!text(v.name,64,1)||!text(v.icon,12,1)||!one(DOMAINS,v.domain)||typeof v.order!=="number"||!Number.isInteger(v.order)||v.order<0||v.order>=LABEL_LIMIT||typeof v.active!=="boolean"||(kind==="activity_label"?v.category!==null:!one(CATEGORIES,v.category)||v.domain!=="unclassified"))return null;
 return {name:v.name,icon:v.icon,domain:v.domain,category:v.category as Category|null,order:v.order,active:v.active};
}
export function normalizeDay(kind:DayKind,v:unknown):DayInput|null{
 if(!exact(v,["state","exchange","memo"])||!one(["present","absent","unknown"] as const,v.state)||!(v.exchange===null||one(EXCHANGES,v.exchange))||!(v.memo===null||text(v.memo,300,1)))return null;
 if((kind==="activity_day"||v.state!=="present")&&(v.exchange!==null||v.memo!==null))return null;
 return {state:v.state,exchange:v.exchange,memo:v.memo};
}
export function venueDomain(exchange:Exchange|null):Domain{
 return exchange==="work"?"work":exchange==="friends"?"hobby":exchange==="family"?"home":"unclassified";
}
export function normalizeWork(v:unknown,month:string):Work|null{
 if(!validMonth(month)||!exact(v,["total","overtime","status"])||!one(["provisional","confirmed","unknown"] as const,v.status))return null;
 const max=monthLength(month)*1440;const amount=(n:unknown):n is number|null=>n===null||typeof n==="number"&&Number.isInteger(n)&&n>=0&&n<=max;
 if(!amount(v.total)||!amount(v.overtime)||(v.total!==null&&v.overtime!==null&&v.overtime>v.total)||(v.status==="unknown")!==(v.total===null&&v.overtime===null))return null;
 return {total:v.total,overtime:v.overtime,status:v.status};
}
export function storedValue(kind:Kind,period:string,v:unknown):Value|null{
 if(isLabel(kind))return normalizeLabel(kind,v);
 if(kind==="work_month")return normalizeWork(v,period);
 if(!exact(v,["state","exchange","memo","domain"]))return null;
 const input=normalizeDay(kind,{state:v.state,exchange:v.exchange,memo:v.memo});
 if(!input||(input.state==="present"?!one(DOMAINS,v.domain):v.domain!==null))return null;
 if(kind==="venue_day"&&input.state==="present"&&v.domain!==venueDomain(input.exchange))return null;
 return {...input,domain:v.domain as Domain|null};
}
export type Command={operationId:string;kind:Kind;period:string;id:string;expectedRevision:number;expectedLabelRevision:number|null;value:Label|DayInput|Work};
export function normalizeCommand(v:unknown):Command|null{
 if(!exact(v,["operationId","kind","period","id","expectedRevision","expectedLabelRevision","value"])||typeof v.operationId!=="string"||!UUID.test(v.operationId)||!one(KINDS,v.kind)||!validIdentity(v.kind,v.period,v.id)||!validRevision(v.expectedRevision)||(isDay(v.kind)?!validRevision(v.expectedLabelRevision):v.expectedLabelRevision!==null))return null;
 const value=isLabel(v.kind)?normalizeLabel(v.kind,v.value):isDay(v.kind)?normalizeDay(v.kind,v.value):normalizeWork(v.value,v.period as string);
 return value?{operationId:v.operationId,kind:v.kind,period:v.period as string,id:v.id as string,expectedRevision:v.expectedRevision,expectedLabelRevision:v.expectedLabelRevision as number|null,value}:null;
}
export function mergeLabels(rows:readonly LabelRow[]):LabelRow[]{
 const map=new Map(DEFAULT_LABELS.map(r=>[r.kind+":"+r.id,r]));
 for(const r of rows)map.set(r.kind+":"+r.id,r);
 return [...map.values()].sort((a,b)=>a.kind.localeCompare(b.kind)||a.value.order-b.value.order||a.id.localeCompare(b.id));
}
export function hoursToMinutes(v:string):number|null|undefined{
 if(v.trim()==="")return null;
 const s=v.trim();let n:number;
 if(/^\d{1,4}:[0-5]\d$/.test(s)){const [h,m]=s.split(":").map(Number);n=h*60+m;}
 else if(/^\d{1,4}(?:\.\d{1,6})?$/.test(s)){n=Number(s)*60;if(Math.abs(n-Math.round(n))>1e-8)return undefined;n=Math.round(n);}
 else return undefined;
 return Number.isSafeInteger(n)&&n>=0?n:undefined;
}
export const minutesText=(v:number|null)=>v===null?"":Math.floor(v/60)+":"+String(v%60).padStart(2,"0");

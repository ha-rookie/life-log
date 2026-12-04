import {isDrinkKind,pureAlcoholGrams,type DrinkKind} from "./drink-measures";
export type DateItem={kind:DrinkKind;cups:number|null;volumeMl:number|null;abvPct:number|null};
export type DateBatch={operationId:string;day:string;revision:number;state:"drank"|"none"|"non_alcohol_only";recordedAt:string;rows:DateItem[];projection?:{active:boolean;revision:number;coverage:"included"|"additional"|"unresolved";sourceChanged:boolean;original:{state:DateBatch["state"];rows:DateItem[]};events:{operationId:string;revision:number;action:string;reason:string;recordedAt:string;before:string;after:string;sourceDigest:string}[]}};
export function groupDateBatches(batches:readonly DateBatch[]){const map=new Map<string,DateBatch[]>();for(const b of batches)map.set(b.day,[...(map.get(b.day)??[]),b]);return map;}
export function resolveDateEvidence(batches:readonly DateBatch[],timedAlcoholCups:number,daily:readonly {drinking_presence:number|null}[]){
 const active=batches.filter(b=>b.projection?.active!==false),csvYes=daily.some(x=>x.drinking_presence===1),csvNone=daily.some(x=>x.drinking_presence===0);
 const alcoholBatches=active.filter(b=>b.state==="drank"),none=active.some(b=>b.state==="none");
 const included=(b:DateBatch)=>csvYes&&!csvNone&&b.projection?.coverage==="included";
 const rows=active.flatMap(b=>included(b)?b.rows.filter(x=>x.kind==="non_alcohol"):b.rows),alcohol=rows.filter(x=>x.kind!=="non_alcohol"),non=rows.filter(x=>x.kind==="non_alcohol");
 const yes=alcoholBatches.some(b=>!included(b)),aggregate=csvYes&&alcoholBatches.some(b=>b.projection?.coverage==="additional"||included(b));
 const conflict=(alcoholBatches.length>0&&(csvNone||none||csvYes&&alcoholBatches.some(b=>!included(b)&&b.projection?.coverage!=="additional")))||(none&&(timedAlcoholCups>0||csvYes));
 const knownCups=alcohol.reduce((n,x)=>n+(x.cups??0),0),unknownCount=alcohol.filter(x=>x.cups===null).length;
 const grams=alcohol.map(x=>x.cups===null?null:pureAlcoholGrams({cups:x.cups,volumeMl:x.volumeMl,abvPct:x.abvPct,alcohol:1}));
 return {conflict,yes,none,aggregate,knownCups,unknownCount,nonAlcoholKnownCups:non.reduce((n,x)=>n+(x.cups??0),0),nonAlcoholUnknownCount:non.filter(x=>x.cups===null).length,unknownGramsCups:alcohol.reduce((n,x,i)=>n+(grams[i]===null?(x.cups??0):0),0),enteredG:grams.reduce<number>((n,x)=>n+(x??0),0),fullyQuantified:grams.every(x=>x!==null),rowCount:rows.length};
}
export function validDateItem(x:unknown):x is DateItem{
 const r=x as DateItem;return !!r&&isDrinkKind(r.kind)&&(r.cups===null||Number.isSafeInteger(r.cups)&&r.cups>=1&&r.cups<=50)&&(r.volumeMl===null||Number.isFinite(r.volumeMl)&&r.volumeMl>0&&r.volumeMl<=3000)&&(r.abvPct===null||Number.isFinite(r.abvPct)&&r.abvPct>=0&&r.abvPct<=100)&&(r.kind!=="non_alcohol"||r.abvPct===null||r.abvPct===0);
}
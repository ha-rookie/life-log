import {jstCalendarDay} from "./entry-date";
export type DayStatus={day:string;weight:{kg:number;source:string}|null;steps:{value:number;source:string}|null;meals:{lunch:string|null;dinner:string|null;late:0|1|null;conflict:boolean};drinks:{state:"recorded"|"none"|"unknown-cups"|"unobserved"|"conflict";cups:number|null;timedCups:number;dailyCups:number|null;dateOnlyKnownCups?:number;dateOnlyUnknownCount?:number;dateOnlyConflict?:boolean};outings:number};
export type MonthStatus={version:1;month:string;through:string|null;days:DayStatus[]};
const ms=86400000;
export function monthDays(month:string):string[]{
 if(!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith("0000"))throw Error("MONTH");
 const start=Date.parse(month+"-01T00:00:00Z");
 return Array.from({length:31},(_,i)=>new Date(start+i*ms).toISOString().slice(0,10)).filter(d=>d.startsWith(month+"-"));
}
export function shiftMonth(month:string,delta:number):string{
 const days=monthDays(month),start=new Date(days[0]+"T00:00:00Z");start.setUTCMonth(start.getUTCMonth()+delta);return start.toISOString().slice(0,7);
}
export function initialRecordDay(now=Date.now()){return jstCalendarDay(now,1);}
export function validMonthStatus(value:unknown,month:string,today:string):value is MonthStatus{
 if(!value||typeof value!=="object")return false;
 const v=value as MonthStatus,expected=monthDays(month).filter(d=>d<=today);
 return v.version===1&&v.month===month&&v.through===(expected.at(-1)??null)&&Array.isArray(v.days)&&v.days.length===expected.length&&v.days.every((d,i)=>d&&d.day===expected[i]&&
 (d.weight===null||typeof d.weight?.kg==="number"&&Number.isFinite(d.weight.kg)&&typeof d.weight.source==="string")&&
 (d.steps===null||Number.isSafeInteger(d.steps?.value)&&d.steps.value>=0&&typeof d.steps.source==="string")&&
 !!d.meals&&[null,"home","restaurant","takeout"].includes(d.meals.lunch)&&[null,"home","restaurant","takeout"].includes(d.meals.dinner)&&[null,0,1].includes(d.meals.late)&&typeof d.meals.conflict==="boolean"&&
 !!d.drinks&&["recorded","none","unknown-cups","unobserved","conflict"].includes(d.drinks.state)&& (d.drinks.cups===null||Number.isSafeInteger(d.drinks.cups)&&d.drinks.cups>=0)&&Number.isSafeInteger(d.drinks.timedCups)&&d.drinks.timedCups>=0&&(d.drinks.dailyCups===null||Number.isSafeInteger(d.drinks.dailyCups)&&d.drinks.dailyCups>=0)&&Number.isSafeInteger(d.outings)&&d.outings>=0);
}
export type FormGuard={dirty:boolean;blocked:boolean};

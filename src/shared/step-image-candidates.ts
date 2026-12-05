export type StepCandidate={date:string;steps:number|null;weekday?:string};
const weekdays=["日","月","火","水","木","金","土"];
function object(value:unknown):value is Record<string,unknown>{
  return value!==null&&typeof value==="object"&&!Array.isArray(value);
}
function dateMs(date:unknown):number{
  if(typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date.startsWith("0000"))throw Error("DATE");
  const ms=Date.parse(date+"T00:00:00Z");
  if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==date)throw Error("DATE");
  return ms;
}
export function parseStepCandidates(raw:string,today:string,confirmed:boolean):StepCandidate[]{
  if(!confirmed)throw Error("CONFIRM_DATE");
  dateMs(today);
  if(new TextEncoder().encode(raw).length>8192)throw Error("SIZE");
  const data:unknown=JSON.parse(raw);
  if(!object(data)||Object.keys(data).length!==3||data.version!==1||data.source!=="screenshot_transcription"||
    !Array.isArray(data.rows)||data.rows.length<1||data.rows.length>7)throw Error("FORMAT");
  const seen=new Set<string>();
  return data.rows.map((row:unknown)=>{
    if(!object(row)||!Object.keys(row).every(k=>["date","steps","weekday"].includes(k)))throw Error("ROW");
    const ms=dateMs(row.date),date=row.date as string;
    if(date>today||seen.has(date))throw Error("DATE_RANGE_OR_DUPLICATE");
    seen.add(date);
    const steps=row.steps;
    if(steps!==null&&(typeof steps!=="number"||!Number.isSafeInteger(steps)||steps<0||steps>1_000_000))throw Error("STEPS");
    if("weekday" in row&&(typeof row.weekday!=="string"||row.weekday!==weekdays[new Date(ms).getUTCDay()]))throw Error("WEEKDAY");
    return {date,steps,...(typeof row.weekday==="string"?{weekday:row.weekday}:{})};
  });
}
export function candidateState(row:StepCandidate,today:string):"incomplete"|"unknown"|"candidate"{
  return row.date===today?"incomplete":row.steps===null?"unknown":"candidate";
}
export function editCandidateSteps(row:StepCandidate,raw:string):StepCandidate{
  if(raw==="")return {...row,steps:null};
  if(!/^\d{1,7}$/.test(raw)||Number(raw)>1_000_000)throw Error("STEPS");
  return {...row,steps:Number(raw)};
}
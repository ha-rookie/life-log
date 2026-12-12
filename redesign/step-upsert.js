function dayNumber(value) {
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error("日付形式が不正です");
 const t=Date.parse(value+"T00:00:00Z");
 if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==value)throw Error("日付が不正です");
 return t/86400000;
}

function normalizeSteps(rows){
 const map=new Map();
 for(const row of rows){
  if(row.every(x=>x===""||x===null||x===undefined))continue;
  const [day,value,source,updatedAt]=row;
  dayNumber(day);
  if(source!=="google_fit")throw Error("未対応の出典です");
  const steps=value===""||value===null||value===undefined?null:value;
  if(steps!==null&&(!Number.isSafeInteger(steps)||steps<0||steps>300000))throw Error("歩数が不正です");
  if(map.has(day))throw Error("日付重複があります");
  map.set(day,{day,steps,source,updatedAt:String(updatedAt||"")});
 }
 return map;
}

function planStepUpsert(existing,incoming,updatedAt,today){
 const old=normalizeSteps(existing),next=normalizeSteps(incoming);
 const positions=new Map();existing.forEach((r,i)=>{if(r[0])positions.set(r[0],i+2)});
 const updates=[],appends=[];let skipped=0,missing=0;
 for(const [day,n] of next){
  if(day>today)throw Error("未来日は登録しません");
  const p=old.get(day);
  if(n.steps===null){missing++;continue;}
  if(p&&p.steps===n.steps){skipped++;continue;}
  const values=[day,n.steps,"google_fit",updatedAt];
  if(p)updates.push({row:positions.get(day),values});else appends.push(values);
 }
 return {updates,appends,skipped,missing};
}

if(typeof module!=="undefined")module.exports={planStepUpsert};

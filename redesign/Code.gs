function dayNumber(value) {
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error("日付形式が不正です");
 const t=Date.parse(value+"T00:00:00Z");
 if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==value)throw Error("日付が不正です");
 return t/86400000;
}

function dayText(n){return new Date(n*86400000).toISOString().slice(0,10)}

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

function makeOverview(rows,from,to,today){
 const map=normalizeSteps(rows),dates=[...map.keys()].sort(),min=dates[0]||null,max=dates[dates.length-1]||null;
 if(max&&max>today)throw Error("未来日の記録があります");
 if(!from&&!to){to=max||today;from=dayText(dayNumber(to)-29);}
 const a=dayNumber(from),b=dayNumber(to);
 if(b<a||b-a>=366||to>today)throw Error("期間は366日以内で指定してください");
 const points=(x,y)=>Array.from({length:y-x+1},(_,i)=>{const day=dayText(x+i);return {day,steps:map.get(day)?.steps??null}});
 const summarize=p=>{const v=p.filter(x=>x.steps!==null).map(x=>x.steps);const total=v.reduce((s,x)=>s+x,0);return {days:p.length,observed:v.length,missing:p.length-v.length,total:v.length?total:null,average:v.length?Math.round(total/v.length):null}};
 const daily=points(a,b),prior=points(a-(b-a+1),a-1),current=summarize(daily),previous=summarize(prior);
 return {from,to,min,max,source:"Google Fit",daily,current,previous:{from:prior[0].day,to:prior[prior.length-1].day,...previous},difference:current.average===null||previous.average===null?null:current.average-previous.average};
}

// Run once from the bound spreadsheet's script editor. Never called by the web UI.
function setupLifeLog_(){
 const book=SpreadsheetApp.getActiveSpreadsheet();
 if(!book||!book.getSheetByName("steps"))throw Error("steps タブが必要です");
 PropertiesService.getScriptProperties().setProperty("LIFE_LOG_BOOK_ID",book.getId());
}
function doGet(){
 return HtmlService.createHtmlOutputFromFile("Index").setTitle("Life-log").addMetaTag("viewport","width=device-width, initial-scale=1");
}
function getOverview(from,to){
 const id=PropertiesService.getScriptProperties().getProperty("LIFE_LOG_BOOK_ID");
 if(!id)throw Error("初期設定が必要です");
 const sheet=SpreadsheetApp.openById(id).getSheetByName("steps");
 if(!sheet)throw Error("保存先が見つかりません");
 const header=sheet.getRange(1,1,1,4).getValues()[0];
 if(header.join(",")!=="day,steps,source,updated_at")throw Error("保存先の形式が異なります");
 const n=sheet.getLastRow()-1;
 if(n>12000)throw Error("保存件数の上限を超えています");
 const rows=n>0?sheet.getRange(2,1,n,4).getValues():[];
 for(const r of rows){if(r[0] instanceof Date)r[0]=Utilities.formatDate(r[0],"Asia/Tokyo","yyyy-MM-dd");}
 return makeOverview(rows,from||"",to||"",Utilities.formatDate(new Date(),"Asia/Tokyo","yyyy-MM-dd"));
}

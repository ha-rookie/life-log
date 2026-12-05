import {useEffect,useState} from "react";
import {jstCalendarDay} from "./entry-date";
import {monthDays,shiftMonth,validMonthStatus,type MonthStatus} from "./record-calendar";
export function RecordCalendar({selected,onSelect,refreshEpoch}:{selected:string;onSelect:(day:string)=>boolean;refreshEpoch:number}){
 const [month,setMonth]=useState(selected.slice(0,7)),[loaded,setLoaded]=useState<MonthStatus|null>(null),[error,setError]=useState(false);
 const today=jstCalendarDay(),days=monthDays(month),offset=new Date(days[0]+"T00:00:00Z").getUTCDay();
 useEffect(()=>{const abort=new AbortController();setLoaded(null);setError(false);
  fetch("/api/mvp/record-month?"+new URLSearchParams({month}),{credentials:"same-origin",cache:"no-store",signal:abort.signal})
   .then(async r=>{if(!r.ok)throw Error("MONTH");const v:unknown=await r.json();if(!validMonthStatus(v,month,today))throw Error("DATA");if(!abort.signal.aborted)setLoaded(v);})
   .catch(()=>{if(!abort.signal.aborted)setError(true);});return()=>abort.abort();
 },[month,today,refreshEpoch]);
 const data=loaded?.month===month?loaded:null;
 const row=data?.days.find(d=>d.day===selected);
 function select(day:string){if(day>today)return;if(onSelect(day))setMonth(day.slice(0,7));}
 function moveDay(n:number){const d=new Date(Date.parse(selected+"T00:00:00Z")+n*86400000).toISOString().slice(0,10);select(d);}
 return <section className="panel record-calendar" aria-labelledby="record-calendar-title">
 <h2 id="record-calendar-title">月間記録カレンダー</h2>
 <div className="calendar-nav"><button type="button" aria-label="前月" onClick={()=>setMonth(shiftMonth(month,-1))}>‹</button><strong>{month.replace("-","年")}月</strong><button type="button" aria-label="翌月" onClick={()=>setMonth(shiftMonth(month,1))}>›</button><button type="button" onClick={()=>setMonth(today.slice(0,7))}>今月</button></div>
 <div className="calendar-grid">{["日","月","火","水","木","金","土"].map(w=><span key={w}>{w}</span>)}{Array.from({length:offset},(_,i)=><span key={"blank"+i}/>)}{days.map(day=>{
  const r=data?.days.find(x=>x.day===day),future=day>today;
  const label=future?"未来":!r?(error?"取得失敗":"未取得"):r.drinks.state==="recorded"?r.drinks.cups===null?"飲酒":r.drinks.cups+"杯":r.drinks.state==="none"?"飲酒なし":r.drinks.state==="unknown-cups"?"杯数不明":r.drinks.state==="conflict"?"要確認":"未確認";
  const other=!!(r&&(r.weight||r.steps||r.meals.lunch||r.meals.dinner||r.meals.late!==null||r.outings>0));
  const short=future?"":!r?(error?"失敗":"未取得"):r.drinks.state==="recorded"?r.drinks.cups===null?"飲酒":r.drinks.cups>99?"99+杯":r.drinks.cups+"杯":r.drinks.state==="none"?"なし":r.drinks.state==="unknown-cups"?"不明":r.drinks.state==="conflict"?"要確認":"未確認";
  const full=day+" "+label+(other?"・他の記録あり":"");
  return <button type="button" key={day} data-record-day={day} data-other-record={other?"true":undefined} aria-label={full} title={full} aria-pressed={day===selected} disabled={future} onClick={()=>select(day)}><strong>{Number(day.slice(-2))}</strong>{short&&<small className="calendar-status">{short}</small>}{other&&<span className="calendar-record-dot" aria-hidden="true"/>}</button>;
 })}</div>
 <p className="calendar-legend"><span className="calendar-legend-dot" aria-hidden="true"/> 他の記録あり ・ 杯数は飲酒記録分（99+杯は詳細参照）・ なし＝明示的な非飲酒 ・ 不明＝杯数不明</p>
 {error&&<p role="alert">月間記録を取得できません。未記録とは判定しません。</p>}
 {!data&&!error&&<p role="status">月間記録を取得中です。</p>}
 <div className="calendar-nav"><button type="button" onClick={()=>moveDay(-1)}>前日</button><strong data-selected-day={selected}>{selected}</strong><button type="button" disabled={selected>=today} onClick={()=>moveDay(1)}>翌日</button></div>
 {row&&<p className="hint">体重 {row.weight===null?"未取得":row.weight.kg+"kg"} ／ 歩数 {row.steps===null?"未取得":row.steps.value+"歩"} ／ 食事 {row.meals.conflict?"要確認":row.meals.lunch&&row.meals.dinner&&row.meals.late!==null?"記録あり":row.meals.lunch||row.meals.dinner||row.meals.late!==null?"一部記録":"未確認"} ／ 飲酒 {row.drinks.state==="none"?"明示なし":row.drinks.state==="unobserved"?"未確認":row.drinks.state==="conflict"?"要確認":row.drinks.cups===null?"杯数不明":row.drinks.cups+"杯（記録分）"}{row.drinks.dateOnlyKnownCups!==undefined?` ／ 日付のみ既知 ${row.drinks.dateOnlyKnownCups}杯${row.drinks.dateOnlyUnknownCount?"・杯数不明 "+row.drinks.dateOnlyUnknownCount+"記録":""}`:""}</p>}
 <p className="hint">選択日は下の歩数・飲酒・食事・会食に引き継ぎます。体重と飲酒時刻は実際の日時を入力してください。</p>
 </section>;
}

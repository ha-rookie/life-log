import {useState} from "react";
import {verifiedSeries,verifiedDefinition,verifiedAllocation,type VerifiedPanelState} from "../shared/life-capital-verified-model";
import {aggregateLifeCapital,allocateLifeCapital,compareLifeCapital,type MonthSlot,type Series,type Definition} from "../shared/life-capital-analysis";
type Allocation=ReturnType<typeof allocateLifeCapital>;
type Props={asOf:string;years:Readonly<Record<number,readonly MonthSlot[]>>;definitions?:Readonly<Record<string,Definition>>;allocation?:Readonly<Record<string,readonly Allocation[]>>};
const labels:Record<string,string>={household:"家計資金流出",amazon:"Amazon注文",rakuten:"楽天注文",travel:"旅行・移動区間",dining:"外食来店",uber:"Uber Eats注文",kobo:"書籍購入",golf:"ゴルフ"};
const name=(s:Series)=>s.source==="attendance"?(s.metric==="work_minutes"?"労働時間":"残業時間"):labels[s.source];
const formatted=(v:number|null,unit:Series["unit"])=>v===null?"—":unit==="minutes"?Math.floor(v/60).toLocaleString("ja-JP")+"時間"+v%60+"分":v.toLocaleString("ja-JP")+(unit==="yen"?"円":"件");
const states={complete:"確定",partial:"部分計",unknown:"欠測",absent:"未記録",outside:"対象期間外"};
const monthShift=(m:string,n:number)=>{const [y,mm]=m.split("-").map(Number),i=y*12+mm-1+n;return Math.floor(i/12)+"-"+String(i%12+1).padStart(2,"0")};
export function LifeCapitalDashboard({asOf,years,definitions={},allocation={}}:Props){
 const last=monthShift(asOf,-1);
 const [period,setPeriod]=useState<"month"|"year">("month"),[selected,setSelected]=useState(last);
 const y=Number(selected.slice(0,4)),m=period==="month"?selected:undefined;
 const max=Math.min(12,Math.max(0,y===Number(asOf.slice(0,4))?Number(asOf.slice(5))-1:12));
 const current=aggregateLifeCapital(y,asOf,years[y]??[],m);
 const prior=y>2000?aggregateLifeCapital(y-1,asOf,years[y-1]??[],m?monthShift(m,-12):undefined,max||12):[];
 const key=(s:Series)=>s.source+":"+s.metric;
 const [focus,setFocus]=useState("attendance:work_minutes");
 const series=current.find(s=>key(s)===focus)??current[0];
 const move=(n:number)=>{const target=monthShift(selected,period==="month"?n:12*n);if(target>= "2000-01"&&target<=last)setSelected(target);else if(period==="year"&&n===1&&y<Number(last.slice(0,4)))setSelected(last)};
 const alloc=allocation[period==="month"?selected:String(y)]??[];
 return <section className="panel" aria-labelledby="lc-title" style={{minWidth:0,overflowWrap:"anywhere"}}>
  <h2 id="lc-title">人生資本ポートフォリオ</h2>
  <p className="hint">合成データ専用・本番未接続。観測状態と単位を分けて表示します。</p>
  <div className="trend-granularity" aria-label="集計期間"><button type="button" aria-pressed={period==="month"} onClick={()=>setPeriod("month")}>月次</button><button type="button" aria-pressed={period==="year"} onClick={()=>setPeriod("year")}>年次</button></div>
  <div className="trend-period-nav"><span aria-live="polite">{period==="month"?selected:y+"年"}</span><button type="button" onClick={()=>move(-1)} disabled={period==="month"?selected==="2000-01":y===2000}>前へ</button><button type="button" onClick={()=>setSelected(last)}>最新</button><button type="button" onClick={()=>move(1)} disabled={period==="month"?selected===last:y===Number(last.slice(0,4))}>次へ</button></div>
  <p role="status">{current.filter(s=>s.state==="complete").length}/10 指標確定・対象 {current[0].eligible} か月</p>
  <p className="hint">定義・出典時点の情報がない比較は非表示。残業は総労働の内数です。</p>
  <div style={{display:"grid",gap:8}}>
   {current.map(s=>{const p=prior.find(x=>key(x)===key(s));const cmp=p?compareLifeCapital(s,p,definitions[y+":"+key(s)],definitions[(y-1)+":"+key(s)]):null;return <div key={key(s)} style={{borderBottom:"1px solid #dce4e6",padding:"8px 0",minWidth:0}}><strong>{name(s)}</strong><p style={{margin:"4px 0"}}>{formatted(s.value,s.unit)} · {states[s.state]}</p><small>観測 {s.complete+s.partial}/{s.eligible} か月（未記録 {s.absent}）・前年比 {cmp?((cmp.delta>=0?"+":"")+cmp.delta+" "+s.unit):"比較不可"}</small></div>})}
  </div>
  <h3>月別推移</h3>
  <label>指標 <select value={focus} onChange={e=>setFocus(e.target.value)} style={{width:"100%"}}>{current.map(s=><option key={key(s)} value={key(s)}>{name(s)}</option>)}</select></label>
  <table style={{width:"100%",tableLayout:"fixed",textAlign:"left",fontSize:".85rem"}}><caption>観測値と欠測を区別</caption><thead><tr><th scope="col">月</th><th scope="col">値</th><th scope="col">状態</th></tr></thead><tbody>{series.months.filter(x=>period==="year"||x.month===selected).map(x=><tr key={x.month}><th scope="row">{x.month.slice(5)}月</th><td>{formatted(x.value,series.unit)}</td><td>{states[x.state]}</td></tr>)}</tbody></table>
  <h3>資源配分</h3><p className="hint">仕事／家庭・生活／趣味・交友／基盤／未分類。時間と円は別軸。</p>
  {!alloc.some(Boolean)?<p>分類根拠不足・配分算出不可</p>:alloc.filter((x):x is NonNullable<Allocation>=>x!==null).map(x=><div key={x.unit}><strong>{x.unit==="yen"?"資金配分":"時間配分"}</strong><dl>{Object.entries(x.totals).map(([k,v],i)=><div key={k}><dt>{["仕事","家庭・生活","趣味・交友","基盤","未分類"][i]}</dt><dd>{formatted(v,x.unit)}</dd></div>)}</dl></div>)}
 </section>
}

/** Official insights slot. No network, authority, or synthetic production fallback. */
export function VerifiedLifeCapitalPanel({state,comparison,priorYear}:{state:VerifiedPanelState;comparison?:readonly {source:string;metric:string;unit:Series["unit"];delta:number;percent:number|null}[];priorYear?:readonly {source:string;metric:string;unit:Series["unit"];delta:number;percent:number|null}[]}){
 const messages={unavailable:"人生資本分析は現在利用できません。連携と性能の確認後に有効化します。",loading:"人生資本分析を読み込み中です。",error:"人生資本分析を取得できません。欠測とは区別して表示しています。",stale:"分析データが更新されたため、再取得が必要です。"};
 if(state.kind!=="ready")return <section className="panel" aria-labelledby="lc-verified-title" style={{minWidth:0,overflowWrap:"anywhere"}}><h2 id="lc-verified-title">人生資本分析</h2><p role={state.kind==="error"?"alert":"status"}>{messages[state.kind]}</p></section>;
 const m=state.model,series=verifiedSeries(m).filter(s=>!m.source||s.source===m.source),legacy=m.slots.filter(s=>s.state==="legacy_numeric_only").length,unavailable=m.slots.filter(s=>s.state==="acceptance_unavailable").length;
 const alloc=[verifiedAllocation(m,"household",m.month),verifiedAllocation(m,"attendance",m.month)].filter((x):x is NonNullable<Allocation>=>x!==null);
 return <section className="panel" aria-labelledby="lc-verified-title" style={{minWidth:0,overflowWrap:"anywhere"}}>
  <h2 id="lc-verified-title">人生資本分析</h2>
  <p role="status">{m.month??m.year+"年"}・{m.evidence.verification==="accepted_at_write"?"登録時検証済み":"検証済み"} {m.slots.length-legacy-unavailable} 枠・旧数値のみ {legacy} 枠・集計未生成 {unavailable} 枠</p>
  <p className="hint">確定・部分計・欠測・未記録を区別します。旧数値のみ・集計未生成の記録は集計に含めません。</p>
  {m.evidence.verification==="accepted_at_write"&&<p className="hint">登録時の検証結果です。元の出典情報を今回再監査した結果ではありません。</p>}
  {!m.slots.length&&<p>対象期間に記録がありません。</p>}
  <div style={{display:"grid",gap:8}}>{series.map(s=>{
   const verified=m.slots.filter(x=>x.state==="verified"&&x.source===s.source);
   const dates=verified.map(x=>x.state==="verified"?x.sourceAsOf:"").sort();
   const def=verifiedDefinition(m,s.source,s.metric,m.month);
   return <div key={s.source+":"+s.metric} style={{minWidth:0,borderBottom:"1px solid #dce4e6",padding:"8px 0"}}><strong>{name(s)}</strong><p>{formatted(s.value,s.unit)} · {states[s.state]}</p><small>観測 {s.complete+s.partial}/{s.eligible} か月・未記録/根拠未確認 {s.absent} か月</small>{comparison&&<p>前月比：{comparison.filter(c=>c.source===s.source&&c.metric===s.metric).map(c=>((c.delta>=0?"+":"−")+formatted(Math.abs(c.delta),c.unit)+(c.percent===null?"（割合算出不可）":"（"+c.percent.toFixed(1)+"%）"))).join("")||"比較不可"}</p>}{priorYear&&<p>前年同期比：{priorYear.filter(c=>c.source===s.source&&c.metric===s.metric).map(c=>((c.delta>=0?"+":"−")+formatted(Math.abs(c.delta),c.unit)+(c.percent===null?"（割合算出不可）":"（"+c.percent.toFixed(1)+"%）"))).join("")||"比較不可"}</p>}<p className="hint">定義 {def?.id??"比較不可"}{def?.regime?"・"+def.regime:""} / 最古の確認時点 {dates[0]?.slice(0,10)??"—"}</p></div>
  })}</div>
  <p className="hint">比較は完全な観測・同じ定義と期間の場合のみ表示。別々の取得時点の結果です。</p>
  <h3>資源配分</h3>{alloc.length===0?<p>分類根拠不足・配分算出不可</p>:alloc.map(a=><div key={a.unit}><strong>{a.unit==="yen"?"資金配分":"時間配分"}</strong><dl>{Object.entries(a.totals).map(([k,v],i)=><div key={k}><dt>{["仕事","家庭・生活","趣味・交友","基盤","未分類"][i]}</dt><dd>{formatted(v,a.unit)}</dd></div>)}</dl></div>)}
 </section>;
}

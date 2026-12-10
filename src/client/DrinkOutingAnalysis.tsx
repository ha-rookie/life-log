import {useEffect,useRef,useState} from "react";
import type {buildCrossAnalysis} from "../shared/drink-outing-cross-analysis";
type Result=ReturnType<typeof buildCrossAnalysis>;
type Coverage=Result["drinking"]["cups"];
type Comparison=Result["outcomes"][number];
const validCount=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const validCoverage=(v:Coverage)=>!!v&&[v.eligible,v.observed,v.missing,v.partial,v.conflict].every(validCount)&&v.observed+v.missing+v.partial+v.conflict===v.eligible&&(v.median===null||typeof v.median==="number"&&Number.isFinite(v.median)&&v.observed>=5);
const validComparison=(v:Pick<Comparison,"qualified"|"left"|"right">)=>!!v&&typeof v.qualified==="boolean"&&validCoverage(v.left)&&validCoverage(v.right)&&v.qualified===(v.left.observed>=5&&v.right.observed>=5)&&(v.qualified||v.left.median===null&&v.right.median===null);
const metrics={moodChange:"飲酒前後の気分差",control:"飲酒量の自己評価",hangover:"二日酔い",impact:"翌日の生活・仕事への影響",nextSteps:"翌日の歩数",nextWeightDelta:"翌日の体重差（kg）"} as const;
function valid(r:Result,days:number){return !!r&&r.version===2&&r.days===days&&r.minimumPairs===5&&r.timezone==="Asia/Tokyo"&&typeof r.from==="string"&&typeof r.to==="string"&&!!r.drinking&&[r.drinking.yes,r.drinking.no,r.drinking.unknown,r.drinking.conflict].every(validCount)&&r.drinking.yes+r.drinking.no+r.drinking.unknown+r.drinking.conflict===days&&validCoverage(r.drinking.cups)&&validCoverage(r.drinking.enteredGrams)&&!!r.plan&&validCount(r.plan.unrecordedDays)&&Array.isArray(r.plan.groups)&&r.plan.groups.length===4&&r.plan.groups.every(g=>["cups","g"].includes(g.unit)&&["unknown","retrospective"].includes(g.timing)&&validCoverage(g))&&Array.isArray(r.plan.prospectiveGroups)&&r.plan.prospectiveGroups.length===6&&r.plan.prospectiveGroups.every(g=>["cups","g"].includes(g.unit)&&["before_known_timed","not_before_known_timed","unknown"].includes(g.precedence)&&validCoverage(g))&&new Set(r.plan.prospectiveGroups.map(g=>g.unit+g.precedence)).size===6&&r.plan.unrecordedDays+[...r.plan.groups,...r.plan.prospectiveGroups].reduce((n,g)=>n+g.eligible,0)===days&&!!r.outings&&[r.outings.recordedEvents,r.outings.ratedEvents,r.outings.missingRatings,r.outings.daysWithRecordedEvents,r.outings.allRatedDays,r.outings.partialRatingDays].every(validCount)&&r.outings.ratedEvents+r.outings.missingRatings===r.outings.recordedEvents&&Array.isArray(r.outings.distribution)&&r.outings.distribution.length===5&&r.outings.distribution.every((d,i)=>d.score===i+1&&validCount(d.count))&&validComparison(r.outings.ratingVolume?.lowerThan4VsAtLeast4?.cups)&&validComparison(r.outings.ratingVolume?.lowerThan4VsAtLeast4?.enteredGrams)&&Array.isArray(r.outcomes)&&r.outcomes.length===6&&r.outcomes.every(x=>Object.hasOwn(metrics,x.metric)&&[x.outside,x.drinkingStatusMissing,x.drinkingStatusConflict].every(validCount)&&validComparison(x))&&r.monthly==="separate_existing_LC4";}
function CoverageView({label,value}:{label:string;value:Coverage}){return <div className="cross-coverage"><strong>{label}</strong><p>観測 {value.observed}/{value.eligible}件 ／ 欠測 {value.missing} ／ 部分 {value.partial} ／ 競合 {value.conflict}</p><p>中央値：{value.median===null?"非表示（観測不足または比較条件未成立）":value.median}</p></div>}
function CompareView({label,value,left,right}:{label:string;value:Pick<Comparison,"qualified"|"left"|"right">;left:string;right:string}){return <section className="cross-comparison"><h4>{label}</h4><CoverageView label={left} value={value.left}/><CoverageView label={right} value={value.right}/>{!value.qualified&&<p className="hint">各群5件以上の比較可能な観測が必要です。</p>}</section>}
export function DrinkOutingAnalysis(){
 const [open,setOpen]=useState(false),[days,setDays]=useState(28),[result,setResult]=useState<Result|null>(null),[status,setStatus]=useState<"idle"|"loading"|"error">("idle");
 const active=useRef<AbortController|null>(null),generation=useRef(0);
 function clear(){generation.current++;active.current?.abort();active.current=null;setResult(null);setStatus("idle")}
 useEffect(()=>()=>{generation.current++;active.current?.abort()},[]);
 async function load(){clear();const id=generation.current,abort=new AbortController();active.current=abort;setStatus("loading");
  try{const response=await fetch("/api/drink-outing-analysis?days="+days,{credentials:"same-origin",cache:"no-store",headers:{"X-Life-Log-Intent":"drink-outing-analysis-v1"},signal:abort.signal});
   if(!response.ok)throw Error("UNAVAILABLE");const v=await response.json() as Result;if(!valid(v,days))throw Error("INVALID");
   if(id===generation.current&&!abort.signal.aborted){setResult(v);setStatus("idle")}
  }catch{if(id===generation.current&&!abort.signal.aborted){setResult(null);setStatus("error")}}
  finally{if(id===generation.current)active.current=null}
 }
 return <section className="panel cross-analysis-panel" aria-labelledby="cross-analysis-title">
  <h2 id="cross-analysis-title"><button type="button" aria-expanded={open} aria-controls="cross-analysis-body" onClick={()=>{clear();setOpen(v=>!v)}}>飲酒・交流の横断分析</button></h2>
  {open&&<div id="cross-analysis-body"><p className="hint">完了した日本時間の日付だけを対象に、観測された記録を比較します。月次家計・勤怠は人生資本分析で別に扱います。</p>
   <label>分析期間<select aria-label="横断分析期間" value={days} onChange={e=>{clear();setDays(Number(e.target.value))}}>{[7,28,90].map(n=><option value={n} key={n}>{n}日間</option>)}</select></label>
   <button type="button" disabled={status==="loading"} onClick={()=>void load()}>横断分析を取得</button>
   {status==="loading"&&<p role="status">分析中…</p>}{status==="error"&&<p role="alert">横断分析を取得できません。権限・記録状態を確認して再取得してください。</p>}
   {result&&<div className="cross-results" aria-live="polite">
    <p>対象期間：{result.from} 〜 {result.to}（{result.days}日）</p>
    <p className="hint">記述的な比較であり、因果・診断・安全量・将来予測ではありません。5件は統計的有意性の基準ではありません。</p>
    <h3>飲酒の観測状況</h3><p>飲酒あり {result.drinking.yes}日 ／ 明示的な非飲酒 {result.drinking.no}日 ／ 未記録 {result.drinking.unknown}日 ／ 競合 {result.drinking.conflict}日</p>
    <CoverageView label="記録杯数（杯）" value={result.drinking.cups}/><CoverageView label="入力容量・度数から計算した純アルコール量（g）" value={result.drinking.enteredGrams}/>
    <h3>予定量と記録量の差</h3><p>予定未記録 {result.plan.unrecordedDays}日。事前計画であることは保証しません。</p>
    {result.plan.groups.map(g=><CoverageView key={g.unit+g.timing} label={(g.unit==="cups"?"杯":"g")+" ／ "+(g.timing==="unknown"?"事前か不明":"事後入力")+"（実績−予定）"} value={g}/>)}
    <h4>事前計画（本人申告）の先行性</h4><p className="hint">サーバーの登録処理時刻と既知の飲酒記録時刻の比較です。実際の飲酒開始や保存確定の先行を証明しません。</p>
    {result.plan.prospectiveGroups.map(g=><CoverageView key={g.unit+g.precedence} label={(g.unit==="cups"?"杯":"g")+" ／ "+({before_known_timed:"既知の時刻付き飲酒記録より先に登録処理",not_before_known_timed:"先行していない既知の記録あり",unknown:"先行性不明"}[g.precedence])+"（実績−予定）"} value={g}/>)}
    <h3>会食・外出ごとの満足度</h3><p>記録 {result.outings.recordedEvents}件 ／ 評価あり {result.outings.ratedEvents}件 ／ 評価未記録 {result.outings.missingRatings}件</p>
    <ul>{result.outings.distribution.map(d=><li key={d.score}>評価 {d.score}：{d.count}件</li>)}</ul>
    <p>会食記録あり {result.outings.daysWithRecordedEvents}日 ／ 全評価あり {result.outings.allRatedDays}日 ／ 評価不足 {result.outings.partialRatingDays}日。未記録は会食なしとはみなしません。</p>
    <CompareView label="日平均満足度と記録杯数" value={result.outings.ratingVolume.lowerThan4VsAtLeast4.cups} left="平均4未満（杯）" right="平均4以上（杯）"/>
    <CompareView label="日平均満足度と純アルコール量" value={result.outings.ratingVolume.lowerThan4VsAtLeast4.enteredGrams} left="平均4未満（g）" right="平均4以上（g）"/>
    <h3>飲酒の有無と生活への影響</h3>{result.outcomes.map(x=><div key={x.metric}><CompareView label={metrics[x.metric]} value={x} left="飲酒ありの日" right="明示的な非飲酒の日"/><p className="hint">飲酒状態不明 {x.drinkingStatusMissing}日 ／ 競合 {x.drinkingStatusConflict}日 ／ 翌日が期間外 {x.outside}日</p></div>)}
    <p className="hint">主観評価は飲酒記録の日、歩数・体重は厳密に翌日の観測を使用します。欠測は0ではありません。</p>
   </div>}
  </div>}
 </section>
}

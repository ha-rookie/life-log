import {useEffect,useState} from "react";
import {candidateState,editCandidateSteps,parseStepCandidates,type StepCandidate} from "../shared/step-image-candidates";
import {jstCalendarDay} from "./entry-date";
export function StepImageImport(){
  const [raw,setRaw]=useState(""),[confirmed,setConfirmed]=useState(false);
  const [rows,setRows]=useState<StepCandidate[]>([]),[excluded,setExcluded]=useState<string[]>([]);
  const [error,setError]=useState("");
  const today=jstCalendarDay();
  function clear(){setRaw("");setConfirmed(false);setRows([]);setExcluded([]);setError("");}
  useEffect(()=>{
    const hide=()=>{if(document.visibilityState==="hidden")clear();};
    window.addEventListener("pagehide",clear);document.addEventListener("visibilitychange",hide);
    return ()=>{window.removeEventListener("pagehide",clear);document.removeEventListener("visibilitychange",hide);};
  },[]);
  function preview(){
    setRows([]);setExcluded([]);setError("");
    try{setRows(parseStepCandidates(raw,today,confirmed));}
    catch{setError("候補の形式・年・日付・曜日・歩数を確認してください。登録は行っていません。");}
  }
  return <section className="panel" aria-labelledby="step-image-title">
    <h2 id="step-image-title">歩数画像の候補を確認</h2>
    <p className="hint">画像転記の候補だけを確認します。保存・送信は行いません（未登録）。</p>
    <label>候補JSON（最大7日）<textarea rows={4} maxLength={8192} value={raw} autoComplete="off" spellCheck={false}
      onChange={e=>{setRaw(e.target.value);setConfirmed(false);setRows([]);setExcluded([]);setError("");}}/></label>
    <p><label><input type="checkbox" checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setRows([]);setExcluded([]);setError("");}}/>画像の年・日付を確認しました</label></p>
    <button type="button" disabled={!confirmed||!raw} onClick={preview}>候補を確認する</button>
    <button type="button" onClick={clear}>候補を消去</button>
    {error&&<p role="alert">{error}</p>}
    {rows.length>0&&<>
      <p role="status">未登録：{rows.filter(row=>!excluded.includes(row.date)).length}日分の候補（画像転記）</p>
      <ul>{rows.map(row=><li key={row.date}>
        <label><input type="checkbox" checked={!excluded.includes(row.date)} onChange={e=>setExcluded(old=>e.target.checked?old.filter(d=>d!==row.date):[...old,row.date])}/>{row.date} を候補に含める</label>
        <label>歩数<input type="text" inputMode="numeric" value={row.steps??""} disabled={excluded.includes(row.date)}
          onChange={e=>{try{const edited=editCandidateSteps(row,e.target.value);setRows(old=>old.map(x=>x.date===row.date?edited:x));setError("");}catch{setError("歩数は0〜1000000の整数、または不明の場合は空欄にしてください。");}}}/></label>
        <span>{candidateState(row,today)==="incomplete"?"当日途中・未確定":candidateState(row,today)==="unknown"?"読取不明":"確認候補"}（未登録）</span>
      </li>)}</ul>
      <p className="hint">日付を直す場合は候補JSONを編集して再確認してください。登録機能は別工程です。</p>
    </>}
  </section>;
}
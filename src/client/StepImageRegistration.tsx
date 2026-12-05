import {useEffect,useRef,useState} from "react";
import {jstCalendarDay} from "./entry-date";
import {editCandidateSteps} from "../shared/step-image-candidates";
import {parseRegistrationRows,registrationCandidate,validReview,validReceipt,operationIdValid,requestRegistration,type Row,type Candidate,type Review,type Receipt} from "./step-image-registration";
export function StepImageRegistration({onSaved,registrationEnabled=true,receiptEnabled=registrationEnabled,remoteReady=false}:{onSaved:()=>void;registrationEnabled?:boolean;receiptEnabled?:boolean;remoteReady?:boolean}){
 const [raw,setRaw]=useState(""),[rows,setRows]=useState<Row[]>([]),[excluded,setExcluded]=useState<string[]>([]);
 const [confirmed,setConfirmed]=useState(false),[ack,setAck]=useState(false),[review,setReview]=useState<Review|null>(null),[candidate,setCandidate]=useState<Candidate|null>(null);
 const [op,setOp]=useState(""),[receipt,setReceipt]=useState<Receipt|null>(null),[unknown,setUnknown]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const active=useRef<AbortController|null>(null),uncertain=useRef(false),epoch=useRef(0);
 const today=jstCalendarDay();
 function invalidate(){setReview(null);setCandidate(null);setAck(false);setReceipt(null);}
 function clear(){epoch.current++;active.current?.abort();active.current=null;setBusy(false);setRaw("");setRows([]);setExcluded([]);setConfirmed(false);invalidate();if(!uncertain.current){setOp("");setMessage("");}else{setUnknown(true);setMessage("確定結果不明。操作IDで照会してください。");}}
 useEffect(()=>{
  const hidden=()=>{if(document.visibilityState==="hidden")clear();};
  window.addEventListener("pagehide",clear);document.addEventListener("visibilitychange",hidden);
  return()=>{epoch.current++;active.current?.abort();window.removeEventListener("pagehide",clear);document.removeEventListener("visibilitychange",hidden);};
 },[]);
 async function run(fn:(signal:AbortSignal,e:number)=>Promise<void>){
  if(active.current)return;const ctl=new AbortController(),e=++epoch.current;active.current=ctl;setBusy(true);setMessage("");
  try{await fn(ctl.signal,e);}finally{if(epoch.current===e){active.current=null;setBusy(false);}}
 }
 function parse(){
  invalidate();setRows([]);setExcluded([]);
  if(!confirmed)return;
  try{const parsed=parseRegistrationRows(raw,today);setRows(parsed);setExcluded(registrationEnabled?parsed.filter(x=>x.steps===null||x.date>=today||(x.steps??0)>300000).map(x=>x.date):[]);setMessage("");}
  catch{setMessage("候補形式・日付・曜日を確認してください。登録は行っていません。");}
 }
 async function preview(){
  if(!registrationEnabled||unknown||busy)return;
  let c:Candidate;try{c=registrationCandidate(rows,excluded,jstCalendarDay(),confirmed);}catch{setMessage("完了済みの日付、30万歩以下、本人確認を確認してください。");return;}
  invalidate();setOp("");
  await run(async(signal,e)=>{try{const v=await requestRegistration("preview",{candidate:c},signal);if(epoch.current!==e)return;if(!validReview(v,c))throw Error("REVIEW");setReview(v);setCandidate(c);setOp(v.operationId);}
  catch{if(epoch.current===e)setMessage("プレビューできません。ローカル登録機能・認証・接続を確認してください。未登録です。");}});
 }
 async function confirm(){
  if(!registrationEnabled||!review||!candidate||!ack||unknown||busy||review.rows.some(x=>x.decision==="conflict"))return;
  const r=review,c=candidate;uncertain.current=true;setUnknown(true);
  await run(async(signal,e)=>{try{const v=await requestRegistration("confirm",{candidate:c,operationId:r.operationId,reviewToken:r.reviewToken,confirmed:true},signal);if(epoch.current!==e)return;if(!validReceipt(v,r.operationId,c))throw Error("RECEIPT");uncertain.current=false;setUnknown(false);setReceipt(v);setReview(null);setCandidate(null);setAck(false);onSaved();}
  catch{if(epoch.current===e){setReview(null);setCandidate(null);setAck(false);setMessage("確定結果を確認できません。再登録せず操作IDで照会してください。");}}});
 }
 async function lookup(){
  if(!receiptEnabled||!operationIdValid(op)||busy)return;
  await run(async(signal,e)=>{try{const v=await requestRegistration("receipt",{operationId:op},signal);if(epoch.current!==e)return;if(!validReceipt(v,op))throw Error("RECEIPT");uncertain.current=false;setUnknown(false);setReceipt(v);invalidate();setReceipt(v);onSaved();}
  catch{if(epoch.current===e)setMessage("確定結果が未確認です。自動再送は行いません。");}});
 }
 useEffect(()=>{if(!registrationEnabled){setReview(null);setCandidate(null);setAck(false);}},[registrationEnabled]);
 const locked=busy||unknown||receipt!==null;
 return <section id="step-image-title" className="panel" aria-labelledby="step-registration-title">
 <h2 id="step-registration-title">歩数画像の取り込み{registrationEnabled?(remoteReady?"":"（ローカル限定）"):receiptEnabled?"（登録停止・照会可）":"（候補確認のみ）"}</h2>
 <p className="hint">画像転記はFit・手入力を上書きしません。確認済みの過去日だけを登録します。</p>
 <label>候補JSON<textarea rows={4} maxLength={8192} autoComplete="off" spellCheck={false} value={raw} disabled={locked} onChange={e=>{setRaw(e.target.value);setRows([]);setConfirmed(false);invalidate();}}/></label>
 <p><label><input type="checkbox" disabled={locked} checked={confirmed} onChange={e=>{setConfirmed(e.target.checked);setRows([]);setExcluded([]);invalidate();}}/>日付・年・画像転記の出典を確認しました</label></p>
 <button type="button" disabled={locked||!raw||!confirmed} onClick={parse}>候補を確認する</button>
 {rows.length>0&&<><p role="status">未登録：{rows.filter(x=>!excluded.includes(x.date)).length}日分の候補</p><ul>{rows.map(row=><li key={row.date}>
 <label><input type="checkbox" disabled={locked} checked={!excluded.includes(row.date)} onChange={e=>{setExcluded(old=>e.target.checked?old.filter(x=>x!==row.date):[...old,row.date]);invalidate();}}/>{row.date} を対象にする</label>
 <label>歩数<input type="text" inputMode="numeric" disabled={locked||excluded.includes(row.date)} value={row.steps??""} onChange={e=>{try{const edited=editCandidateSteps(row,e.target.value);setRows(old=>old.map(x=>x.date===row.date?edited:x));setMessage("");invalidate();}catch{invalidate();setMessage("歩数は0〜1000000の整数または空欄にしてください。");}}}/></label>
 {row.date>=today?"当日途中・未確定":row.steps===null?"読取不明":row.steps>300000?"登録上限超過（30万歩）":""}</li>)}</ul>
 {registrationEnabled&&<button type="button" disabled={locked||!confirmed||!rows.some(x=>!excluded.includes(x.date))||rows.some(x=>!excluded.includes(x.date)&&(x.date>=today||x.steps===null||!Number.isSafeInteger(x.steps)||x.steps<0||x.steps>300000))} onClick={()=>void preview()}>既存値と照合する（未登録）</button>}</>}
 {registrationEnabled&&review&&<><ul>{review.rows.map(x=><li key={x.date}>{x.date}：{x.steps}歩 — {x.decision==="inserted"?"追加":x.decision==="skipped"?"同値スキップ":"競合・保留"} {x.existing.map(v=>v.source+" "+(v.steps??"欠測")).join("／")}</li>)}</ul>
 <label><input type="checkbox" disabled={locked||review.rows.some(x=>x.decision==="conflict")} checked={ack} onChange={e=>setAck(e.target.checked)}/>照合結果を確認し、登録を承認する</label>
 <button type="button" disabled={locked||!ack||review.rows.some(x=>x.decision==="conflict")} onClick={()=>void confirm()}>確認して一括登録</button></>}
 {receiptEnabled&&<><p className="hint">操作IDを控えると、通信切断後にも本人認証で結果を照会できます。自動再送しません。</p>
 <label>操作ID<input type="text" autoComplete="off" value={op} disabled={busy||!!review||unknown} onChange={e=>{setOp(e.target.value);setReceipt(null);}}/></label>
 <button type="button" disabled={busy||!!review||!operationIdValid(op)} onClick={()=>void lookup()}>登録結果を照会</button>
 </>}
 <button type="button" disabled={busy||unknown} onClick={clear}>候補を消去</button>
 {message&&<p role="alert">{message}</p>}
 {receipt&&<p role="status">確定済み：追加 {receipt.inserted}件、同値スキップ {receipt.skipped}件</p>}
 </section>;
}

import {useEffect,useRef,useState} from "react";
import {jstDay} from "../shared/weight-trend";
import {emptyDetails,normalizePatch,purposes,type Details,type Patch,type Plan,type Purpose} from "../shared/drink-day-optional-details";
type Guard={dirty:boolean;blocked:boolean};
type Snapshot={day:string;revision:number;details:Details};
type Pending={operationId:string;day:string;expectedRevision:number;patch:Patch};
type Draft=Omit<Details,"plan">&{unit:""|"cups"|"g";quantity:string;timing:Plan["timing"]};
const path="/api/drink-day-optional";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const labels:Record<Purpose,string>={social:"交流",work:"仕事・会食",relaxation:"リラックス",celebration:"祝い",meal:"食事",other:"その他"};
function draftFrom(d:Details):Draft{const {plan,...rest}=d;return {...rest,unit:plan?.unit??"",quantity:plan?String(plan.quantity):"",timing:plan?.timing??"unknown"}}
function difference(old:Details,d:Draft):Record<string,unknown>{
 const {unit,quantity,timing,...rest}=d, {plan,...prior}=old;
 const out:Record<string,unknown>={};
 for(const k of Object.keys(rest) as (keyof typeof rest)[])if(JSON.stringify(rest[k])!==JSON.stringify(prior[k]))out[k]=rest[k];
 const value=unit?{unit,quantity:quantity.trim()===""?null:Number(quantity),timing}:null;
 const previous=plan?{unit:plan.unit,quantity:plan.quantity,timing:plan.timing}:null;
 if(JSON.stringify(value)!==JSON.stringify(previous))out.plan=value;
 return out;
}
async function api(url:string,body?:Pending){
 return fetch(url,{method:body?"POST":"GET",credentials:"same-origin",cache:"no-store",headers:{"X-Life-Log-Intent":"day-optional-v1",...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
}
export function DrinkDayOptionalDetails({day,guard,write=true}:{day:string;guard:{current:Guard};write?:boolean}){
 const [open,setOpen]=useState(false),[snapshot,setSnapshot]=useState<Snapshot|null>(null),[draft,setDraft]=useState<Draft>(()=>draftFrom(emptyDetails()));
 const [busy,setBusy]=useState(false),[pending,setPending]=useState<Pending|null>(null),[message,setMessage]=useState(""),[stale,setStale]=useState(false);
 const [recoveryId,setRecoveryId]=useState("");
 const alive=useRef(true);
 const changes=snapshot?difference(snapshot.details,draft):{};
 const dirty=Object.keys(changes).length>0;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;guard.current={dirty:false,blocked:false}}},[guard]);
 useEffect(()=>{guard.current={dirty,blocked:busy||!!pending};},[guard,dirty,busy,pending]);
 useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(guard.current.dirty||guard.current.blocked){e.preventDefault();e.returnValue=""}};window.addEventListener("beforeunload",warn);return()=>window.removeEventListener("beforeunload",warn)},[guard]);
 async function reload(){
  try{
   const res=await api(path+"?day="+encodeURIComponent(day));
   if(!res.ok){if(alive.current){setSnapshot(null);if(res.status===403)setDraft(draftFrom(emptyDetails()));setMessage(res.status===403?"この環境では利用できません。":"取得できません。再取得してください。")}return false}
   const v=await res.json() as Snapshot;
   if(v.day!==day||!Number.isSafeInteger(v.revision)||v.revision<0||!v.details||typeof v.details!=="object")throw Error();
   if(alive.current){setSnapshot(v);setDraft(draftFrom(v.details));setStale(false)}return true;
  }catch{if(alive.current){setSnapshot(null);setMessage("取得できません。再取得してください。")}return false}
 }
 async function load(){if(busy||pending)return;guard.current.blocked=true;setBusy(true);setMessage("");try{await reload()}finally{if(alive.current)setBusy(false)}}
 function toggle(){if(busy||pending)return;if(open){if(dirty&&!window.confirm("未保存の任意情報を破棄しますか？"))return;setOpen(false);setRecoveryId("");setSnapshot(null);setDraft(draftFrom(emptyDetails()));setMessage("");setStale(false);return}setOpen(true);void load()}
 function update<K extends keyof Draft>(key:K,value:Draft[K]){setDraft(d=>({...d,[key]:value}))}
 async function resolve(p:Pending,lookup:boolean){
  if(!lookup&&!write)return;
  guard.current.blocked=true;setBusy(true);setMessage("");
  try{
   const res=await (lookup?api(path+"/receipt?operationId="+encodeURIComponent(p.operationId)):api(path,p));
   if(!alive.current)return;
   if(!res.ok){
    if(res.status===409&&!lookup){setPending(null);setStale(true);setMessage("競合しました。再取得して内容を確認してください。");return}
    if(res.status===422&&!lookup){setPending(null);setMessage("入力を確認してください。");return}
    if(res.status===403){setSnapshot(null);setDraft(draftFrom(emptyDetails()));}
    setMessage(res.status===403?"認証または利用権限を確認してください。登録結果は未確認です。": "登録結果は未確認です。Receiptを確認するか同じ操作を再送してください。");return;
   }
   const r=await res.json() as {status?:string;operationId?:string;day?:string;revision?:number};
   if(r.status!=="saved"||r.operationId!==p.operationId||r.day!==p.day||r.revision!==p.expectedRevision+1)throw Error();
   if(!alive.current)return;
   setPending(null);const loaded=await reload();
   if(alive.current&&loaded)setMessage("登録結果を確認しました。最新の記録を表示しています。");
   else if(alive.current)setMessage("Receiptを確認しました。最新値の取得は未確認です。再取得してください。");
  }catch{if(alive.current)setMessage("登録結果は未確認です。Receiptを確認するか同じ操作を再送してください。")}
  finally{if(alive.current)setBusy(false)}
 }
 async function recover(){
  if(busy||pending||dirty||!uuid.test(recoveryId.trim()))return;
  const op=recoveryId.trim();guard.current.blocked=true;setBusy(true);setMessage("");
  try{
   const res=await api(path+"/receipt?operationId="+encodeURIComponent(op));
   if(!alive.current)return;
   if(res.status===403){setSnapshot(null);setDraft(draftFrom(emptyDetails()));}
   if(!res.ok)throw Error("UNVERIFIED");
   const r=await res.json() as {status?:string;operationId?:string;day?:string;revision?:number};
   if(r.status!=="saved"||r.operationId!==op||r.day!==day||!Number.isSafeInteger(r.revision)||r.revision!<=0)throw Error("UNVERIFIED");
   if(!alive.current)return;
   setRecoveryId("");const loaded=await reload();
   if(alive.current)setMessage(loaded?"過去の登録Receiptを確認しました。最新の記録を表示しています。":"過去の登録Receiptを確認しました。最新値の取得は未確認です。再取得してください。");
  }catch{if(alive.current)setMessage("登録結果を特定できません。操作ID・選択日・権限を確認してください。未登録とは断定できません。")}
  finally{if(alive.current)setBusy(false)}
 }
 function save(){if(!write||!snapshot||busy||pending||stale||!dirty)return;const patch=normalizePatch(changes);if(!patch){setMessage("入力範囲・予定量・メモを確認してください。");return}if(patch.plan?.timing==="prospective"&&day!==jstDay(Date.now())){setMessage("過去日の計画変更は事後入力または事前か不明を選択してください。");return}
  const p={operationId:crypto.randomUUID(),day,expectedRevision:snapshot.revision,patch};guard.current.blocked=true;setPending(p);void resolve(p,false)}
 const disabled=!write||busy||!!pending||stale;
 const scales=[["moodBefore","飲酒前の気分",1,5],["moodAfter","飲酒後の気分",1,5],["control","飲酒量の自己評価",1,5],["hangover","二日酔いの程度",0,3],["nextDayImpact","翌日の生活・仕事への影響",0,3]] as const;
 return <section className="panel optional-day-panel" aria-labelledby="optional-day-title">
  <h2 id="optional-day-title"><button type="button" aria-expanded={open} aria-controls="optional-day-body" disabled={busy||!!pending} onClick={toggle}>日別の追加情報（任意）</button></h2>
  {open&&<div id="optional-day-body"><p className="hint">{day}（JST）の日別記録。会食ごとの満足度とは別です。すべて任意です。</p>
   {snapshot&&<fieldset disabled={disabled} className="optional-day-fields">
    <legend>追加項目</legend>
    <fieldset><legend>飲酒・外出の目的</legend>
     <label><input type="radio" name="optional-purpose-mode" checked={draft.purposes===null} onChange={()=>update("purposes",null)}/>未記録</label>
     <label><input type="radio" name="optional-purpose-mode" checked={draft.purposes?.length===0} onChange={()=>update("purposes",[])}/>明示的になし</label>
     {purposes.map(p=><label key={p}><input type="checkbox" checked={draft.purposes?.includes(p)??false} onChange={e=>update("purposes",purposes.filter(k=>k===p?e.target.checked:draft.purposes?.includes(k)))}/>{labels[p]}</label>)}
    </fieldset>
    <fieldset><legend>予定飲酒量</legend>
     <label>単位<select aria-label="予定飲酒量の単位" value={draft.unit} onChange={e=>update("unit",e.target.value as Draft["unit"])}><option value="">未記録（解除）</option><option value="cups">杯</option><option value="g">純アルコール g</option></select></label>
     {draft.unit&&<><label>予定量<input aria-label="予定飲酒量" type="number" min={0} max={draft.unit==="cups"?1000:10000} step={draft.unit==="cups"?1:"any"} value={draft.quantity} onChange={e=>update("quantity",e.target.value)}/></label>
      <label>記録のタイミング<select value={draft.timing} onChange={e=>update("timing",e.target.value as Plan["timing"])}><option value="unknown">事前か不明</option><option value="retrospective">事後入力</option>{(day===jstDay(Date.now())||draft.timing==="prospective")&&<option value="prospective">事前計画として登録（本人申告）</option>}</select></label><p className="hint">事前計画は当日のみ新規登録・変更できます。実際の飲酒開始前であることを保証しません。</p></>}
    </fieldset>
    {scales.map(([key,label,min,max])=><label key={key}>{label}<select aria-label={label} value={draft[key]??""} onChange={e=>update(key,e.target.value===""?null:Number(e.target.value))}><option value="">未記録（解除）</option>{Array.from({length:max-min+1},(_,i)=>min+i).map(n=><option key={n} value={n}>{n===0?"0：なし":n===max?n+"：高い／強い":n===1&&min===1?"1：低い":n}</option>)}</select></label>)}
    <label>自由メモ<textarea aria-label="日別自由メモ" value={draft.memo??""} onChange={e=>update("memo",e.target.value.trim()===""?null:e.target.value)} rows={3} maxLength={2000}/></label>
    <p className="hint">未記録は「なし」とは異なります。評価は本人の主観であり診断ではありません。</p>
   </fieldset>}
   {!write&&<p role="status">閲覧のみ利用できます。登録・再送は停止中です。</p>}
   {snapshot&&!pending&&!stale&&write&&<button type="button" disabled={busy||!dirty} onClick={save}>任意情報を保存</button>}
   {(!snapshot||stale)&&!pending&&<button type="button" disabled={busy} onClick={()=>{if(!dirty||window.confirm("未保存の入力を破棄して再取得しますか？"))void load()}}>任意情報を再取得</button>}
   {pending&&<><label>未確認の操作ID<input aria-label="未確認の操作ID" type="text" readOnly value={pending.operationId}/></label><p className="hint">中断前に必要なら操作IDを本人だけが確認できる場所に控えてください。自動保存・自動コピーはしません。</p><button type="button" disabled={busy} onClick={()=>void resolve(pending,true)}>登録Receiptを確認</button><button type="button" disabled={busy||!write} onClick={()=>void resolve(pending,false)}>同じ操作を再送</button></>}
   {!pending&&<details><summary>以前の登録結果を確認（任意）</summary><p className="hint">控えた操作IDがある場合のみ照会できます。IDが不明なら最新の記録を再取得してください。過去の保存結果は特定できません。</p><label>操作ID<input type="text" aria-label="復旧する操作ID" autoComplete="off" spellCheck={false} maxLength={36} value={recoveryId} disabled={busy||dirty} onChange={e=>setRecoveryId(e.target.value)}/></label><button type="button" disabled={busy||dirty||!uuid.test(recoveryId.trim())} onClick={()=>void recover()}>過去のReceiptを確認</button></details>}
   {message&&<p role="status">{message}</p>}
  </div>}
 </section>
}

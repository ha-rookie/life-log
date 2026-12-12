import {useEffect,useRef,useState} from "react";
import {jstDay} from "../shared/weight-trend";
import {DOMAINS,EXCHANGES,CATEGORIES,labelKind,hoursToMinutes,minutesText,normalizeCommand,type Command,type LabelRow,type LabelKind,type DayKind,type DayRow,type Label,type DayInput,type Work,type WorkRow,type Domain,type Category,type Exchange} from "../shared/life-capital-personal";
import type {DaySnapshot,WorkSnapshot,PersonalSummary,Attendance} from "../worker/life-capital-personal";
import type {FormGuard} from "./record-calendar";
const API="/api/life-capital/personal/";
const domainNames:Record<Domain,string>={work:"仕事",home:"家庭・生活",hobby:"趣味・交友",foundation:"基盤",unclassified:"未分類"};
const exchangeNames:Record<Exchange,string>={work:"会社の飲み会",friends:"友人",solo:"一人",family:"家族",other:"その他",unclassified:"未指定"};
const categoryNames:Record<Category,string>={bar:"バー",izakaya:"居酒屋",restaurant:"飲食店",other:"その他"};
const amount=(v:number|null)=>v===null?"未記録":minutesText(v);
const get=async(action:string,signal?:AbortSignal)=>{
 const r=await fetch(API+action,{credentials:"same-origin",cache:"no-store",headers:{"X-Life-Log-Intent":"personal-capital-v1"},signal});
 if(!r.ok)throw Error(r.status===403?"DISABLED":"UNAVAILABLE");return r.json();
};
const post=(command:Command)=>fetch(API+"save",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-Life-Log-Intent":"personal-capital-v1"},body:JSON.stringify(command)});
type EditLabel={kind:LabelKind;id:string;revision:number;value:Label};
type EditVisit={row:LabelRow;value:DayInput;revision:number};
type EditWork={total:string;overtime:string;status:"provisional"|"confirmed";revision:number};
function externalValue(a:Attendance,month:string,metric:"work_minutes"|"overtime_minutes"){
 if(a.state!=="ready")return null;
 const slot=a.model.slots.find(s=>s.source==="attendance"&&s.month===month);
 const value=slot?.state==="verified"?slot.metrics.find(m=>m.metric===metric):undefined;
 return value?.coverage==="complete"?value.value:null;
}
function resolved(a:Attendance,month:string,manual:WorkRow|null,metric:"work_minutes"|"overtime_minutes"){
 const ext=externalValue(a,month,metric);
 if(ext!==null)return {value:ext,label:"外部正本・確定",complete:true};
 const raw=manual?.value[metric==="work_minutes"?"total":"overtime"]??null;
 if(a.state==="error")return {value:null,label:raw===null?"外部正本取得失敗":"外部正本未確認（手入力 "+amount(raw)+"）",complete:false};
 return {value:raw,label:raw===null?"未記録":manual?.value.status==="confirmed"?"手入力補完・確定":"手入力補完・暫定",complete:raw!==null&&manual?.value.status==="confirmed"};
}
export function PersonalRecordPanel({day,guard}:{day:string;guard:{current:FormGuard}}){
 const [open,setOpen]=useState(false),[snapshot,setSnapshot]=useState<DaySnapshot|null>(null),[work,setWork]=useState<WorkSnapshot|null>(null);
 const [label,setLabel]=useState<EditLabel|null>(null),[visit,setVisit]=useState<EditVisit|null>(null),[workEdit,setWorkEdit]=useState<EditWork|null>(null);
 const [pending,setPending]=useState<Command|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[recovery,setRecovery]=useState("");
 const alive=useRef(true),generation=useRef(0);
 const editing=!!(label||visit||workEdit),month=day.slice(0,7),write=snapshot?.write===true;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;generation.current++;guard.current={dirty:false,blocked:false}}},[guard]);
 useEffect(()=>{guard.current={dirty:editing,blocked:busy||!!pending}},[editing,busy,pending,guard]);
 useEffect(()=>{const f=(e:BeforeUnloadEvent)=>{if(guard.current.dirty||guard.current.blocked){e.preventDefault();e.returnValue=""}};window.addEventListener("beforeunload",f);return()=>window.removeEventListener("beforeunload",f)},[guard]);
 async function loadDay(currentDay=day){
  const id=++generation.current;
  try{const value=await get("day?day="+currentDay) as DaySnapshot;
   if(value.day!==currentDay||!Array.isArray(value.labels)||!Array.isArray(value.records)||typeof value.write!=="boolean")throw Error("INVALID");
   if(alive.current&&generation.current===id){setSnapshot(value);return true}
  }catch(e){if(alive.current&&generation.current===id){setSnapshot(null);setMessage(e instanceof Error&&e.message==="DISABLED"?"この機能はまだ有効化されていません。":"記録を取得できません。再取得してください。")}}
  return false;
 }
 async function loadWork(){
  try{const value=await get("work?month="+month) as WorkSnapshot;if(value.month!==month||!value.attendance||typeof value.write!=="boolean")throw Error("INVALID");
   if(alive.current)setWork(value);
  }catch{if(alive.current){setWork(null);setMessage("勤務実績を取得できません。")}}
 }
 useEffect(()=>{generation.current++;setSnapshot(null);setWork(null);setLabel(null);setVisit(null);setWorkEdit(null);setRecovery("");setMessage("");
  if(open){setBusy(true);void loadDay(day).finally(()=>{if(alive.current)setBusy(false)})}
 },[day,open]);
 const cancelEditors=()=>{setLabel(null);setVisit(null);setWorkEdit(null)};
 function toggle(){if(busy||pending)return;if(open&&editing&&!window.confirm("未保存の入力を破棄しますか？"))return;cancelEditors();setOpen(v=>!v)}
 async function resolve(command:Command,lookup:boolean){
  if(!lookup&&!write)return;
  guard.current.blocked=true;setBusy(true);setMessage("");
  try{
   const r=lookup?await fetch(API+"receipt?operationId="+command.operationId,{credentials:"same-origin",cache:"no-store",headers:{"X-Life-Log-Intent":"personal-capital-v1"}}):await post(command);
   if(!alive.current)return;
   if(!r.ok){
    if(!lookup&&(r.status===409||r.status===400)){setPending(null);cancelEditors();await loadDay();if(work)await loadWork();setMessage("競合または入力エラー。最新の記録を確認してください。");return}
    setMessage("登録結果未確認。Receiptを照会するか同じ操作を再送してください。");return;
   }
   const receipt=await r.json();
   if(receipt?.status!=="saved"||receipt.operationId!==command.operationId||receipt.kind!==command.kind||receipt.period!==command.period||receipt.id!==command.id||receipt.revision!==command.expectedRevision+1)throw Error("RECEIPT");
   setPending(null);cancelEditors();const loaded=await loadDay();if(work||command.kind==="work_month")await loadWork();
   setMessage(loaded?"登録結果を確認しました。":"登録Receiptは確認済み。最新値は未取得です。");
  }catch{if(alive.current)setMessage("登録結果未確認。Receiptを照会してください。")}
  finally{if(alive.current)setBusy(false)}
 }
 function submit(input:Omit<Command,"operationId">){
  if(!write||busy||pending)return;
  const c=normalizeCommand({...input,operationId:crypto.randomUUID()});
  if(!c){setMessage("入力内容を確認してください。");return}
  setPending(c);void resolve(c,false);
 }
 const dayRecord=(l:LabelRow)=>snapshot?.records.find(r=>r.id===l.id&&labelKind(r.kind)===l.kind);
 function changeDay(l:LabelRow,state:DayInput["state"],input?:DayInput){
  const r=dayRecord(l),kind:DayKind=l.kind==="activity_label"?"activity_day":"venue_day";
  submit({kind,period:day,id:l.id,expectedRevision:r?.revision??0,expectedLabelRevision:l.revision,value:input??{state,exchange:null,memo:null}});
 }
 const newLabel=(kind:LabelKind)=>setLabel({kind,id:crypto.randomUUID(),revision:0,value:{name:"",icon:kind==="activity_label"?"✨":"🍽️",domain:"unclassified",category:kind==="activity_label"?null:"other",order:63,active:true}});
 function saveLabel(){if(label)submit({kind:label.kind,period:"",id:label.id,expectedRevision:label.revision,expectedLabelRevision:null,value:{...label.value,name:label.value.name.trim(),icon:label.value.icon.trim()}})}
 function saveWork(){
  if(!workEdit)return;const total=hoursToMinutes(workEdit.total),overtime=hoursToMinutes(workEdit.overtime);
  if(total===undefined||overtime===undefined){setMessage("H:mm または分に換算できる小数時間を入力してください。");return}
  submit({kind:"work_month",period:month,id:"work",expectedRevision:workEdit.revision,expectedLabelRevision:null,value:{total,overtime,status:total===null&&overtime===null?"unknown":workEdit.status}});
 }
 async function recover(){
  if(busy||pending||editing||!/^[a-f0-9-]{36}$/.test(recovery.trim()))return;guard.current.blocked=true;setBusy(true);
  try{const r=await get("receipt?operationId="+encodeURIComponent(recovery.trim()));if(r.status!=="saved"||r.operationId!==recovery.trim()||![day,month,""].includes(r.period))throw Error("RECEIPT");
   setRecovery("");await loadDay();if(work)await loadWork();setMessage("過去の登録Receiptを確認しました。現在値とは区別されます。");
  }catch{setMessage("登録結果を特定できません。操作ID・対象日・権限を確認してください。")}
  finally{if(alive.current)setBusy(false)}
 }
 const locked=busy||!!pending||editing||!write;
 return <section className="panel" style={{minWidth:0,overflowWrap:"anywhere"}} aria-labelledby="personal-record-title">
  <h2 id="personal-record-title"><button type="button" aria-expanded={open} disabled={busy||!!pending} onClick={toggle}>活動・店舗・勤務実績（任意）</button></h2>
  {open&&<><p className="hint">{day}（JST）。記録は1日1種別、未選択は「なし」ではありません。</p>
   {snapshot&&<>{!write&&<p role="status">閲覧のみ利用できます。</p>}
    {(["activity_label","venue_label"] as const).map(kind=><section key={kind}><h3>{kind==="activity_label"?"活動":"店舗訪問"}</h3>
     <div style={{display:"flex",flexWrap:"wrap",gap:8}}>{snapshot.labels.filter(l=>l.kind===kind&&(l.value.active||dayRecord(l)?.value.state==="present")).map(l=>{
      const r=dayRecord(l),present=r?.value.state==="present",absent=r?.value.state==="absent";
      return <button key={l.id} type="button" aria-pressed={present} disabled={locked||!l.value.active&&!present} style={{minHeight:44,maxWidth:"100%",overflowWrap:"anywhere"}} onClick={()=>changeDay(l,present?"unknown":"present")}>{l.value.icon} {l.value.name} {present?"✓":absent?"なし":""}</button>
     })}</div>
     <details><summary>明示なし・追加情報・マスター編集</summary>
      {snapshot.labels.filter(l=>l.kind===kind).map(l=>{const r=dayRecord(l);return <div key={l.id} style={{padding:"8px 0",borderBottom:"1px solid #dce4e6"}}><strong>{l.value.icon} {l.value.name}{l.value.active?"":"（無効）"}</strong>
       <div style={{display:"flex",flexWrap:"wrap",gap:4}}><button type="button" disabled={locked||!l.value.active} onClick={()=>changeDay(l,"absent")}>明示なし</button><button type="button" disabled={locked||!r||r.value.state==="unknown"} onClick={()=>changeDay(l,"unknown")}>未記録に戻す</button><button type="button" disabled={locked} onClick={()=>setLabel({kind:l.kind,id:l.id,revision:l.revision,value:{...l.value}})}>編集</button>
        {kind==="venue_label"&&r?.value.state==="present"&&<button type="button" disabled={locked} onClick={()=>setVisit({row:l,revision:r.revision,value:{state:"present",exchange:r.value.exchange,memo:r.value.memo}})}>交流・メモ</button>}</div>
      </div>})}
      <button type="button" disabled={locked} onClick={()=>newLabel(kind)}>{kind==="activity_label"?"活動を追加":"店舗を追加"}</button>
     </details>
    </section>)}
    {label&&<fieldset disabled={busy||!!pending||!write}><legend>マスター編集</legend><label>名称<input value={label.value.name} maxLength={64} onChange={e=>setLabel({...label,value:{...label.value,name:e.target.value}})}/></label><label>アイコン<input value={label.value.icon} maxLength={24} onChange={e=>setLabel({...label,value:{...label.value,icon:e.target.value}})}/></label>
     {label.kind==="activity_label"?<label>分類<select value={label.value.domain} onChange={e=>setLabel({...label,value:{...label.value,domain:e.target.value as Domain}})}>{DOMAINS.map(d=><option key={d} value={d}>{domainNames[d]}</option>)}</select></label>:<label>店舗種別<select value={label.value.category??"other"} onChange={e=>setLabel({...label,value:{...label.value,category:e.target.value as Category}})}>{CATEGORIES.map(d=><option key={d} value={d}>{categoryNames[d]}</option>)}</select></label>}
     <label>表示順<input type="number" min={0} max={63} value={label.value.order} onChange={e=>setLabel({...label,value:{...label.value,order:Number(e.target.value)}})}/></label><label><input type="checkbox" checked={label.value.active} onChange={e=>setLabel({...label,value:{...label.value,active:e.target.checked}})}/>有効（無効化しても履歴は残ります）</label><button type="button" onClick={saveLabel}>保存</button><button type="button" onClick={cancelEditors}>取消</button></fieldset>}
    {visit&&<fieldset disabled={busy||!!pending||!write}><legend>{visit.row.value.name}の任意情報</legend><label>交流区分<select value={visit.value.exchange??""} onChange={e=>setVisit({...visit,value:{...visit.value,exchange:e.target.value?e.target.value as Exchange:null}})}><option value="">未記録</option>{EXCHANGES.map(x=><option value={x} key={x}>{exchangeNames[x]}</option>)}</select></label><label>メモ<textarea value={visit.value.memo??""} maxLength={300} onChange={e=>setVisit({...visit,value:{...visit.value,memo:e.target.value||null}})}/></label><button type="button" onClick={()=>changeDay(visit.row,"present",{...visit.value,memo:visit.value.memo?.trim()||null})}>保存</button><button type="button" onClick={cancelEditors}>取消</button></fieldset>}
    <h3>月次勤務実績（{month}）</h3><p className="hint">総労働時間に残業を含めます。手入力は外部正本の補完です。</p>
    <button type="button" disabled={busy||!!pending||editing} onClick={()=>{setBusy(true);void loadWork().finally(()=>{if(alive.current)setBusy(false)})}}>勤務実績を表示</button>
    {work&&<><p>総労働：{amount(resolved(work.attendance,month,work.manual,"work_minutes").value)} ／ {resolved(work.attendance,month,work.manual,"work_minutes").label}</p><p>残業：{amount(resolved(work.attendance,month,work.manual,"overtime_minutes").value)} ／ {resolved(work.attendance,month,work.manual,"overtime_minutes").label}</p><p className="hint">手入力：総労働 {amount(work.manual?.value.total??null)}／残業 {amount(work.manual?.value.overtime??null)}</p>
     <button type="button" disabled={locked||!work.write} onClick={()=>setWorkEdit({total:minutesText(work.manual?.value.total??null),overtime:minutesText(work.manual?.value.overtime??null),status:work.manual?.value.status==="confirmed"?"confirmed":"provisional",revision:work.manual?.revision??0})}>手入力・訂正</button>
    </>}
    {workEdit&&<fieldset disabled={busy||!!pending||!write}><legend>月次勤務時間（H:mm または小数時間）</legend><label>総労働<input value={workEdit.total} inputMode="decimal" onChange={e=>setWorkEdit({...workEdit,total:e.target.value})}/></label><label>うち残業<input value={workEdit.overtime} inputMode="decimal" onChange={e=>setWorkEdit({...workEdit,overtime:e.target.value})}/></label><label>状態<select value={workEdit.status} onChange={e=>setWorkEdit({...workEdit,status:e.target.value as EditWork["status"]})}><option value="provisional">暫定</option><option value="confirmed" disabled={month>=jstDay(Date.now()).slice(0,7)}>確定</option></select></label><button type="button" onClick={saveWork}>保存</button><button type="button" onClick={cancelEditors}>取消</button></fieldset>}
   </>}
   {!snapshot&&!pending&&<button type="button" disabled={busy} onClick={()=>{setBusy(true);void loadDay().finally(()=>{if(alive.current)setBusy(false)})}}>再取得</button>}
   {pending&&<><label>未確認の操作ID<input readOnly value={pending.operationId}/></label><button type="button" disabled={busy} onClick={()=>void resolve(pending,true)}>Receipt照会</button><button type="button" disabled={busy||!write} onClick={()=>void resolve(pending,false)}>同じ操作を再送</button></>}
   {!pending&&snapshot&&<details><summary>過去の登録結果を照会</summary><label>操作ID<input value={recovery} maxLength={36} autoComplete="off" onChange={e=>setRecovery(e.target.value)}/></label><button type="button" disabled={busy||editing} onClick={()=>void recover()}>Receipt照会</button></details>}
   {busy&&<p role="status">処理中…</p>}{message&&<p role="status">{message}</p>}
  </>}
 </section>;
}
export function PersonalAnalysisPanel(){
 const today=jstDay(Date.now()),[open,setOpen]=useState(false),[period,setPeriod]=useState<"month"|"year">("month"),[month,setMonth]=useState(today.slice(0,7)),[year,setYear]=useState(today.slice(0,4));
 const [result,setResult]=useState<PersonalSummary|null>(null),[status,setStatus]=useState<"idle"|"loading"|"error">("idle");
 const generation=useRef(0),active=useRef<AbortController|null>(null);
 function clear(){generation.current++;active.current?.abort();setResult(null);setStatus("idle")}
 useEffect(()=>()=>{generation.current++;active.current?.abort()},[]);
 async function load(){clear();const id=generation.current,c=new AbortController();active.current=c;setStatus("loading");
  try{const x=await get("summary?"+period+"="+encodeURIComponent(period==="month"?month:year),c.signal) as PersonalSummary;
   if(!Array.isArray(x.months)||!Array.isArray(x.labels)||!Array.isArray(x.counts)||!x.attendance)throw Error("INVALID");
   if(id===generation.current){setResult(x);setStatus("idle")}
  }catch{if(id===generation.current)setStatus("error")}
 }
 function totalWork(metric:"work_minutes"|"overtime_minutes"){
  if(!result)return null;const rows=result.months.map(m=>resolved(result.attendance,m.month,result.work.find(w=>w.period===m.month)??null,metric));
  const values=rows.filter(r=>r.value!==null),value=values.length?values.reduce((s,r)=>s+r.value!,0):null;
  return {value,observed:values.length,complete:rows.every(r=>r.complete),eligible:rows.length};
 }
 return <section className="panel" style={{minWidth:0,overflowWrap:"anywhere"}} aria-labelledby="personal-analysis-title"><h2 id="personal-analysis-title"><button type="button" aria-expanded={open} onClick={()=>{clear();setOpen(v=>!v)}}>活動・店舗・勤務実績の分析</button></h2>
 {open&&<><label>期間<select value={period} onChange={e=>{clear();setPeriod(e.target.value as "month"|"year")}}><option value="month">月次</option><option value="year">年次</option></select></label>
  {period==="month"?<label>対象月<input type="month" min="2000-01" max={today.slice(0,7)} value={month} onChange={e=>{clear();setMonth(e.target.value)}}/></label>:<label>対象年<input type="number" min="2000" max={today.slice(0,4)} value={year} onChange={e=>{clear();setYear(e.target.value)}}/></label>}
  <button type="button" disabled={status==="loading"} onClick={()=>void load()}>分析を取得</button>{status==="loading"&&<p role="status">分析中…</p>}{status==="error"&&<p role="alert">分析を取得できません。未記録とは区別されます。</p>}
  {result&&<><p>{result.from} 〜 {result.to}</p><p className="hint">活動日数・訪問日数・労働時間は別の指標です。未記録はゼロではありません。店舗・活動・既存会食を合算しません。</p>
   {(["work_minutes","overtime_minutes"] as const).map(metric=>{const t=totalWork(metric);return t&&<p key={metric}>{metric==="work_minutes"?"総労働":"うち残業"}：{amount(t.value)} ／ 観測 {t.observed}/{t.eligible}か月 {t.complete?"確定":"部分計・未確定を含む"}</p>})}
   {result.months.map(m=>{const total=result.totals.find(t=>t.month===m.month),w=result.work.find(r=>r.period===m.month)??null;return <details key={m.month} open={period==="month"?true:undefined}><summary>{m.month}：観測 {total?.observed??0}/{m.eligible}日 ／ 記録あり {total?.present??"未記録"}</summary>
    <p>未確認日 {m.eligible-(total?.observed??0)}日（全活動を確認した日数ではありません）</p>
    {result.counts.filter(c=>c.month===m.month&&(c.present+c.absent)>0).map(c=>{const l=result.labels.find(x=>x.id===c.id&&x.kind===labelKind(c.kind));return <p key={c.kind+c.id}>{l?.value.name??c.id}：{c.present}日 ／ 明示なし {c.absent}日 ／ 未確認 {m.eligible-c.present-c.absent}日</p>})}
    <h4>領域別の記録あり日数（重複あり）</h4>{result.domains.filter(c=>c.month===m.month).map(c=><p key={c.group}>{domainNames[c.group as Domain]??c.group}：{c.days}日</p>)}
    <h4>店舗の交流区分別日数</h4>{result.exchanges.filter(c=>c.month===m.month).map(c=><p key={c.group}>{exchangeNames[c.group as Exchange]??c.group}：{c.days}日</p>)}
    {(["work_minutes","overtime_minutes"] as const).map(metric=>{const r=resolved(result.attendance,m.month,w,metric);return <p key={metric}>{metric==="work_minutes"?"総労働":"残業"}：{amount(r.value)} ／ {r.label}</p>})}
   </details>})}
  </>}
 </>}
 </section>;
}

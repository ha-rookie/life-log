import {useEffect,useRef,useState} from "react";
import {drinkNames,sizeNames,type DrinkKind,type DrinkSize} from "../shared/drink-measures";
const BASE="/api/ai-health/",headers={"X-Life-Log-Intent":"ai-health-owner-v1"};
type Value={measured_at_jst:string;weight_kg:number}|{local_day:string;steps:number}|{observed_at_jst:string;kind:DrinkKind;cups:number;volume_ml:number|null;abv_pct:number|null;size:DrinkSize|null}|{local_day:string;lunch_kind:string|null;dinner_kind:string|null;late_meal:0|1|null};
type Item={command:{id:string;kind:"weight"|"steps"|"drink"|"meals";operation:"create"|"correct";requestedAt:string;payload:Value};digest:string;review:{ready:boolean;before:Value|null}};
type Receipt={command_id:string;payload_digest:string;record_key:string;committed_at:string};
type Inbox={pending:Item[];more:boolean;receipts:Receipt[];write:boolean};
const mealName=(v:string|null)=>v==="home"?"自炊・自宅":v==="restaurant"?"外食":v==="takeout"?"持ち帰り":"未記録";
const display=(v:Value)=>"weight_kg" in v?v.measured_at_jst.replace("T"," ")+" ／ "+v.weight_kg+" kg":"steps" in v?v.local_day+" ／ "+v.steps.toLocaleString("ja-JP")+" 歩":"observed_at_jst" in v?v.observed_at_jst.replace("T"," ")+" ／ "+drinkNames[v.kind]+" "+v.cups+"杯 ／ "+(v.volume_ml===null?"容量不明":v.volume_ml+" ml")+" ／ "+(v.abv_pct===null?"度数不明":v.abv_pct+"%")+" ／ "+(v.size===null?"サイズ不明":sizeNames[v.size]):v.local_day+" ／ 昼 "+mealName(v.lunch_kind)+" ／ 夜 "+mealName(v.dinner_kind)+" ／ 夜食 "+(v.late_meal===null?"未記録":v.late_meal===1?"あり":"なし");
async function get(path:string,signal?:AbortSignal){const r=await fetch(BASE+path,{credentials:"same-origin",cache:"no-store",headers,signal});if(!r.ok)throw Error("UNAVAILABLE");return r.json()}
export function AiHealthCommands({read,write}:{read:boolean;write:boolean}){
 const [open,setOpen]=useState(false),[data,setData]=useState<Inbox|null>(null),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const [unknown,setUnknown]=useState<{id:string;digest:string}[]>([]),[last,setLast]=useState<Receipt[]>([]);
 const generation=useRef(0),lock=useRef(false),abort=useRef<AbortController|null>(null);
 useEffect(()=>{if(!read){setData(null);setSelected([]);setOpen(false);setLast([]);setUnknown([]);setMessage("")}return()=>{generation.current++;abort.current?.abort()}},[read]);
 async function load(){
  abort.current?.abort();const c=new AbortController(),n=++generation.current;abort.current=c;
  try{const x=await get("inbox",c.signal) as Inbox;if(!Array.isArray(x.pending)||!Array.isArray(x.receipts)||typeof x.write!=="boolean")throw Error("INVALID");if(n===generation.current){setData(x);setSelected([])}}catch{if(n===generation.current){setData(null);setMessage("依頼を取得できません。同期未設定・未取得と依頼なしは区別されます。")}}
 }
 async function run(f:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);try{await f()}catch{setMessage("結果を確認できません。未確認の操作はReceiptを照会してください。")}finally{lock.current=false;setBusy(false)}}
 async function confirm(){
  if(!write||!data?.write||!selected.length||unknown.length)return;
  const items=data.pending.filter(i=>i.review.ready&&selected.includes(i.command.id)).map(i=>({id:i.command.id,digest:i.digest}));
  if(!items.length)return;
  setUnknown(items);setLast([]);
  const r=await fetch(BASE+"confirm",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify({confirmed:true,items})});
  if(!r.ok)throw Error("CONFIRM");
  const v=await r.json();
  if(!Array.isArray(v.outcomes)||v.outcomes.length!==items.length)throw Error("CONFIRM");
  const confirmed:Receipt[]=[],unresolved=items.slice();let notSaved=0;
  for(const i of items){
   const p=v.outcomes.filter((x:{id:string;digest:string})=>x.id===i.id&&x.digest===i.digest);
   if(p.length!==1)continue;
   const result=p[0].result,receipt=result?.receipt;
   if(["applied","duplicate"].includes(result?.status)&&receipt?.command_id===i.id&&receipt.payload_digest===i.digest){confirmed.push(receipt);unresolved.splice(unresolved.findIndex(x=>x.id===i.id),1)}
   else if(["conflict","rejected"].includes(result?.status)){notSaved++;unresolved.splice(unresolved.findIndex(x=>x.id===i.id),1)}
  }
  setLast(confirmed);setUnknown(unresolved);setMessage("D1確定 "+confirmed.length+"件 ／ 未登録（競合・拒否）"+notSaved+"件 ／ 結果未確認 "+unresolved.length+"件。Sheetsへの反映は別処理です。");await load();
 }
 async function check(){
  const found:Receipt[]=[],left=[];
  for(const i of unknown){try{const p=await get("receipt?"+new URLSearchParams({id:i.id,digest:i.digest}));
   if(p.status!=="verified"||p.receipt?.command_id!==i.id||p.receipt.payload_digest!==i.digest)throw Error("RECEIPT");found.push(p.receipt)}catch{left.push(i)}}
  setUnknown(left);setLast(x=>[...x,...found]);setMessage("Receipt確定 "+found.length+"件 ／ 未確認 "+left.length+"件。未確認は未登録の証明ではありません。");await load();
 }
 if(!read)return null;
 return <section className="panel" style={{minWidth:0,overflowWrap:"anywhere"}} aria-labelledby="ai-health-title">
  <h2 id="ai-health-title">健康データ連携（Sheets）</h2>
  <button type="button" aria-expanded={open} disabled={busy} onClick={()=>{setOpen(!open);if(!open)void run(load)}}>依頼・確定結果を確認</button>
  {open&&<><p className="hint">体重・歩数・飲酒・食事の登録・訂正を、専用シートから受け取った内容で確認します。Sheetへの依頼だけではD1に登録されません。</p>
   {!write&&<p>現在は閲覧のみです。</p>}
   <button type="button" disabled={busy} onClick={()=>void run(load)}>最新の依頼を取得</button>
   {data&&<><h3>有効期間内の未確定依頼</h3>
    {!data.pending.length&&<p>対象の未確定依頼はありません。Googleからの取得成功を保証する表示ではありません。</p>}
    {data.pending.map(i=><div key={i.command.id} style={{borderBottom:"1px solid #dce4e6",padding:"8px 0"}}><label><input type="checkbox" checked={selected.includes(i.command.id)} disabled={busy||!write||!data.write||!i.review.ready||unknown.length>0} onChange={e=>setSelected(x=>e.target.checked?[...x,i.command.id]:x.filter(id=>id!==i.command.id))}/>{i.command.kind==="weight"?"体重":i.command.kind==="steps"?"歩数":i.command.kind==="drink"?"飲酒":"食事"}：{i.command.operation==="create"?"新規登録":"訂正"}</label>
     {i.review.before&&<p>現在値：{display(i.review.before)}</p>}<p>登録値：{display(i.command.payload)}</p>
     {!i.review.ready&&<p role="status">対象が変更されたか、優先出典と競合しています。登録できません。</p>}
     <details><summary>依頼の識別情報</summary><p>{i.command.id}</p><p>{i.digest}</p></details></div>)}
    {data.more&&<p>ほかにも未確定依頼があります。今回分の処理後に再取得してください。</p>}
    <button type="button" disabled={busy||!write||!data.write||!selected.length||unknown.length>0} onClick={()=>void run(confirm)}>選択した {selected.length} 件の内容を承認して登録</button>
    <h3>独立D1 Receipt（最新30件）</h3>{data.receipts.map(r=><details key={r.command_id}><summary>{r.committed_at}　確定</summary><p>{r.command_id}</p><p>{r.record_key}</p><p>{r.payload_digest}</p></details>)}
   </>}
   {unknown.length>0&&<><p role="status">登録結果未確認：{unknown.length}件。再送せず照会してください。</p><button type="button" disabled={busy} onClick={()=>void run(check)}>独立Receipt照会</button>{unknown.map(x=><details key={x.id}><summary>未確認の操作ID</summary><p>{x.id}</p><p>{x.digest}</p></details>)}</>}
   {last.length>0&&<p>今回の確定Receipt：{last.length}件</p>}
   {message&&<p role="status">{message}</p>}
  </>}
 </section>
}

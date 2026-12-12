import {useEffect,useRef,useState} from "react";
import {SOURCES,isMonth} from "../shared/life-capital-analysis";
import {compareVerifiedPeriods,type VerifiedPeriod,type VerifiedPanelState} from "../shared/life-capital-verified-model";
import {VerifiedLifeCapitalPanel} from "./LifeCapitalDashboard";
import type {AcceptedReceiptLocator} from "../worker/life-capital-provenance-ledger";
const BASE="/api/life-capital/browser/",MAX=262144;
const headers={"X-Life-Log-Intent":"life-capital-browser-v1"};
const names:Record<string,string>={household:"家計",attendance:"勤怠",amazon:"Amazon",rakuten:"楽天",travel:"旅行・移動",dining:"外食",uber:"Uber Eats",kobo:"楽天Kobo",golf:"ゴルフ"};
const shift=(m:string,n:number)=>{const [y,mm]=m.split("-").map(Number),i=y*12+mm-1+n;return Math.floor(i/12)+"-"+String(i%12+1).padStart(2,"0")};
const lastClosed=()=>shift(new Date(Date.now()+9*3600000).toISOString().slice(0,7),-1);
type Preview={status:"ready"|"duplicate";basis:{body:{expectedRevision:number};digest:string};receiptLocator:AcceptedReceiptLocator;preview:{source:string;month:string;sourceAsOf:string;requestedCoverage:string;counts:{confirmed:number;excluded:number;pending:number};reconciliation:{observed:number;expected:number;difference:number};diff:{added:number;changed:number;removed:number;unchanged:number;metrics:{metric:string;before:number|null;after:number|null;unit:string;coverage:string}[]}}};
const validLocator=(v:unknown):v is AcceptedReceiptLocator=>{if(!v||typeof v!=="object")return false;const r=v as Record<string,unknown>;return r.version===1&&typeof r.source==="string"&&SOURCES.some(s=>s===r.source)&&isMonth(r.month)&&typeof r.batchId==="string"&&/^lc4_[a-f0-9]{64}$/.test(r.batchId)&&typeof r.receiptDigest==="string"&&/^[a-f0-9]{64}$/.test(r.receiptDigest)&&Object.keys(r).length===5};
function matches(v:unknown,l:AcceptedReceiptLocator){if(!v||typeof v!=="object")return false;const r=v as Record<string,unknown>;return r.status==="verified"&&r.source===l.source&&r.month===l.month&&r.batchId===l.batchId&&r.receiptDigest===l.receiptDigest&&typeof r.revision==="number"&&Number.isSafeInteger(r.revision)&&r.revision>0&&typeof r.currentRevision==="number"&&Number.isSafeInteger(r.currentRevision)&&r.currentRevision>=r.revision&&r.visibility===(r.currentRevision===r.revision?"current":"superseded")}
async function getPeriod(year:number,month:string|undefined,source:string,signal:AbortSignal){
 const q=new URLSearchParams({year:String(year),...(month?{month}:{}),...(source?{source}:{})});
 const r=await fetch(BASE+"period?"+q,{credentials:"same-origin",cache:"no-store",headers,signal});if(!r.ok)throw Error("READ");
 const v=await r.json() as VerifiedPeriod;if(v.year!==year||v.month!==month||v.source!==(source||undefined)||!Array.isArray(v.slots))throw Error("MODEL");return v;
}
async function post(action:string,value:unknown){
 const r=await fetch(BASE+action,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{...headers,"Content-Type":"application/json"},body:JSON.stringify(value)});
 return r.json();
}
function download(locator:AcceptedReceiptLocator){const u=URL.createObjectURL(new Blob([JSON.stringify(locator)],{type:"application/json"}));try{const a=document.createElement("a");a.href=u;a.download="life-capital-"+locator.source+"-"+locator.month+"-receipt.json";a.click()}finally{URL.revokeObjectURL(u)}}
export function LifeCapitalBrowser({read,write}:{read:boolean;write:boolean}){
 const [open,setOpen]=useState(false),[period,setPeriod]=useState<"month"|"year">("month"),[selected,setSelected]=useState(lastClosed),[source,setSource]=useState("");
 const [model,setModel]=useState<VerifiedPanelState>({kind:"unavailable"}),[prior,setPrior]=useState<VerifiedPeriod|null>(null),[previous,setPrevious]=useState<VerifiedPeriod|null>(null),[comparisonError,setComparisonError]=useState(false);
 const active=useRef<AbortController|null>(null);
 function reset(){active.current?.abort();setModel({kind:"unavailable"});setPrior(null);setPrevious(null);setComparisonError(false)}
 useEffect(()=>{if(!read){reset();setOpen(false)}return()=>active.current?.abort()},[read]);
 async function load(){
  reset();const c=new AbortController();active.current=c;setModel({kind:"loading"});
  const y=Number(selected.slice(0,4)),m=period==="month"?selected:undefined;
  try{const current=await getPeriod(y,m,source,c.signal);if(c.signal.aborted)return;setModel({kind:"ready",model:current});
   const prev=m?shift(m,-1):null;
   const requests=[y>2000?getPeriod(y-1,m?shift(m,-12):undefined,source,c.signal):Promise.resolve(null),prev&&prev>="2000-01"?getPeriod(Number(prev.slice(0,4)),prev,source,c.signal):Promise.resolve(null)];
   const r=await Promise.allSettled(requests);if(c.signal.aborted)return;
   setPrior(r[0].status==="fulfilled"?r[0].value:null);setPrevious(r[1].status==="fulfilled"?r[1].value:null);setComparisonError(r.some(x=>x.status==="rejected"));
  }catch{if(!c.signal.aborted)setModel({kind:"error"})}
 }
 const [raw,setRaw]=useState(""),[preview,setPreview]=useState<Preview|null>(null),[locator,setLocator]=useState<AcceptedReceiptLocator|null>(null),[map,setMap]=useState(false),[saved,setSaved]=useState(false),[attempted,setAttempted]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const lock=useRef(false),attempt=useRef(false);
 useEffect(()=>{if(!read){setRaw("");setPreview(null);setLocator(null);setMap(false);setSaved(false);setAttempted(false);attempt.current=false}},[read]);
 useEffect(()=>{const f=(e:BeforeUnloadEvent)=>{if(lock.current){e.preventDefault();e.returnValue=""}};window.addEventListener("beforeunload",f);return()=>window.removeEventListener("beforeunload",f)},[]);
 async function run(f:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);try{await f()}catch{setMessage("結果未確認。登録を繰り返さずReceiptを照会してください。")}finally{lock.current=false;setBusy(false)}}
 function clear(){setRaw("");setPreview(null);setLocator(null);setMap(false);setSaved(false);setAttempted(false);attempt.current=false;setMessage("")}
 async function file(f:File,kind:"bundle"|"receipt"){if(kind==="bundle"){clear();if(f.size<1||f.size>MAX)throw Error("SIZE");const v=await f.text();if(new TextEncoder().encode(v).length>MAX)throw Error("SIZE");setRaw(v)}else{if(f.size>4096)throw Error("SIZE");const v=JSON.parse(await f.text());if(!validLocator(v))throw Error("LOCATOR");setLocator(v);setSaved(true);setMessage("Receipt照会ファイルを読み込みました。")}}
 async function review(){const p=await post("preview",{bundle:raw}) as Preview;if(!["ready","duplicate"].includes(p.status)||!validLocator(p.receiptLocator)||!p.basis||!p.preview){setMessage("照合済み登録用データを確認してください。");return}
  setPreview(p);setLocator(p.receiptLocator);setSaved(false);setMap(false);
  if(p.status==="duplicate"){attempt.current=true;setAttempted(true);setMessage("同一登録済み候補。Receiptで確認してください。")}else setMessage("プレビュー完了。まだ登録していません。");
 }
 async function confirm(){if(!write||!preview||!map||!saved||attempt.current)return;attempt.current=true;setAttempted(true);const p=await post("confirm",{bundle:raw,basis:preview.basis,acceptDigest:preview.basis.digest,confirmed:true,mapRetained:true,locatorRetained:true});
  if(p.status==="verified"&&matches(p.receipt,preview.receiptLocator)){setRaw("");setMessage(p.receipt.visibility==="current"?"登録を独立Receiptで確認しました。":"過去の登録Receiptを確認しました。現在は後続の訂正があります。");if(open)await load()}else setMessage("登録結果未確認。再送せずReceiptを照会してください。");
 }
 async function receipt(){if(!locator)return;const p=await post("receipt",{locator});if(matches(p,locator)){setRaw("");setMessage(p.visibility==="current"?"登録済み・現在の版を確認しました。":"登録済み・後続訂正あり。");if(open)await load()}else setMessage("Receipt未確認。未登録の証明ではありません。")}
 if(!read)return null;
 return <section className="panel" style={{minWidth:0,overflowWrap:"anywhere"}} aria-labelledby="lc-browser-title"><h2 id="lc-browser-title">人生資本・全ソース</h2>
  <button type="button" aria-expanded={open} onClick={()=>{reset();setOpen(v=>!v)}}>月次・年次分析</button>
  {open&&<><label>期間<select value={period} onChange={e=>{reset();setPeriod(e.target.value as "month"|"year")}}><option value="month">月次</option><option value="year">年次</option></select></label>
   <label>対象月<input type="month" min="2000-01" max={lastClosed()} value={selected} onChange={e=>{reset();setSelected(e.target.value)}}/></label>
   {period==="year"&&<p>対象年：{selected.slice(0,4)}年（締め済み月）</p>}
   <label>出典<select value={source} onChange={e=>{reset();setSource(e.target.value)}}><option value="">全9ソース</option>{SOURCES.map(s=><option key={s} value={s}>{names[s]}</option>)}</select></label>
   <button type="button" disabled={!isMonth(selected)||selected>lastClosed()||model.kind==="loading"} onClick={()=>void load()}>分析を取得</button>
   {comparisonError&&<p role="status">比較期間の一部は取得できませんでした。</p>}
   {model.kind!=="unavailable"&&<VerifiedLifeCapitalPanel state={model} comparison={model.kind==="ready"&&previous?compareVerifiedPeriods(model.model,previous,"previous_month"):undefined} priorYear={model.kind==="ready"&&prior?compareVerifiedPeriods(model.model,prior,"prior_year"):undefined}/>}
  </>}
  <details><summary>月次登録・訂正・Receipt照会</summary><p className="hint">既存正本で照合済みの登録用JSONだけを選択してください。原本や安定ID対応表は送信しません。</p>
   {!write&&<p>登録停止中・プレビューと照会のみ</p>}
   {!attempted&&<><label>登録用JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.currentTarget.value="";if(f)void run(()=>file(f,"bundle"))}}/></label><button type="button" disabled={!raw||busy} onClick={()=>void run(review)}>プレビュー</button></>}
   {preview&&<><h3>{names[preview.preview.source]}・{preview.preview.month}</h3><p>出典時点 {preview.preview.sourceAsOf} ／ {preview.preview.requestedCoverage}</p><p>確定 {preview.preview.counts.confirmed}・除外 {preview.preview.counts.excluded}・保留 {preview.preview.counts.pending}</p><p>照合差 {preview.preview.reconciliation.difference} ／ 期待値 {preview.preview.reconciliation.expected}・観測値 {preview.preview.reconciliation.observed}</p><p>基準版 {preview.basis.body.expectedRevision}・追加 {preview.preview.diff.added}・変更 {preview.preview.diff.changed}・取消 {preview.preview.diff.removed}</p>
    {preview.preview.diff.metrics.map(m=><p key={m.metric}>{m.metric}：{m.before??"—"} → {m.after??"—"} {m.unit}（{m.coverage}）</p>)}
    <button type="button" disabled={busy} onClick={()=>download(preview.receiptLocator)}>Receipt照会用JSONを保存</button>
    {!attempted&&<><label><input type="checkbox" checked={map} onChange={e=>setMap(e.target.checked)} disabled={busy}/>正本側の安定ID対応表を保持済み</label><label><input type="checkbox" checked={saved} onChange={e=>setSaved(e.target.checked)} disabled={busy}/>Receipt照会用JSONを保存済み</label><button type="button" disabled={!write||!map||!saved||busy||preview.status!=="ready"} onClick={()=>void run(confirm)}>表示内容を承認して登録</button></>}
   </>}
   <label>Receipt照会用JSON<input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.currentTarget.value="";if(f)void run(()=>file(f,"receipt"))}}/></label>
   <button type="button" disabled={!locator||busy} onClick={()=>void run(receipt)}>独立Receipt照会</button>
   <button type="button" disabled={busy} onClick={()=>{if(!attempted||window.confirm("照会用JSONの保存を確認しましたか？"))clear()}}>別の登録を準備</button>
   {message&&<p role="status">{message}</p>}
  </details>
 </section>
}

import {useEffect,useRef,useState} from "react";
import {VerifiedLifeCapitalPanel} from "./LifeCapitalDashboard";
import type {VerifiedPanelState,VerifiedPeriod} from "../shared/life-capital-verified-model";

const BASE="/api/life-capital/first-household/",MAX=262144;
type Locator={version:1;source:"household";month:"2026-07";batchId:string;receiptDigest:string};
type Preview={status:"ready"|"duplicate";basis:{body:unknown;digest:string};receiptLocator:Locator;
 preview:{requestedCoverage:string;counts:{confirmed:number;excluded:number;pending:number};reconciliation:{observed:number;expected:number;difference:number};diff:{metrics:{metric:string;after:number|null;unit:string;coverage:string}[]}}};
type Caps={read:boolean;write:boolean;mcp?:boolean};
type Grant={operationRef:string;basisDigest:string;approvalRef:string;expiresAt:string};
export function receiptMatches(value:unknown,expected:Locator):boolean{
 if(!value||typeof value!=="object")return false;
 const r=value as Record<string,unknown>;
 return r.status==="verified"&&r.source===expected.source&&r.month===expected.month&&
 r.batchId===expected.batchId&&r.receiptDigest===expected.receiptDigest&&r.revision===1&&r.currentRevision===1&&r.visibility==="current";
}
export function canConfirm(c:Caps,p:Preview|null,busy:boolean,attempted:boolean,map:boolean,locator:boolean){
 return c.read&&c.write&&p?.status==="ready"&&!busy&&!attempted&&map&&locator;
}
async function get(path:string,signal?:AbortSignal){
 const r=await fetch(BASE+path,{credentials:"same-origin",cache:"no-store",signal});
 if(!r.ok)throw Error("READ_UNAVAILABLE");return r.json();
}
async function post(path:string,value:unknown){
 const r=await fetch(BASE+path,{method:"POST",credentials:"same-origin",cache:"no-store",
 headers:{"Content-Type":"application/json","X-Life-Log-Intent":"first-household-v1"},body:JSON.stringify(value)});
 return r.json();
}
function downloadJson(raw:string,name:string){
 const url=URL.createObjectURL(new Blob([raw],{type:"application/json"}));
 try{const a=document.createElement("a");a.href=url;a.download=name;a.click()}
 finally{URL.revokeObjectURL(url)}
}
export function FirstHouseholdImport({read,write,mcp}:Caps){
 const caps:Caps={read,write:read&&write};
 const [model,setModel]=useState<VerifiedPanelState>({kind:"unavailable"});
 const [bundle,setBundle]=useState(""),[preview,setPreview]=useState<Preview|null>(null),[locator,setLocator]=useState<Locator|null>(null);
 const [busy,setBusy]=useState(false),[attempted,setAttempted]=useState(false),[mapSaved,setMapSaved]=useState(false),[locatorSaved,setLocatorSaved]=useState(false);
 const [privateBackup,setPrivateBackup]=useState("");
 const [grant,setGrant]=useState<Grant|null>(null);
 useEffect(()=>{if(!mcp||!write||!read)setGrant(null)},[mcp,write,read]);
 useEffect(()=>{if(!grant)return;const id=setTimeout(()=>setGrant(null),Math.max(0,Date.parse(grant.expiresAt)-Date.now()));return ()=>clearTimeout(id)},[grant]);
 const [message,setMessage]=useState(""),lock=useRef(false),attempt=useRef(false);
 const reload=async()=>{try{setModel({kind:"ready",model:await get("month") as VerifiedPeriod})}catch{setModel({kind:"error"})}};
 useEffect(()=>{
  if(!read){setModel({kind:"unavailable"});setBundle("");setPreview(null);setLocator(null);setMapSaved(false);setLocatorSaved(false);setPrivateBackup("");return}
  const c=new AbortController();setModel({kind:"loading"});
  void get("month",c.signal).then(m=>{if(!c.signal.aborted)setModel({kind:"ready",model:m as VerifiedPeriod})})
    .catch(()=>{if(!c.signal.aborted)setModel({kind:"error"})});
  return ()=>c.abort();
 },[read]);
 async function run(task:()=>Promise<void>){
  if(lock.current)return;lock.current=true;setBusy(true);try{await task()}catch{setMessage("結果を確認できません。登録操作を繰り返さず、Receiptを照会してください。")}
  finally{lock.current=false;setBusy(false)}
 }
 async function select(file:File){
  if(attempt.current)return;
  setBundle("");setPreview(null);setLocator(null);setMapSaved(false);setLocatorSaved(false);setPrivateBackup("");setGrant(null);setMessage("");
  if(file.size<1||file.size>MAX){setMessage("登録用JSONのサイズが範囲外です。");return}
  const raw=await file.text();if(new TextEncoder().encode(raw).length>MAX){setMessage("登録用JSONのサイズが範囲外です。");return}
  setBundle(raw);
 }
 async function localPackage(mode:"prepare"|"restore"|"saved",file?:File){
  if(attempt.current)return;
  try{
   const api=await import("./first-household-browser");
   const old=await api.getBrowserRecord("package");
   if(mode==="prepare"&&old){setMessage("保存済みの家計登録用データがあります。保存済みデータを開いてください。");return}
   if(mode!=="saved"&&(!file||file.size<1||file.size>api.FIRST_PRIVATE_MAX_BYTES)){setMessage("ファイルのサイズが範囲外です。");return}
   if(mode==="saved"&&!old){setMessage("このブラウザに保存済みのデータがありません。");return}
   const raw=mode==="saved"?old!:await file!.text();
   const p=mode==="prepare"?await api.prepareBrowserPackage(raw):await api.restoreBrowserPackage(raw);
   await api.retainBrowserRecord("package",p.raw);
   setBundle(p.bundle);setPrivateBackup(p.raw);setPreview(null);setLocator(null);setMapSaved(true);setLocatorSaved(false);setGrant(null);
   setMessage("登録用データを端末に保存しました。登録内容をプレビューしてください。")
  }catch{setMessage("端末での準備・保存に失敗しました。元ファイルを変更せず、保存済みデータまたはバックアップを確認してください。")}
 }
 async function review(){
  setGrant(null);
  const p=await post("preview",{bundle});
  if((p?.status!=="ready"&&p?.status!=="duplicate")||!p.receiptLocator||!p.basis||!p.preview){setPreview(null);setMessage("プレビューできません。2026年7月の完全照合済み登録用ファイルを確認してください。");return}
  setPreview(p);setLocator(p.receiptLocator);setLocatorSaved(false);setMapSaved(!!privateBackup);
  if(privateBackup){try{const api=await import("./first-household-browser");await api.retainBrowserRecord("receipt",JSON.stringify(p.receiptLocator));setLocatorSaved(true)}catch{/* existing file-based recovery remains available */}}
  if(p.status==="duplicate"){attempt.current=true;setAttempted(true);setMessage("同一操作の記録があります。新規登録せずReceiptを照会してください。")}
  else setMessage("プレビュー完了。登録はまだ実行していません。");
 }
 async function approveMcp(){
  if(!mcp||!canConfirm(caps,preview,busy,attempt.current,mapSaved,locatorSaved)||!preview)return;
  setGrant(null);
  const r=await fetch("/api/life-capital/first-household-mcp/approve",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-Life-Log-Intent":"first-household-mcp-v1"},body:JSON.stringify({bundle,basisDigest:preview.basis.digest,confirmed:true,mapRetained:true,locatorRetained:true})});
  const p=await r.json();
  if(!r.ok||p?.status!=="approved"||p.basisDigest!==preview.basis.digest||typeof p.operationRef!=="string"||!/^op_[a-f0-9]{64}$/.test(p.operationRef)||typeof p.approvalRef!=="string"||!/^v1_[0-9]{10}_[a-f0-9]{64}_[A-Za-z0-9_-]{43}$/.test(p.approvalRef)||typeof p.expiresAt!=="string"||!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)<=Date.now()||JSON.stringify(p.receiptLocator)!==JSON.stringify(preview.receiptLocator)){
   setMessage("チャット登録の承認を発行できませんでした。登録は未実行です。");return;
  }
  setGrant({operationRef:p.operationRef,basisDigest:p.basisDigest,approvalRef:p.approvalRef,expiresAt:p.expiresAt});
  setMessage("この登録だけを承認しました。5分以内にConnectorで確定してください。");
 }
 async function confirm(){
  if(!canConfirm(caps,preview,busy,attempt.current,mapSaved,locatorSaved)||!preview)return;
  setGrant(null);attempt.current=true;setAttempted(true);setMessage("登録結果の照合中です。");
  const p=await post("confirm",{bundle,basis:preview.basis,acceptDigest:preview.basis.digest,confirmed:true,mapRetained:true,locatorRetained:true});
  if(p?.status==="verified"&&receiptMatches(p.receipt,preview.receiptLocator)){
   setMessage("2026年7月の登録を独立Receiptで確認しました。");setBundle("");await reload();
  }else setMessage("登録結果は未確定です。再送せず、保存したReceiptを照会してください。");
 }
 async function reconcile(value:Locator){
  const p=await post("receipt",{locator:value});
  if(receiptMatches(p,value)){setGrant(null);attempt.current=true;setAttempted(true);setBundle("");setMessage("2026年7月の登録を独立Receiptで確認しました。");await reload()}
  else setMessage("Receipt未確認です。未登録の証明ではありません。登録を繰り返さないでください。");
 }
 return <>
  <VerifiedLifeCapitalPanel state={read?model:{kind:"unavailable"}}/>
  {caps.read&&<section className="panel" aria-labelledby="first-household-title" style={{minWidth:0,overflowWrap:"anywhere"}}>
   <h2 id="first-household-title">初回家計登録（2026年7月）</h2>
   <p className="hint">照合済み元データから端末内で登録用データを作成できます。家計原本・安定ID対応表は送信しません。</p>
   {!caps.write&&<p role="status">登録停止・照会可</p>}
   {!attempted&&<>
    <label>照合済み元データJSON <input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.currentTarget.value="";if(f)void run(()=>localPackage("prepare",f))}}/></label>
    <button type="button" disabled={busy} onClick={()=>void run(()=>localPackage("saved"))}>保存済みデータを開く</button>
    <label>端末用バックアップJSON <input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.currentTarget.value="";if(f)void run(()=>localPackage("restore",f))}}/></label>
    {privateBackup&&<button type="button" disabled={busy} onClick={()=>downloadJson(privateBackup,"household-2026-07.private.json")}>端末用バックアップを保存（個人用）</button>}
    <label>登録用JSON <input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.currentTarget.value="";if(f)void run(()=>select(f))}}/></label>
    <button type="button" disabled={!bundle||busy} onClick={()=>void run(review)}>登録内容をプレビュー</button></>}
   {preview&&<div><h3>照合済みプレビュー</h3><p>対象：2026年7月／{preview.preview.requestedCoverage==="complete"?"完全照合":"未確定"}</p>
    <p>確定 {preview.preview.counts.confirmed} 件・除外 {preview.preview.counts.excluded} 件・保留 {preview.preview.counts.pending} 件</p>
    <p>照合額 {preview.preview.reconciliation.observed.toLocaleString("ja-JP")} 円／差額 {preview.preview.reconciliation.difference} 円</p>
    <button type="button" disabled={busy} onClick={()=>downloadJson(JSON.stringify(preview.receiptLocator),"life-log-2026-07-receipt.json")}>Receipt照会用JSONを保存</button>
    {!attempted&&caps.write&&<><p><label><input type="checkbox" checked={mapSaved} onChange={e=>setMapSaved(e.target.checked)}/>本人管理の安定ID対応表・登録用ファイルを保存済み</label></p>
     <p><label><input type="checkbox" checked={locatorSaved} onChange={e=>setLocatorSaved(e.target.checked)}/>Receipt照会用JSONを保存済み</label></p>
     <button type="button" disabled={!canConfirm(caps,preview,busy,attempted,mapSaved,locatorSaved)} onClick={()=>void run(confirm)}>2026年7月の登録を確定する</button>
    {mcp&&<><button type="button" disabled={!bundle||busy} onClick={()=>downloadJson(bundle,"household-2026-07.bundle.json")}>Connector用登録JSONを保存</button>
     <button type="button" disabled={!canConfirm(caps,preview,busy,attempted,mapSaved,locatorSaved)} onClick={()=>void run(approveMcp)}>この登録をチャットから確定することを承認</button>
     {grant&&<div><p>承認コードは5分間だけ有効です。登録はまだ実行していません。</p><label>操作参照<input readOnly value={grant.operationRef}/></label><label>照合ダイジェスト<input readOnly value={grant.basisDigest}/></label><label>承認コード<input readOnly value={grant.approvalRef}/></label><button type="button" onClick={()=>void navigator.clipboard.writeText(JSON.stringify({operationRef:grant.operationRef,basisDigest:grant.basisDigest,approvalRef:grant.approvalRef})).then(()=>setMessage("Connector用承認情報をコピーしました。")).catch(()=>setMessage("コピーできません。各欄から選択してください。"))}>Connector用承認情報をコピー</button></div>}</>}
    </>}
   </div>}
   <h3>登録結果の独立照会</h3>
   <button type="button" disabled={busy} onClick={()=>void run(async()=>{const api=await import("./first-household-browser");const raw=await api.getBrowserRecord("receipt");if(!raw){setMessage("この端末に保存済みReceiptはありません。");return}const l=JSON.parse(raw) as Locator;setLocator(l);attempt.current=true;setAttempted(true);await reconcile(l)})}>端末に保存したReceiptを照会</button>
   <label>Receipt照会用JSON <input type="file" accept=".json,application/json" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.currentTarget.value="";if(f)void run(async()=>{if(f.size<1||f.size>4096){setMessage("Receiptファイルのサイズが範囲外です。");return}const l=JSON.parse(await f.text()) as Locator;setLocator(l);attempt.current=true;setAttempted(true);await reconcile(l)})}}/></label>
   <button type="button" disabled={!locator||busy} onClick={()=>{if(locator)void run(()=>reconcile(locator))}}>Receiptを照会する</button>
   {message&&<p role="status">{message}</p>}
  </section>}
 </>;
}

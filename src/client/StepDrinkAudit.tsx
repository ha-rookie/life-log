import {useEffect,useRef,useState} from "react";
import {redirectOnExpiredOwnerSession} from "./auth-recovery";
type Kind="step"|"drink";
type Item={day:string;operationId:string};
type Operation={schemaVersion:1;kind:Kind;operationId:string;header:Record<string,unknown>;rows:unknown[];events:unknown[]};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const iso=(n:number)=>new Date(Date.now()+9*3600000-n*86400000).toISOString().slice(0,10);
const date=(s:unknown):s is string=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(Date.parse(s)).toISOString().slice(0,10)===s;
const object=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const sha=async(x:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(x)))),b=>b.toString(16).padStart(2,"0")).join("");
export async function collectAudit(kind:Kind,from:string,to:string,get:(path:string)=>Promise<unknown>,signal:AbortSignal){
 if(!date(from)||!date(to)||from>to||Date.parse(to)-Date.parse(from)>29*86400000)throw Error("期間は30日以内にしてください。");
 const check=()=>{if(signal.aborted)throw Error("中断しました。");};
 const index=async()=>{
  const items:Item[]=[],seen=new Set<string>();let cursor:Item|null=null;
  for(;;){check();const q=new URLSearchParams({kind,from,to});if(cursor){q.set("afterDay",cursor.day);q.set("afterId",cursor.operationId);}
   const v=await get("/api/step-drink-audit/index?"+q);check();
   if(!object(v)||v.schemaVersion!==1||v.kind!==kind||!Array.isArray(v.items)||v.items.length>20)throw Error("一覧の形式が不正です。");
   for(const x of v.items){const prev=items.at(-1);if(!object(x)||!date(x.day)||x.day<from||x.day>to||typeof x.operationId!=="string"||!uuid.test(x.operationId)||seen.has(x.operationId)||prev&&(x.day<prev.day||x.day===prev.day&&x.operationId<=prev.operationId))throw Error("一覧の整合性を確認できません。");const item={day:x.day,operationId:x.operationId};items.push(item);seen.add(item.operationId);}
   if(v.next===null)return items;
   const last=items.at(-1);if(!last||v.items.length!==20||!object(v.next)||v.next.day!==last.day||v.next.operationId!==last.operationId)throw Error("ページの整合性を確認できません。");cursor=last;
  }
 };
 const operation=async(item:Item):Promise<Operation>=>{
  check();const v=await get("/api/step-drink-audit/operation?"+new URLSearchParams({kind,operationId:item.operationId}));check();
  if(!object(v)||v.schemaVersion!==1||v.kind!==kind||v.operationId!==item.operationId||!object(v.header)||v.header.operation_id!==item.operationId||!Array.isArray(v.rows)||!Array.isArray(v.events)||v.rows.length!==v.header.expected_rows||v.rows.length>(kind==="step"?7:10)||v.events.length>(kind==="step"?0:100))throw Error("監査原本の整合性を確認できません。");
  return v as unknown as Operation;
 };
 const startedAt=new Date().toISOString(),items=await index(),operations:Operation[]=[],digests:string[]=[];
 for(const item of items){const op=await operation(item);operations.push(op);digests.push(await sha(op));}
 const again=await index();if(JSON.stringify(again)!==JSON.stringify(items))throw Error("取得中に記録が変化しました。再取得してください。");
 for(let i=0;i<again.length;i++)if(await sha(await operation(again[i]))!==digests[i])throw Error("取得中に監査原本が変化しました。再取得してください。");
 check();return {schemaVersion:1,kind,from,to,startedAt,completedAt:new Date().toISOString(),completeness:"verified-per-operation-double-read",notGlobalSnapshot:true,operationCount:operations.length,manifest:items.map((x,i)=>({...x,sha256:digests[i],rowCount:operations[i].rows.length,eventCount:operations[i].events.length})),operations};
}
export function StepDrinkAudit({step,drink}:{step:boolean;drink:boolean}){
 const [kind,setKind]=useState<Kind>(step?"step":"drink"),[from,setFrom]=useState(iso(29)),[to,setTo]=useState(iso(0)),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{if(kind==="step"&&!step&&drink)setKind("drink");if(kind==="drink"&&!drink&&step)setKind("step");return()=>{active.current?.abort();};},[step,drink,kind]);
 useEffect(()=>{if(!busy)return;const cancel=()=>{if(document.visibilityState==="hidden")active.current?.abort();};document.addEventListener("visibilitychange",cancel);return()=>document.removeEventListener("visibilitychange",cancel);},[busy]);
 async function download(){
  if(busy||!(kind==="step"?step:drink))return;
  const controller=new AbortController();active.current=controller;setBusy(true);setMessage("");
  try{
   const result=await collectAudit(kind,from,to,async path=>{
    const res=await fetch(path,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
    if(res.status===403&&await redirectOnExpiredOwnerSession(res))throw Error("ログインが必要です。");
    if(!res.ok)throw Error("監査取得失敗（HTTP "+res.status+"）");return res.json();
   },controller.signal);
   if(controller.signal.aborted)return;
   const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:"application/json"}));
   try{const a=document.createElement("a");a.href=url;a.download="life-log-audit-"+kind+"-"+from+"-"+to+".json";document.body.appendChild(a);a.click();a.remove();}finally{URL.revokeObjectURL(url);}
   setMessage("照合済み "+result.operationCount+" 操作を出力しました。単一時点のDBバックアップではありません。");
  }catch(e){if(!controller.signal.aborted)setMessage(e instanceof Error?e.message:"取得できませんでした。");else setMessage("取得を中断しました。完全な出力は作成していません。");}
  finally{if(active.current===controller){active.current=null;setBusy(false);}}
 }
 return <section className="panel" aria-labelledby="step-drink-audit-title"><h2 id="step-drink-audit-title">歩数・飲酒の監査原本</h2>
 <p className="hint">30日以内の期間を選択。全操作・訂正履歴を再照合してJSONに保存します。全期間の同一時点スナップショットではありません。</p>
 <div className="mvp-grid"><label>監査種別<select value={kind} disabled={busy} onChange={e=>setKind(e.target.value as Kind)}>{step&&<option value="step">歩数</option>}{drink&&<option value="drink">飲酒</option>}</select></label>
 <label>監査開始日<input type="date" value={from} disabled={busy} onChange={e=>setFrom(e.target.value)}/></label><label>監査終了日<input type="date" value={to} disabled={busy} onChange={e=>setTo(e.target.value)}/></label></div>
 <button type="button" disabled={busy||!(kind==="step"?step:drink)} onClick={()=>void download()}>監査原本JSONを取得</button>{busy&&<button type="button" onClick={()=>active.current?.abort()}>中断</button>}{message&&<p role="status">{message}</p>}</section>;
}

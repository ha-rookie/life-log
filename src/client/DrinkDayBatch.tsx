import {useEffect,useRef,useState} from "react";
import {kinds,drinkNames,type DrinkKind} from "../shared/drink-measures";
import {jstCalendarDay} from "./entry-date";
type Item={kind:DrinkKind;cups:number|null;volumeMl:null;abvPct:null};
type Candidate={version:1;day:string;state:"drank"|"none"|"non_alcohol_only";additional:true;rows:Item[]};
type Evidence={revision:number;timedCups:number;dailyCounts:{presence:number;cups:number|null;source:string}[];additionalKnownCups:number;additionalUnknown:boolean;conflict:boolean};
type Review={status:"preview";operationId:string;reviewToken:string;day:string;evidence:Evidence;rows:Item[]};
type Receipt={status:"confirmed";operationId:string;day:string;revision:number;state:Candidate["state"];recordedAt:string;rows:Item[]};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function call(path:string,payload:unknown,signal:AbortSignal){
 const r=await fetch("/api/drink-day/"+path,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","X-Life-Log-Intent":"drink-day-v1"},body:JSON.stringify(payload),signal});
 if(!r.ok)throw Error("HTTP_"+r.status);return r.json();
}
export function makeDrinkDayCandidate(day:string,counts:Partial<Record<DrinkKind,string>>,none:boolean,ack:boolean):Candidate{
 if(!ack||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day>=jstCalendarDay()||!Number.isFinite(Date.parse(day+"T00:00:00Z"))||new Date(day+"T00:00:00Z").toISOString().slice(0,10)!==day)throw Error("DAY");
 const rows:Item[]=[];
 for(const kind of kinds){const v=counts[kind];if(v===undefined||v==="0")continue;if(v!=="?"&&(!/^[0-9]{1,2}$/.test(v)||Number(v)<1||Number(v)>50))throw Error("CUPS");rows.push({kind,cups:v==="?"?null:Number(v),volumeMl:null,abvPct:null});}
 if(none?rows.length>0:rows.length===0)throw Error("STATE");
 return {version:1,day,state:none?"none":rows.some(x=>x.kind!=="non_alcohol")?"drank":"non_alcohol_only",additional:true,rows:rows.sort((a,b)=>a.kind.localeCompare(b.kind))};
}
function reviewValid(v:unknown,c:Candidate):v is Review{
 const x=v as Review,e=x?.evidence;
 return !!x&&x.status==="preview"&&uuid.test(x.operationId)&&/^\d{1,12}\.[a-f0-9]{64}$/.test(x.reviewToken)&&x.day===c.day&&JSON.stringify(x.rows)===JSON.stringify(c.rows)&&!!e&&Number.isSafeInteger(e.revision)&&e.revision>=0&&Number.isSafeInteger(e.timedCups)&&e.timedCups>=0&&Number.isSafeInteger(e.additionalKnownCups)&&e.additionalKnownCups>=0&&typeof e.additionalUnknown==="boolean"&&typeof e.conflict==="boolean"&&Array.isArray(e.dailyCounts)&&e.dailyCounts.length<=50&&e.dailyCounts.every(d=>d&&(d.presence===0||d.presence===1)&&(d.cups===null||Number.isSafeInteger(d.cups)&&d.cups>=0)&&typeof d.source==="string");
}
function receiptValid(v:unknown,op:string,day:string,c?:Candidate):v is Receipt{
 const x=v as Receipt;
 return !!x&&x.status==="confirmed"&&uuid.test(op)&&x.operationId===op&&x.day===day&&Number.isSafeInteger(x.revision)&&x.revision>0&&Number.isFinite(Date.parse(x.recordedAt))&&["none","drank","non_alcohol_only"].includes(x.state)&&Array.isArray(x.rows)&&x.rows.length<=10&&new Set(x.rows.map(r=>r.kind)).size===x.rows.length&&x.rows.every(r=>kinds.includes(r.kind)&&(r.cups===null||Number.isSafeInteger(r.cups)&&r.cups>=1&&r.cups<=50))&&(!c||(x.state===c.state&&JSON.stringify(x.rows)===JSON.stringify(c.rows)));
}
export function DrinkDayBatch({day,onSaved,guard,writeEnabled=true,remoteReady=false}:{day:string;onSaved:()=>void;guard?:{current:{dirty:boolean;blocked:boolean}};writeEnabled?:boolean;remoteReady?:boolean}){
 const [counts,setCounts]=useState<Partial<Record<DrinkKind,string>>>({}),[none,setNone]=useState(false),[ack,setAck]=useState(false),[final,setFinal]=useState(false);
 const [review,setReview]=useState<Review|null>(null),[candidate,setCandidate]=useState<Candidate|null>(null),[receipt,setReceipt]=useState<Receipt|null>(null),[op,setOp]=useState(""),[busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[message,setMessage]=useState("");
 const active=useRef<AbortController|null>(null),uncertain=useRef(false),epoch=useRef(0);
 const locked=!writeEnabled||busy||unknown||receipt!==null||day>=jstCalendarDay();
 useEffect(()=>{if(!writeEnabled){setReview(null);setCandidate(null);setFinal(false);}},[writeEnabled]);
 useEffect(()=>{if(guard)guard.current={dirty:!receipt&&(none||Object.values(counts).some(v=>v!=="0")),blocked:busy||unknown};},[guard,busy,unknown,none,counts,receipt]);
 useEffect(()=>{return()=>{epoch.current++;active.current?.abort();if(guard)guard.current={dirty:false,blocked:false};};},[guard]);
 function invalidate(){setReview(null);setCandidate(null);setFinal(false);setMessage("");if(!uncertain.current)setOp("");}
 function clear(){if(unknown||busy)return;setCounts({});setNone(false);setAck(false);setReceipt(null);invalidate();}
 function edit(kind:DrinkKind,v:string){setCounts(old=>({...old,[kind]:v}));invalidate();setAck(false);}
 async function run(fn:(signal:AbortSignal,e:number)=>Promise<void>){if(active.current)return;const c=new AbortController(),e=++epoch.current;active.current=c;setBusy(true);setMessage("");try{await fn(c.signal,e);}finally{if(epoch.current===e){active.current=null;setBusy(false);}}}
 async function preview(){if(locked)return;let c:Candidate;try{c=makeDrinkDayCandidate(day,counts,none,ack);}catch{setMessage("日付・杯数・重複しない追加記録を確認してください。");return;}invalidate();
 await run(async(signal,e)=>{try{const v=await call("preview",{candidate:c},signal);if(epoch.current!==e)return;if(!reviewValid(v,c))throw Error("REVIEW");setCandidate(c);setReview(v);setOp(v.operationId);}catch{if(epoch.current===e)setMessage("既存履歴との照合に失敗しました。未登録です。");}});}
 async function confirm(){if(!review||!candidate||review.evidence.conflict||!final||locked)return;const c=candidate,r=review;uncertain.current=true;setUnknown(true);
 await run(async(signal,e)=>{try{const v=await call("confirm",{candidate:c,operationId:r.operationId,reviewToken:r.reviewToken,confirmed:true},signal);if(epoch.current!==e)return;if(!receiptValid(v,r.operationId,day,c))throw Error("RECEIPT");uncertain.current=false;setUnknown(false);setReceipt(v);setReview(null);setCandidate(null);onSaved();}catch{if(epoch.current===e){setReview(null);setCandidate(null);setFinal(false);setMessage("結果未確認です。再送せず操作IDで照会してください。");}}});}
 async function lookup(){if(!uuid.test(op)||busy)return;await run(async(signal,e)=>{try{const v=await call("receipt",{operationId:op},signal);if(epoch.current!==e)return;if(!receiptValid(v,op,day))throw Error("RECEIPT");uncertain.current=false;setUnknown(false);setReview(null);setReceipt(v);onSaved();}catch{if(epoch.current===e)setMessage("確定結果は未確認です。自動再送しません。");}});}
 return <section className="panel drink-day-batch" aria-labelledby="drink-day-title"><h2 id="drink-day-title">日別飲酒まとめ入力{remoteReady?(writeEnabled?"":"（登録停止・照会可）"):"（ローカル限定）"}</h2>
 <p>{day} ／ 実際の時刻が不明な追加記録。既存履歴は変更しません。</p>
 <p className="hint">過去日のみ登録可能です。確定結果が不明な場合は操作IDで照会してください。</p>
 <label><input type="checkbox" checked={none} disabled={locked||Object.values(counts).some(v=>v!=="0")} onChange={e=>{setNone(e.target.checked);setAck(false);invalidate();}}/>この日は飲酒なし（明示）</label>
 <div className="drink-batch-grid"><div className="drink-batch-row drink-batch-heading" aria-hidden="true"><span>酒類</span><span className="drink-batch-count-heading">追加杯数</span><span>不明</span></div>
 {kinds.map(kind=><div key={kind} className="drink-batch-row" data-drink-kind={kind}><strong>{drinkNames[kind]}</strong><button type="button" aria-label={drinkNames[kind]+"を減らす"} disabled={locked||none||!Number(counts[kind])} onClick={()=>edit(kind,String(Math.max(0,Number(counts[kind])-1)))}>−</button><input aria-label={drinkNames[kind]+"の追加杯数"} inputMode="numeric" value={counts[kind]==="?"?"":counts[kind]??"0"} disabled={locked||none||counts[kind]==="?"} onChange={e=>edit(kind,e.target.value)}/><button type="button" aria-label={drinkNames[kind]+"を増やす"} disabled={locked||none||counts[kind]==="?"||Number(counts[kind])>=50} onClick={()=>edit(kind,String(Number(counts[kind]||0)+1))}>＋</button><label className="drink-batch-unknown"><input type="checkbox" aria-label={drinkNames[kind]+"の杯数不明"} checked={counts[kind]==="?"} disabled={locked||none} onChange={e=>edit(kind,e.target.checked?"?":"0")}/></label></div>)}</div>
 <p className="hint drink-batch-legend">不明＝杯数不明。0は追加なしです。</p>
 <label><input type="checkbox" disabled={locked} checked={ack} onChange={e=>{setAck(e.target.checked);invalidate();}}/>既存記録に含まれない追加分、または明示的な非飲酒です</label>
 <button type="button" disabled={locked||!ack} onClick={()=>void preview()}>既存飲酒履歴と照合</button>
 {writeEnabled&&review&&<><p>時刻付き：{review.evidence.timedCups}杯 ／ 日付のみ追加済み：既知{review.evidence.additionalKnownCups}杯{review.evidence.additionalUnknown?"・不明あり":""}</p><ul>{review.evidence.dailyCounts.map((x,i)=><li key={i}>{x.source}：{x.presence===0?"飲酒なし":x.cups===null?"杯数不明":x.cups+"杯"}</li>)}</ul>
 <p>追加候補：{review.rows.map(x=>drinkNames[x.kind]+" "+(x.cups===null?"不明":x.cups+"杯")).join("、")||"飲酒なし"}</p>
 {review.evidence.conflict?<p role="alert">既存履歴との重複・矛盾があるため登録できません。</p>:<><label><input type="checkbox" checked={final} disabled={locked} onChange={e=>setFinal(e.target.checked)}/>照合結果を確認しました</label><button type="button" disabled={locked||!final} onClick={()=>void confirm()}>まとめて確定する</button></>}</>}
 <label>操作ID<input value={op} disabled={busy||unknown||!!review} onChange={e=>{setOp(e.target.value);setReceipt(null);}} autoComplete="off"/></label><button type="button" disabled={busy||!!review||!uuid.test(op)} onClick={()=>void lookup()}>まとめ入力の結果を照会</button>
 <button type="button" disabled={busy||unknown} onClick={clear}>入力を消去</button>{receipt&&<p role="status">日付のみの記録を確定しました（revision {receipt.revision}）</p>}{message&&<p role="alert">{message}</p>}</section>;
}
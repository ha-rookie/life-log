import {normalizeMasterEvent,projectMasterObservation,type MasterObservation,type NormalizedRow} from "./life-capital-source-adapters";
import {LC_REGISTRY,type Source} from "./life-capital-projection";
export type CountSource=Exclude<Source,"household"|"attendance">;
export const COUNT_HEADERS={
 amazon:{official:["注文日時(JST)","注文番号","ASIN","商品名","数量","税抜単価","税","明細合計","注文状態","発送日時(JST)","配送状態","サイト"],mail:["注文日","種別","注文番号","商品","商品数","確認できた注文合計(円)","メール件名","Gmailリンク","備考"],returns:["種別","日付(JST)","注文番号","商品・サービス","金額","状態・理由","備考"]},
 rakuten:{mail:["注文日","注文番号","ショップ名","商品","商品数","注文合計(円)","送料(円)","ポイント利用(円)","クーポン利用(円)","支払額(円)","ステータス","発送日","配送会社","問い合わせ番号","メール件名","Gmailリンク","データ確度","備考"]},
 travel:{segments:["日付","移動","交通手段","出発","出発時刻","出発空港コード","到着","到着時刻","到着空港コード","列車・便","航空会社","搭乗クラス","座席","座席番号","料金","用途","目的詳細","旅程グループ","予約サービス","予約番号","予約変更あり","確度","出典","機材・運航情報","備考","NotionレコードURL"]},
 dining:{food:["来店日時","年","月","店舗","カテゴリ","確度","根拠","Gmail ID","元メール"],all:["来店日時","年","月","店舗","カテゴリ","確度","根拠","Gmail ID","元メール"]},
 uber:{orders:["利用日時","年","月","店舗","支払額","Uber One等節約額","ステータス","返金額","最終金額","Gmail ID","元メール"]},
 kobo:{items:["購入日時","年","シリーズ","巻数","作品名","著者","商品価格","区分","注文番号"],groups:["購入日時","注文番号","冊数","有料冊数","無料冊数","商品小計","ポイント利用","クーポン利用","実支払額","備考"]},
 golf:{rounds:["ラウンド日","ゴルフ場","スコア","パット","GDOクラブ会員平均"]}
} as const;
type Table=Readonly<{header:readonly unknown[];rows:readonly (readonly unknown[])[]}>;
type Decision=Readonly<{table:string;row:number;key:string;kind:string}>;
type Context=Readonly<{month:string;sourceRevision:number;expectedRevision:number;sourceAsOf:string;coverage:"complete"|"partial"|"unknown";definitionVersion:string;expectedCount:number|null}>;
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const rawId=(v:unknown):v is string=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=256;
const keyOK=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(v);
function day(v:unknown){
 if(typeof v!=="string"||!/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:[ T]([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\+09:00)?)?$/.test(v))throw Error("INVALID_MASTER_DATE");
 const d=v.slice(0,10);if(new Date(d+"T00:00:00.000Z").toISOString().slice(0,10)!==d)throw Error("INVALID_MASTER_DATE");return d;
}
const idColumn=(s:CountSource,t:string)=>s==="amazon"?(t==="official"?1:2):s==="rakuten"?1:s==="kobo"?(t==="items"?8:1):null;
const dateColumn=(s:CountSource,t:string)=>s==="amazon"&&t==="returns"?1:0;
type Evidence={table:string;day:string;raw:string|null;row:readonly unknown[];decision:Decision;event:NormalizedRow|null};
function equal(a:unknown,b:unknown){return JSON.stringify(a)===JSON.stringify(b)}
/** Trusted pre-scoped value arrays and explicit row decisions; no connector or status guessing. */
export async function extractCountMaster(source:CountSource,tables:Readonly<Record<string,Table>>,decisions:readonly Decision[],c:Context,asOf:string,now:string){
 if(!Object.prototype.hasOwnProperty.call(COUNT_HEADERS,source)||!tables||!Array.isArray(decisions)||decisions.length>10000||(c.expectedCount!==null&&!integer(c.expectedCount)))throw Error("INVALID_COUNT_CONTEXT");
 const headers:Readonly<Record<string,readonly string[]>>=COUNT_HEADERS[source],names=Object.keys(headers);
 if(!equal(Object.keys(tables).sort(),[...names].sort()))throw Error("INVALID_MASTER_TABLES");
 const indexed=new Map<string,Decision>();for(const d of decisions){
  if(!d||!names.includes(d.table)||!integer(d.row)||!keyOK(d.key)||typeof d.kind!=="string"||Object.keys(d).length!==4)throw Error("INVALID_MASTER_DECISION");
  const k=d.table+":"+d.row;if(indexed.has(k))throw Error("DUPLICATE_MASTER_DECISION");indexed.set(k,d);
 }
 const items:Evidence[]=[];let rowCount=0;
 for(const t of names){
  const a=tables[t],h=headers[t];if(!a||!Array.isArray(a.header)||!equal(a.header,h)||!Array.isArray(a.rows)||a.rows.length>10000)throw Error("INVALID_MASTER_HEADER_OR_SHAPE");
  for(let i=0;i<a.rows.length;i++){
   const row=a.rows[i];if(!Array.isArray(row)||row.length!==h.length||++rowCount>10000)throw Error("INVALID_MASTER_HEADER_OR_SHAPE");
   const d=indexed.get(t+":"+i);if(!d)throw Error("UNMAPPED_MASTER_ROW");indexed.delete(t+":"+i);
   const date=day(row[dateColumn(source,t)]),col=idColumn(source,t),raw=col===null?null:row[col];
   if((col!==null&&!rawId(raw))||row.some(x=>typeof x==="string"&&x===d.key))throw Error("INVALID_OR_RAW_EVENT_KEY");
   if(date.slice(0,7)!==c.month&&!(source==="amazon"&&t==="returns"))throw Error("MASTER_MONTH_MISMATCH");
   if(source==="dining"||source==="uber"){if(row[1]!==Number(date.slice(0,4))||row[2]!==Number(date.slice(5,7)))throw Error("MASTER_MONTH_MISMATCH")}
   if(source==="kobo"&&t==="items"&&row[1]!==Number(date.slice(0,4)))throw Error("MASTER_MONTH_MISMATCH");
   const reference=(source==="amazon"&&t==="returns")||(source==="kobo"&&t==="groups")||(source==="uber"&&d.kind==="refund_record");
   if(reference&&!(source==="amazon"?["return_reference","return_unresolved"].includes(d.kind):source==="kobo"?d.kind==="group_summary":d.kind==="refund_record"))throw Error("INVALID_REFERENCE_DECISION");
   const event=reference?null:normalizeMasterEvent(source,{key:d.key,kind:d.kind});
   if(source==="amazon"&&t==="official"&&(!rawId(row[2])||!integer(row[4])||row[4]===0))throw Error("INVALID_AMAZON_LINE");
   if(source==="dining"&&t==="food"&&d.kind==="non_food")throw Error("FOOD_VIEW_CONFLICT");
   items.push({table:t,day:date,raw:raw as string|null,row,decision:d,event});
  }
 }
 if(indexed.size)throw Error("UNUSED_MASTER_DECISION");
 const events=new Map<string,Evidence>(),rawToKey=new Map<string,string>(),keyToRaw=new Map<string,string>(),official=new Set<string>();
 for(const e of items)if(source==="amazon"&&e.table==="official")official.add(e.raw!);
 const ordered=source==="amazon"?[...items.filter(e=>e.table==="official"),...items.filter(e=>e.table!=="official")]:items;
 for(const e of ordered){
  if(!e.event)continue;
  const k=e.decision.key;
  if(source==="amazon"||source==="rakuten"){
   const raw=e.raw!;if((rawToKey.has(raw)&&rawToKey.get(raw)!==k)||(keyToRaw.has(k)&&keyToRaw.get(k)!==raw))throw Error("ORDER_IDENTITY_CONFLICT");
   rawToKey.set(raw,k);keyToRaw.set(k,raw);
  }
  if(source==="amazon"&&e.table==="mail"&&official.has(e.raw!)){
   const p=events.get(k);if(!p||p.day!==e.day)throw Error("ORDER_DATE_CONFLICT");
   // Official status wins, but conflicting evidence cannot silently certify complete.
   if(p.event!.status!==e.event.status)throw Error("ORDER_STATUS_CONFLICT");continue;
  }
  const prior=events.get(k);
  if(prior){
   if(prior.day!==e.day||!equal(prior.event,e.event))throw Error("EVENT_IDENTITY_CONFLICT");
   // Kobo identical titles may be separate items; distinct occurrence keys are required.
   if(source==="kobo"&&(prior.raw!==e.raw||!equal(prior.row,e.row)))throw Error("ITEM_IDENTITY_CONFLICT");
   if(source==="golf"&&!equal(prior.row,e.row))throw Error("ROUND_IDENTITY_CONFLICT");
   if(source==="travel"&&!equal(prior.row.slice(2,10),e.row.slice(2,10)))throw Error("SEGMENT_IDENTITY_CONFLICT");
   if(source==="dining"&&prior.row[3]!==e.row[3])throw Error("VISIT_IDENTITY_CONFLICT");
   if(source==="uber"&&prior.row[3]!==e.row[3])throw Error("ORDER_IDENTITY_CONFLICT");
   continue;
  }
  events.set(k,e);
 }
 if(source==="amazon")for(const e of items.filter(e=>e.table==="returns")){
  const k=rawToKey.get(e.raw!);if(!k||k!==e.decision.key)throw Error("UNLINKED_RETURN");
  if(e.decision.kind==="return_unresolved")throw Error("UNRESOLVED_RETURN");
 }
 if(source==="uber")for(const e of items.filter(e=>e.decision.kind==="refund_record")){
  if(!events.has(e.decision.key))throw Error("UNLINKED_REFUND");
 }
 if(source==="kobo"){
  const groups=new Map<string,Evidence>();
  for(const e of items.filter(e=>e.table==="groups")){
   if(groups.has(e.raw!)||events.has(e.decision.key)||!integer(e.row[2])||!integer(e.row[3])||!integer(e.row[4])||e.row[2]!==e.row[3]+e.row[4])throw Error("INVALID_KOBO_GROUP");
   groups.set(e.raw!,e);
  }
  for(const e of events.values())if(!groups.has(e.raw!)||groups.get(e.raw!)!.day!==e.day)throw Error("UNLINKED_KOBO_ITEM");
  for(const [id,g] of groups){const n=[...events.values()].filter(e=>e.raw===id&&e.event!.status!=="excluded").length;if(n!==g.row[2])throw Error("KOBO_COUNT_MISMATCH")}
 }
 const rows=[...events.values()].map(e=>e.event!);const confirmed=rows.filter(r=>r.status==="confirmed").length,pending=rows.filter(r=>r.status==="pending").length;
 if(c.coverage==="complete"&&(pending!==0||c.expectedCount===null||confirmed!==c.expectedCount))throw Error("COUNT_NOT_RECONCILED");
 const metric=Object.keys(LC_REGISTRY[source])[0];
 const observation:MasterObservation={source,month:c.month,sourceRevision:c.sourceRevision,expectedRevision:c.expectedRevision,sourceAsOf:c.sourceAsOf,metrics:[{metric,coverage:c.coverage,definitionVersion:c.definitionVersion}],rows};
 return {projection:await projectMasterObservation(observation,asOf,now),reconciliation:{confirmed,pending,excluded:rows.length-confirmed-pending,expected:c.expectedCount}};
}

import {normalizeMasterEvent,projectMasterObservation,type MasterObservation,type NormalizedRow} from "./life-capital-source-adapters";
export const HOUSEHOLD_HEADERS=["計算対象","日付","内容","金額（円）","保有金融機関","大項目","中項目","メモ","振替","ID","元ファイル","年月","年","データ精度","収入額","記録上の資金流出額","現金引出フラグ","現金引出額","現金補正加算額","現金補正支出参考","JCB分析補正額","分析用資金流出額","JCB照合メモ"] as const;
export const HOUSEHOLD_MONTH_HEADERS=["年月","収入","記録上の資金流出","現金引出","現金補正加算","現金補正支出参考","収支（記録ベース）","収支（現金補正参考）","現金引出/収入","データ精度","分析上の扱い","JCB補正","補正後資金流出","補正後収支"] as const;
export const ATTENDANCE_HEADERS=["","No.","対象年月","年","月","出勤日数","休出","遅刻","早退","有休(日)","有休(時)","特休(日)","特休(時)","欠勤","代休","平日時間外","所定休日","法定休日","深夜割増1","深夜割増2","総残業","総労働","総労働(10進数h)"] as const;
type Table=Readonly<{header:readonly unknown[];rows:readonly (readonly unknown[])[]}>;
type Context=Readonly<{month:string;sourceRevision:number;expectedRevision:number;sourceAsOf:string;coverage:"complete"|"partial"|"unknown";definitionVersion:string}>;
type Decision=Readonly<{id:string;key:string;kind:"reconciled_outflow"|"transfer"|"atm_withdrawal"|"forecast"|"settlement_duplicate"|"unreconciled";classification?:NormalizedRow["classification"]}>;
function validate(t:Table,expected:readonly string[]){
 if(!t||!Array.isArray(t.header)||t.header.length!==expected.length||expected.some((v,i)=>t.header[i]!==v)||!Array.isArray(t.rows)||t.rows.length>10000||t.rows.some(r=>!Array.isArray(r)||r.length!==expected.length))throw Error("INVALID_MASTER_HEADER_OR_SHAPE");
}
const opaque=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(v);
const int=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v);
const sum=(a:number,b:number)=>{const n=a+b;if(!Number.isSafeInteger(n))throw Error("OUTFLOW_OVERFLOW");return n};
function monthOf(v:unknown){
 if(typeof v!=="string"||!/^20\d\d-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.test(v))throw Error("INVALID_MASTER_DATE");
 if(v.length===10&&new Date(v+"T00:00:00.000Z").toISOString().slice(0,10)!==v)throw Error("INVALID_MASTER_DATE");
 return v.slice(0,7);
}
function observation(c:Context,source:MasterObservation["source"],metrics:MasterObservation["metrics"],rows:readonly NormalizedRow[]):MasterObservation{
 return {source,month:c.month,sourceRevision:c.sourceRevision,expectedRevision:c.expectedRevision,sourceAsOf:c.sourceAsOf,metrics,rows};
}
/** The caller establishes reconciliation authority, raw ID mapping and source coverage. No network or master write. */
export async function extractHousehold(detail:Table,monthly:Table,decisions:readonly Decision[],c:Context,asOf:string,now:string){
 validate(detail,HOUSEHOLD_HEADERS);validate(monthly,HOUSEHOLD_MONTH_HEADERS);
 if(decisions.length>10000)throw Error("MASTER_TOO_LARGE");
 const byId=new Map<string,Decision>(),keys=new Set<string>();
 for(const d of decisions){if(!d||typeof d.id!=="string"||!d.id||!opaque(d.key)||d.id===d.key||byId.has(d.id)||keys.has(d.key))throw Error("AMBIGUOUS_MASTER_ID");byId.set(d.id,d);keys.add(d.key)}
 const seen=new Map<string,NormalizedRow>(),signatures=new Map<string,string>();let total=0;
 for(const r of detail.rows){
  if(typeof r[1]!=="string"||r[1].length!==10)throw Error("INVALID_MASTER_DATE");
  if(monthOf(r[1])!==c.month)continue;
  if(r[11]!==c.month||typeof r[9]!=="string"||!r[9])throw Error("INVALID_MASTER_ID_OR_MONTH");
  const d=byId.get(r[9]);if(!d)throw Error("UNMAPPED_MASTER_ID");
  const v=r[21];if(!int(v)||v<0)throw Error("UNRESOLVED_SIGNED_OUTFLOW");
  if(d.kind==="reconciled_outflow"&&(r[0]!==1||r[8]!==0))throw Error("UNRECONCILED_FLAGS");
  if(d.kind!=="reconciled_outflow"&&(d.classification!==undefined||(d.kind!=="unreconciled"&&v!==0)))throw Error("UNRECONCILED_EXCLUSION");
  const event=normalizeMasterEvent("household",d.kind==="reconciled_outflow"?{key:d.key,kind:d.kind,yen:v,...(d.classification?{classification:d.classification}:{})}:{key:d.key,kind:d.kind});
  const signature=JSON.stringify([r[0],r[1],r[8],r[11],v,event]);
  const prior=seen.get(d.key);if(prior){if(signatures.get(d.key)!==signature)throw Error("MASTER_ROW_CONFLICT");continue}
  signatures.set(d.key,signature);seen.set(d.key,event);if(event.status==="confirmed")total=sum(total,v);
 }
 const matching=monthly.rows.filter(r=>{if(typeof r[0]!=="string"||r[0].length!==7)throw Error("INVALID_MASTER_DATE");return monthOf(r[0])===c.month});
 if(matching.length>1)throw Error("AMBIGUOUS_MONTH_TOTAL");
 const target=matching[0]?.[12];
 if(target!==undefined&&(!int(target)||target<0))throw Error("UNRESOLVED_SIGNED_TOTAL");
 const rows=[...seen.values()],pending=rows.some(r=>r.status==="pending");
 if(c.coverage==="complete"&&(pending||target===undefined||target!==total))throw Error("MONTH_NOT_RECONCILED");
 const projection=await projectMasterObservation(observation(c,"household",[{metric:"outflow_yen",coverage:c.coverage,definitionVersion:c.definitionVersion}],rows),asOf,now);
 return {projection,reconciliation:{observed:total,expected:target??null,difference:typeof target==="number"?total-target:null,pending:rows.filter(r=>r.status==="pending").length}};
}
/** Canonical month/value arrays only; no implicit Excel format conversion or inferred leave. */
export async function extractAttendance(table:Table,c:Context,asOf:string,now:string,regime:string,confirmedNoWork:boolean){
 validate(table,ATTENDANCE_HEADERS);
 const matches=table.rows.filter(r=>{if(typeof r[2]!=="string"||r[2].length!==7)throw Error("INVALID_MASTER_DATE");return monthOf(r[2])===c.month});
 if(matches.length>1||(!/^[A-Za-z0-9_-]{1,80}$/.test(regime)))throw Error("AMBIGUOUS_ATTENDANCE");
 const r=matches[0],rows:NormalizedRow[]=[];
 if(r&&(r[3]!==Number(c.month.slice(0,4))||r[4]!==Number(c.month.slice(5))))throw Error("ATTENDANCE_MONTH_MISMATCH");
 for(const [metric,index] of [["work_minutes",21],["overtime_minutes",20]] as const){
  const key="att_"+c.month+"_"+metric;
  const v=r?.[index],decimal=metric==="work_minutes"?r?.[22]:undefined;
  if(v===undefined||v===null||v===""){
   if(decimal!==undefined&&decimal!==null&&decimal!==""&&(!confirmedNoWork||decimal!==0))throw Error("WORK_TIME_MISMATCH");
   if(confirmedNoWork)rows.push(normalizeMasterEvent("attendance",{key,metric,kind:"confirmed_no_work"}));
   else rows.push(normalizeMasterEvent("attendance",{key,metric,kind:"unverified"}));
  }else{
   if(confirmedNoWork&&(!/^0+:00$/.test(String(v))))throw Error("NO_WORK_CONFLICT");
   rows.push(normalizeMasterEvent("attendance",{key,metric,kind:"confirmed_month",clock:v,...(decimal===undefined||decimal===null||decimal===""?{}:{decimal})}));
  }
 }
 return projectMasterObservation(observation(c,"attendance",[{metric:"work_minutes",coverage:c.coverage,definitionVersion:c.definitionVersion},{metric:"overtime_minutes",coverage:c.coverage,definitionVersion:c.definitionVersion,regime}],rows),asOf,now);
}

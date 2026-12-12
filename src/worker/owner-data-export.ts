// Owner-only migration archive. Deliberately not a DB/authentication backup.
export type ArchiveDb={prepare(sql:string):{bind(...args:unknown[]):unknown};batch?(statements:unknown[]):Promise<unknown[]>};
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const fail=(error:string,status:number)=>Response.json({error},{status,headers});
const TABLE_MAX=5000,TOTAL_MAX=20000,BYTE_MAX=8*1024*1024;
// Fixed projections prevent future schema columns from being implicitly exposed.
// Child audit rows without an owner column are scoped through their parent.
const tables:readonly (readonly [string,string,string,string?])[]=[
 ["body_measurements","id,measured_at,source_timezone,weight_kg,body_fat_pct,skeletal_muscle_pct,bmi,visceral_fat_level,bone_mass_kg,basal_metabolism_kcal,source_id,source_row_key,source_kind,anomaly_flag,import_job_id","measured_at,id"],
 ["activity_daily","id,local_day,steps,distance_m,source_id,source_row_key,import_job_id","local_day,id"],
 ["lifestyle_days","local_day,drinking_presence,drink_cups,lunch_kind,dinner_kind,late_meal,steps,source_id,source_row_key,import_job_id","local_day,source_id"],
 ["outings","id,local_day,category,enjoyment,source_id,source_row_key","local_day,id"],
 ["drink_entries","id,outing_id,observed_at,drink_kind,drink_variant,size_label,alcohol,cups,volume_ml,abv_pct,source_id,source_row_key","observed_at,id"],
 ["analysis_periods","id,starts_on,ends_on,method_version,coverage,summary_json","starts_on,id"],
 ["behavior_hypotheses","id,statement,support_text,counterevidence_text,unknown_text,status,created_at","created_at,id"],
 ["behavior_experiments","id,hypothesis_id,starts_on,ends_on,target_action,baseline_text,outcome_text,user_decision","starts_on,id"],
 ["drink_day_batches","operation_id,local_day,revision,state,source_id,recorded_at,candidate_json,expected_rows","local_day,revision"],
 ["drink_day_batch_rows","operation_id,kind,cups,volume_ml,abv_pct","operation_id,kind"],
 ["drink_day_amendments","operation_id,target_id,local_day,revision,action,reason,request_json,before_json,after_json,recorded_at","local_day,target_id,revision"],
 ["drink_day_optional_details","local_day,revision,purposes_json,plan_json,mood_before,mood_after,control_rating,hangover,next_day_impact,memo","local_day"],
 ["drink_day_optional_receipts","operation_id,local_day,revision,recorded_at","local_day,revision"],
 ["life_capital_ledger","batch_id,source,local_month,revision,source_revision,metrics_json,provenance_json,compact_json","local_month,source,revision"],
 ["life_capital_personal_records","kind,period,record_id,revision,value_json,updated_at","kind,period,record_id"],
 ["life_capital_personal_receipts","operation_id,kind,period,record_id,revision,recorded_at","kind,period,record_id,revision"],
 ["import_jobs","id,source_type,source_id,status,started_at,completed_at","started_at,id"],
 ["import_row_audit","id,import_job_id,source_row_number,source_row_key,result,error_code","import_job_id,source_row_number","import_job_id IN (SELECT id FROM import_jobs WHERE owner_id=?)"],
 ["import_job_target_manifest","import_job_id,expected_source_rows,expected_target_rows,contract_version","import_job_id","import_job_id IN (SELECT id FROM import_jobs WHERE owner_id=?)"],
 ["import_target_audit","id,import_job_id,source_row_number,target_type,result,error_code","import_job_id,source_row_number,target_type","import_job_id IN (SELECT id FROM import_jobs WHERE owner_id=?)"],
 ["eclear_enrichment_jobs","id,contract_version,inserted_measurements,enriched_measurements,enriched_cells,created_at","created_at,id"],
 ["eclear_enrichment_row_audit","id,job_id,source_row_number,measurement_id,result,changed_cells","job_id,source_row_number","job_id IN (SELECT id FROM eclear_enrichment_jobs WHERE owner_id=?)"],
 ["eclear_enrichment_cell_audit","measurement_id,field_name,job_id,old_value,new_value","measurement_id,field_name"],
 ["step_image_receipts","operation_id,contract_version,confirmed_at,expected_rows,inserted,skipped","confirmed_at,operation_id"],
 ["step_image_receipt_rows","operation_id,local_day,steps,decision,reason,reference_kind,reference_id,reference_source","operation_id,local_day"],
];
type Row=Record<string,unknown>;
type BatchResult={success?:boolean;results?:unknown[]};
export async function handleOwnerArchive(req:Request,db:ArchiveDb,owner:string,passkey:boolean):Promise<Response>{
 const url=new URL(req.url),q=url.searchParams;
 if(owner!=="owner"||!passkey||req.headers.get("Sec-Fetch-Site")!=="same-origin"||
   req.headers.get("X-Life-Log-Intent")!=="owner-export-v1"||
   (req.headers.has("Origin")&&req.headers.get("Origin")!==url.origin))return fail("OWNER_EXPORT_FORBIDDEN",403);
 if(req.method!=="GET")return fail("METHOD",405);
 if(url.pathname!=="/api/mvp/export"||[...q.keys()].length!==1||q.get("format")!=="archive")return fail("FORMAT",400);
 if(!db.batch)return fail("ARCHIVE_UNAVAILABLE",503);
 try{
  // D1 batch is transactional: one consistent read, no writes or retries.
  const results=await db.batch(tables.map(([table,columns,order,scope])=>
    db.prepare("SELECT "+columns+" FROM "+table+" WHERE "+(scope??"owner_id=?")+" ORDER BY "+order+" LIMIT "+(TABLE_MAX+1)).bind(owner)));
  if(!Array.isArray(results)||results.length!==tables.length)return fail("ARCHIVE_INCOMPLETE",503);
  let totalRows=0;
  const sections:Record<string,{count:number;rows:Row[]}>={};
  for(let i=0;i<tables.length;i++){
   const [table,columns]=tables[i],result=results[i] as BatchResult|undefined;
   if(!result||result.success===false||!Array.isArray(result.results))return fail("ARCHIVE_INCOMPLETE",503);
   const rows=result.results;totalRows+=rows.length;
   if(rows.length>TABLE_MAX||totalRows>TOTAL_MAX)return fail("ARCHIVE_LIMIT",422);
   const fields=columns.split(",");
   if(rows.some(row=>!row||typeof row!=="object"||Array.isArray(row)||Object.keys(row).length!==fields.length||
     fields.some(field=>!Object.prototype.hasOwnProperty.call(row,field))))return fail("ARCHIVE_INCOMPLETE",503);
   sections[table]={count:rows.length,rows:rows as Row[]};
  }
  const exportedAt=new Date().toISOString();
  const data=JSON.stringify({format:"life-log-owner-archive-v1",exportedAt,timezone:"Asia/Tokyo",complete:true,totalRows,
   scope:"retained owner business data and selected source audit metadata; not a full DB backup",
   exclusions:["auth/session/credentials","owner identity table","cryptographic hashes, salts and fingerprints",
    "sync control and temporary assertions","records no longer retained","code-only built-in defaults"],tables:sections});
  if(new TextEncoder().encode(data).length>BYTE_MAX)return fail("ARCHIVE_LIMIT",422);
  return new Response(data,{headers:{...headers,"Content-Type":"application/json; charset=utf-8",
   "Content-Disposition":'attachment; filename="life-log-owner-archive-'+exportedAt.slice(0,10)+'.json"'}});
 }catch{return fail("ARCHIVE_UNAVAILABLE",503);}
}

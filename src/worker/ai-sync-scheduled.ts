/**
 * Phase B3: unregistered scheduled-only READ snapshot pipeline.
 * Explicitly injected D1, OAuth and Sheet transport: there is no fetch handler,
 * Worker entrypoint, Cron registration, real Google call or D1 write here.
 * HTTP status and a same-Sheet digest never establish trusted D1 provenance.
 */
import {projectAiReadSnapshot,type AiReadDb,type AiReadOptions} from "./ai-read-model";
import {
  buildAtomicBatch,prepareSheetSnapshot,verifyReadSnapshot,initialDailyWindow,INITIAL_DAILY_PROFILE,
  type AtomicBatch,type Layout,type SheetReader,type Verified
} from "./ai-sheet-snapshot";
import {
  requestSyntheticGoogleToken,type ServiceIdentity,type TokenTransport
} from "./ai-google-auth";

export const SHEETS_BATCH_ENDPOINT="https://sheets.googleapis.com/v4/spreadsheets/" as const;
export type SheetSubmit = {
  endpoint:string;authorization:string;body:AtomicBatch;timeoutMs:number;
};
export interface InjectedSheetGateway {
  /** Trusted adapter must positively distinguish a provisioned empty workbook. */
  probe():Promise<"empty"|"occupied"|"unknown">;
  reader:SheetReader;
  /** No default HTTP transport exists; tests inject this explicitly. */
  submit(request:SheetSubmit):Promise<{status:number}>;
}
export type SyncLimits={
  maxCpuMs?:number;maxSubrequests?:number;maxBytes?:number;
  maxAttempts?:number;requestTimeoutMs?:number;
};
export type ScheduledReadContext={
  db:AiReadDb;trustedOwner:string;options:AiReadOptions;
  /** Explicit synthetic A2 policy; omitted retains generic test-only range support. */
  profile?:typeof INITIAL_DAILY_PROFILE;
  /** This must come from a future trusted binding, NEVER a Sheet cell. */
  spreadsheetId:string;layout:Layout;identity:ServiceIdentity;
  tokenTransport:TokenTransport;sheet:InjectedSheetGateway;
  /** In B3 this is an *injected synthetic* CPU counter, not Workers Free proof. */
  cpuMeter?:{usedMs():number};
  /** Only the dedicated, unregistered DO runtime may select platform enforcement. */
  cpuPolicy?:"platform-durable-object";
  /** Synthetic caller supplies a no-network/non-timer backoff sink. */
  pause:(milliseconds:number)=>Promise<void>;
  trustedNowMs:number;limits?:SyncLimits;
};
export type SyncStatus="sheet_copy_verified"|"already"|"rejected"|"unknown";
export type SyncReport={
  status:SyncStatus;reason:string;
  generationId:string|null;digest:string|null;
  payloadBytes:number;subrequests:number;cpuSampleMs:number|null;
  authority:"sheet-copy-only";cpuEvidence:"injected-synthetic-only"|"platform-enforced-unmeasured";
};
type Effective={
  cpu:number;requests:number;bytes:number;attempts:number;timeout:number;
};
function caps(partial:SyncLimits={}):Effective{
  const cpu=partial.maxCpuMs??10,requests=partial.maxSubrequests??50;
  const bytes=partial.maxBytes??2_000_000,attempts=partial.maxAttempts??3;
  const timeout=partial.requestTimeoutMs??10_000;
  if(!Number.isFinite(cpu)||cpu<=0||cpu>10||
    !Number.isSafeInteger(requests)||requests<15||requests>50||
    !Number.isSafeInteger(bytes)||bytes<1024||bytes>2_000_000||
    !Number.isSafeInteger(attempts)||attempts<1||attempts>3||
    !Number.isSafeInteger(timeout)||timeout<100||timeout>180_000)
    throw Error("INVALID_RESOURCE_CAPS");
  return {cpu,requests,bytes,attempts,timeout};
}
const maxCellChars=50_000; // Conservative B3 preflight; native API acceptance is unverified.
function checkCells(body:AtomicBatch):void{
  if(body.requests.length!==7)throw Error("INVALID_BATCH_REQUESTS");
  for(const request of body.requests){
    if(request.updateCells.fields!=="userEnteredValue")throw Error("UNSAFE_FIELDS");
    for(const row of request.updateCells.rows){
      for(const cell of row.values){
        const string=cell.userEnteredValue?.stringValue;
        if(string!==undefined&&string.length>maxCellChars)
          throw Error("CELL_LENGTH_BUDGET");
      }
    }
  }
}
const platform=(c:ScheduledReadContext)=>c?.cpuPolicy==="platform-durable-object";
const validCpu=(c:ScheduledReadContext)=>platform(c)?c.cpuMeter===undefined&&c.limits?.maxCpuMs===undefined:c.cpuPolicy===undefined&&typeof c.cpuMeter?.usedMs==="function";
const cpuFields=(c:ScheduledReadContext,used:number):Pick<SyncReport,"cpuSampleMs"|"cpuEvidence">=>platform(c)?{cpuSampleMs:null,cpuEvidence:"platform-enforced-unmeasured"}:{cpuSampleMs:used,cpuEvidence:"injected-synthetic-only"};
const empty=(reason:string):SyncReport=>({
  status:"rejected",reason,generationId:null,digest:null,payloadBytes:0,
  subrequests:0,cpuSampleMs:0,authority:"sheet-copy-only",
  cpuEvidence:"injected-synthetic-only"
});
/**
 * Returns a synthetic-only confidence marker, never "D1 successfully synced".
 * All provider calls below are to mandatory caller-supplied fakes.
 */
export async function scheduled(context:ScheduledReadContext):Promise<SyncReport>{
  if(platform(context))return {...empty("PLATFORM_RUNTIME_REQUIRED"),...cpuFields(context,0)};
  return runScheduled(context);
}
type StrictSubmit = (intent:OperationalIntent)=>Promise<void>;
async function runScheduled(context:ScheduledReadContext,beforeSubmit?:StrictSubmit):Promise<SyncReport>{
  let n=0,bytes=0,used=0,generation:string|null=null,digest:string|null=null;
  // Anchor a verified starting state; after a 429 never overwrite a third-party generation.
  let baseline:{generation:string;digest:string}|null=null;
  let limits:Effective;
  try{
    limits=caps(context.limits);
    if(!context||!context.db||!context.sheet||!context.tokenTransport||
      typeof context.pause!=="function"||!validCpu(context)||
      !Number.isSafeInteger(context.trustedNowMs)||
      context.trustedNowMs<Date.UTC(2020,0,1)||
      context.trustedNowMs>=Date.UTC(2100,0,1)||
      !/^[A-Za-z0-9_-]{20,128}$/u.test(context.spreadsheetId)||
      !context.trustedOwner||context.trustedOwner.length>256||
      /\s/u.test(context.trustedOwner)||
      !context.options||typeof context.options.generatedAtUtc!=="string")
      return {...empty("INVALID_SCHEDULED_CONTEXT"),...cpuFields(context,0)};
  }catch{return {...empty("INVALID_SCHEDULED_CONTEXT"),...cpuFields(context,0)};}
  const trustedNowMs=context.trustedNowMs;
  const profile=context.profile;
  const nowUtc=new Date(trustedNowMs).toISOString();
  let options=context.options;
  if(profile!==undefined){
    if(profile!==INITIAL_DAILY_PROFILE)return {...empty("INVALID_COVERAGE_PROFILE"),...cpuFields(context,0)};
    const range=initialDailyWindow(trustedNowMs);
    if(options.from!==range.from||options.to!==range.to||
       options.generatedAtUtc!==nowUtc)return {...empty("INVALID_DAILY_WINDOW"),...cpuFields(context,0)};
    options={...range,generatedAtUtc:nowUtc,generationId:options.generationId};
  }
  const verify=()=>verifyReadSnapshot(context.sheet.reader,nowUtc,undefined,profile);
  const usableBaseline=(seen:Verified)=>seen.consistency==="consistent"||
    (profile===INITIAL_DAILY_PROFILE&&seen.reason==="COVERAGE_LAGGING"&&
     seen.coverageStatus==="lagging"&&seen.freshness==="claimed_fresh"&&
     seen.generation_id!==null&&seen.generation_digest!==null);
  const result=(status:SyncStatus,reason:string):SyncReport=>({
    status,reason,generationId:generation,digest:status==="sheet_copy_verified"||
      status==="already"?digest:null,payloadBytes:bytes,subrequests:n,
    ...cpuFields(context,used),authority:"sheet-copy-only"
  });
  const charge=(count:number)=>{
    if(n+count>limits.requests)throw Error("SUBREQUEST_BUDGET");
    n+=count;
  };
  const reserve=(count:number)=>{
    if(n+count>limits.requests)throw Error("SUBREQUEST_BUDGET");
  };
  const checkCpu=()=>{
    if(platform(context))return used;
    const measured=context.cpuMeter!.usedMs();
    if(!Number.isFinite(measured)||measured<0||measured<used)
      throw Error("INVALID_CPU_METER");
    used=measured;
    if(used>limits.cpu)throw Error("CPU_BUDGET");
  };
  try{
    checkCpu();
    // Conservative accounting: 4 owner-scoped D1 queries in a single batch.
    charge(4);
    const source=await projectAiReadSnapshot(context.db,context.trustedOwner,options);
    generation=source.generation_id;digest=source.generation_digest;
    checkCpu();
    const prepared=await prepareSheetSnapshot(source);
    const request=buildAtomicBatch(prepared,context.layout,limits.bytes);
    bytes=request.bytes;
    checkCells(request.body);
    checkCpu();
    if(Date.parse(source.generated_at_utc)>trustedNowMs+60_000)
      return result("rejected","FUTURE_SOURCE_TIME");
    charge(1);
    const current=await context.sheet.probe();
    if(current==="unknown")return result("rejected","UNKNOWN_WORKBOOK_STATE");
    if(current==="occupied"){
      charge(8); // B2 verifies Meta twice + five Read_* + Sync_Status.
      const before=await verify();
      if(!usableBaseline(before))return result("rejected","UNVERIFIED_PREVIOUS_COPY");
      if(before.generation_id===generation){
        return result(before.generation_digest===digest?"already":"rejected",
          before.generation_digest===digest?"SAME_GENERATION_DIGEST":"GENERATION_COLLISION");
      }
      if(profile===INITIAL_DAILY_PROFILE&&before.coverageStatus==="matches")
        return result("rejected","DAILY_WINDOW_ALREADY_PUBLISHED");
      baseline={generation:before.generation_id!,digest:before.generation_digest!};
    }else if(current!=="empty")return result("rejected","INVALID_WORKBOOK_STATE");
    checkCpu();
    charge(1); // OAuth endpoint (in B3 replaced by injected fake).
    let token:string;
    try{
      const ephemeral=await requestSyntheticGoogleToken(
        context.identity,context.tokenTransport,trustedNowMs);
      token=ephemeral.accessToken;
      if(ephemeral.expiresAtMs<=trustedNowMs+60_000)
        return result("rejected","SHORT_LIVED_TOKEN");
    }catch(e){
      const reason=e instanceof Error?e.message:"TOKEN_EXCHANGE_UNKNOWN";
      return result("rejected",[
        "INVALID_SERVICE_IDENTITY","INVALID_SIGNING_KEY","INVALID_AUTH_TIME",
        "SERVICE_SIGNING_FAILED","TOKEN_TRANSPORT_REQUIRED","TOKEN_DENIED",
        "TOKEN_RATE_LIMITED","TOKEN_EXCHANGE_UNKNOWN","INVALID_TOKEN_RESPONSE"
      ].includes(reason)?reason:"TOKEN_EXCHANGE_UNKNOWN");
    }
    checkCpu();
    const endpoint=SHEETS_BATCH_ENDPOINT+context.spreadsheetId+":batchUpdate";
    for(let attempt=1;attempt<=limits.attempts;attempt++){
      // Reserve the largest branch BEFORE any possible write:
      // one POST + one 429 state probe + eight verification reads.
      try{
        reserve(10);
        checkCpu();
      }catch(e){
        // A previous POST may have applied even when the response was 429.
        // Never describe an unverified retry-budget stop as a clean rejection.
        if(attempt>1)return result("unknown","RETRY_PREFLIGHT_UNKNOWN");
        throw e;
      }
      if(beforeSubmit){
        // Commit exact intent before crossing the transport boundary.
        try{
          await beforeSubmit({generationId:source.generation_id,digest:source.generation_digest,
            from:source.coverage_from_jst,to:source.coverage_to_jst,generatedAtUtc:source.generated_at_utc,
            prior:baseline});
          checkCpu();
        }catch{return result("unknown","INTENT_OR_CPU_UNKNOWN");}
      }
      charge(1);
      let response:{status:number};
      try{
        response=await context.sheet.submit({
          endpoint,authorization:"Bearer "+token,body:request.body,timeoutMs:limits.timeout
        });
      }catch{
        // The HTTP acknowledgement may have been lost after application.
        return result("unknown","SHEETS_RESPONSE_UNKNOWN");
      }
      // A CPU overrun *after* a possible write cannot be reported as "rejected".
      try{checkCpu();}catch{return result("unknown","CPU_AFTER_SUBMIT_UNKNOWN");}
      if(response?.status===200){
        charge(8);
        const seen=await verify();
        try{checkCpu();}catch{return result("unknown","CPU_AFTER_SUBMIT_UNKNOWN");}
        if(seen.consistency==="consistent"&&seen.generation_id===generation&&
          seen.generation_digest===digest)
          return result("sheet_copy_verified","SHEET_INTERNAL_CONSISTENCY_ONLY");
        return result("unknown","UNVERIFIED_POST_WRITE");
      }
      // Operational profile never retries after a possible POST, even on 429.
      if(beforeSubmit)return result("unknown","OPERATIONAL_SUBMIT_UNKNOWN");
      if(response?.status===401||response?.status===403)
        return result("rejected","SHEETS_ACCESS_DENIED");
      if(response?.status===429){
        // A 429 may race with publication. Re-read before any second attempt.
        charge(1);
        const state=await context.sheet.probe();
        if(state==="unknown")return result("unknown","RATE_LIMIT_UNKNOWN_STATE");
        if(state==="occupied"){
          charge(8);
          const seen=await verify();
          if(!usableBaseline(seen))
            return result("unknown","RATE_LIMIT_UNVERIFIED_COPY");
          if(seen.generation_id===generation)
            return result(seen.consistency==="consistent"&&seen.generation_digest===digest?"sheet_copy_verified":"rejected",
              seen.consistency==="consistent"&&seen.generation_digest===digest?
                "SHEET_INTERNAL_CONSISTENCY_ONLY":"GENERATION_COLLISION");
          // A new or altered third-party snapshot between probe and retry is not ours.
          if(!baseline||seen.generation_id!==baseline.generation||
             seen.generation_digest!==baseline.digest)
            return result("unknown","CONCURRENT_GENERATION_CHANGE");
        }else if(state!=="empty")return result("unknown","RATE_LIMIT_UNKNOWN_STATE");
        else if(baseline)return result("unknown","CONCURRENT_GENERATION_CHANGE");
        try{checkCpu();}catch{return result("unknown","CPU_AFTER_SUBMIT_UNKNOWN");}
        if(attempt===limits.attempts)return result("rejected","RATE_LIMIT_EXHAUSTED");
        const jitter=(generation.charCodeAt(0)*attempt)%50;
        try{await context.pause(200*2**(attempt-1)+jitter);}
        catch{return result("unknown","BACKOFF_INTERRUPTED");}
        // S18: the first post-429 readback occurred BEFORE the asynchronous
        // backoff. Re-probe now, while still able to stop before another POST.
        // This is NOT an atomic provider-side compare-and-set or a lock.
        try{
          charge(1);
          const afterPause=await context.sheet.probe();
          if(afterPause==="unknown")return result("unknown","RATE_LIMIT_UNKNOWN_STATE");
          if(afterPause==="occupied"){
            charge(8);
            const seen=await verify();
            if(!usableBaseline(seen))
              return result("unknown","RATE_LIMIT_UNVERIFIED_COPY");
            if(seen.generation_id===generation)
              return result(seen.consistency==="consistent"&&seen.generation_digest===digest?"sheet_copy_verified":"rejected",
                seen.consistency==="consistent"&&seen.generation_digest===digest?
                  "SHEET_INTERNAL_CONSISTENCY_ONLY":"GENERATION_COLLISION");
            if(!baseline||seen.generation_id!==baseline.generation||
               seen.generation_digest!==baseline.digest)
              return result("unknown","CONCURRENT_GENERATION_CHANGE");
          }else if(afterPause==="empty"){
            if(baseline)return result("unknown","CONCURRENT_GENERATION_CHANGE");
          }else return result("unknown","RATE_LIMIT_UNKNOWN_STATE");
          checkCpu();
        }catch{
          // After a possible publication, a failed re-check is never a rollback.
          return result("unknown","RETRY_PREFLIGHT_UNKNOWN");
        }
        continue;
      }
      // 5xx, timeout, malformed response or response loss: no unsafe retry.
      return result("unknown","SHEETS_RESPONSE_UNKNOWN");
    }
    return result("rejected","ATTEMPT_LIMIT_EXHAUSTED");
  }catch(e){
    const reason=e instanceof Error?e.message:"SYNTHETIC_PIPELINE_ERROR";
    const allowed=[
      "SUBREQUEST_BUDGET","INVALID_CPU_METER","CPU_BUDGET",
      "INVALID_RESOURCE_CAPS","CELL_LENGTH_BUDGET","INVALID_BATCH_REQUESTS",
      "UNSAFE_FIELDS","RECOMMENDED_PAYLOAD_LIMIT","INVALID_SHEET_LAYOUT",
      "SOURCE_DIGEST_MISMATCH","INVALID_SNAPSHOT_RANGE","INVALID_OWNER",
      "INCOMPLETE_D1_READ_BATCH","TOO_MANY_SOURCE_ROWS",
      "INVALID_SOURCE_COUNTS","INCOMPLETE_DAY_COVERAGE:Read_Steps",
      "INCOMPLETE_DAY_COVERAGE:Read_Meals",
      "INCOMPLETE_DAY_COVERAGE:Read_DrinkDays"
    ];
    return result("rejected",allowed.includes(reason)?reason:"SYNTHETIC_PIPELINE_ERROR");
  }
}

/** Unregistered A2 operational boundary. No default coordination implementation. */
export type OperationalIntent={
  generationId:string;digest:string;from:string;to:string;generatedAtUtc:string;
  prior:{generation:string;digest:string}|null;
};
export type OperationalAuthority={
  /** Opaque stable identifier bound by a trusted adapter to this exact owner and target. */
  scopeKey:string;owner:string;spreadsheetId:string;scheduledAtMs:number;
};
export type OperationalRecord={
  scopeKey:string;slot:string;generationId:string;attempt:number;version:number;fence:string;
  phase:"claimed"|"submit-possible"|"verified"|"definitive-no-submit";
  intent:OperationalIntent|null;
};
export type OperationalClaimRequest={
  scopeKey:string;slot:string;mode:"publish"|"reconcile";generationId:string|null;maxAttempts:number;
};
/**
 * Trusted port contract, NOT a runtime adapter. Each operation costs at most one
 * accounted subrequest. Atomically exclude all writers for this target across
 * slots. Publish claims may only start a new slot or a definitive-no-submit
 * attempt within that slot; enforce attempt ceiling and never reuse generation.
 * Reconcile claims must retain prior intent and prove earlier execution drained;
 * expiry alone is insufficient. No release on unknown or uncertain CAS response.
 * Transition is conditional on the whole record/version/fence, increments version
 * by one; only verified or definitive-no-submit may release with drain proof.
 */
export interface OperationalCoordinationPort{
  claim(request:OperationalClaimRequest):Promise<OperationalRecord|null>;
  transition(expected:OperationalRecord,next:OperationalRecord):Promise<boolean>;
}
export type OperationalReport=SyncReport&{
  slot:string|null;currentFreshness:"current"|"historical"|"not_checked";
};
const opaque=/^[A-Za-z0-9_-]{8,80}$/u;
const sha256=/^[a-f0-9]{64}$/u;
const isOpaque=(value:unknown):value is string=>typeof value==="string"&&opaque.test(value);
const isDigest=(value:unknown):value is string=>typeof value==="string"&&sha256.test(value);
export function operationalSlot(scopeKey:string,scheduledAtMs:number):string{
  if(!isOpaque(scopeKey))throw Error("INVALID_OPERATIONAL_SCOPE");
  initialDailyWindow(scheduledAtMs);
  const day=new Date(scheduledAtMs+9*3600000).toISOString().slice(0,10);
  return "a2-ops-v1:"+scopeKey+":"+day;
}
function validIntent(i:OperationalIntent|null,r:OperationalRecord,now:number):i is OperationalIntent{
  if(!i||i.generationId!==r.generationId||!isDigest(i.digest))return false;
  const generated=Date.parse(i.generatedAtUtc);
  try{
    if(generated>now||new Date(generated).toISOString()!==i.generatedAtUtc||
       operationalSlot(r.scopeKey,generated)!==r.slot)return false;
    const range=initialDailyWindow(generated);
    return i.from===range.from&&i.to===range.to&&
      (i.prior===null||!!i.prior&&isOpaque(i.prior.generation)&&isDigest(i.prior.digest));
  }catch{return false;}
}
function exactReadback(seen:Verified,i:OperationalIntent):boolean{
  const c=seen.coverage;
  return seen.consistency==="consistent"&&seen.coverageStatus==="matches"&&
    seen.generation_id===i.generationId&&seen.generation_digest===i.digest&&
    c!==null&&c.from_jst===i.from&&c.to_jst===i.to&&c.data_through_jst===i.to&&
    c.incomplete_day_jst===null&&c.generated_at_utc===i.generatedAtUtc;
}
/**
 * Code-only orchestration. The injected port must supply durable exclusion and
 * intent semantics; an unconfigured caller cannot execute. No stale overwrite.
 */
export async function operationalDaily(context:ScheduledReadContext,authority:OperationalAuthority,
  port:OperationalCoordinationPort|undefined,mode:"publish"|"reconcile"="publish"):Promise<OperationalReport>{
  let slot:string|null=null,coordCalls=0,readCalls=0,used=0;
  let record:OperationalRecord|null=null,possible=false;
  let report:SyncReport|null=null;
  const out=(status:SyncStatus,reason:string,freshness:OperationalReport["currentFreshness"]="not_checked"):OperationalReport=>({
    ...empty(reason),status,reason,slot,currentFreshness:freshness,
    generationId:record?.generationId??null,
    digest:status==="sheet_copy_verified"?record?.intent?.digest??null:null,
    payloadBytes:report?.payloadBytes??0,
    subrequests:coordCalls+readCalls+(report?.subrequests??0),...cpuFields(context,used)
  });
  try{
    if(!context||!authority||!port||typeof port.claim!=="function"||
       typeof port.transition!=="function"||(mode!=="publish"&&mode!=="reconcile")||
       context.profile!==INITIAL_DAILY_PROFILE||
       typeof authority.owner!=="string"||!authority.owner||authority.owner!==context.trustedOwner||
       typeof authority.spreadsheetId!=="string"||authority.spreadsheetId!==context.spreadsheetId||
       !/^[A-Za-z0-9_-]{20,128}$/u.test(context.spreadsheetId)||
       authority.owner.length>256||/\s/u.test(authority.owner)||
       !validCpu(context)||
       !context.sheet||!context.sheet.reader)return out("rejected","INVALID_OPERATIONAL_CONTEXT");
    const now=context.trustedNowMs,range=initialDailyWindow(now);
    slot=operationalSlot(authority.scopeKey,authority.scheduledAtMs);
    if(authority.scheduledAtMs>now||slot!==operationalSlot(authority.scopeKey,now))
      return out("rejected","INVALID_OPERATIONAL_SLOT");
    const gen=mode==="publish"?context.options?.generationId:null;
    if(mode==="publish"&&(!gen||!isOpaque(gen)||context.options.from!==range.from||
       context.options.to!==range.to||context.options.generatedAtUtc!==new Date(now).toISOString()))
      return out("rejected","INVALID_DAILY_WINDOW");
    const limits=caps(context.limits);
    // Claim + intent + final CAS reserved before entering existing B3 budget.
    // Reconcile uses one claim, eight reads and one final CAS.
    const reserved=mode==="publish"?3:2;
    if(limits.requests< (mode==="publish"?15+reserved:8+reserved))
      return out("rejected","SUBREQUEST_BUDGET");
    const checkCpu=()=>{
      if(platform(context))return used;
    const measured=context.cpuMeter!.usedMs();
      if(!Number.isFinite(measured)||measured<used)throw Error("INVALID_CPU_METER");
      used=measured;
      if(used>limits.cpu)throw Error("CPU_BUDGET");
      return used;
    };
    checkCpu();
    coordCalls++;
    const granted=await port.claim({scopeKey:authority.scopeKey,slot,mode,generationId:gen,maxAttempts:limits.attempts});
    if(!granted)return out("rejected","OPERATIONAL_CLAIM_BLOCKED");
    if(granted.scopeKey!==authority.scopeKey||!isOpaque(granted.generationId)||
       !isOpaque(granted.fence)||!Number.isSafeInteger(granted.version)||granted.version<1||
       granted.version>=Number.MAX_SAFE_INTEGER||
       !Number.isSafeInteger(granted.attempt)||granted.attempt<1||granted.attempt>limits.attempts||
       (mode==="publish"&&(granted.slot!==slot||granted.generationId!==gen||
          granted.phase!=="claimed"||granted.intent!==null))||
       (mode==="reconcile"&&(granted.phase!=="submit-possible"||
          !validIntent(granted.intent,granted,now)||granted.slot>slot)))
      return out("unknown","INVALID_COORDINATION_RECORD");
    record={...granted,intent:granted.intent?{...granted.intent,
      prior:granted.intent.prior?{...granted.intent.prior}:null}:null};
    possible=mode==="reconcile";
    const transition=async(phase:OperationalRecord["phase"],intent:OperationalIntent|null)=>{
      if(!record)throw Error("NO_OPERATIONAL_CLAIM");
      checkCpu();
      if(coordCalls+readCalls+(report?.subrequests??0)>=limits.requests)throw Error("SUBREQUEST_BUDGET");
      const next:OperationalRecord={...record,version:record.version+1,phase,intent};
      coordCalls++;
      if(await port.transition(record,next)!==true)throw Error("COORDINATION_TRANSITION_UNKNOWN");
      record=next;
      checkCpu();
    };
    checkCpu();
    if(mode==="reconcile"){
      const intent=record.intent!;
      // Historical reference is used only to validate the exact original copy.
      // It does not relax actual current freshness or authorize any publication.
      readCalls+=8;
      const seen=await verifyReadSnapshot(context.sheet.reader,intent.generatedAtUtc,undefined,INITIAL_DAILY_PROFILE);
      checkCpu();
      if(!exactReadback(seen,intent))return out("unknown","RECONCILIATION_UNVERIFIED");
      await transition("verified",intent);
      const fresh=now-Date.parse(intent.generatedAtUtc)<=36*3600_000&&intent.to===range.to;
      return out("sheet_copy_verified",fresh?"RECONCILED_CURRENT_COPY":"RECONCILED_HISTORICAL_COPY",fresh?"current":"historical");
    }
    const strictContext:ScheduledReadContext={...context,
      limits:{...context.limits,maxSubrequests:limits.requests-reserved},
      ...(platform(context)?{cpuMeter:undefined}:{cpuMeter:{usedMs:checkCpu}})};
    report=await runScheduled(strictContext,async intent=>{
      if(!record||!validIntent(intent,record,now))throw Error("INVALID_OPERATIONAL_INTENT");
      // Even a lost CAS acknowledgement may have persisted the intent.
      possible=true;
      await transition("submit-possible",intent);
    });
    if(possible){
      if(report.status!=="sheet_copy_verified"||record.phase!=="submit-possible"||
         report.generationId!==record.intent?.generationId||report.digest!==record.intent?.digest)
        return out("unknown","OPERATIONAL_SUBMIT_UNRESOLVED");
      await transition("verified",record.intent);
      return out("sheet_copy_verified","OPERATIONAL_COPY_VERIFIED","current");
    }
    // Core stopped before the intent hook: positively no POST was attempted.
    await transition("definitive-no-submit",null);
    return out("rejected",report.status==="already"?"CURRENT_COPY_WITHOUT_OPERATIONAL_INTENT":report.reason);
  }catch{
    // Ambiguous claim/transition or post-submit failure never releases a claim.
    return out(possible||coordCalls>0?"unknown":"rejected","OPERATIONAL_BOUNDARY_STOP");
  }
}

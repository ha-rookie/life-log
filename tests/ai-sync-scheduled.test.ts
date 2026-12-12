import {runHealthReadGoogle} from "../src/worker/ai-health-read-google";
import {beforeAll,describe,expect,it} from "vitest";
import {projectAiReadSnapshot,type AiReadDb,type AiReadOptions} from "../src/worker/ai-read-model";
import {
  FakeSheets,buildAtomicBatch,prepareSheetSnapshot,verifyReadSnapshot,HEADERS,
  initialDailyWindow,INITIAL_DAILY_PROFILE,
  type Prepared,type Layout,type Tab
} from "../src/worker/ai-sheet-snapshot";
import {
  GOOGLE_DRIVE_FILE_SCOPE,GOOGLE_TOKEN_ENDPOINT,type ServiceIdentity,type TokenTransport
} from "../src/worker/ai-google-auth";
import {
  scheduled,SHEETS_BATCH_ENDPOINT,operationalDaily,operationalSlot,
  type InjectedSheetGateway,type SheetSubmit,type ScheduledReadContext,
  type OperationalAuthority,type OperationalCoordinationPort,type OperationalRecord,type OperationalClaimRequest
} from "../src/worker/ai-sync-scheduled";

const NOW=Date.parse("2026-11-25T05:00:00Z");
const OWNER="trusted-synthetic-owner",OTHER="synthetic-other-owner";
const END="2026-11-24",GENERATED="2026-11-25T04:00:00Z";
const date=(offset:number)=>new Date(Date.parse(END+"T00:00:00Z")+
  offset*86400000).toISOString().slice(0,10);
const opts=(days=30,id="synthetic_b3_001"):AiReadOptions=>({
  from:date(-(days-1)),to:END,generatedAtUtc:GENERATED,generationId:id
});
const tabs:Tab[]=[
  "Read_Weight","Read_Steps","Read_Meals","Read_Drinks","Read_DrinkDays",
  "Sync_Status","Meta"
];
const layout=():Layout=>Object.fromEntries(tabs.map((name,i)=>[
  name,{sheetId:i+20,rowCapacity:1100,columnCapacity:20}
])) as Layout;
type DbRecord=Record<string,unknown>;
class SyntheticStatement{
  args:unknown[]=[];
  constructor(readonly sql:string){}
  bind(...args:unknown[]):this{this.args=args;return this;}
  async all<T>():Promise<{results:T[]}>{return {results:[]};}
}
class FakeOwnerD1{
  batches=0;writes=0;
  weights:DbRecord[]=[
    {id:"m1",owner_id:OWNER,measured_at:"2026-11-24T09:00:00+09:00",
      weight_kg:70,source_id:"manual:weight",source_kind:"measured",anomaly_flag:0},
    {id:"e1",owner_id:OWNER,measured_at:"2026-11-24T08:00:00+09:00",
      weight_kg:69.8,source_id:"eclear",source_kind:"measured",anomaly_flag:0},
    {id:"private",owner_id:OTHER,measured_at:"2026-11-24T08:00:00+09:00",
      weight_kg:99,source_id:"eclear",source_kind:"measured",anomaly_flag:0}
  ];
  steps:DbRecord[]=[
    {id:"fit24",owner_id:OWNER,local_day:END,steps:0,source_id:"fit"},
    {id:"manual23",owner_id:OWNER,local_day:date(-1),steps:7000,source_id:"manual:steps"},
    {id:"other-fit",owner_id:OTHER,local_day:END,steps:99000,source_id:"fit"}
  ];
  lifestyles:DbRecord[]=[
    {owner_id:OWNER,local_day:END,drinking_presence:0,drink_cups:0,
      lunch_kind:"home",dinner_kind:null,late_meal:0,source_id:"manual:meals"},
    {owner_id:OWNER,local_day:date(-1),drinking_presence:0,drink_cups:0,
      lunch_kind:null,dinner_kind:null,late_meal:null,source_id:"manual:meals"},
    {owner_id:OTHER,local_day:END,drinking_presence:1,drink_cups:8,
      lunch_kind:"other",dinner_kind:null,late_meal:0,source_id:"manual:meals"}
  ];
  drinks:DbRecord[]=[
    {id:"d1",owner_id:OWNER,observed_at:date(-1)+"T21:00:00+09:00",
      drink_kind:"highball",drink_variant:null,source_id:"manual:drink",
      alcohol:1,cups:1,volume_ml:200,abv_pct:5},
    {id:"other-drink",owner_id:OTHER,observed_at:END+"T22:00:00+09:00",
      drink_kind:"highball",drink_variant:null,source_id:"manual:drink",
      alcohol:1,cups:8,volume_ml:null,abv_pct:null}
  ];
  db:AiReadDb={
    prepare:(sql:string)=>new SyntheticStatement(sql),
    batch:async statements=>{
      this.batches++;
      if(statements.length!==4)throw Error("INVALID_READ_BATCH");
      const queries=statements as SyntheticStatement[];
      for(const statement of queries){
        if(!statement.sql.startsWith("SELECT ")||
          !statement.sql.includes("owner_id=?")||statement.args[0]!==OWNER)
          throw Error("OWNER_SCOPED_SELECT_ONLY");
      }
      return [this.weights,this.steps,this.lifestyles,this.drinks].map(items=>({
        results:items.filter(item=>item.owner_id===OWNER).map(({owner_id:__unused,...record})=>{
          void __unused;
          return record;
        })
      }));
    }
  };
}
let keypair:CryptoKeyPair;
const identity=():ServiceIdentity=>({
  clientEmail:"synthetic-sync@test-project.iam.gserviceaccount.com",
  privateKey:keypair.privateKey,scope:GOOGLE_DRIVE_FILE_SCOPE
});
const token=(
  status=200
):TokenTransport=>({exchange:async()=>({status,json:{
  access_token:"synthetic_access_token_only",expires_in:600,token_type:"Bearer"
}})});
const cpu={usedMs:()=>0};
type Scenario=200|401|403|429|503|"timeout"|"after-apply-timeout"|"no-apply"|"429-after-apply";
function gateway(fake:FakeSheets,prepared:Prepared,ly:Layout,script:Scenario[]=[200]):{
  gateway:InjectedSheetGateway;calls:SheetSubmit[]
}{
  const calls:SheetSubmit[]=[];
  return {
    calls,
    gateway:{
      probe:async()=>fake.activeGeneration===null?"empty":"occupied",
      reader:fake,
      submit:async request=>{
        calls.push(request);
        const action=script.shift()??200;
        if(action==="timeout")throw Error("SENSITIVE_KEY_DO_NOT_LOG");
        if(action==="no-apply")return {status:200};
        if(action==="after-apply-timeout"){
          await fake.publishAtomic(prepared,ly);
          throw Error("ACK_LOST_SENSITIVE_KEY");
        }
        if(action==="429-after-apply"){
          await fake.publishAtomic(prepared,ly);
          return {status:429};
        }
        if(action===200)await fake.publishAtomic(prepared,ly);
        return {status:action};
      }
    }
  };
}
async function setup(days=30,gen="synthetic_b3_001",script:Scenario[]=[200]){
  const source=new FakeOwnerD1(),options=opts(days,gen),ly=layout(),fake=new FakeSheets();
  const original=await projectAiReadSnapshot(source.db,OWNER,options);
  const prepared=await prepareSheetSnapshot(original);
  const api=gateway(fake,prepared,ly,[...script]);
  const delays:number[]=[];
  const context:ScheduledReadContext={
    db:source.db,trustedOwner:OWNER,options,spreadsheetId:"synthetic_sheet_1234567890",
    layout:ly,identity:identity(),tokenTransport:token(),
    sheet:api.gateway,cpuMeter:cpu, trustedNowMs:NOW,
    pause:async(ms)=>{delays.push(ms);}
  };
  return {source,original,prepared,ly,fake,api,delays,context};
}

async function dailySetup(now=NOW,gen="synthetic_a2_daily_01",
  source=new FakeOwnerD1(),fake=new FakeSheets(),script:Scenario[]=[200]){
  const options={...initialDailyWindow(now),generatedAtUtc:new Date(now).toISOString(),generationId:gen};
  const ly=layout(),original=await projectAiReadSnapshot(source.db,OWNER,options);
  const prepared=await prepareSheetSnapshot(original),api=gateway(fake,prepared,ly,[...script]);
  const context:ScheduledReadContext={db:source.db,trustedOwner:OWNER,options,
    profile:INITIAL_DAILY_PROFILE,spreadsheetId:"synthetic_sheet_1234567890",layout:ly,
    identity:identity(),tokenTransport:token(),sheet:api.gateway,cpuMeter:cpu,trustedNowMs:now,
    pause:async()=>{}};
  return {source,original,prepared,ly,fake,api,context};
}
// Test-only model of the port contract; never a production adapter.
class FakeCoordination implements OperationalCoordinationPort{
  state:OperationalRecord|null=null;
  history:OperationalRecord[]=[];
  failIntent=false;loseIntentAck=false;failFinish=false;drained=true;busy=false;
  usedGenerations=new Set<string>();
  async claim(q:OperationalClaimRequest):Promise<OperationalRecord|null>{
    if(this.busy||!this.drained)return null;
    const old=this.state;
    if(q.mode==="reconcile"){
      if(!old||old.scopeKey!==q.scopeKey||old.phase!=="submit-possible")return null;
      this.busy=true;
      return structuredClone(old);
    }
    if(old&&(old.scopeKey!==q.scopeKey||old.phase==="claimed"||old.phase==="submit-possible"||
       old.slot>q.slot||(old.slot===q.slot&&old.phase==="verified")))return null;
    const attempt=old?.slot===q.slot?old.attempt+1:1;
    if(!q.generationId||attempt>q.maxAttempts||this.usedGenerations.has(q.generationId))return null;
    this.usedGenerations.add(q.generationId);
    this.state={scopeKey:q.scopeKey,slot:q.slot,generationId:q.generationId,attempt,
      version:(old?.version??0)+1,fence:"synthetic_fence_"+attempt,phase:"claimed",intent:null};
    this.busy=true;
    return structuredClone(this.state);
  }
  async transition(expected:OperationalRecord,next:OperationalRecord):Promise<boolean>{
    if(!this.state||JSON.stringify(this.state)!==JSON.stringify(expected)||next.version!==expected.version+1)return false;
    if(next.phase==="submit-possible"&&this.failIntent)return false;
    if(next.phase==="verified"&&this.failFinish)return false;
    this.state=structuredClone(next);
    this.history.push(structuredClone(next));
    if(next.phase==="submit-possible"&&this.loseIntentAck)throw Error("LOST_INTENT_ACK");
    if(next.phase==="verified"||next.phase==="definitive-no-submit")this.busy=false;
    return true;
  }
  /** Test models restart/drain evidence without a clock-based takeover. */
  restart(drained:boolean){this.busy=false;this.drained=drained;}
}
const opAuthority=(context:ScheduledReadContext):OperationalAuthority=>({
  scopeKey:"synthetic_target_001",owner:context.trustedOwner,spreadsheetId:context.spreadsheetId,
  scheduledAtMs:context.trustedNowMs
});
describe("B3 scheduled-only pipeline, no actual network/D1/Google/Cron",()=>{
  beforeAll(async()=>{
    keypair=await crypto.subtle.generateKey({
      name:"RSASSA-PKCS1-v1_5",modulusLength:2048,
      publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"
    },true,["sign","verify"]) as CryptoKeyPair;
  },60000);

  it("O1: trusted slot is stable across invocation time, changes at JST midnight, rejects wrong authority",async()=>{
    const midnight=Date.parse("2026-12-11T15:00:00Z");
    expect(operationalSlot("synthetic_target_001",midnight))
      .toBe(operationalSlot("synthetic_target_001",midnight+1000));
    expect(operationalSlot("synthetic_target_001",midnight-1)).not.toBe(operationalSlot("synthetic_target_001",midnight));
    const s=await dailySetup(),p=new FakeCoordination(),auth=opAuthority(s.context);
    const before=s.source.batches;
    for(const bad of [{...auth,owner:OTHER},{...auth,spreadsheetId:"synthetic_other_1234567890"},
      {...auth,scheduledAtMs:NOW-86400000},{...auth,scheduledAtMs:NOW+1},{...auth,scopeKey:"bad"},
      {...auth,scopeKey:undefined as unknown as string}]){
      expect((await operationalDaily(s.context,bad,p)).status).toBe("rejected");
    }
    expect(p.state).toBeNull();expect(s.source.batches).toBe(before);expect(s.api.calls).toHaveLength(0);
  });
  it("O2/O3: durable intent before POST, same-slot duplicate and cross-slot contention stop",async()=>{
    const s=await dailySetup(),p=new FakeCoordination(),auth=opAuthority(s.context);
    const submit=s.context.sheet.submit;
    s.context.sheet.submit=async req=>{
      expect(p.state?.phase).toBe("submit-possible");
      expect(p.state?.intent).toMatchObject({generationId:s.original.generation_id,
        digest:s.original.generation_digest,from:s.original.coverage_from_jst,to:s.original.coverage_to_jst});
      const other=await dailySetup(NOW+86400000,"synthetic_ops_contender",s.source,s.fake);
      expect((await operationalDaily(other.context,opAuthority(other.context),p)).reason).toBe("OPERATIONAL_CLAIM_BLOCKED");
      expect(other.api.calls).toHaveLength(0);
      return submit(req);
    };
    const result=await operationalDaily(s.context,auth,p);
    expect(result).toMatchObject({status:"sheet_copy_verified",currentFreshness:"current",subrequests:18});
    expect(p.history.map(x=>x.phase)).toEqual(["submit-possible","verified"]);
    expect(s.api.calls).toHaveLength(1);
    expect(s.api.calls[0].body.requests).toHaveLength(7);
    const dup=await dailySetup(NOW,"synthetic_ops_duplicate",s.source,s.fake);
    expect((await operationalDaily(dup.context,opAuthority(dup.context),p)).reason).toBe("OPERATIONAL_CLAIM_BLOCKED");
    expect(dup.api.calls).toHaveLength(0);
    expect(s.source.writes).toBe(0);
  });
  it("O2/O3: absent port or failed/ambiguous intent persistence cannot POST",async()=>{
    const absent=await dailySetup();
    expect((await operationalDaily(absent.context,opAuthority(absent.context),undefined)).status).toBe("rejected");
    expect(absent.api.calls).toHaveLength(0);
    for(const lost of [false,true]){
      const s=await dailySetup(),p=new FakeCoordination();p.failIntent=!lost;p.loseIntentAck=lost;
      expect((await operationalDaily(s.context,opAuthority(s.context),p)).status).toBe("unknown");
      expect(s.api.calls).toHaveLength(0);
      expect(p.state?.phase).toBe(lost?"submit-possible":"claimed");
      p.restart(true);
      const next=await dailySetup(NOW+86400000,"synthetic_ops_afterfail",s.source,s.fake);
      expect((await operationalDaily(next.context,opAuthority(next.context),p)).reason).toBe("OPERATIONAL_CLAIM_BLOCKED");
      expect(next.api.calls).toHaveLength(0);
    }
  });
  it("O3: definite pre-submit failure permits bounded same-slot new attempt, never reuses generation",async()=>{
    const p=new FakeCoordination();
    for(let i=1;i<=3;i++){
      const s=await dailySetup(NOW,"synthetic_ops_attempt_"+i);
      s.context.tokenTransport=token(403);
      expect((await operationalDaily(s.context,opAuthority(s.context),p)).status).toBe("rejected");
      expect(p.state?.phase).toBe("definitive-no-submit");
      expect(p.state?.attempt).toBe(i);
      expect(s.api.calls).toHaveLength(0);
      expect((await operationalDaily(s.context,opAuthority(s.context),p)).reason).toBe("OPERATIONAL_CLAIM_BLOCKED");
    }
    const s=await dailySetup(NOW,"synthetic_ops_attempt_4");
    expect((await operationalDaily(s.context,opAuthority(s.context),p)).reason).toBe("OPERATIONAL_CLAIM_BLOCKED");
  });
  it("O3/O4: ambiguous 429/timeout never resends; missing or changed copy remains blocked after restart",async()=>{
    for(const action of [429,503,"timeout","no-apply"] as const){
      const s=await dailySetup(NOW,"synthetic_ops_unknown",new FakeOwnerD1(),new FakeSheets(),[action,200]);
      const p=new FakeCoordination();
      expect((await operationalDaily(s.context,opAuthority(s.context),p)).status).toBe("unknown");
      expect(s.api.calls).toHaveLength(1);expect(p.state?.phase).toBe("submit-possible");
      p.restart(false);
      expect((await operationalDaily(s.context,opAuthority(s.context),p,"reconcile")).reason).toBe("OPERATIONAL_CLAIM_BLOCKED");
      p.restart(true);
      const before=s.source.batches;
      expect((await operationalDaily(s.context,opAuthority(s.context),p,"reconcile")).status).toBe("unknown");
      expect(p.state?.phase).toBe("submit-possible");expect(s.source.batches).toBe(before);
      expect(s.api.calls).toHaveLength(1);
    }
  });
  it("O4: response loss exact historical readback without D1, OAuth, or POST; age is not fresh",async()=>{
    const s=await dailySetup(NOW,"synthetic_ops_lost",new FakeOwnerD1(),new FakeSheets(),["after-apply-timeout"]);
    const p=new FakeCoordination();
    expect((await operationalDaily(s.context,opAuthority(s.context),p)).status).toBe("unknown");
    p.restart(true);
    const next={...s.context,trustedNowMs:NOW+2*86400000};
    const before=s.source.batches;
    next.tokenTransport={exchange:async()=>{throw Error("UNEXPECTED_TOKEN");}};
    expect(await operationalDaily(next,opAuthority(next),p,"reconcile")).toMatchObject({
      status:"sheet_copy_verified",reason:"RECONCILED_HISTORICAL_COPY",currentFreshness:"historical",
      digest:s.original.generation_digest,subrequests:10});
    expect(s.source.batches).toBe(before);expect(s.api.calls).toHaveLength(1);
    expect(p.state?.phase).toBe("verified");
  });
  it("O4: failed final CAS or tampered readback never reports verified",async()=>{
    const s=await dailySetup(),p=new FakeCoordination();p.failFinish=true;
    expect((await operationalDaily(s.context,opAuthority(s.context),p)).status).toBe("unknown");
    expect(p.state?.phase).toBe("submit-possible");
    p.failFinish=false;p.restart(true);
    s.fake.tamperActive("Read_Steps",1,3,999);
    expect((await operationalDaily(s.context,opAuthority(s.context),p,"reconcile")).status).toBe("unknown");
    expect(p.state?.phase).toBe("submit-possible");expect(s.api.calls).toHaveLength(1);
  });
  it("O5: stale occupied copy blocks; coordination charges fit shared cap, no D1 writes",async()=>{
    const first=await dailySetup(),p=new FakeCoordination();
    expect((await operationalDaily(first.context,opAuthority(first.context),p)).status).toBe("sheet_copy_verified");
    const stale=await dailySetup(NOW+2*86400000,"synthetic_ops_stale",first.source,first.fake);
    expect(await operationalDaily(stale.context,opAuthority(stale.context),p)).toMatchObject({
      status:"rejected",reason:"UNVERIFIED_PREVIOUS_COPY"});
    expect(stale.api.calls).toHaveLength(0);expect(first.source.writes).toBe(0);
    const capped=await dailySetup();capped.context.limits={maxSubrequests:17};
    const other=new FakeCoordination();
    expect((await operationalDaily(capped.context,opAuthority(capped.context),other)).reason).toBe("SUBREQUEST_BUDGET");
    expect(other.state).toBeNull();expect(capped.api.calls).toHaveLength(0);
  });
  it("A2-01: exact completed JST window from trusted clock across midnight/year/leap day",()=>{
    expect(initialDailyWindow(Date.parse("2026-12-11T14:59:59.999Z")))
      .toEqual({from:"2026-11-11",to:"2026-12-10"});
    expect(initialDailyWindow(Date.parse("2026-12-11T15:00:00.000Z")))
      .toEqual({from:"2026-11-12",to:"2026-12-11"});
    expect(initialDailyWindow(Date.parse("2025-12-31T15:00:00.000Z")))
      .toEqual({from:"2025-12-02",to:"2025-12-31"});
    expect(initialDailyWindow(Date.parse("2024-02-29T15:00:00.000Z")))
      .toEqual({from:"2024-01-31",to:"2024-02-29"});
    expect(()=>initialDailyWindow(NaN)).toThrow("INVALID_DAILY_CLOCK");
  });
  it("A2-01: wrong range, today, backdated or future generation time reject before D1 or transport",async()=>{
    for(const changed of [{from:date(-30)},{to:date(1)},{to:date(-1)},
      {generatedAtUtc:new Date(NOW-1000).toISOString()},
      {generatedAtUtc:new Date(NOW+1000).toISOString()}]){
      const s=await dailySetup(),before=s.source.batches;
      Object.assign(s.context.options,changed);
      s.context.sheet.probe=async()=>{throw Error("UNEXPECTED_PROBE");};
      s.context.tokenTransport={exchange:async()=>{throw Error("UNEXPECTED_TOKEN");}};
      expect(await scheduled(s.context)).toMatchObject({status:"rejected",reason:"INVALID_DAILY_WINDOW",subrequests:0});
      expect(s.source.batches).toBe(before);
      expect(s.api.calls).toHaveLength(0);
    }
  });
  it("A2-02/03: rollover replaces current 30-day generation, applies late correction and excludes expired events",async()=>{
    const source=new FakeOwnerD1(),fake=new FakeSheets();
    source.weights.push({id:"expired",owner_id:OWNER,measured_at:date(-29)+"T08:00:00+09:00",
      weight_kg:71,source_id:"eclear",source_kind:"measured",anomaly_flag:0});
    const first=await dailySetup(NOW,"synthetic_daily_first",source,fake);
    expect((await scheduled(first.context)).status).toBe("sheet_copy_verified");
    expect(first.original.rows.Read_Weight.some(w=>w.local_day===date(-29))).toBe(true);
    expect(first.original.rows.Read_Steps.at(-1)?.steps).toBe(0);
    source.steps[0].steps=123;
    const next=await dailySetup(NOW+86400000,"synthetic_daily_next",source,fake);
    expect((await scheduled(next.context)).status).toBe("sheet_copy_verified");
    expect(next.api.calls).toHaveLength(1);
    expect(next.api.calls[0].body.requests).toHaveLength(7);
    for(const request of next.api.calls[0].body.requests)
      expect(request.updateCells.range.endRowIndex).toBe(1100);
    for(const tab of ["Read_Steps","Read_Meals","Read_DrinkDays"] as const){
      expect(next.original.rows[tab]).toHaveLength(30);
      expect(next.original.rows[tab][0].local_day).toBe(date(-28));
      expect(next.original.rows[tab].at(-1)?.local_day).toBe(date(1));
    }
    expect(next.original.rows.Read_Weight.some(w=>w.local_day===date(-29))).toBe(false);
    expect(next.original.rows.Read_Steps.at(-2)?.steps).toBe(123);
    expect(next.original.rows.Read_Steps.at(-1)?.steps).toBeNull();
    expect(source.writes).toBe(0);
    expect((await fake.readTab("Read_Weight",next.original.generation_id))).toHaveLength(3);
    expect(await verifyReadSnapshot(fake,new Date(NOW+86400000).toISOString(),undefined,INITIAL_DAILY_PROFILE))
      .toMatchObject({consistency:"consistent",coverageStatus:"matches",coverage:{
        from_jst:date(-28),to_jst:date(1),data_through_jst:date(1),incomplete_day_jst:null}});
  });
  it("A2-04: same-window second generation, stale occupied copy and wrong-width prior copy stop",async()=>{
    const first=await dailySetup();
    expect((await scheduled(first.context)).status).toBe("sheet_copy_verified");
    expect((await scheduled(first.context)).status).toBe("already");
    const same=await dailySetup(NOW,"synthetic_daily_second",first.source,first.fake);
    expect(await scheduled(same.context)).toMatchObject({status:"rejected",reason:"DAILY_WINDOW_ALREADY_PUBLISHED"});
    expect(same.api.calls).toHaveLength(0);
    const stale=await dailySetup(NOW+2*86400000,"synthetic_daily_stale",first.source,first.fake);
    expect(await scheduled(stale.context)).toMatchObject({status:"rejected",reason:"UNVERIFIED_PREVIOUS_COPY"});
    expect(stale.api.calls).toHaveLength(0);
    const wide=await setup(90,"synthetic_daily_wide");
    expect((await scheduled(wide.context)).status).toBe("sheet_copy_verified");
    const blocked=await dailySetup(NOW,"synthetic_daily_blocked",wide.source,wide.fake);
    expect(await scheduled(blocked.context)).toMatchObject({status:"rejected",reason:"UNVERIFIED_PREVIOUS_COPY"});
    expect(blocked.api.calls).toHaveLength(0);
  });
  it("A2-04: budget rejection and lost acknowledgement stay bounded",async()=>{
    const capped=await dailySetup();
    capped.context.cpuMeter={usedMs:()=>11};
    expect(await scheduled(capped.context)).toMatchObject({status:"rejected",reason:"CPU_BUDGET"});
    expect(capped.api.calls).toHaveLength(0);
    const lost=await dailySetup(NOW,"synthetic_daily_lost",new FakeOwnerD1(),new FakeSheets(),["after-apply-timeout"]);
    expect(await scheduled(lost.context)).toMatchObject({status:"unknown",reason:"SHEETS_RESPONSE_UNKNOWN"});
    expect(lost.api.calls).toHaveLength(1);
  });

  it("S01: real B1 producer through B2 one-request manifest to Fake Sheets and readback",async()=>{
    const s=await setup();
    const report=await scheduled(s.context);
    expect(report).toMatchObject({
      status:"sheet_copy_verified",reason:"SHEET_INTERNAL_CONSISTENCY_ONLY",
      authority:"sheet-copy-only",cpuEvidence:"injected-synthetic-only",
      generationId:s.original.generation_id,digest:s.original.generation_digest
    });
    expect(s.original.canonical_weight_keys[END]).toBe(
      s.original.rows.Read_Weight.find(r=>r.source_type==="eclear")?.record_key
    );
    expect(s.original.rows.Read_Steps.at(-1)).toMatchObject({
      steps:0,value_state:"present",source_type:"fit"
    });
    expect(s.original.rows.Read_DrinkDays.at(-1)).toMatchObject({
      drinking_presence:0,drink_cups:0,drink_cups_value_state:"present"
    });
    expect(s.original.warnings).toContain("DRINK_DAY_CONFLICT:"+date(-1));
    expect(s.original.rows.Read_DrinkDays.at(-2)?.drinking_presence).toBeNull();
    expect(s.original.rows.Read_Meals.at(-1)?.late_meal).toBe(0);
    expect(JSON.stringify(s.prepared)).not.toContain("other-drink");
    expect(JSON.stringify(s.prepared)).not.toContain("owner_id");
    expect(s.source.writes).toBe(0);
    expect(s.api.calls).toHaveLength(1);
    const only=s.api.calls[0];
    expect(only.endpoint).toBe(SHEETS_BATCH_ENDPOINT+s.context.spreadsheetId+":batchUpdate");
    expect(only.authorization).toBe("Bearer synthetic_access_token_only");
    expect(only.body).toEqual(buildAtomicBatch(s.prepared,s.ly).body);
    expect(only.body.requests).toHaveLength(7);
    expect(report.subrequests).toBe(15); // 4 SQL + probe + OAuth + post + 8 readback.
    expect((await verifyReadSnapshot(s.fake,new Date(NOW).toISOString())).consistency)
      .toBe("consistent");
  });

  it("S02: bounded 30/90/366 day B1/B2 synthetic windows; wall time is not Free CPU",async()=>{
    for(const days of [30,90,366]){
      const s=await setup(days,"synthetic_"+days+"_0001");
      const start=performance.now();
      const report=await scheduled(s.context);
      const wallMs=performance.now()-start;
      expect(report.status).toBe("sheet_copy_verified");
      expect(s.original.counts.Read_Steps).toBe(days);
      expect(s.original.counts.Read_Meals).toBe(days);
      expect(s.original.counts.Read_DrinkDays).toBe(days);
      expect(report.payloadBytes).toBeLessThan(2_000_000);
      expect(report.subrequests).toBeLessThanOrEqual(50);
      expect(report.cpuSampleMs).toBe(0); // Injected synthetic counter, not measured Worker CPU.
      expect(wallMs).toBeGreaterThanOrEqual(0);
      console.info("B3 synthetic ONLY, NOT Workers Free CPU",
        JSON.stringify({days,payloadBytes:report.payloadBytes,
          reservedSubrequestCount:report.subrequests,localWallMs:+wallMs.toFixed(2)}));
    }
  });

  it("S03: identical generation yields already; changed content with same ID rejects",async()=>{
    const s=await setup();
    await s.fake.publishAtomic(s.prepared,s.ly);
    expect((await scheduled(s.context)).status).toBe("already");
    expect(s.api.calls).toHaveLength(0);
    s.source.steps[0]={...s.source.steps[0],steps:800};
    const result=await scheduled(s.context);
    expect(result).toMatchObject({status:"rejected",reason:"GENERATION_COLLISION"});
    expect(s.api.calls).toHaveLength(0);
  });

  it("S04: pre-existing tampered workbook blocks overwrite",async()=>{
    const s=await setup();
    await s.fake.publishAtomic(s.prepared,s.ly);
    s.fake.tamperActive("Read_Steps",1,3,1);
    expect(await scheduled(s.context)).toMatchObject({
      status:"rejected",reason:"UNVERIFIED_PREVIOUS_COPY"
    });
    expect(s.api.calls).toHaveLength(0);
  });

  it("S05: untrusted sheet ID, owner or unknown workbook rejects before outbound request",async()=>{
    const s=await setup();
    s.context.spreadsheetId="https://attacker.example/escape";
    expect((await scheduled(s.context)).reason).toBe("INVALID_SCHEDULED_CONTEXT");
    s.context.spreadsheetId="synthetic_sheet_1234567890";
    s.context.trustedOwner="owner id with whitespace";
    expect((await scheduled(s.context)).reason).toBe("INVALID_SCHEDULED_CONTEXT");
    s.context.trustedOwner=OWNER;
    s.context.sheet.probe=async()=>"unknown";
    expect((await scheduled(s.context)).reason).toBe("UNKNOWN_WORKBOOK_STATE");
    expect(s.api.calls).toHaveLength(0);
    expect(s.source.writes).toBe(0);
  });

  it("S06: 429 bounded backoff then success, max-attempt exhaustion stops",async()=>{
    const s=await setup(30,"synthetic_b3_429",[429,429,200]);
    expect((await scheduled(s.context)).status).toBe("sheet_copy_verified");
    expect(s.api.calls).toHaveLength(3);
    expect(s.delays).toHaveLength(2);
    expect(s.delays[0]).toBeGreaterThanOrEqual(200);
    expect(s.delays[1]).toBeGreaterThan(s.delays[0]);
    const limited=await setup(30,"synthetic_b3_429_limit",[429,429,200]);
    limited.context.limits={maxAttempts:2};
    expect(await scheduled(limited.context)).toMatchObject({
      status:"rejected",reason:"RATE_LIMIT_EXHAUSTED"
    });
    expect(limited.api.calls).toHaveLength(2);
  });

  it("S07: HTTP 401/403 fail closed; no automatic retry",async()=>{
    for(const code of [401,403] as const){
      const s=await setup(30,"synthetic_b3_denied_"+code,[code]);
      expect(await scheduled(s.context)).toMatchObject({
        status:"rejected",reason:"SHEETS_ACCESS_DENIED"
      });
      expect(s.fake.activeGeneration).toBeNull();
      expect(s.api.calls).toHaveLength(1);
    }
  });

  it("S08: 503/timeout with lost acknowledgement stay unknown, not false rollback",async()=>{
    for(const scenario of [503,"timeout","after-apply-timeout"] as const){
      const s=await setup(30,"synthetic_b3_uncertain", [scenario]);
      const report=await scheduled(s.context);
      expect(report).toMatchObject({status:"unknown",reason:"SHEETS_RESPONSE_UNKNOWN"});
      expect(s.api.calls).toHaveLength(1);
      if(scenario==="after-apply-timeout")
        expect(s.fake.activeGeneration).toBe(s.original.generation_id);
      else expect(s.fake.activeGeneration).toBeNull();
      expect(s.source.writes).toBe(0);
    }
  });

  it("S09: 200 without readback-consistent rows is unknown, never published",async()=>{
    const s=await setup(30,"synthetic_b3_noapply",["no-apply"]);
    expect(await scheduled(s.context)).toMatchObject({
      status:"unknown",reason:"UNVERIFIED_POST_WRITE"
    });
    expect(s.fake.activeGeneration).toBeNull();
  });

  it("S10: 429 possibly after application verifies before retry; no duplicate submission",async()=>{
    const s=await setup(30,"synthetic_b3_after429",["429-after-apply",200]);
    expect((await scheduled(s.context)).status).toBe("sheet_copy_verified");
    expect(s.api.calls).toHaveLength(1);
  });

  it("S11: fail closed for CPU / subrequest / payload hard caps, without Sheets write",async()=>{
    const s=await setup();
    s.context.cpuMeter={usedMs:()=>11};
    expect((await scheduled(s.context)).reason).toBe("CPU_BUDGET");
    expect(s.api.calls).toHaveLength(0);
    s.context.cpuMeter=cpu;
    s.context.limits={maxSubrequests:10};
    expect((await scheduled(s.context)).reason).toBe("INVALID_SCHEDULED_CONTEXT");
    s.context.limits={maxBytes:1024};
    expect((await scheduled(s.context)).reason).toBe("RECOMMENDED_PAYLOAD_LIMIT");
    expect(s.api.calls).toHaveLength(0);
  });

  it("S12: exhausted readback budget stops before any possible submit",async()=>{
    const s=await setup();
    await s.fake.publishAtomic(await prepareSheetSnapshot(
      await projectAiReadSnapshot(s.source.db,OWNER,opts(30,"synthetic_old0001"))
    ),s.ly);
    s.context.limits={maxSubrequests:15};
    expect((await scheduled(s.context)).reason).toBe("SUBREQUEST_BUDGET");
    expect(s.api.calls).toHaveLength(0);
  });

  it("S13: token revocation stops before Google write, no secret in report",async()=>{
    const s=await setup();
    s.context.tokenTransport=token(403);
    const report=await scheduled(s.context);
    expect(report).toMatchObject({status:"rejected",reason:"TOKEN_DENIED"});
    expect(JSON.stringify(report)).not.toContain("synthetic_access_token_only");
    expect(s.api.calls).toHaveLength(0);
  });

  it("S14: CPU budget exhausted after possible write is UNKNOWN, not rejected",async()=>{
    const s=await setup();
    let value=0;
    s.context.cpuMeter={usedMs:()=>value};
    const originalSubmit=s.context.sheet.submit;
    s.context.sheet.submit=async request=>{
      const response=await originalSubmit(request);
      value=11;
      return response;
    };
    expect(await scheduled(s.context)).toMatchObject({
      status:"unknown",reason:"CPU_AFTER_SUBMIT_UNKNOWN"
    });
    expect(s.fake.activeGeneration).toBe(s.original.generation_id);
    expect(s.source.writes).toBe(0);
  });

  it("S15: approved v1 never falls back to multi-call staged publishing",async()=>{
    const s=await setup();
    s.context.limits={maxBytes:1024};
    const report=await scheduled(s.context);
    expect(report.status).toBe("rejected");
    expect(s.fake.stagedCount).toBe(0);
    expect(s.api.calls).toHaveLength(0);
    expect(s.fake.activeGeneration).toBeNull();
  });

  it("S16: 429 after-apply readback budget is reserved before any submission",async()=>{
    const blocked=await setup(30,"synthetic_b3_budget429",["429-after-apply"]);
    blocked.context.limits={maxSubrequests:15};
    expect(await scheduled(blocked.context)).toMatchObject({
      status:"rejected",reason:"SUBREQUEST_BUDGET"
    });
    expect(blocked.api.calls).toHaveLength(0);
    expect(blocked.fake.activeGeneration).toBeNull();
    const allowed=await setup(30,"synthetic_b3_budget429",["429-after-apply"]);
    allowed.context.limits={maxSubrequests:16};
    expect(await scheduled(allowed.context)).toMatchObject({
      status:"sheet_copy_verified",subrequests:16
    });
    expect(allowed.api.calls).toHaveLength(1);
  });


  it("S17: 429 may not overwrite a new generation published by another actor",async()=>{
    for(const withBaseline of [false,true]){
      const s=await setup(30,"synthetic_b3_new_429",[429,200]);
      if(withBaseline){
        const previous=await prepareSheetSnapshot(await projectAiReadSnapshot(
          s.source.db,OWNER,opts(30,"synthetic_b3_old_429")));
        await s.fake.publishAtomic(previous,s.ly);
      }
      const concurrentlyPublished=await prepareSheetSnapshot(await projectAiReadSnapshot(
        s.source.db,OWNER,opts(30,"synthetic_b3_other429")));
      const submit=s.context.sheet.submit;
      s.context.sheet.submit=async request=>{
        const response=await submit(request);
        await s.fake.publishAtomic(concurrentlyPublished,s.ly);
        return response;
      };
      expect(await scheduled(s.context)).toMatchObject({
        status:"unknown",reason:"CONCURRENT_GENERATION_CHANGE"
      });
      expect(s.api.calls).toHaveLength(1);
      expect(s.fake.activeGeneration).toBe(concurrentlyPublished.generation_id);
      expect(s.source.writes).toBe(0);
    }
  });


  it("S18: a generation changed DURING 429 backoff is not overwritten by retry",async()=>{
    for(const withBaseline of [false,true]){
      const s=await setup(30,"synthetic_b3_pause429",[429,200]);
      if(withBaseline){
        const previous=await prepareSheetSnapshot(await projectAiReadSnapshot(
          s.source.db,OWNER,opts(30,"synthetic_old_pause429")));
        await s.fake.publishAtomic(previous,s.ly);
      }
      const concurrent=await prepareSheetSnapshot(await projectAiReadSnapshot(
        s.source.db,OWNER,opts(30,"synthetic_other_pause429")));
      s.context.pause=async ms=>{
        s.delays.push(ms);
        await s.fake.publishAtomic(concurrent,s.ly);
      };
      const report=await scheduled(s.context);
      expect(report).toMatchObject({
        status:"unknown",reason:"CONCURRENT_GENERATION_CHANGE"
      });
      expect(s.delays).toHaveLength(1);
      expect(s.api.calls).toHaveLength(1); // NO second POST after the backoff
      expect(s.fake.activeGeneration).toBe(concurrent.generation_id);
      expect(s.source.writes).toBe(0);
    }
  });

  it("fixed Google REST gateway connects the existing operational snapshot and readback, never touches Commands",async()=>{
    const book="synthetic_sheet_1234567890",ly=layout();
    const ownerDb:AiReadDb={prepare:sql=>new SyntheticStatement(sql),batch:async statements=>{
      for(const s of statements as SyntheticStatement[])expect(s.args[0]).toBe("owner");
      return [{results:[]},{results:[]},{results:[]},{results:[]}];
    }};
    const context={db:ownerDb,trustedOwner:"owner",spreadsheetId:book,layout:ly,identity:identity(),cpuMeter:cpu,trustedNowMs:NOW,profile:INITIAL_DAILY_PROFILE,
      options:{...initialDailyWindow(NOW),generatedAtUtc:new Date(NOW).toISOString(),generationId:"synthetic_google_read"}};
    const scope={enabled:true,owner:"owner",spreadsheetId:book,pauseCutoffMs:NOW-86400000},auth=opAuthority({...context,sheet:{} as InjectedSheetGateway,tokenTransport:token(),pause:async()=>{}});
    const makeTransport=(fault?:"wrong-layout"|"dirty-empty"|"lost-ack")=>{
      const matrices=new Map(tabs.map(t=>[t,[[...HEADERS[t]]] as (string|number|null)[][]]));
      if(fault==="dirty-empty")matrices.get("Read_Weight")!.push(["synthetic residue"]);
      let posts=0,tokens=0;const urls:string[]=[];
      const response=(range:string)=>{
        const t=range.split("!")[0] as Tab;expect(tabs).toContain(t);
        return {range,majorDimension:"ROWS",values:matrices.get(t)!.map(row=>{const cells=row.map(v=>v??"");while(cells.at(-1)==="")cells.pop();return cells})};
      };
      const fetcher=async(url:string,init?:RequestInit)=>{
        urls.push(url);expect(init?.redirect).toBe("error");expect(init?.signal).toBeDefined();
        if(url===GOOGLE_TOKEN_ENDPOINT){tokens++;return Response.json({access_token:"synthetic_access_token_only",expires_in:600,token_type:"Bearer"})}
        expect(url.startsWith(SHEETS_BATCH_ENDPOINT+book)).toBe(true);
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer synthetic_access_token_only");
        if(url.endsWith(":batchUpdate")){
          posts++;const req=JSON.parse(String(init?.body));expect(req.requests).toHaveLength(7);
          for(let i=0;i<tabs.length;i++){const t=tabs[i],u=req.requests[i].updateCells;
            expect(u.range.sheetId).toBe(ly[t].sheetId);expect(u.fields).toBe("userEnteredValue");
            matrices.set(t,u.rows.map((row:{values:{userEnteredValue?:{stringValue?:string;numberValue?:number}}[]})=>row.values.map(cell=>cell.userEnteredValue?.stringValue??cell.userEnteredValue?.numberValue??null)));
          }
          if(fault==="lost-ack")throw Error("synthetic lost response");
          return Response.json({spreadsheetId:book});
        }
        const u=new URL(url);
        if(u.searchParams.has("fields"))return Response.json({spreadsheetId:book,sheets:tabs.map((t,i)=>({properties:{title:t,sheetType:"GRID",sheetId:ly[t].sheetId+(fault==="wrong-layout"&&i===0?100:0),gridProperties:{rowCount:ly[t].rowCapacity,columnCount:ly[t].columnCapacity}}}))});
        expect(u.searchParams.get("valueRenderOption")).toBe("FORMULA");
        if(u.pathname.endsWith("/values:batchGet"))return Response.json({spreadsheetId:book,valueRanges:u.searchParams.getAll("ranges").map(response)});
        return Response.json(response(decodeURIComponent(u.pathname.split("/values/")[1])));
      };
      return {fetcher,counts:()=>({posts,tokens,urls})};
    };
    const good=makeTransport(),port=new FakeCoordination();
    const r=await runHealthReadGoogle(context,scope,auth,port,good.fetcher);
    expect(r.status).toBe("sheet_copy_verified");expect(good.counts().posts).toBe(1);expect(good.counts().tokens).toBe(1);
    expect(r.httpRequests).toBe(good.counts().urls.length);expect(port.state?.phase).toBe("verified");
    expect(good.counts().urls.some(u=>/Commands|Results/.test(u))).toBe(false);
    for(const fault of ["wrong-layout","dirty-empty"] as const){
      const t=makeTransport(fault);
      expect((await runHealthReadGoogle(context,scope,auth,new FakeCoordination(),t.fetcher)).status).toBe("rejected");
      expect(t.counts().posts).toBe(0);
    }
    const lost=makeTransport("lost-ack"),locked=new FakeCoordination();
    expect((await runHealthReadGoogle(context,scope,auth,locked,lost.fetcher)).status).toBe("unknown");
    expect(lost.counts().posts).toBe(1);expect(locked.state?.phase).toBe("submit-possible");
    expect((await runHealthReadGoogle(context,scope,auth,locked,lost.fetcher)).status).toBe("rejected");
    expect(lost.counts().posts).toBe(1);
    const platformTransport=makeTransport();
    const platformReport=await runHealthReadGoogle({...context,cpuMeter:undefined,cpuPolicy:"platform-durable-object"},scope,auth,new FakeCoordination(),platformTransport.fetcher);
    expect(platformReport.status).toBe("sheet_copy_verified");
    expect(platformReport.report).toMatchObject({cpuSampleMs:null,cpuEvidence:"platform-enforced-unmeasured"});
    const invalidPlatform=makeTransport();
    expect((await runHealthReadGoogle({...context,cpuPolicy:"platform-durable-object"},scope,auth,new FakeCoordination(),invalidPlatform.fetcher)).status).toBe("rejected");
    expect(invalidPlatform.counts().posts).toBe(0);
    const disabled=makeTransport();expect((await runHealthReadGoogle(context,{...scope,enabled:false},auth,new FakeCoordination(),disabled.fetcher)).httpRequests).toBe(0);
  });
});

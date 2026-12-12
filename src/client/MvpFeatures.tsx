import type {DateBatch} from "../shared/drink-day-evidence";
import { HypothesisDashboard } from "./HypothesisDashboard";
import { redirectOnExpiredOwnerSession } from "./auth-recovery";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultCompletedDay } from "./entry-date";
import { drinkNames, sizeNames, referenceMl, equivalentNormalServings,
  pureAlcoholGrams, assessDrinkAlcohol, personalAlcoholRule, validDrinkAmounts,
  parseDrinkCupsInput, parseDrinkLocalDateTime, drinkHistoryRange, type DrinkKind, type DrinkRecord,
  type DrinkSize } from "../shared/drink-measures";

type Kind=DrinkKind;
type Drink=DrinkRecord;
type MealKind="home"|"restaurant"|"takeout"|null;
type Meal={day:string;lunchKind:MealKind;dinnerKind:MealKind;lateMeal:0|1|null};
type Outing={key:string;day:string;category:"work"|"bar"|"other";enjoyment?:number|null};
const mealLabel:Record<Exclude<MealKind,null>,string>={home:"自炊",restaurant:"外食",takeout:"中食"};
const venueLabel={work:"会社・接待",bar:"居酒屋・バー",other:"その他"};
type Experiment={id:string;statement:string;supportText:string|null;counterText:string|null;unknownText:string|null;
  status:string;startsOn:string;endsOn:string;targetAction:string;baselineText:string|null;outcomeText:string|null;decision:string|null};
type EditablePlan={id:string;targetAction:string;startsOn:string;endsOn:string;baselineText:string;
  expectedTargetAction:string;expectedStartsOn:string;expectedEndsOn:string;expectedBaselineText:string|null};
type Period={from:string;to:string;calendarDays:number;
  weight:{startDay:string|null;startKg:number|null;startMeasuredAt:string|null;startSource:string|null;
    endDay:string|null;endKg:number|null;endMeasuredAt:string|null;endSource:string|null;
    deltaKg:number|null;observedDays:number;missingDays:number;
    lastSevenMeanKg:number|null;lastSevenObservedDays:number;lastSevenWindowDays:number};
  steps:{mean:number|null;observedDays:number;missingDays:number;zeroDays:number;sources:string[]};
  drinking:{observedDays:number;drinkingDays:number;nondrinkingDays:number;missingDays:number;
    recordedAlcoholCups:number;recordedNonAlcoholCups:number;cupEntryCount:number;
  knownAlcoholG:number;estimatedAlcoholG:number;estimatedAlcoholCups:number;
    unknownAlcoholCups:number;dateOnlyUnknownCount?:number;dateOnlyConflictDays?:number;dateOnlyKnownCups?:number;assumptionVersion:string};
  outings:{visits:number;work:number;bar:number;other:number};
  meals:{lateMealDays:number;lateMealObservedDays:number;observedLunchDays:number;observedDinnerDays:number;
    restaurantLunchDays:number;restaurantDinnerDays:number;takeoutLunchDays:number;takeoutDinnerDays:number}};
type CompareResult={a:Period;b:Period;disclaimer:string};
type ExperimentEvidence={id:string;status:"not_started"|"in_progress"|"finished";
  asOf:string;plannedFrom:string;plannedTo:string;before:Period|null;during:Period|null;disclaimer:string};
const names=drinkNames;
const jstNow=()=>new Date(Date.now()+9*3600000).toISOString().slice(0,16);
const jstDay=()=>jstNow().slice(0,10);
const isoDay=(daysAgo:number)=>new Date(Date.now()+9*3600000-daysAgo*86400000).toISOString().slice(0,10);
const localTime=(observed:string)=>new Date(Date.parse(observed)+9*3600000).toISOString().slice(0,16);
const jstObserved=(local:string)=>local+":00+09:00";
const render=(num:number|null,suffix="")=>num===null?"データ不足":num.toLocaleString("ja-JP")+suffix;
// The source and timestamp refer to the representative stored measurement, not a
// fabricated reading at the start/end of the requested calendar window.
const weightEvidence=(day:string|null,kg:number|null,measuredAt:string|null,source:string|null)=>
  day===null||kg===null?"実測記録なし":
    day+" · "+render(kg," kg")+" · 測定日時 "+(measuredAt??"不明")+" · 出典 "+(source??"不明");
async function jsonGet<T>(path:string):Promise<T>{
  const res=await fetch(path,{credentials:"same-origin",cache:"no-store"});
  if(res.status===403 && await redirectOnExpiredOwnerSession(res))throw Error("ログインが必要です");
  if(!res.ok)throw Error("取得できません（HTTP "+res.status+"）");
  return await res.json() as T;
}
async function mutate(path:string,method:"POST"|"PUT"|"PATCH"|"DELETE",value:Record<string,unknown>){
  const res=await fetch(path,{method,credentials:"same-origin",cache:"no-store",
    headers:{"Content-Type":"application/json","X-Life-Log-Intent":"manual-write-v1"},body:JSON.stringify(value)});
  if(res.status===403 && await redirectOnExpiredOwnerSession(res))throw Error("ログインが必要です");
  const data=await res.json().catch(()=>({})) as {error?:string;status?:string};
  if(!res.ok)throw Error(
    res.status===403?"本人認証・書込みの許可を確認してください。":
    data.error==="CONFLICT"?"履歴が更新されています。再取得してからやり直してください。":
    "処理できませんでした（"+(data.error??res.status)+"）");
  return data;
}
export function MvpFeatures({onSaved,mode="record",selectedDay,guard,refreshEpoch=0,analyticsAvailable=true,exportMaxDays=366}:{onSaved:()=>void;analyticsAvailable?:boolean|null;exportMaxDays?:number;refreshEpoch?:number;mode?:"quick"|"record"|"analysis"|"data";selectedDay?:string;guard?:{current:{dirty:boolean;blocked:boolean}}}){
  const [drinks,setDrinks]=useState<Drink[]>([]);
  const [historyTo,setHistoryTo]=useState(()=>selectedDay??jstDay());
  const [historyDrinks,setHistoryDrinks]=useState<Drink[]>([]);
  const [dateOnly,setDateOnly]=useState<DateBatch[]>([]);
  const [historyError,setHistoryError]=useState("");
  const [historyBusy,setHistoryBusy]=useState(false);
  const historySequence=useRef(0);
  const [drinksError,setDrinksError]=useState("");
  const [drinksBusy,setDrinksBusy]=useState(false);
  const pending=useRef<(Record<string,unknown>&{key:string})|null>(null);
  const [drinkKind,setDrinkKind]=useState<Kind>("highball");
  const [drinkSize,setDrinkSize]=useState<DrinkSize>("custom");
  const [drinkCups,setDrinkCups]=useState("1");
  const [drinkDay,setDrinkDay]=useState(()=>mode==="quick"?jstDay():selectedDay??defaultCompletedDay());
  // Do not invent an exact time for a drink entered after the day is complete.
  const [drinkClock,setDrinkClock]=useState(()=>mode==="quick"?jstNow().slice(11,16):"");
  const drinkTime=drinkClock?drinkDay+"T"+drinkClock:"";
  const [drinkVolume,setDrinkVolume]=useState("");
  const [drinkAbv,setDrinkAbv]=useState("");
  const [editSize,setEditSize]=useState<DrinkSize>("custom");
  const [editCups,setEditCups]=useState("1");
  const [editVolume,setEditVolume]=useState("");
  const [editAbv,setEditAbv]=useState("");
  const [editing,setEditing]=useState<Drink|null>(null);
  const [editKind,setEditKind]=useState<Kind>("highball");
  const [editTime,setEditTime]=useState("");
  const [meals,setMeals]=useState<Meal[]>([]);
  const [mealDay,setMealDay]=useState(()=>selectedDay??defaultCompletedDay());
  const [mealLunch,setMealLunch]=useState("");
  const [mealDinner,setMealDinner]=useState("");
  const [mealLate,setMealLate]=useState("");
  const [mealsError,setMealsError]=useState("");
  const [mealBusy,setMealBusy]=useState(false);
  const [outings,setOutings]=useState<Outing[]>([]);
  const [outingDay,setOutingDay]=useState(()=>selectedDay??defaultCompletedDay());
  const [outingKind,setOutingKind]=useState<Outing["category"]>("bar");
  const [outingEdit,setOutingEdit]=useState<Outing|null>(null);
  const [outingError,setOutingError]=useState("");
  const [outingBusy,setOutingBusy]=useState(false);
  const [ratingEdit,setRatingEdit]=useState<{row:Outing;value:string}|null>(null);
  const pendingOuting=useRef<string|null>(null);
  const [experimentList,setExperimentList]=useState<Experiment[]>([]);
  const [experimentError,setExperimentError]=useState("");
  const [evidence,setEvidence]=useState<ExperimentEvidence|null>(null);
  const [evidenceError,setEvidenceError]=useState("");
  const [evidenceBusy,setEvidenceBusy]=useState(false);
  const evidenceSequence=useRef(0);
  const [planBusy,setPlanBusy]=useState(false);
  const [editingPlan,setEditingPlan]=useState<EditablePlan|null>(null);
  const [planNotice,setPlanNotice]=useState("");
  const [statement,setStatement]=useState("");
  const [support,setSupport]=useState("");
  const [counter,setCounter]=useState("");
  const [unknown,setUnknown]=useState("");
  const [targetAction,setTargetAction]=useState("");
  const [baselineText,setBaselineText]=useState("");
  const [startsOn,setStartsOn]=useState(jstDay);
  const [endsOn,setEndsOn]=useState(isoDay(-14));
  const [outcomes,setOutcomes]=useState<Record<string,string>>({});
  const [decision,setDecision]=useState<Record<string,string>>({});
  const [aFrom,setAFrom]=useState(isoDay(29));
  const [aTo,setATo]=useState(isoDay(15));
  const [bFrom,setBFrom]=useState(isoDay(14));
  const [bTo,setBTo]=useState(jstDay);
  const [comparison,setComparison]=useState<CompareResult|null>(null);
  const [compareError,setCompareError]=useState("");
  const [compareBusy,setCompareBusy]=useState(false);
  const compareEpoch=useRef(0);
  const [exportFrom,setExportFrom]=useState(isoDay(29));
  const [exportTo,setExportTo]=useState(jstDay);
  const [exportError,setExportError]=useState("");
  const [exportBusy,setExportBusy]=useState(false);
  const exportRequest=useRef<{controller:AbortController;days:number}|null>(null);
  useEffect(()=>{const active=exportRequest.current;if(active&&active.days>exportMaxDays)active.controller.abort();},[exportMaxDays]);
  useEffect(()=>()=>exportRequest.current?.controller.abort(),[]);
  useEffect(()=>{if(mode!=="data")exportRequest.current?.controller.abort();},[mode]);
  const loadDrinks=useCallback(async()=>{
    try{
      const r=await jsonGet<{entries:Drink[]}>("/api/mvp/drinks");
      setDrinks(r.entries);setDrinksError("");
    }catch(e){setDrinksError(e instanceof Error?e.message:"今日の飲酒情報を取得できません。");}
  },[]);
  const loadHistory=useCallback(async()=>{
    const range=drinkHistoryRange(historyTo,jstDay());
    const sequence=++historySequence.current;
    if(!range){
      setHistoryError("終了日を確認してください。未来の日付は指定できません。");
      setHistoryDrinks([]);setDateOnly([]);setHistoryBusy(false);return;
    }
    setHistoryBusy(true);setHistoryError("");
    try{
      const query=new URLSearchParams(range).toString();
      const r=await jsonGet<{entries:Drink[];dateOnly?:DateBatch[]}>("/api/mvp/drinks?"+query);
      if(sequence===historySequence.current){setHistoryDrinks(r.entries);setDateOnly(r.dateOnly??[]);}
    }catch(e){
      if(sequence===historySequence.current){
        setHistoryDrinks([]);setDateOnly([]);
        setHistoryError(e instanceof Error?e.message:"選択した期間の飲酒履歴を取得できません。");
      }
    }finally{if(sequence===historySequence.current)setHistoryBusy(false);}
  },[historyTo]);
  const loadExperiments=useCallback(async()=>{
    try{
      const r=await jsonGet<{experiments:Experiment[]}>("/api/mvp/experiments");
      setExperimentList(r.experiments);setExperimentError("");
    }catch(e){setExperimentError(e instanceof Error?e.message:"行動計画を取得できません。");}
  },[]);
  useEffect(()=>{if(mode==="quick"||mode==="record")void loadDrinks();if(mode==="analysis")void loadExperiments();},[loadDrinks,loadExperiments,mode]);
  useEffect(()=>{
    if(mode==="record")void loadHistory();
    return ()=>{historySequence.current+=1;};
  },[mode,loadHistory,refreshEpoch]);
  const mealSeq=useRef(0),outingSeq=useRef(0);
  const [mealLoaded,setMealLoaded]=useState(""),[outingLoaded,setOutingLoaded]=useState("");
  const loadMeals=useCallback(async()=>{
    const seq=++mealSeq.current;setMealLoaded("");const range=drinkHistoryRange(mealDay,jstDay());if(!range)return;
    try{const res=await jsonGet<{entries:Meal[]}>("/api/mvp/meals?"+new URLSearchParams(range));
      if(seq===mealSeq.current){setMeals(res.entries);setMealLoaded(mealDay);setMealsError("");}
    }catch(err){if(seq===mealSeq.current)setMealsError(err instanceof Error?err.message:"食事履歴を取得できません。");}
  },[mealDay]);
  const loadOutings=useCallback(async()=>{
    const seq=++outingSeq.current;setOutingLoaded("");const range=drinkHistoryRange(outingDay,jstDay());if(!range)return;
    try{const res=await jsonGet<{entries:Outing[]}>("/api/mvp/outings?"+new URLSearchParams(range));
      if(seq===outingSeq.current){setOutings(res.entries);setOutingLoaded(outingDay);setOutingError("");}
    }catch(err){if(seq===outingSeq.current)setOutingError(err instanceof Error?err.message:"飲みの場を取得できません。");}
  },[outingDay]);
  useEffect(()=>{if(mode==="record")void loadMeals();return()=>{mealSeq.current++;};},[loadMeals,mode]);
  useEffect(()=>{if(mode==="record")void loadOutings();return()=>{outingSeq.current++;};},[loadOutings,mode]);
  useEffect(()=>{
    if(mealLoaded!==mealDay)return;
    const row=meals.find(x=>x.day===mealDay);
    setMealLunch(row?.lunchKind??"");
    setMealDinner(row?.dinnerKind??"");
    setMealLate(row?.lateMeal===null||row?.lateMeal===undefined?"":String(row.lateMeal));
  },[meals,mealDay,mealLoaded]);

  useEffect(()=>{const current=meals.find(x=>x.day===mealDay);if(guard)guard.current={blocked:drinksBusy||mealBusy||outingBusy||pending.current!==null||pendingOuting.current!==null,dirty:!!(editing||outingEdit||ratingEdit||drinkClock||drinkCups!=="1"||drinkKind!=="highball"||drinkSize!=="custom"||drinkVolume||drinkAbv||mealLunch!==(current?.lunchKind??"")||mealDinner!==(current?.dinnerKind??"")||mealLate!==(current?.lateMeal==null?"":String(current.lateMeal))||outingKind!=="bar")};},[guard,drinksBusy,mealBusy,outingBusy,editing,outingEdit,ratingEdit,drinkClock,drinkCups,drinkKind,drinkSize,drinkVolume,drinkAbv,mealLunch,mealDinner,mealLate,mealDay,meals,outingKind]);
  useEffect(()=>()=>{if(guard)guard.current={dirty:false,blocked:false};},[guard]);
  const historyRange=drinkHistoryRange(historyTo,jstDay());
  // The default GET is bounded to recent days. An explicitly selected older
  // day may only be present in the separately loaded history window.
  const visibleDrinks=mode==="record"
    ?[...new Map([...drinks,...historyDrinks].map(d=>[d.key,d])).values()]
    :drinks;
  const todayDrinks=visibleDrinks.filter(d=>localTime(d.observedAt).slice(0,10)===drinkDay);
  const todayAlcohol=todayDrinks.filter(d=>d.alcohol===1).reduce((n,d)=>n+d.cups,0);
  const todayNoAlcohol=todayDrinks.filter(d=>d.alcohol===0).reduce((n,d)=>n+d.cups,0);
  const todayKnownG=todayDrinks.filter(d=>d.alcohol===1).reduce((n,d)=>
    n+(pureAlcoholGrams(d)??0),0);
  const todayAssessed=todayDrinks.map(d=>assessDrinkAlcohol(d));
  const todayEstimatedG=todayAssessed.reduce((n,d)=>n+(d.basis==="estimated"?(d.grams??0):0),0);
  const todayUnknownCups=todayAssessed.reduce((n,d)=>n+d.unknownCups,0);
  const asOptionalNumber=(value:string):number|null=>value.trim()===""?null:Number(value);
  const draftVolume=asOptionalNumber(drinkVolume),draftAbv=asOptionalNumber(drinkAbv);
  const drinkCupCount=parseDrinkCupsInput(drinkCups);
  const editCupCount=parseDrinkCupsInput(editCups);
  const drinkTimeObserved=parseDrinkLocalDateTime(drinkTime);
  const drinkAmountValid=drinkCupCount!==null&&validDrinkAmounts(drinkKind,drinkCupCount,draftVolume,draftAbv);
  const drinkDraftValid=drinkAmountValid&&drinkTimeObserved!==null;
  const draftAlcohol=drinkKind==="non_alcohol"?0:1;
  const draftAssessment=assessDrinkAlcohol({
    kind:drinkKind,cups:drinkCupCount??0,volumeMl:draftVolume,abvPct:draftAbv,alcohol:draftAlcohol
  });
  const draftEquivalent=equivalentNormalServings({cups:drinkCupCount??0,volumeMl:draftVolume});
  const editVolumeMl=asOptionalNumber(editVolume),editAbvPct=asOptionalNumber(editAbv);
  const editDraftValid=editCupCount!==null&&validDrinkAmounts(editKind,editCupCount,editVolumeMl,editAbvPct);
  function setPresetSize(size:DrinkSize,editingRecord=false){
    const next=size==="custom"?"":String(referenceMl[size]);
    if(editingRecord){setEditSize(size);setEditVolume(next);}
    else{setDrinkSize(size);setDrinkVolume(next);}
  }
  async function refreshDrinks(selectedDay=historyTo){
    await loadDrinks();
    if(mode==="record"){
      if(selectedDay!==historyTo)setHistoryTo(selectedDay);
      else await loadHistory();
    }
  }
  async function addDrink(){
    const observedAt=parseDrinkLocalDateTime(drinkTime);
    if(drinksBusy||!drinkAmountValid||drinkCupCount===null||observedAt===null)return;
    setDrinksBusy(true);setDrinksError("");
    if(!pending.current)pending.current={
      key:crypto.randomUUID(),kind:drinkKind,size:drinkSize,cups:drinkCupCount,
      volumeMl:draftVolume,abvPct:draftAbv,observedAt
    };
    try{
      await mutate("/api/mvp/drinks","POST",pending.current);
      pending.current=null;await refreshDrinks(observedAt.slice(0,10));onSaved();
    }catch(e){
      await refreshDrinks();
      setDrinksError(e instanceof Error?e.message:"通信結果が不明です。同じ内容で再試行してください。");
    }finally{setDrinksBusy(false);}
  }
  function startEdit(d:Drink){
    setEditing(d);setEditKind(d.kind);setEditTime(localTime(d.observedAt));
    setEditCups(String(d.cups));setEditSize(d.size??"custom");
    setEditVolume(d.volumeMl===null?"":String(d.volumeMl));
    setEditAbv(d.abvPct===null?"":String(d.abvPct));
  }
  async function updateDrink(){
    if(!editing||drinksBusy||!editTime||!editDraftValid||editCupCount===null)return;
    setDrinksBusy(true);setDrinksError("");
    try{
      await mutate("/api/mvp/drinks","PATCH",{
        key:editing.key,kind:editKind,observedAt:jstObserved(editTime),
        cups:editCupCount,size:editSize,volumeMl:editVolumeMl,abvPct:editAbvPct,
        expectedObservedAt:editing.observedAt,expectedKind:editing.kind,
        expectedCups:editing.cups,expectedSize:editing.size,
        expectedVolumeMl:editing.volumeMl,expectedAbvPct:editing.abvPct
      });
      setEditing(null);await refreshDrinks(editTime.slice(0,10));onSaved();
    }catch(e){await refreshDrinks();setDrinksError(e instanceof Error?e.message:"訂正できませんでした。");}
    finally{setDrinksBusy(false);}
  }
  async function removeDrink(d:Drink){
    if(drinksBusy||!window.confirm("この飲酒記録を取り消しますか？"))return;
    setDrinksBusy(true);setDrinksError("");
    try{
      await mutate("/api/mvp/drinks","DELETE",{key:d.key,expectedObservedAt:d.observedAt,expectedKind:d.kind});
      if(editing?.key===d.key)setEditing(null);
      await refreshDrinks();onSaved();
    }catch(e){await refreshDrinks();setDrinksError(e instanceof Error?e.message:"取消できませんでした。");}
    finally{setDrinksBusy(false);}
  }
  async function saveMeal(){
    if(mealBusy||mealLoaded!==mealDay)return;setMealBusy(true);setMealsError("");
    const old=meals.find(m=>m.day===mealDay)??null;
    try{
      await mutate("/api/mvp/meals","PUT",{
        day:mealDay,lunchKind:mealLunch||null,dinnerKind:mealDinner||null,
        lateMeal:mealLate===""?null:Number(mealLate),expected:old});
      await loadMeals();onSaved();
    }catch(err){await loadMeals();setMealsError(err instanceof Error?err.message:"食事区分を保存できません。");}
    finally{setMealBusy(false);}
  }
  async function cancelMeal(){
    if(mealBusy)return;
    const old=meals.find(m=>m.day===mealDay);
    if(!old||!window.confirm("この日の手入力した食事区分を取り消しますか？"))return;
    setMealBusy(true);setMealsError("");
    try{
      await mutate("/api/mvp/meals","DELETE",{day:old.day,expected:old});
      await loadMeals();onSaved();
    }catch(err){await loadMeals();setMealsError(err instanceof Error?err.message:"取り消せませんでした。");}
    finally{setMealBusy(false);}
  }
  async function saveOuting(){
    if(outingBusy||outingLoaded!==outingDay)return;setOutingBusy(true);setOutingError("");
    const key=outingEdit?.key??(pendingOuting.current??=crypto.randomUUID());
    try{
      await mutate("/api/mvp/outings",outingEdit?"PATCH":"POST",{
        key,day:outingDay,category:outingKind,
        ...(outingEdit?{expectedDay:outingEdit.day,expectedCategory:outingEdit.category}:{})});
      pendingOuting.current=null;setOutingEdit(null);await loadOutings();onSaved();
    }catch(err){await loadOutings();setOutingError(err instanceof Error?err.message:"飲みの場を保存できません。");}
    finally{setOutingBusy(false);}
  }
  async function saveRating(){
    if(!ratingEdit||outingBusy||outingLoaded!==outingDay)return;
    const {row,value}=ratingEdit;
    setOutingBusy(true);setOutingError("");
    try{
      await mutate("/api/mvp/outings","PATCH",{
        key:row.key,expectedDay:row.day,expectedCategory:row.category,
        expectedEnjoyment:row.enjoyment??null,enjoyment:value===""?null:Number(value)});
      setRatingEdit(null);await loadOutings();onSaved();
    }catch(err){
      setRatingEdit(null);await loadOutings();setOutingError(err instanceof Error?err.message:"満足度を確認できません。再取得してください。");
    }finally{setOutingBusy(false);}
  }
  async function cancelOuting(row:Outing){
    if(outingBusy||!window.confirm("この参加記録を取り消しますか？"))return;
    setOutingBusy(true);setOutingError("");
    try{
      await mutate("/api/mvp/outings","DELETE",{
        key:row.key,expectedDay:row.day,expectedCategory:row.category,expectedEnjoyment:row.enjoyment??null});
      if(outingEdit?.key===row.key)setOutingEdit(null);
      if(ratingEdit?.row.key===row.key)setRatingEdit(null);
      await loadOutings();onSaved();
    }catch(err){await loadOutings();setOutingError(err instanceof Error?err.message:"取り消せませんでした。");}
    finally{setOutingBusy(false);}
  }
  function changeCompareDate(setter:(v:string)=>void,next:string){
    // Invalidate both the displayed result and any in-flight response. A result
    // for yesterday's selected range must never be shown under today's inputs.
    compareEpoch.current+=1;
    setter(next);setComparison(null);setCompareError("");setCompareBusy(false);
  }
  useEffect(()=>{if(analyticsAvailable!==true){compareEpoch.current++;evidenceSequence.current++;setComparison(null);setEvidence(null);setCompareError("");setEvidenceError("");setCompareBusy(false);setEvidenceBusy(false);}},[analyticsAvailable]);
  async function compare(){
    if(compareBusy||analyticsAvailable!==true)return;
    const epoch=++compareEpoch.current;
    setCompareBusy(true);setCompareError("");setComparison(null);
    try{
      const q=new URLSearchParams({aFrom,aTo,bFrom,bTo});
      const result=await jsonGet<CompareResult>("/api/mvp/compare?"+q);
      if(epoch===compareEpoch.current)setComparison(result);
    }catch(e){
      if(epoch===compareEpoch.current){
        setComparison(null);setCompareError(e instanceof Error?e.message:"期間を比較できません。");
      }
    }finally{if(epoch===compareEpoch.current)setCompareBusy(false);}
  }
  async function loadExperimentEvidence(id:string){
    if(analyticsAvailable!==true)return;
    const sequence=++evidenceSequence.current;
    setEvidenceBusy(true);setEvidenceError("");setEvidence(null);
    try{
      const data=await jsonGet<ExperimentEvidence>(
        "/api/mvp/experiments/evidence?"+new URLSearchParams({id}));
      if(sequence===evidenceSequence.current)setEvidence(data);
    }catch(e){
      if(sequence===evidenceSequence.current)setEvidenceError(
        e instanceof Error?e.message:"実験の比較根拠を取得できません。");
    }finally{if(sequence===evidenceSequence.current)setEvidenceBusy(false);}
  }
  async function createPlan(e:React.FormEvent){
    e.preventDefault();if(planBusy)return;
    setPlanBusy(true);setExperimentError("");
    try{
      await mutate("/api/mvp/experiments","POST",{
        id:crypto.randomUUID(),statement,targetAction,supportText:support,counterText:counter,
        unknownText:unknown,baselineText:baselineText.trim()||null,startsOn,endsOn});
      await loadExperiments();setStatement("");setTargetAction("");setBaselineText("");
      setSupport("");setCounter("");setUnknown("");
    }catch(err){setExperimentError(err instanceof Error?err.message:"行動計画を作成できません。");}
    finally{setPlanBusy(false);}
  }
  async function savePlanChanges(e:React.FormEvent){
    e.preventDefault();if(planBusy||!editingPlan)return;
    setPlanBusy(true);setExperimentError("");setPlanNotice("");
    try{
      await mutate("/api/mvp/experiments","PUT",{
        ...editingPlan,baselineText:editingPlan.baselineText.trim()||null
      });
      // Changing either date invalidates the previous matched-period evidence.
      evidenceSequence.current++;setEvidence(null);setEvidenceError("");
      setEditingPlan(null);
      await loadExperiments();
      setPlanNotice("行動計画を訂正しました。評価指標・目標のメモも保存しました。比較結果は次回表示時に再計算します。");
    }catch(err){
      setExperimentError(err instanceof Error?err.message:"行動計画を訂正できません。");
    }finally{setPlanBusy(false);}
  }
  async function decide(id:string){
    if(planBusy)return;setPlanBusy(true);setExperimentError("");
    try{
      await mutate("/api/mvp/experiments","PATCH",{
        id,decision:decision[id]??"unknown",outcomeText:outcomes[id]??""});
      await loadExperiments();
    }catch(err){setExperimentError(err instanceof Error?err.message:"本人判定を保存できません。");}
    finally{setPlanBusy(false);}
  }
  async function collectOwnerArchive(signal:AbortSignal):Promise<Blob>{
    const names=["body_measurements","activity_daily","lifestyle_days","outings","drink_entries","analysis_periods","behavior_hypotheses","behavior_experiments","drink_day_batches","drink_day_batch_rows","drink_day_amendments","drink_day_optional_details","drink_day_optional_receipts","life_capital_ledger","life_capital_personal_records","life_capital_personal_receipts","import_jobs","import_row_audit","import_job_target_manifest","import_target_audit","eclear_enrichment_jobs","eclear_enrichment_row_audit","eclear_enrichment_cell_audit","step_image_receipts","step_image_receipt_rows"];
    const invalid=()=>Error("一括出力の件数・ページ整合性を確認できません。ファイルは保存していません。");
    const get=async(q:Record<string,string>)=>{
      const r=await fetch("/api/mvp/export?"+new URLSearchParams(q),{credentials:"same-origin",cache:"no-store",signal,headers:{"X-Life-Log-Intent":"owner-export-v1"}});
      if(r.status===403&&await redirectOnExpiredOwnerSession(r))throw Error("ログインが必要です");
      if(!r.ok)throw Error("一括出力できません（HTTP "+r.status+"）。データは変更されていません。");
      if(!r.headers.get("Content-Type")?.startsWith("application/json"))throw invalid();
      return await r.json();
    };
    const manifest=async()=>{
      const m=await get({format:"archive-manifest"});
      if(m?.format!=="life-log-owner-archive-manifest-v1"||!m.counts||Object.keys(m.counts).length!==names.length||names.some(n=>!Number.isSafeInteger(m.counts[n])||m.counts[n]<0))throw invalid();
      return m.counts as Record<string,number>;
    };
    const counts=await manifest(),tables:Record<string,{count:number;rows:unknown[]}>={};
    let totalRows=0;
    for(const table of names){
      const rows:unknown[]=[];let after:string|null=null;
      do{
        const page=await get({format:"archive-page",table,...(after===null?{}:{after})});
        if(page?.format!=="life-log-owner-archive-page-v1"||page.table!==table||!Array.isArray(page.rows)||page.rows.length>100||page.rows.some((r:unknown)=>!r||typeof r!=="object"||Array.isArray(r)))throw invalid();
        if(page.next!==null&&(typeof page.next!=="string"||! /^(?:0|-?[1-9][0-9]{0,18})$/.test(page.next)||page.rows.length!==100||(after!==null&&BigInt(page.next)<=BigInt(after))))throw invalid();
        rows.push(...page.rows);
        if(rows.length>counts[table]||(page.next!==null&&rows.length>=counts[table]))throw invalid();
        after=page.next;
      }while(after!==null);
      if(rows.length!==counts[table])throw invalid();
      tables[table]={count:rows.length,rows};totalRows+=rows.length;
    }
    const final=await manifest();
    if(names.some(n=>counts[n]!==final[n])||!Number.isSafeInteger(totalRows))throw invalid();
    return new Blob([JSON.stringify({format:"life-log-owner-archive-v1",exportedAt:new Date().toISOString(),timezone:"Asia/Tokyo",complete:true,totalRows,
      scope:"retained owner business data and selected source audit metadata; not a full DB backup",
      exclusions:["auth/session/credentials","owner identity table","cryptographic hashes, salts and fingerprints","sync control and temporary assertions","records no longer retained","code-only built-in defaults"],
      consistency:"paged read; counts checked before and after; no global transactional snapshot",tables})],{type:"application/json"});
  }
  async function downloadCsv(archive=false){
    if(exportBusy)return;setExportError("");
    if(!archive&&Date.parse(exportTo)-Date.parse(exportFrom)>(exportMaxDays-1)*86400000){setExportError("現在は "+exportMaxDays+" 日以内のCSV出力を利用できます。期間を変更してください。");return;}
    const controller=new AbortController();exportRequest.current={controller,days:archive?0:(Date.parse(exportTo)-Date.parse(exportFrom))/86400000+1};
    setExportBusy(true);
    try{
      let blob:Blob;
      if(archive)blob=await collectOwnerArchive(controller.signal);
      else{
        const q=new URLSearchParams({from:exportFrom,to:exportTo});
        const res=await fetch("/api/mvp/export?"+q,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(res.status===403 && await redirectOnExpiredOwnerSession(res))throw Error("ログインが必要です");
        if(!res.ok)throw Error("CSVを出力できません（HTTP "+res.status+"）");
        blob=await res.blob();
      }
      if(controller.signal.aborted)return;
      const url=URL.createObjectURL(blob);
      try{
        const a=document.createElement("a");a.href=url;a.download=archive?"life-log-owner-archive-"+jstDay()+".json":"life-log-"+exportFrom+"-"+exportTo+".csv";
        document.body.appendChild(a);a.click();a.remove();
      }finally{URL.revokeObjectURL(url);}
    }catch(err){setExportError(controller.signal.aborted?"利用条件が変わったため出力を中断しました。":err instanceof Error?err.message:archive?"一括出力に失敗しました。":"CSV出力に失敗しました。");}
    finally{if(exportRequest.current?.controller===controller){exportRequest.current=null;setExportBusy(false);}}
  }

  return <>
    {mode==="analysis"&&analyticsAvailable===true&&<HypothesisDashboard/>}
    {mode==="analysis"&&analyticsAvailable!==true&&<p role="status">{analyticsAvailable===null?"分析の利用可否を確認中です。":"長期分析は現在利用停止中です。日常入力・履歴・行動計画は利用できます。"}</p>}
    {(mode==="quick"||mode==="record")&&<section className="panel drinks-panel" aria-labelledby="drink-title">
      <h2 id="drink-title">{mode==="quick"?"今日の飲酒":"飲酒を記録・訂正"}</h2>
      <p className="metric" aria-live="polite">{mode==="quick"?"今日":"選択日"}の注文杯数：お酒 {todayAlcohol} 杯 ／ ノンアル {todayNoAlcohol} 杯</p>{dateOnly.some(b=>b.day===drinkDay)&&<p className="hint">上記は時刻付き記録のみです。日付のみの追加記録と重複判定は下の履歴・カレンダーを参照してください。</p>}
      <p className="hint" aria-live="polite">参考純アルコール量：入力値からの計算 {Math.round(todayKnownG*10)/10}g
        ／ 簡易推定 約{Math.round(todayEstimatedG*10)/10}g
        {todayUnknownCups>0?` ／ 推定できないお酒 ${todayUnknownCups}杯`:""}。
        推定は個人用の仮定値で、実測値や安全量ではありません。
      </p>
      {mode==="record"&&<p className="hint">前日の記録を入力しやすいよう日付を初期表示しています。飲んだ時刻は自動推定しません。実際の時刻を選んでください。日付をまたいだ飲酒は実際に飲んだ日で記録します。</p>}
      <div className="mvp-grid" aria-label="飲酒の種類と量">
        <label>お酒の種類<select value={drinkKind} disabled={drinksBusy}
          onChange={e=>{const kind=e.target.value as Kind;setDrinkKind(kind);
            if(kind==="non_alcohol")setDrinkAbv("");}}>
          {Object.entries(names).map(([kind,label])=>
            <option key={kind} value={kind}>{label}</option>)}
        </select></label>
        <label>飲んだ日（日本時間）<input id="drink-day-new" type="date"
          value={drinkDay} max={jstDay()} disabled={drinksBusy}
          onChange={e=>setDrinkDay(e.target.value)}/></label>
        <label>飲んだ時刻（日本時間）<input id="drink-clock-new" type="time" required
          value={drinkClock} disabled={drinksBusy} aria-invalid={drinkTimeObserved===null}
          onChange={e=>setDrinkClock(e.target.value)}/></label>
        <button type="button" disabled={drinksBusy} onClick={()=>{
          setDrinkDay(jstDay());setDrinkClock(jstNow().slice(11,16));
        }}>日時を今に戻す</button>
        <label>注文した杯数（1〜50）<input id="drink-cups-new" className="drink-cups-input"
          type="text" inputMode="numeric" pattern="[0-9]*" maxLength={2} autoComplete="off"
          value={drinkCups} disabled={drinksBusy} aria-invalid={drinkCupCount===null}
          onFocus={e=>e.currentTarget.select()}
          onClick={e=>e.currentTarget.select()}
          onChange={e=>setDrinkCups(e.target.value)}/></label>
      </div>
      <details className="sub-details">
        <summary>容量・度数を確認／変更（任意）</summary>
        <div className="mvp-grid">
          <label>サイズ（分かる場合）<select value={drinkSize} disabled={drinksBusy}
            onChange={e=>setPresetSize(e.target.value as DrinkSize)}>
            {(Object.entries(sizeNames) as [DrinkSize,string][]).map(([size,label])=>
              <option key={size} value={size}>{label}</option>)}
          </select></label>
          <label>1杯の容量（ml）<input type="number" min="1" max="3000" step="1"
            value={drinkVolume} disabled={drinksBusy}
            onChange={e=>setDrinkVolume(e.target.value)}/></label>
          <label>度数（%・分かる場合だけ）<input type="number" min="0" max="100" step="0.1"
            value={drinkAbv} disabled={drinksBusy||drinkKind==="non_alcohol"}
            placeholder="不明なら空欄" onChange={e=>setDrinkAbv(e.target.value)}/></label>
        </div>
        <p className="hint">入力欄が空なら酒類別の個人用仮定（例：サーバーハイボール250ml・5%、テキーラ30ml・40%）で簡易推定します。
          実際の容量・度数が分かる場合のみ入力してください。入力済みの数値は元データとして保存し、推定値は保存しません。</p>
      </details>
      <p aria-live="polite">参考純アルコール量：
        <strong>{draftAssessment.grams===null?"不明":
          (draftAssessment.basis==="estimated"?"簡易推定 約":"")+draftAssessment.grams+"g"}</strong>
        {draftAssessment.basis==="entered"?"（入力された容量・度数から計算）":""}
        {draftAssessment.basis==="estimated"?"（個人用の暫定仮定・"+personalAlcoholRule+"）":""}
        {draftEquivalent!==null?" ／ 入力された容量の普通350ml換算 "+draftEquivalent+"杯分":""}
      </p>
      <button type="button" disabled={drinksBusy||!drinkDraftValid} onClick={()=>void addDrink()}>
        {drinksBusy?"登録中…":drinkCupCount===null?"杯数を入力":names[drinkKind]+"を"+drinkCupCount+"杯記録"}
      </button>
      {!drinkAmountValid&&<p role="alert">杯数・容量・度数を確認してください。ノンアルは度数を空欄にしてください。</p>}
      {drinkTimeObserved===null&&<p role="alert">飲んだ日時を確認してください。過去366日以内で、未来の日時は登録できません。</p>}
      {mode==="record"&&<button type="button" disabled={drinksBusy||historyBusy} onClick={()=>void refreshDrinks()}>飲酒履歴を更新</button>}
      {drinksError&&<p role="alert">{drinksError}</p>}
      {mode==="record"&&<details className="sub-details"><summary>飲酒履歴を期間指定して確認・訂正する</summary>
        <h3>飲酒履歴（30日単位）</h3>
        <div className="mvp-grid">
          <label>履歴の終了日（日本時間）<input id="drink-history-to" type="date"
            value={historyTo} max={jstDay()} disabled={drinksBusy}
            aria-invalid={historyRange===null}
            onChange={e=>{setEditing(null);setHistoryTo(e.target.value);}}/></label>
          <button type="button" onClick={()=>{setEditing(null);setHistoryTo(jstDay());}}
            disabled={drinksBusy}>直近30日へ戻る</button>
        </div>
        {historyRange&&<p className="hint">表示期間：{historyRange.from} 〜 {historyRange.to}（30日間）</p>}
        {historyBusy&&<p role="status">履歴を取得中…</p>}
        {historyError&&<p role="alert">{historyError}</p>}
        {!historyBusy&&!historyError&&historyDrinks.length===0&&dateOnly.length===0&&<p className="hint">選択した期間に飲酒記録はありません。</p>}
        {dateOnly.length>0&&<><h4>日付のみの追加記録（時刻不明）</h4><ul>{dateOnly.map(b=><li key={b.operationId}>{b.day}：{b.state==="none"?"飲酒なし（明示）":b.rows.map(x=>drinkNames[x.kind]+" "+(x.cups===null?"杯数不明":x.cups+"杯")).join("、")} ／ revision {b.revision}{b.projection&&<><br/>原本：{b.projection.original.rows.map(x=>drinkNames[x.kind]+" "+(x.cups===null?"不明":x.cups+"杯")).join("、")||"飲酒なし"} ／ {b.projection.active?"訂正後":"取消済み"} ／ {b.projection.coverage==="included"?"CSVに含む":b.projection.coverage==="additional"?"追加分":"未解決"}{b.projection.sourceChanged?"（出典変更・再確認必要）":""}</>}</li>)}</ul><p className="hint">重複・競合の判定は月間カレンダーを参照してください。</p></>}
        <ul>{historyDrinks.map(d=><li key={d.key} className="mvp-entry">
          <span>{localTime(d.observedAt).replace("T"," ")} · {names[d.kind]} {d.cups}杯
            {d.size?" · "+sizeNames[d.size]:""}
            {d.volumeMl===null?" · 容量不明":" · "+d.volumeMl+"ml/杯"}
            {" · "+(assessDrinkAlcohol(d).grams===null?"アルコール量不明":
              (assessDrinkAlcohol(d).basis==="estimated"?"簡易推定 約":"")+
              assessDrinkAlcohol(d).grams+"g")}
          </span>
          <button type="button" disabled={drinksBusy} onClick={()=>startEdit(d)}>訂正</button>
          <button type="button" disabled={drinksBusy} onClick={()=>void removeDrink(d)}>取消</button>
        </li>)}</ul>
        {editing&&<div className="mvp-edit">
          <h3>種類・サイズ・杯数・日時を訂正</h3>
          <label>種類<select value={editKind} onChange={e=>{const kind=e.target.value as Kind;
            setEditKind(kind);if(kind==="non_alcohol")setEditAbv("");}}>
            {Object.entries(names).map(([kind,label])=>
              <option key={kind} value={kind}>{label}</option>)}
          </select></label>
          <details className="sub-details"><summary>容量・度数（任意）</summary>
            <label>サイズ<select value={editSize}
              onChange={e=>setPresetSize(e.target.value as DrinkSize,true)}>
              {(Object.entries(sizeNames) as [DrinkSize,string][]).map(([size,label])=>
                <option key={size} value={size}>{label}</option>)}
            </select></label>
            <label>1杯の容量（ml）<input type="number" min="1" max="3000" step="1"
              value={editVolume} onChange={e=>setEditVolume(e.target.value)}/></label>
            <label>度数（%）<input type="number" min="0" max="100" step="0.1"
              disabled={editKind==="non_alcohol"} value={editAbv}
              onChange={e=>setEditAbv(e.target.value)}/></label>
          </details>
          <label>杯数（1〜50）<input id="drink-cups-edit" className="drink-cups-input"
            type="text" inputMode="numeric" pattern="[0-9]*" maxLength={2} autoComplete="off"
            value={editCups} aria-invalid={editCupCount===null}
            onFocus={e=>e.currentTarget.select()}
            onClick={e=>e.currentTarget.select()}
            onChange={e=>setEditCups(e.target.value)}/></label>
          <p className="hint">参考純アルコール：
            {assessDrinkAlcohol({kind:editKind,cups:editCupCount??0,volumeMl:editVolumeMl,
              abvPct:editAbvPct,alcohol:editKind==="non_alcohol"?0:1}).grams===null
              ?"不明"
              :(assessDrinkAlcohol({kind:editKind,cups:editCupCount??0,volumeMl:editVolumeMl,
                abvPct:editAbvPct,alcohol:editKind==="non_alcohol"?0:1}).basis==="estimated"?"簡易推定 約":"")+
                assessDrinkAlcohol({kind:editKind,cups:editCupCount??0,volumeMl:editVolumeMl,
                  abvPct:editAbvPct,alcohol:editKind==="non_alcohol"?0:1}).grams+"g"}
          </p>
          <label>実際の日時（JST）<input type="datetime-local" value={editTime}
            max={jstNow()} onChange={e=>setEditTime(e.target.value)}/></label>
          <button type="button" disabled={drinksBusy||!editTime||!editDraftValid}
            onClick={()=>void updateDrink()}>訂正を保存</button>
          {editCupCount===null&&<p role="alert">杯数は1〜50の整数で入力してください。</p>}
          <button type="button" disabled={drinksBusy} onClick={()=>setEditing(null)}>やめる</button>
        </div>}
      </details>}
    </section>}

    {mode==="record"&&<section className="panel" aria-labelledby="meals-title">
      <h2 id="meals-title">食事区分・夜食</h2>
      <p className="hint">1日の食事・夜食が確定する前日を初期表示します。選んでいない項目は「不明」として保存し、記録がない日を外食なし・夜食なしとはみなしません。</p>
      <div className="mvp-grid">
        <label>日付（JST）<input id="meal-day" type="date" value={mealDay} max={jstDay()}
          onChange={e=>setMealDay(e.target.value)}/></label>
        <label>昼食<select disabled={mealLoaded!==mealDay||mealBusy} value={mealLunch} onChange={e=>setMealLunch(e.target.value)}>
          <option value="">不明・未入力</option>
          {Object.entries(mealLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>夕食<select disabled={mealLoaded!==mealDay||mealBusy} value={mealDinner} onChange={e=>setMealDinner(e.target.value)}>
          <option value="">不明・未入力</option>
          {Object.entries(mealLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
        <label>夜食<select disabled={mealLoaded!==mealDay||mealBusy} value={mealLate} onChange={e=>setMealLate(e.target.value)}>
          <option value="">不明・未入力</option><option value="0">なし</option><option value="1">あり</option>
        </select></label>
      </div>
      <button type="button" disabled={mealBusy||mealLoaded!==mealDay} onClick={()=>void saveMeal()}>食事区分を保存・訂正</button>
      <button type="button" disabled={mealBusy||mealLoaded!==mealDay||!meals.some(x=>x.day===mealDay)}
        onClick={()=>void cancelMeal()}>この日の手入力を取消</button>
      {mealsError&&<p role="alert">{mealsError}</p>}
      <p className="hint">直近の本人手入力：{meals.length}日。CSV由来の食事記録は上書きしません。</p>
    </section>}
    {mode==="record"&&<section className="panel" aria-labelledby="outings-title">
      <h2 id="outings-title">飲みの場・会食の参加</h2>
      <p className="hint">前日までに確定した参加を入力しやすい日付にしています。参加回数は飲酒杯数とは別に記録し、飲酒しない会食も残せます。</p>
      <div className="mvp-grid">
        <label>日付（JST）<input id="outing-day" type="date" value={outingDay} max={jstDay()}
          disabled={outingBusy||!!ratingEdit} onChange={e=>setOutingDay(e.target.value)}/></label>
        <label>場の種類<select value={outingKind} onChange={e=>setOutingKind(e.target.value as Outing["category"])}>
          {Object.entries(venueLabel).map(([k,v])=><option key={k} value={k}>{v}</option>)}
        </select></label>
      </div>
      <button type="button" disabled={outingBusy||!!ratingEdit} onClick={()=>void saveOuting()}>
        {outingEdit?"参加記録を訂正":"参加を記録"}</button>
      {outingEdit&&<button type="button" disabled={outingBusy} onClick={()=>{
        setOutingEdit(null);setOutingDay(defaultCompletedDay());setOutingKind("bar");
      }}>訂正をやめる</button>}
      {outingError&&<p role="alert">{outingError}</p>}
      <ul>{outings.map(row=><li className="mvp-entry" key={row.key}>
        <span>{row.day} · {venueLabel[row.category]}{row.enjoyment!=null?" · 満足度 "+row.enjoyment+"/5":""}</span>
        <button type="button" disabled={outingBusy||!!outingEdit||!!ratingEdit} aria-expanded={ratingEdit?.row.key===row.key}
          onClick={()=>setRatingEdit({row,value:row.enjoyment==null?"":String(row.enjoyment)})}>追加情報（任意）</button>
        {ratingEdit?.row.key===row.key&&<fieldset style={{width:"100%",minWidth:0}}><legend>交流満足度</legend>
          <label>満足度（1〜5）<select aria-label="交流満足度" disabled={outingBusy} value={ratingEdit.value}
            onChange={e=>setRatingEdit({...ratingEdit,value:e.target.value})}>
            <option value="">未記録（解除）</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n}</option>)}
          </select></label>
          <button type="button" disabled={outingBusy||outingLoaded!==outingDay} onClick={()=>void saveRating()}>満足度を保存</button>
          <button type="button" disabled={outingBusy} onClick={()=>setRatingEdit(null)}>追加情報を閉じる</button>
        </fieldset>}
        <button type="button" disabled={outingBusy||!!ratingEdit} onClick={()=>{
          setOutingEdit(row);setOutingDay(row.day);setOutingKind(row.category);
        }}>訂正</button>
        <button type="button" disabled={outingBusy||!!ratingEdit} onClick={()=>void cancelOuting(row)}>取消</button>
      </li>)}</ul>
    </section>}
    {mode==="analysis"&&analyticsAvailable===true&&<section className="panel" aria-labelledby="compare-title">
      <h2 id="compare-title">2期間の体重・生活比較</h2>
      <p className="hint">両期間は重ならないよう指定してください。測定数が少ない場合、変化や原因を断定しません。</p>
      <div className="mvp-grid">
        <fieldset><legend>比較期間A</legend>
          <label>開始<input type="date" value={aFrom} max={jstDay()} onChange={e=>changeCompareDate(setAFrom,e.target.value)}/></label>
          <label>終了<input type="date" value={aTo} max={jstDay()} onChange={e=>changeCompareDate(setATo,e.target.value)}/></label>
        </fieldset>
        <fieldset><legend>比較期間B</legend>
          <label>開始<input type="date" value={bFrom} max={jstDay()} onChange={e=>changeCompareDate(setBFrom,e.target.value)}/></label>
          <label>終了<input type="date" value={bTo} max={jstDay()} onChange={e=>changeCompareDate(setBTo,e.target.value)}/></label>
        </fieldset>
      </div>
      <button type="button" disabled={compareBusy} onClick={()=>void compare()}>期間を比較</button>
      {compareError&&<p role="alert">{compareError}</p>}
      {comparison&&<>
        <p className="hint">{comparison.disclaimer}</p>
        <div className="mvp-periods">
          {([["A",comparison.a],["B",comparison.b]] as const).map(([name,p])=><section key={name}>
            <h3>期間{name}：{p.from} ～ {p.to}</h3>
            <dl>
              <dt>期間内の最初の実測</dt><dd>{weightEvidence(p.weight.startDay,p.weight.startKg,p.weight.startMeasuredAt,p.weight.startSource)}</dd>
              <dt>期間内の最後の実測</dt><dd>{weightEvidence(p.weight.endDay,p.weight.endKg,p.weight.endMeasuredAt,p.weight.endSource)}</dd>
              <dt>体重の変化</dt><dd>{p.weight.deltaKg===null?"実測が2日未満のため算出不可":render(p.weight.deltaKg," kg")}</dd>
              <dt>体重の観測・欠測</dt><dd>実測 {p.weight.observedDays}日／{p.calendarDays}日、欠測 {p.weight.missingDays}日</dd>
              <dt>平均歩数</dt><dd>{render(p.steps.mean," 歩")}（観測 {p.steps.observedDays}日／{p.calendarDays}日、欠測 {p.steps.missingDays}日、実測0歩 {p.steps.zeroDays}日）</dd>
              <dt>歩数の出典</dt><dd>{p.steps.sources.length?p.steps.sources.join("・"):"観測なし"}</dd>
              <dt>飲酒日数（あり・なし・不明）</dt><dd>飲酒あり {p.drinking.drinkingDays}日／飲酒なし {p.drinking.nondrinkingDays}日／不明 {p.drinking.missingDays}日（観測 {p.drinking.observedDays}日／{p.calendarDays}日）</dd>
              <dt>実際に記録したお酒</dt><dd>{p.drinking.recordedAlcoholCups}杯（ノンアル {p.drinking.recordedNonAlcoholCups}杯）{p.drinking.dateOnlyUnknownCount?` ／ 杯数不明 ${p.drinking.dateOnlyUnknownCount}記録`:""}{p.drinking.dateOnlyConflictDays?` ／ 競合 ${p.drinking.dateOnlyConflictDays}日・追加分除外`:""}</dd>
              <dt>参考純アルコール（度数・容量が分かる分）</dt>
              <dd>{p.drinking.knownAlcoholG}g
                {p.drinking.unknownAlcoholCups>0?` ／ 未算出 ${p.drinking.unknownAlcoholCups}杯`:""}
              </dd>
              <dt>外食（昼・夜）</dt><dd>{p.meals.restaurantLunchDays}昼／{p.meals.restaurantDinnerDays}夜</dd>
              <dt>中食（昼・夜）</dt><dd>{p.meals.takeoutLunchDays}昼／{p.meals.takeoutDinnerDays}夜</dd>
              <dt>食事区分の観測・不明</dt><dd>昼：観測 {p.meals.observedLunchDays}日・不明 {p.calendarDays-p.meals.observedLunchDays}日 ／ 夜：観測 {p.meals.observedDinnerDays}日・不明 {p.calendarDays-p.meals.observedDinnerDays}日</dd>
              <dt>夜食</dt><dd>あり {p.meals.lateMealDays}日／観測 {p.meals.lateMealObservedDays}日（不明 {p.calendarDays-p.meals.lateMealObservedDays}日）</dd>
              <dt>飲みの場への参加</dt><dd>{p.outings.visits}回（会社 {p.outings.work}・居酒屋/バー {p.outings.bar}・その他 {p.outings.other}）</dd>
            </dl>
          </section>)}
        </div>
      </>}
    </section>}
    {mode==="analysis"&&<section className="panel" aria-labelledby="experiment-title">
      <h2 id="experiment-title">行動実験・本人による判定</h2>
      <p className="hint">仮説を1つ登録し、終了時に根拠と反証を確認して継続・修正・終了・不明を選びます。</p>
      <form onSubmit={e=>void createPlan(e)}>
        <div className="mvp-grid">
          <label>検証したい仮説<input required maxLength={600} value={statement}
            onChange={e=>setStatement(e.target.value)} placeholder="例：夕食後の散歩と体重推移の関係"/></label>
          <label>行動計画<input required maxLength={600} value={targetAction}
            onChange={e=>setTargetAction(e.target.value)} placeholder="例：夕食後に20分歩く"/></label>
          <label>比較基準・評価指標・目標（任意）<textarea maxLength={1200}
            value={baselineText} onChange={e=>setBaselineText(e.target.value)}
            placeholder="例：週平均歩数8,000歩を目安にする。体重7日平均も確認する"/></label>
          <label>支持する材料<textarea maxLength={1200} value={support} onChange={e=>setSupport(e.target.value)}/></label>
          <label>反証する材料<textarea maxLength={1200} value={counter} onChange={e=>setCounter(e.target.value)}/></label>
          <label>まだわからないこと<textarea maxLength={1200} value={unknown} onChange={e=>setUnknown(e.target.value)}/></label>
          <label>開始日<input type="date" value={startsOn} onChange={e=>setStartsOn(e.target.value)}/></label>
          <label>終了日<input type="date" value={endsOn} onChange={e=>setEndsOn(e.target.value)}/></label>
        </div>
        <button type="submit" disabled={planBusy||!statement.trim()||!targetAction.trim()}>行動計画を登録</button>
      </form>
      {experimentError&&<p role="alert">{experimentError}</p>}
      {planNotice&&<p role="status">{planNotice}</p>}
      {experimentList.map(x=><article key={x.id} className="mvp-plan">
        <h3>{x.statement}</h3>
        <p>{x.startsOn} ～ {x.endsOn} ／ {x.targetAction}</p>
        <p>比較基準・評価指標・目標：{x.baselineText||"未設定（任意）"}</p>
        <p>支持：{x.supportText||"未記録"} ／ 反証：{x.counterText||"未記録"}</p>
        <p>不明点：{x.unknownText||"未記録"}</p>
        {x.decision===null&&<div>
          {editingPlan?.id===x.id
            ?<form onSubmit={e=>void savePlanChanges(e)} aria-label="行動計画の訂正">
              <div className="mvp-grid">
                <label>訂正する行動計画<input required maxLength={600}
                  value={editingPlan.targetAction}
                  onChange={e=>setEditingPlan(old=>old?{...old,targetAction:e.target.value}:null)}/></label>
                <label>比較基準・評価指標・目標の訂正（任意）<textarea maxLength={1200}
                  value={editingPlan.baselineText}
                  onChange={e=>setEditingPlan(old=>old?{...old,baselineText:e.target.value}:null)}/></label>
                <label>訂正する開始日<input required type="date" value={editingPlan.startsOn}
                  onChange={e=>setEditingPlan(old=>old?{...old,startsOn:e.target.value}:null)}/></label>
                <label>訂正する終了日<input required type="date" value={editingPlan.endsOn}
                  onChange={e=>setEditingPlan(old=>old?{...old,endsOn:e.target.value}:null)}/></label>
              </div>
              <p className="hint">期間を訂正すると前後比較の対象日も変わります。体重・歩数などの原本は変更しません。</p>
              <button type="submit" disabled={planBusy||!editingPlan.targetAction.trim()||
                !editingPlan.startsOn||!editingPlan.endsOn}>訂正を保存</button>
              <button type="button" disabled={planBusy} onClick={()=>setEditingPlan(null)}>訂正を取り消す</button>
            </form>
            :<button type="button" disabled={planBusy}
              onClick={()=>{setExperimentError("");setPlanNotice("");setEditingPlan({
                id:x.id,targetAction:x.targetAction,startsOn:x.startsOn,endsOn:x.endsOn,
                baselineText:x.baselineText??"",expectedBaselineText:x.baselineText,
                expectedTargetAction:x.targetAction,expectedStartsOn:x.startsOn,expectedEndsOn:x.endsOn
              });}}>計画・期間を訂正</button>}
        </div>}
        <button type="button" disabled={evidenceBusy||analyticsAvailable!==true}
          onClick={()=>void loadExperimentEvidence(x.id)}>この実験の前後を比較</button>
        {evidenceBusy&&<p role="status">実測記録を照合中…</p>}
        {evidenceError&&<p role="alert">{evidenceError}</p>}
        {analyticsAvailable===true&&evidence?.id===x.id&&<section className="mvp-experiment-evidence" aria-label="行動実験の比較根拠">
          <h4>開始前と実行期間の比較</h4>
          <p className="hint">状態：{evidence.status==="not_started"?"開始前":evidence.status==="in_progress"?"実行中（途中経過）":"予定期間終了"} ／ 基準日 {evidence.asOf}</p>
          <p className="hint">{evidence.disclaimer}</p>
          {evidence.before&&evidence.during
            ?<div className="mvp-periods">
              {([["開始前",evidence.before],["実行期間",evidence.during]] as const).map(([label,p])=>
                <section key={label}>
                  <h5>{label}：{p.from} ～ {p.to}（{p.calendarDays}日）</h5>
                  <dl>
                    <dt>7日平均体重</dt><dd>{p.weight.lastSevenWindowDays<7?"対象期間が7日未満":
                      p.weight.lastSevenMeanKg===null?"測定不足（7日中4日以上が必要）":render(p.weight.lastSevenMeanKg," kg")}
                      （観測 {p.weight.lastSevenObservedDays}日／{p.weight.lastSevenWindowDays}日）
                    </dd>
                    <dt>体重変化・測定日数</dt><dd>{p.weight.deltaKg===null?"2測定日未満で算出不可":render(p.weight.deltaKg," kg")}
                      （観測 {p.weight.observedDays}日／{p.calendarDays}日、欠測 {p.weight.missingDays}日）
                    </dd>
                    <dt>平均歩数</dt><dd>{render(p.steps.mean," 歩")}（観測 {p.steps.observedDays}日・欠測 {p.steps.missingDays}日、出典 {p.steps.sources.join("・")||"観測なし"}）</dd>
                    <dt>飲酒あり・なし・不明</dt><dd>{p.drinking.drinkingDays}日・{p.drinking.nondrinkingDays}日・{p.drinking.missingDays}日</dd>
                    <dt>記録されたお酒の杯数</dt><dd>{p.drinking.recordedAlcoholCups}杯（記録がない杯数は推定しません）</dd>
                    <dt>外食・飲みの場</dt><dd>外食 昼{p.meals.restaurantLunchDays}日／夜{p.meals.restaurantDinnerDays}日
                      （観測 昼{p.meals.observedLunchDays}日・夜{p.meals.observedDinnerDays}日）、
                      飲みの場 {p.outings.visits}回</dd>
                  </dl>
                </section>)}
            </div>
            :<p>開始前のため比較データはありません。未来の測定値を0として扱いません。</p>}
          <p className="hint">評価指標・目標は本人が記入した参考メモです。自動達成判定はしません。体重・歩数・飲酒が一緒に変わっても、行動の因果効果とは断定しません。最終判定は本人が行います。</p>
        </section>}
        {x.decision?<p>本人判定：{({continue:"継続",revise:"修正",stop:"終了",unknown:"不明"} as Record<string,string>)[x.decision]||x.decision}
          {x.outcomeText?" · "+x.outcomeText:""}</p>:<div>
          <label>振り返り<textarea maxLength={1200} value={outcomes[x.id]??""}
            onChange={e=>setOutcomes(s=>({...s,[x.id]:e.target.value}))}/></label>
          <label>本人判定<select value={decision[x.id]??"unknown"}
            onChange={e=>setDecision(s=>({...s,[x.id]:e.target.value}))}>
            <option value="continue">継続</option><option value="revise">修正</option>
            <option value="stop">終了</option><option value="unknown">不明</option>
          </select></label>
          <button type="button" disabled={planBusy} onClick={()=>void decide(x.id)}>判定を保存</button>
        </div>}
      </article>)}
    </section>}
    {mode==="data"&&<section className="panel" aria-labelledby="export-title">
      <h2 id="export-title">本人データのCSV再出力</h2>
      <p className="hint">現在の出力上限：{exportMaxDays}日。長期分析停止中も短期間の出力は利用できます。</p>
      <p className="hint">体重、歩数、飲酒、食事、飲みの場を元の出典とともにCSVへ出力します。欠測は空欄です。</p>
      <div className="mvp-grid">
        <label>開始日<input type="date" value={exportFrom} max={jstDay()}
          onChange={e=>setExportFrom(e.target.value)}/></label>
        <label>終了日<input type="date" value={exportTo} max={jstDay()}
          onChange={e=>setExportTo(e.target.value)}/></label>
      </div>
      <button type="button" disabled={exportBusy} onClick={()=>void downloadCsv()}>CSVを書き出す</button>
      <h3>移行用・全期間の生活データ</h3>
      <p className="hint">体組成、飲酒の予定・訂正、活動・店舗、勤怠、行動実験など、保存済みの生活記録をJSONでまとめて出力します。認証情報は含みません。出力中は記録を変更せず、画面を開いたままにしてください。ダウンロードしたファイルは本人限定で保管してください。</p>
      <button type="button" disabled={exportBusy} onClick={()=>void downloadCsv(true)}>既存データを一括ダウンロード（JSON）</button>
      {exportError&&<p role="alert">{exportError}</p>}
    </section>}
  </>;
}

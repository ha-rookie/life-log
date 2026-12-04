import {readC2Snapshot} from "../src/worker/drink-day-effective";
import {describe,it,expect} from "vitest";
import {resolveDateEvidence,type DateBatch} from "../src/shared/drink-day-evidence";
import {buildAnalysisMetrics} from "../src/shared/analysis-metrics";
const day="2025-01-02",batch:DateBatch={day,operationId:"synthetic",revision:1,state:"drank",recordedAt:"2025-01-03T00:00:00Z",rows:[{kind:"beer",cups:2,volumeMl:null,abvPct:null},{kind:"highball",cups:null,volumeMl:null,abvPct:null}]};
describe("C2 consumer evidence",()=>{
 it("retains unknown count and known cups, no fictitious grams",()=>{const e=resolveDateEvidence([batch],3,[]);expect(e).toMatchObject({conflict:false,knownCups:2,unknownCount:1,enteredG:0,fullyQuantified:false});const r=buildAnalysisMetrics({bodies:[],steps:[],lifestyles:[],drinks:[],dateOnly:[batch]},day);expect(r.windows[0].drinking).toMatchObject({drinkingDays:1,recordedAlcoholCups:2,dateOnlyUnknownCount:1});expect(r.daily.at(-1)).toMatchObject({drinkingStatus:"yes",alcoholG:null,dateOnlyUnknownCount:1});});
 it("holds overlapping aggregate after import and excludes conflicting addition",()=>{const r=buildAnalysisMetrics({bodies:[],steps:[],lifestyles:[{local_day:day,drinking_presence:1,source_id:"csv:lifestyle"}],drinks:[],dateOnly:[batch]},day);expect(r.windows[0].drinking).toMatchObject({recordedAlcoholCups:0,dateOnlyConflictDays:1});expect(r.daily.at(-1)).toMatchObject({drinkingStatus:"unknown",alcoholG:null,dateOnlyConflict:true});});
 it("nonalcohol alone does not imply abstinence; explicit none is distinct",()=>{const non:DateBatch={...batch,state:"non_alcohol_only",rows:[{kind:"non_alcohol",cups:1,volumeMl:null,abvPct:null}]};const r=buildAnalysisMetrics({bodies:[],steps:[],lifestyles:[],drinks:[],dateOnly:[non]},day);expect(r.daily.at(-1)?.drinkingStatus).toBe("unknown");const no=buildAnalysisMetrics({bodies:[],steps:[],lifestyles:[],drinks:[],dateOnly:[{...batch,state:"none",rows:[]}]},day);expect(no.daily.at(-1)).toMatchObject({drinkingStatus:"no",alcoholG:0});});
});
it("effective inclusion and additional distinguish aggregate coverage and retraction",()=>{const b:DateBatch={...batch,projection:{active:true,revision:1,coverage:"included",sourceChanged:false,original:{state:batch.state,rows:batch.rows},events:[]}},daily=[{drinking_presence:1}];expect(resolveDateEvidence([b],3,daily)).toMatchObject({conflict:false,knownCups:0,unknownCount:0,aggregate:true});b.projection!.coverage="additional";expect(resolveDateEvidence([b],3,daily)).toMatchObject({conflict:false,knownCups:2,unknownCount:1,aggregate:true});b.projection!.coverage="unresolved";expect(resolveDateEvidence([b],3,daily).conflict).toBe(true);b.projection!.active=false;expect(resolveDateEvidence([b],3,[])).toMatchObject({knownCups:0,unknownCount:0,yes:false,conflict:false});});

it("requires a complete atomic read batch rather than independent fallback SELECTs",async()=>{
 const queries:unknown[][]=[];let calls=0;
 const prepare=(sql:string)=>({bind:(...args:unknown[])=>{queries.push([sql,...args]);return {all:async<T>():Promise<{results:T[]}>=>{throw Error("INDEPENDENT_READ");}};}});
 const extra={results:[{sentinel:1}]};const db={prepare,batch:async(s:unknown[])=>{calls++;expect(s).toHaveLength(3);return [extra,{results:[]},{results:[]}];}};
 expect(await readC2Snapshot(db,"owner",day,day,[{}])).toEqual({extra:[extra],dateOnly:[]});expect(calls).toBe(1);expect(queries).toHaveLength(2);
 await expect(readC2Snapshot({prepare},"owner",day,day)).rejects.toThrow("SNAPSHOT_UNAVAILABLE");
 const incomplete={prepare,batch:async()=>[{results:[]}]};
 await expect(readC2Snapshot(incomplete,"owner",day,day)).rejects.toThrow("SNAPSHOT_RESULT");
});

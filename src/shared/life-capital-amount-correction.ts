import {normalizeMasterEvent,type NormalizedRow,type SourceProjection} from "./life-capital-source-adapters";
export type AmountCorrectionRequest=Readonly<{operation:"correct_amount";source:"household";month:string;key:string;metric:"outflow_yen";expectedProjectionRevision:number;expectedReceiptDigest:string;expectedClassificationRevision:number|null;oldYen:number;newYen:number;sourceAsOf:string;observedTotalYen:number;expectedTotalYen:number;reasonCode:string;authority:"owner_confirmed"}>;
export type AmountChange=Readonly<{operation:"correct_amount";before:NormalizedRow;after:NormalizedRow;request:AmountCorrectionRequest}>;
const fields=["operation","source","month","key","metric","expectedProjectionRevision","expectedReceiptDigest","expectedClassificationRevision","oldYen","newYen","sourceAsOf","observedTotalYen","expectedTotalYen","reasonCode","authority"] as const;
const int=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const code=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function isAmountCorrection(v:unknown):v is AmountCorrectionRequest{return typeof v==="object"&&v!==null&&"operation" in v&&v.operation==="correct_amount"}
export function isAmountChange(v:unknown):v is AmountChange{return isAmountCorrection(v)}
/** Trusted reconciliation input, not a proof of actual workbook values or owner authorization. */
export function stageAmountCorrection(row:NormalizedRow,request:AmountCorrectionRequest):AmountChange{
 if(!request||typeof request!=="object"||Object.keys(request).length!==fields.length||fields.some(k=>!Object.prototype.hasOwnProperty.call(request,k))||
 request.operation!=="correct_amount"||request.source!=="household"||request.metric!=="outflow_yen"||!/^20\d{2}-(0[1-9]|1[0-2])$/.test(request.month)||!code(request.key)||
 !int(request.expectedProjectionRevision)||request.expectedProjectionRevision===0||!(/^[a-f0-9]{64}$/).test(request.expectedReceiptDigest)||
 (request.expectedClassificationRevision!==null&&(!int(request.expectedClassificationRevision)||request.expectedClassificationRevision===0))||
 !int(request.oldYen)||!int(request.newYen)||request.oldYen===request.newYen||!int(request.observedTotalYen)||!int(request.expectedTotalYen)||request.observedTotalYen!==request.expectedTotalYen||
 typeof request.sourceAsOf!=="string"||!Number.isFinite(Date.parse(request.sourceAsOf))||new Date(request.sourceAsOf).toISOString()!==request.sourceAsOf||!code(request.reasonCode)||request.authority!=="owner_confirmed")throw Error("INVALID_AMOUNT_CORRECTION");
 if(!row||row.status!=="confirmed"||row.cancellation||row.key!==request.key||row.metric!==request.metric||row.value!==request.oldYen||(row.classification?.revision??null)!==request.expectedClassificationRevision)throw Error("STALE_AMOUNT_TARGET");
 const before=normalizeMasterEvent("household",{key:row.key,kind:"reconciled_outflow",yen:request.oldYen,...(row.classification?{classification:row.classification}:{})});
 if(!equal(before,row))throw Error("INVALID_AMOUNT_CORRECTION");
 const after=normalizeMasterEvent("household",{key:row.key,kind:"reconciled_outflow",yen:request.newYen,...(row.classification?{classification:row.classification}:{})});
 const canonical=Object.freeze(Object.fromEntries(fields.map(k=>[k,request[k]]))) as AmountCorrectionRequest;
 return Object.freeze({operation:"correct_amount",before,after,request:canonical});
}
export function verifyAmountChangeProjection(change:AmountChange,p:SourceProjection){
 const r=change.request,m=p.batch.metrics.find(m=>m.metric==="outflow_yen");
 if(p.batch.source!==r.source||p.batch.month!==r.month||p.batch.expectedRevision!==r.expectedProjectionRevision||p.sourceAsOf!==r.sourceAsOf||
 !m||m.coverage!=="complete"||m.value!==r.expectedTotalYen||!p.rows.some(row=>equal(row,change.after)))throw Error("AMOUNT_RECONCILIATION_MISMATCH");
}
export function verifyAmountTransition(old:SourceProjection,p:SourceProjection,change:AmountChange,priorDigest:string){
 verifyAmountChangeProjection(change,p);
 const r=change.request,m=old.batch.metrics.find(m=>m.metric==="outflow_yen");
 if(priorDigest!==r.expectedReceiptDigest||old.batch.source!==r.source||old.batch.month!==r.month||old.batch.expectedRevision+1!==r.expectedProjectionRevision||
 !m||m.coverage!=="complete"||m.value===null||!equal(old.definitions,p.definitions)||p.sourceAsOf<old.sourceAsOf||
 !equal(old.rows.map(row=>row.key===r.key&&row.metric===r.metric?change.after:row),p.rows))throw Error("AMOUNT_CORRECTION_CONFLICT");
 const total=m.value-r.oldYen+r.newYen;if(!int(total)||total!==r.expectedTotalYen)throw Error("AMOUNT_RECONCILIATION_MISMATCH");
}

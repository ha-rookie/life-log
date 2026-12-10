import {describe,it,expect} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {StepImageRegistration} from "../src/client/StepImageRegistration";
describe("A1 registration initial presentation",()=>{it("shows explicit local scope and receipt recovery but no initial confirm",()=>{const html=renderToStaticMarkup(createElement(StepImageRegistration,{onSaved:()=>{}}));expect(html).toContain("ローカル限定");expect(html).toContain("登録結果を照会");expect(html).not.toContain("確認して一括登録");expect(html).not.toContain("確定済み");});});
it("preview-only mode exposes no registration or receipt controls",()=>{const html=renderToStaticMarkup(createElement(StepImageRegistration,{registrationEnabled:false,onSaved:()=>{}}));expect(html).toContain("候補確認のみ");expect(html).not.toContain("登録結果を照会");expect(html).not.toContain("ローカル限定");});

it("write stop preserves STEP receipt lookup",()=>{const h=renderToStaticMarkup(createElement(StepImageRegistration,{onSaved:()=>{},registrationEnabled:false,receiptEnabled:true,remoteReady:true}));expect(h).toContain("登録停止・照会可");expect(h).toContain("登録結果を照会");expect(h).not.toContain("確認して一括登録");});

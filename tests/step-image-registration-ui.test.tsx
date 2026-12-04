import {describe,it,expect} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {StepImageRegistration} from "../src/client/StepImageRegistration";
describe("A1 registration initial presentation",()=>{it("shows explicit local scope and receipt recovery but no initial confirm",()=>{const html=renderToStaticMarkup(createElement(StepImageRegistration,{onSaved:()=>{}}));expect(html).toContain("ローカル限定");expect(html).toContain("登録結果を照会");expect(html).not.toContain("確認して一括登録");expect(html).not.toContain("確定済み");});});
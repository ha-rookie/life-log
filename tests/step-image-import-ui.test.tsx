import {describe,expect,it} from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {StepImageImport} from "../src/client/StepImageImport";
describe("step image preview presentation",()=>{
 it("offers explicit date confirmation and preview only",()=>{
   const html=renderToStaticMarkup(createElement(StepImageImport));
   expect(html).toContain("候補JSON");expect(html).toContain("年・日付");
   expect(html).toContain("未登録");expect(html).toContain("候補を消去");
   expect(html).not.toContain("確認して登録");
   expect(html).not.toContain("保存しました");
 });
});
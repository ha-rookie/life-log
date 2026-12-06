import {it,expect} from "vitest";
import {decodeToolOperation} from "../scripts/life-capital-tool-operation.mjs";
const decode=v=>decodeToolOperation(JSON.stringify({version:1,...v}));
it("unified operation accepts strict plan and explicit confirmation only",()=>{
 expect(decode({action:"plan",request:{},candidateName:"candidate-synthetic-001.json"}).action).toBe("plan");
 const c={action:"confirm",requestId:"synthetic-request",source:"golf",basis:{},basisDigest:"a".repeat(64),confirmed:true};
 expect(decode(c).action).toBe("confirm");
 expect(()=>decode({...c,confirmed:false})).toThrow("INVALID_TOOL_OPERATION");
 const {confirmed,...without}=c;expect(()=>decode(without)).toThrow("INVALID_TOOL_OPERATION");
 expect(decode({...without,action:"receipt"}).action).toBe("receipt");
});
it("rejects extra fields, unknown actions, path traversal and invalid generation/digest",()=>{
 for(const v of [{action:"__proto__"},{action:"status",requestId:"synthetic-id",autoConfirm:true},{action:"plan",request:{},candidateName:"../candidate-synthetic.json"},{action:"prepare",requestId:"synthetic-id",expectedGeneration:-1,candidateName:"candidate-synthetic.json"},{action:"receipt",requestId:"synthetic-id",source:"golf",basis:{},basisDigest:"bad"}])expect(()=>decode(v)).toThrow("INVALID_TOOL_OPERATION");
});

it("rejects removed observation and polling operations",()=>{
 for(const action of ["observe","watch","poll"])expect(()=>decode({action,observation:{}})).toThrow("INVALID_TOOL_OPERATION");
});

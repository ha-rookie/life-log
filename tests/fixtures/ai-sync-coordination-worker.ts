import {AiSyncCoordination,coordinationPort,seedSyntheticCoordination} from "../../src/worker/ai-sync-coordination";
import type {OperationalClaimRequest,OperationalRecord} from "../../src/worker/ai-sync-scheduled";
type Stub={fetch(input:Request):Promise<Response>};
type Namespace={idFromName(name:string):unknown;get(id:unknown):Stub};
export class SyntheticCoordination extends AiSyncCoordination{
 async fetch(req:Request):Promise<Response>{
  const u=new URL(req.url);
  if(req.method==="POST"&&u.origin==="https://health-coordination.internal"&&u.pathname==="/test-seed"){
   try{const v=await req.json() as {scope:string;ceiling:number};await seedSyntheticCoordination(this.state.storage,v.scope,v.ceiling);return Response.json(true)}catch{return new Response(null,{status:409})}
  }
  return super.fetch(req);
 }
}
export default {
 async fetch(req:Request,env:{COORD:Namespace}){
  const u=new URL(req.url);
  if(req.method==="GET"&&u.pathname==="/ready")return Response.json(true);
  if(req.method!=="POST"||!["/seed","/claim","/transition"].includes(u.pathname))return new Response(null,{status:404});
  try{
   const v=await req.json() as {target:string;ceiling?:number;request?:OperationalClaimRequest;expected?:OperationalRecord;next?:OperationalRecord};
   if(!/^synthetic_[a-z0-9_]{1,40}$/.test(v.target))return new Response(null,{status:400});
   const stub=env.COORD.get(env.COORD.idFromName(v.target));
   if(u.pathname==="/seed")return stub.fetch(new Request("https://health-coordination.internal/test-seed",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({scope:v.target,ceiling:v.ceiling})}));
   const port=coordinationPort(stub,v.target);
   return Response.json(u.pathname==="/claim"?await port.claim(v.request!):await port.transition(v.expected!,v.next!));
  }catch{return new Response(null,{status:503})}
 }
};

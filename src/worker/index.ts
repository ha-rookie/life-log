import { verifyOwner, type AccessEnv } from "./auth";
import { localPreview } from "./local-preview";
import { loginScreen } from "./login-screen";
import { authRoute, sessionOwner, sessionIsPasskey } from "./password-auth";
import { privateShareAssetAllowed, privateShareSession } from "./private-share-auth";
import { getSummary, getDashboard, type Database } from "./summary";
import { handleImport, isSafeLocalImport, type ImportDb } from "./import";
import { handleEclearEnrichment, isSafeRemoteEclear } from "./eclear-enrichment-route";
import { isSafeRemoteManual } from "./manual-entry";
import { handleAuditHistory } from "./audit-history";
import { handleWeightTrend, type TrendDb } from "./weight-trend";
import { handleStepsTrend, type StepsTrendDb } from "./steps-trend";
import { handleManualEntry, type ManualDb } from "./manual-entry";
import { handleMvpFeatures, type MvpDb } from "./mvp-features";
import { handleStepImage } from "./step-image-import";
import {handleRecordMonth,type MonthDb} from "./record-month";
import {handleDrinkDayBatch} from "./drink-day-batch";
import {handleDrinkDayAmend} from "./drink-day-amend";
import {featureRead,featureWrite,c2Consumers,analyticsAvailable,localHost,type FeatureConfig} from "./step-drink-capabilities";
import {handleStepDrinkAudit} from "./step-drink-audit";
import {handleOptionalDetails,optionalDrinkCapabilities,type OptionalDetailsDb} from "./drink-day-optional-details";
import {handleDrinkOutingAnalysis} from "./drink-outing-cross-analysis";
import {handleFirstHouseholdImport,firstHouseholdCapabilities} from "./life-capital-first-import-route";
import {PERSONAL_PREFIX,handlePersonalCapital,type PersonalDb} from "./life-capital-personal";
import {LC_BROWSER_PREFIX,handleLifeCapitalBrowser} from "./life-capital-browser-route";
import {HEALTH_OWNER_PREFIX,healthOwnerCapabilities,handleHealthOwner} from "./ai-health-owner-route";
import {HEALTH_CONTROL_PREFIX,healthControlCapabilities,handleHealthControl,type HealthNamespace} from "./ai-health-runtime-control";
export {AiHealthRuntime} from "./ai-health-runtime";
import {FIRST_MCP_PREFIX,handleFirstHouseholdMcp,householdMcpCapabilities,type HouseholdMcpConfig} from "./life-capital-first-mcp-route";

import {LIFE_CAPITAL_API_PREFIX,handleLifeCapitalApi,type LifeCapitalApiConfig} from "./life-capital-api-route";

export interface Env extends AccessEnv {
  DB: Database;
  OWNER_SETUP_CODE?: string;
  PASSWORD_ONLY_UAT?: string;
  AUTH_RATE_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  // Opt-in must be set only in a trusted loopback-local runtime, never deployed.
  IMPORT_LOCAL_ONLY?: string;
  PRIVATE_SHARE_LOCAL_ONLY?: string;
  DRINK_DAY_LOCAL_ONLY?: string;
  DRINK_DAY_REVIEW_KEY?: string;
  // v2 enrichment is an independent local-only feature; never set on UAT/Production.
  ECLEAR_ENRICHMENT_LOCAL_ONLY?: string;
  ECLEAR_ENRICHMENT_REVIEW_KEY?: string;
  // Dedicated UAT v2 opt-in. Deliberately absent from every deployed config.
  ECLEAR_ENRICHMENT_REMOTE_ENABLED?: string;
  ECLEAR_ENRICHMENT_REMOTE_TARGET?: string;
  ECLEAR_ENRICHMENT_REMOTE_ORIGIN?: string;
  // Separate opt-in for manual writes. Must never be set in a remote Worker.
  MANUAL_ENTRY_LOCAL_ONLY?: string;
  // UAT-only: independently provisioned, deliberately absent from all deploy configs.
  MANUAL_REMOTE_WRITE_ENABLED?: string;
  MANUAL_REMOTE_TARGET?: string;
  MANUAL_REMOTE_ORIGIN?: string;
  // Test-local only. Never configure these on a deployed Worker.
  STEP_IMAGE_LOCAL_ONLY?: string;
  STEP_IMAGE_REVIEW_KEY?: string;
  // Dedicated remote UAT opt-ins. No deployed binding is changed by #372.
  STEP_DRINK_REMOTE_TARGET?: string;
  STEP_DRINK_REMOTE_ORIGIN?: string;
  STEP_IMAGE_REMOTE_READ_ENABLED?: string;
  STEP_IMAGE_REMOTE_WRITE_ENABLED?: string;
  DRINK_DAY_REMOTE_READ_ENABLED?: string;
  DRINK_DAY_REMOTE_WRITE_ENABLED?: string;
  DRINK_DAY_REMOTE_ANALYTICS_ENABLED?: string;
  // Independent first-household flags: absent from deployed configuration.
  OPTIONAL_DRINK_REMOTE_READ_ENABLED?: string;
  OPTIONAL_DRINK_REMOTE_WRITE_ENABLED?: string;
  OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED?: string;
  LC_FIRST_LOCAL_ONLY?: string;
  LC_FIRST_READ_ENABLED?: string;
  LC_FIRST_WRITE_ENABLED?: string;
  LC_FIRST_REMOTE_TARGET?: string;
  LC_FIRST_REMOTE_ORIGIN?: string;
  AI_HEALTH_CONTROL_ENABLED?: string;
  AI_HEALTH_CONTROL_START_ENABLED?: string;
  AI_HEALTH_RECOVERY_JOB_ID?: string;
  HEALTH_RUNTIME?: HealthNamespace;
  HEALTH_RUNTIME_ENABLED?: string;
  HEALTH_RUNTIME_CONFIG?: string;
  AI_HEALTH_LOCAL_ONLY?: string;
  AI_HEALTH_READ_ENABLED?: string;
  AI_HEALTH_WRITE_ENABLED?: string;
  AI_HEALTH_WORKBOOK_ID?: string;
  AI_HEALTH_PAUSE_CUTOFF?: string;
  LC_BROWSER_LOCAL_ONLY?: string;
  LC_BROWSER_READ_ENABLED?: string;
  LC_BROWSER_WRITE_ENABLED?: string;
  LC_PERSONAL_LOCAL_ONLY?: string;
  LC_PERSONAL_READ_ENABLED?: string;
  LC_PERSONAL_WRITE_ENABLED?: string;
  // Independent machine-only opt-ins; no values in deployed configuration.
  LC_MCP_READ_ENABLED?: string;
  LC_MCP_WRITE_ENABLED?: string;
  LC_MCP_SERVICE_KEY?: string;
  LC_MCP_GRANT_KEY?: string;
  LC_API_READ_ENABLED?: string;
  LC_API_WRITE_ENABLED?: string;
  LC_API_SERVICE_KEY?: string;
  LC_API_GRANT_KEY?: string;
  ASSETS: { fetch(input: Request): Promise<Response> };
}

type Authorizer = (request: Request, env: AccessEnv) => Promise<"owner" | null>;
const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

export function createHandler(authorize: Authorizer = verifyOwner) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      // Isolated local-device preview: no D1 reads/writes, cookies, or authenticated API.
      if (new URL(request.url).pathname === "/preview" && request.method === "GET") return localPreview();
      if (new URL(request.url).pathname === "/register" && request.method === "GET")
        return new Response(null,{status:302,headers:{...privateHeaders,Location:"/login"}});
      if (new URL(request.url).pathname === "/login" && request.method === "GET") return loginScreen();
      if (new URL(request.url).pathname.startsWith("/api/auth/")) return authRoute(request, env as unknown as Parameters<typeof authRoute>[1]);
      const householdMcp:HouseholdMcpConfig={read:env.LC_MCP_READ_ENABLED,write:env.LC_MCP_WRITE_ENABLED,
        firstRead:env.LC_FIRST_READ_ENABLED,firstWrite:env.LC_FIRST_WRITE_ENABLED,target:env.LC_FIRST_REMOTE_TARGET,
        origin:env.LC_FIRST_REMOTE_ORIGIN,passkeyOnly:env.PASSWORD_ONLY_UAT,serviceKey:env.LC_MCP_SERVICE_KEY,grantKey:env.LC_MCP_GRANT_KEY};
      // Dedicated scoped machine transport; no general Owner identity is granted.
      if(new URL(request.url).pathname.startsWith(FIRST_MCP_PREFIX))
        return handleFirstHouseholdMcp(request,env.DB as unknown as Parameters<typeof handleFirstHouseholdMcp>[1],householdMcp);
      if(new URL(request.url).pathname.startsWith(LIFE_CAPITAL_API_PREFIX)){
        const api:LifeCapitalApiConfig={read:env.LC_API_READ_ENABLED,write:env.LC_API_WRITE_ENABLED,domainRead:env.LC_BROWSER_READ_ENABLED,domainWrite:env.LC_BROWSER_WRITE_ENABLED,target:env.LC_FIRST_REMOTE_TARGET,origin:env.LC_FIRST_REMOTE_ORIGIN,passkeyOnly:env.PASSWORD_ONLY_UAT,serviceKey:env.LC_API_SERVICE_KEY,grantKey:env.LC_API_GRANT_KEY};
        return handleLifeCapitalApi(request,env.DB as unknown as Parameters<typeof handleLifeCapitalApi>[1],api);
      }
      // Every other pathname, including index.html and hashed assets, enters this gate.
      // No unauthenticated /health, static-asset exception, or dev bypass.
      // Owner-only UAT never accepts Access identity in place of the WebAuthn session.
      let ownerId = env.PASSWORD_ONLY_UAT === "true" ? null : await authorize(request, env);
      let ownerSession = false;
      if (!ownerId && env.PASSWORD_ONLY_UAT === "true") {
        try { ownerId = await sessionOwner(request, env.DB as unknown as Parameters<typeof sessionOwner>[1]); ownerSession = ownerId === "owner"; }
        catch { ownerId = null; }
      }
      if (ownerId !== "owner") {
        // Only top-level browser HTML navigation gets a public sign-in entry.
        // Private APIs, other paths, assets and non-navigation requests remain 403.
        const url = new URL(request.url);
        if (request.method === "GET" &&
            (url.pathname === "/" || url.pathname === "/index.html") &&
            request.headers.get("Accept")?.split(",").some(type =>
              type.trim().split(";")[0].trim().toLowerCase() === "text/html")) {
          return new Response(null, { status: 302, headers: { ...privateHeaders, Location: "/login" } });
        }
        return new Response("Forbidden", { status: 403, headers: privateHeaders });
      }

      const path = new URL(request.url).pathname;
      if(path==="/api/private-share/session")return privateShareSession(request,env.DB as unknown as Parameters<typeof privateShareSession>[1],env.PRIVATE_SHARE_LOCAL_ONLY,ownerSession);
      if((path==="/manifest.webmanifest"||path==="/share-sw.js")&&!await privateShareAssetAllowed(request,env.DB as unknown as Parameters<typeof privateShareAssetAllowed>[1],env.PRIVATE_SHARE_LOCAL_ONLY,ownerSession))return new Response("Forbidden",{status:403,headers:privateHeaders});
      if (path.startsWith("/api/")) {
        const remote={target:env.STEP_DRINK_REMOTE_TARGET,origin:env.STEP_DRINK_REMOTE_ORIGIN};
        const sharedKey=!!env.STEP_IMAGE_REVIEW_KEY&&env.STEP_IMAGE_REVIEW_KEY===env.DRINK_DAY_REVIEW_KEY;
        const step:FeatureConfig={enabled:env.STEP_IMAGE_LOCAL_ONLY,reviewKey:sharedKey&&env.STEP_IMAGE_REMOTE_WRITE_ENABLED==="true"?undefined:env.STEP_IMAGE_REVIEW_KEY,remote:{...remote,read:env.STEP_IMAGE_REMOTE_READ_ENABLED,write:env.STEP_IMAGE_REMOTE_WRITE_ENABLED}};
        const drink:FeatureConfig={enabled:env.DRINK_DAY_LOCAL_ONLY,reviewKey:sharedKey&&env.DRINK_DAY_REMOTE_WRITE_ENABLED==="true"?undefined:env.DRINK_DAY_REVIEW_KEY,remote:{...remote,read:env.DRINK_DAY_REMOTE_READ_ENABLED,write:env.DRINK_DAY_REMOTE_WRITE_ENABLED}};
        const passkey=async()=>ownerSession&&await sessionIsPasskey(request,env.DB as unknown as Parameters<typeof sessionIsPasskey>[1]).catch(()=>false);
        const denied=()=>Response.json({error:"PASSKEY_REQUIRED"},{status:403,headers:privateHeaders});
        const firstConfig={localOnly:env.LC_FIRST_LOCAL_ONLY,read:env.LC_FIRST_READ_ENABLED,write:env.LC_FIRST_WRITE_ENABLED,
          target:env.LC_FIRST_REMOTE_TARGET,origin:env.LC_FIRST_REMOTE_ORIGIN,passkey:true};
        const browserConfig={localOnly:env.LC_BROWSER_LOCAL_ONLY,read:env.LC_BROWSER_READ_ENABLED,write:env.LC_BROWSER_WRITE_ENABLED,target:env.LC_FIRST_REMOTE_TARGET,origin:env.LC_FIRST_REMOTE_ORIGIN,passkey:true};
        const healthConfig={localOnly:env.AI_HEALTH_LOCAL_ONLY,read:env.AI_HEALTH_READ_ENABLED,write:env.AI_HEALTH_WRITE_ENABLED,target:env.LC_FIRST_REMOTE_TARGET,origin:env.LC_FIRST_REMOTE_ORIGIN,workbookId:env.AI_HEALTH_WORKBOOK_ID,pauseCutoff:env.AI_HEALTH_PAUSE_CUTOFF,passkey:true};
        const healthControl={localOnly:env.AI_HEALTH_LOCAL_ONLY,read:env.AI_HEALTH_CONTROL_ENABLED,target:env.LC_FIRST_REMOTE_TARGET,origin:env.LC_FIRST_REMOTE_ORIGIN,passkey:true,namespace:env.HEALTH_RUNTIME,start:env.AI_HEALTH_CONTROL_START_ENABLED,runtimeConfig:env.HEALTH_RUNTIME_CONFIG,runtimeEnabled:env.HEALTH_RUNTIME_ENABLED,recoveryJobId:env.AI_HEALTH_RECOVERY_JOB_ID,health:healthConfig};
        if(path.startsWith(HEALTH_CONTROL_PREFIX)){
          if(!await passkey())return denied();
          return handleHealthControl(request,ownerId,healthControl);
        }
        if(path.startsWith(HEALTH_OWNER_PREFIX)){
          if(!await passkey())return denied();
          return handleHealthOwner(request,env.DB as unknown as Parameters<typeof handleHealthOwner>[1],ownerId,healthConfig);
        }
        if(path.startsWith(LC_BROWSER_PREFIX)){
          if(!await passkey())return denied();
          return handleLifeCapitalBrowser(request,env.DB as unknown as Parameters<typeof handleLifeCapitalBrowser>[1],ownerId,browserConfig);
        }
        if(path.startsWith(PERSONAL_PREFIX)){
          return handlePersonalCapital(request,env.DB as unknown as PersonalDb,ownerId,{...remote,localOnly:env.LC_PERSONAL_LOCAL_ONLY,read:env.LC_PERSONAL_READ_ENABLED,write:env.LC_PERSONAL_WRITE_ENABLED,passkey:await passkey()});
        }
        if(path.startsWith("/api/life-capital/first-household/")){
          if(!await passkey())return denied();
          return handleFirstHouseholdImport(request,env.DB as unknown as Parameters<typeof handleFirstHouseholdImport>[1],ownerId,firstConfig);
        }
        const optionalRemote={...remote,read:env.OPTIONAL_DRINK_REMOTE_READ_ENABLED,write:env.OPTIONAL_DRINK_REMOTE_WRITE_ENABLED,passkey:true};
        const configured=env.DRINK_DAY_REMOTE_READ_ENABLED==="true"||env.DRINK_DAY_REMOTE_WRITE_ENABLED==="true";
        const analytics=analyticsAvailable(request,drink,configured,env.DRINK_DAY_REMOTE_ANALYTICS_ENABLED);
        const optionalAnalysis=optionalDrinkCapabilities(request,optionalRemote).read&&featureRead(request,drink)&&env.OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED==="true";
        if(path==="/api/step-drink-analytics-availability"){
          if(request.method!=="GET"||new URL(request.url).search||request.headers.get("Sec-Fetch-Site")!=="same-origin"||configured||featureRead(request,drink))return denied();
          return Response.json({version:1,analyticsAvailable:true,exportMaxDays:366},{headers:privateHeaders});
        }
        if(path==="/api/step-drink-capabilities"){
          if(request.method!=="GET"||new URL(request.url).search||request.headers.get("Sec-Fetch-Site")!=="same-origin"||!await passkey())return denied();
          const first=firstHouseholdCapabilities(request,firstConfig);
          const optional=optionalDrinkCapabilities(request,optionalRemote);
          const browser=firstHouseholdCapabilities(request,browserConfig);
          const health=healthOwnerCapabilities(request,healthConfig);
          const control=healthControlCapabilities(request,healthControl);
          return Response.json({version:1,stepRead:featureRead(request,step),stepWrite:featureWrite(request,step),drinkRead:featureRead(request,drink),drinkWrite:featureWrite(request,drink),analyticsAvailable:analytics,exportMaxDays:analytics?366:30,auditStepRead:featureRead(request,step),auditDrinkRead:featureRead(request,drink),...(first.read?{firstHouseholdRead:true,firstHouseholdWrite:first.write,firstHouseholdMcp:first.write&&householdMcpCapabilities(request,householdMcp).write}:{}),...(optional.read?{optionalDrinkRead:true,optionalDrinkWrite:optional.write,optionalDrinkAnalysis:optionalAnalysis}:{}),...(browser.read?{lcBrowserRead:true,lcBrowserWrite:browser.write}:{}),...(health.read?{aiHealthRead:true,aiHealthWrite:health.write}:{}),...(control.read?{aiHealthControl:true,aiHealthControlStart:control.start}:{})},{headers:privateHeaders});
        }
        if(path.startsWith("/api/step-drink-audit/")){
          if(!await passkey())return denied();
          return handleStepDrinkAudit(request,env.DB as unknown as ImportDb,ownerId,step,drink);
        }
        if (path.startsWith("/api/steps-image/")) {
          if(!ownerSession)return Response.json({error:"PASSKEY_REQUIRED"},{status:403,headers:privateHeaders});
          return handleStepImage(request,env.DB as unknown as ImportDb,ownerId,step);
        }
        let c2=false;
        if(request.method==="GET"&&c2Consumers.has(path)){
          if(configured&&!featureRead(request,drink))return Response.json({error:"C2_UNAVAILABLE"},{status:503,headers:privateHeaders});
          if(featureRead(request,drink)){if(!await passkey())return denied();c2=true;}
        }
        if (path === "/api/weight/trend") return handleWeightTrend(request, env.DB as unknown as TrendDb, ownerId);
        if (path === "/api/steps/trend") return handleStepsTrend(request,env.DB as unknown as StepsTrendDb,ownerId);
        if(path==="/api/drink-outing-analysis"){const session=await passkey();return handleDrinkOutingAnalysis(request,env.DB as unknown as Parameters<typeof handleDrinkOutingAnalysis>[1],ownerId,env.MANUAL_ENTRY_LOCAL_ONLY,featureRead(request,drink)&&(localHost(new URL(request.url))?analytics:optionalAnalysis),session,Date.now(),{...optionalRemote,passkey:session});}
        if(path==="/api/drink-day-optional"||path==="/api/drink-day-optional/receipt")return handleOptionalDetails(request,env.DB as unknown as OptionalDetailsDb,ownerId,env.MANUAL_ENTRY_LOCAL_ONLY,Date.now,{...optionalRemote,passkey:await passkey()});
        if (path === "/api/mvp/record-month") return handleRecordMonth(request,env.DB as unknown as MonthDb,ownerId,Date.now(),c2);
        if(path.startsWith("/api/drink-day-amend/")){if(!ownerSession)return Response.json({error:"PASSKEY_REQUIRED"},{status:403,headers:privateHeaders});return handleDrinkDayAmend(request,env.DB as unknown as ImportDb,ownerId,drink);}
        if(path.startsWith("/api/drink-day/")){if(!ownerSession)return Response.json({error:"PASSKEY_REQUIRED"},{status:403,headers:privateHeaders});return handleDrinkDayBatch(request,env.DB as unknown as ImportDb,ownerId,drink);}
        if (path.startsWith("/api/mvp/")) return handleMvpFeatures(request,env.DB as unknown as MvpDb,ownerId,{
          local:env.MANUAL_ENTRY_LOCAL_ONLY,c2,analyticsAvailable:analytics,
          remote:{
            enabled:env.PASSWORD_ONLY_UAT === "true" && !ownerSession ? "false" : env.MANUAL_REMOTE_WRITE_ENABLED,
            target:env.MANUAL_REMOTE_TARGET,origin:env.MANUAL_REMOTE_ORIGIN
          }
        });
        if (path === "/api/manual/records" || path === "/api/manual/weight" || path === "/api/manual/steps") return handleManualEntry(request, env.DB as unknown as ManualDb, ownerId,
          env.MANUAL_ENTRY_LOCAL_ONLY, {
            // Remote writes without Access require an authenticated Owner session AND explicit UAT opt-in.
            enabled: env.PASSWORD_ONLY_UAT === "true" && !ownerSession ? "false" : env.MANUAL_REMOTE_WRITE_ENABLED,
            target: env.MANUAL_REMOTE_TARGET,
            origin: env.MANUAL_REMOTE_ORIGIN,
          });
        if (path === "/api/eclear/enrichment/preview" || path === "/api/eclear/enrichment/confirm") {
          const remote={
            enabled:env.ECLEAR_ENRICHMENT_REMOTE_ENABLED,
            target:env.ECLEAR_ENRICHMENT_REMOTE_TARGET,
            origin:env.ECLEAR_ENRICHMENT_REMOTE_ORIGIN,
            passkeySession:false
          };
          const eclearConfig={
            enabled:env.ECLEAR_ENRICHMENT_LOCAL_ONLY,
            reviewKey:env.ECLEAR_ENRICHMENT_REVIEW_KEY,
            remote
          };
          // Remote request metadata and the independent opt-in are checked
          // before querying session credentials. Never trust request headers
          // alone or treat a legacy Owner session as a WebAuthn session.
          if(env.PASSWORD_ONLY_UAT==="true"&&ownerSession&&
             isSafeRemoteEclear(request,{...eclearConfig,remote:{...remote,passkeySession:true}})){
            try{
              remote.passkeySession=await sessionIsPasskey(
                request,env.DB as unknown as Parameters<typeof sessionIsPasskey>[1]
              );
            }catch{
              return Response.json({error:"ECLEAR_AUTH_UNAVAILABLE"},{status:503,headers:privateHeaders});
            }
          }
          return handleEclearEnrichment(request,env.DB as unknown as ImportDb,ownerId,eclearConfig);
        }
        if (path === "/api/import/history" || path.startsWith("/api/import/history/")) return handleAuditHistory(request,env.DB as unknown as ImportDb,ownerId);
        if (path === "/api/import/confirm") {
          if (request.method !== "POST") {
            return Response.json({ error: "METHOD" }, { status: 405, headers: { ...privateHeaders, Allow: "POST" } });
          }
          // Signed owner verification above AND a trusted local-runtime opt-in
          // are required before ANY confirm-path D1 read or write.
          const remoteImport = ownerSession && env.PASSWORD_ONLY_UAT === "true" &&
            isSafeRemoteManual(request, {
              enabled: env.MANUAL_REMOTE_WRITE_ENABLED,
              target: env.MANUAL_REMOTE_TARGET,
              origin: env.MANUAL_REMOTE_ORIGIN
            });
          if (!isSafeLocalImport(request, env.IMPORT_LOCAL_ONLY) && !remoteImport) {
            return Response.json({ error: "LOCAL_IMPORT_DISABLED" }, { status: 403, headers: privateHeaders });
          }
          return handleImport(request,env.DB as unknown as ImportDb,ownerId);
        }
        if (path === "/api/import/preview") return handleImport(request,env.DB as unknown as ImportDb,ownerId);
        if (path === "/api/dashboard") {
          if(request.method!=="GET")return Response.json({error:"METHOD"},{status:405,
            headers:{...privateHeaders,Allow:"GET"}});
          try {return Response.json(await getDashboard(env.DB,ownerId),{headers:privateHeaders});}
          catch {return Response.json({error:"DATA_UNAVAILABLE"},{status:503,headers:privateHeaders});}
        }
        if (path !== "/api/summary") return Response.json({ error: "Not found" }, { status: 404, headers: privateHeaders });
        if (request.method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405, headers: { ...privateHeaders, Allow: "GET" } });
        try {
          const summary = await getSummary(env.DB, ownerId);
          return Response.json(summary, { headers: privateHeaders });
        } catch {
          return Response.json({ error: "Data temporarily unavailable" }, { status: 503, headers: privateHeaders });
        }
      }
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: privateHeaders });
      if (!env.ASSETS) return new Response("Assets unavailable", { status: 503, headers: privateHeaders });
      try {
        const asset = await env.ASSETS.fetch(request);
        const headers = new Headers(asset.headers);
        for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
        return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
      } catch {
        return new Response("Assets unavailable", { status: 503, headers: privateHeaders });
      }
    },
  };
}

export default createHandler();

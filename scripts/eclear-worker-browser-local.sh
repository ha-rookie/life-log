#!/usr/bin/env bash
set -euo pipefail
# Synthetic-only integration. No --remote, credentials, deploys or personal data.
tmp="$(mktemp -d)"
worker_pid=""
# The checked-in passkey implementation stays byte-identical to main.
# Only this disposable CI checkout is temporarily patched for the localhost RP.
auth_source="src/worker/passkey-auth.ts"
auth_original="$tmp/passkey-auth.ts"
cp "$auth_source" "$auth_original"
cleanup(){
  if [[ -n "$worker_pid" ]]; then kill "$worker_pid" 2>/dev/null || true; wait "$worker_pid" 2>/dev/null || true; fi
  cp "$auth_original" "$auth_source"
  rm -rf "$tmp"
}
trap cleanup EXIT
chmod 700 "$tmp"
state="$tmp/local-wrangler-state"
mkdir -p "$state"

npx --no-install wrangler d1 migrations apply DB --env uat --local --persist-to "$state"
node --input-type=module - "$tmp/seed.sql" "$tmp/boot-cookie" "$tmp/eclear.csv" "$tmp/eclear-conflict.csv" "$tmp/eclear-normal.csv" <<'NODE'
import {randomBytes,createHash} from "node:crypto";
import {writeFileSync} from "node:fs";
const [sqlFile,cookieFile,eclearFile,conflictFile,normalFile]=process.argv.slice(2);
const cookie=randomBytes(32).toString("hex");
const digest=createHash("sha256").update(cookie).digest("hex");
const now=Math.floor(Date.now()/1000);
const statements=[
  "INSERT INTO owners(id,created_at) VALUES('owner','2026-01-01T00:00:00Z');",
  "INSERT INTO owner_sessions(token_hash,owner_id,expires_at,created_at) VALUES('"+
    digest+"','owner',"+(now+1800)+","+now+");",
  "INSERT INTO body_measurements(id,owner_id,measured_at,source_timezone,weight_kg,body_fat_pct,source_id,source_row_key,source_kind) VALUES('synthetic-existing','owner','2026-01-02T07:40:00+09:00','Asia/Tokyo',75,25,'csv:eclear','synthetic-v1','measured');",
  "INSERT INTO drink_entries(id,owner_id,observed_at,drink_kind,alcohol,cups,source_id,source_row_key) VALUES('synthetic-c2-timed','owner','2025-01-02T20:00:00+09:00','highball',1,3,'manual:drink','synthetic-c2-timed');"
];
// Synthetic dense C2 fixture only: 366 days, two original items/day,
 // three valid chained events/day, CSV overlap, unknown cups preserved.
const sha=x=>createHash("sha256").update(x).digest("hex");
const q=x=>x===null?"NULL":typeof x==="number"?String(x):"'"+String(x).replaceAll("'","''")+"'";
const ins=(table,values)=>statements.push("INSERT INTO "+table+" VALUES("+values.map(q).join(",")+");");
const dayAt=n=>new Date(Date.now()+9*3600000-n*86400000).toISOString().slice(0,10);
const idAt=(n,j)=>"d3720000-0000-4000-8000-"+String(n*4+j).padStart(12,"0");
for(let n=0;n<366;n++){
 const day=dayAt(n+9),op=idAt(n,0),recorded=day+"T21:00:00+09:00";
 const rows=[{kind:"beer",cups:2,volumeMl:null,abvPct:null},{kind:"highball",cups:null,volumeMl:null,abvPct:null}];
 const raw=JSON.stringify({version:1,day,state:"drank",additional:true,rows});
 const daily=JSON.stringify([["csv:synthetic-dense",day,1,2]]);
 const fingerprint=sha(JSON.stringify(["[]",daily]));
 statements.push("INSERT INTO lifestyle_days(owner_id,local_day,drinking_presence,drink_cups,source_id,source_row_key) VALUES('owner',"+q(day)+",1,2,'csv:synthetic-dense',"+q(day)+");");
 ins("drink_day_batches",["owner",op,day,1,"drank","manual:drink-day",recorded,sha(raw),sha("synthetic review fixture"),raw,rows.length]);
 for(const row of rows)ins("drink_day_batch_rows",["owner",op,row.kind,row.cups,row.volumeMl,row.abvPct]);
 let before={state:"drank",rows,active:true,coverage:"unresolved",sourceDigest:null};
 for(let rev=1;rev<=3;rev++){
  const action=rev===1?"replace":"coverage",coverage=rev===1?null:rev===2?"included":"additional";
  const replacement=rev===1?{state:"drank",rows:[{...rows[0],cups:3},rows[1]]}:null;
  const reason="synthetic dense correction "+rev,eventId=idAt(n,rev);
  const request=JSON.stringify({targetId:op,day,expectedRevision:rev-1,action,reason,replacement,coverage});
  const after=rev===1?{...replacement,active:true,coverage:"unresolved",sourceDigest:null}:{...before,coverage,sourceDigest:fingerprint};
  const fields=[eventId,op,day,rev,action,reason,request,sha(request),JSON.stringify(before),JSON.stringify(after),fingerprint,recorded];
  ins("drink_day_amendments",["owner",...fields,sha(JSON.stringify(fields))]);before=after;
 }
}
const ex="d372ffff-0000-4000-8000-000000000001";
ins("behavior_hypotheses",["h:"+ex,"owner","synthetic evidence",null,null,null,"active",dayAt(9)+"T21:00:00+09:00"]);
ins("behavior_experiments",[ex,"owner","h:"+ex,dayAt(98),dayAt(9),"synthetic only",null,null,null]);
writeFileSync(sqlFile,statements.join("\n"),{mode:0o600});
writeFileSync(cookieFile,cookie,{mode:0o600});
const header="年月日,時刻,体重,体脂肪率,骨格筋率,BMI,内蔵脂肪レベル,骨量,基礎代謝量,メモ\n";
const marker="SYNTHETIC-NO-TRANSMIT-MEMO";
writeFileSync(eclearFile,header+'2026/01/02,07:40,75,25,36,23.5,7,3,1700,"'+marker+'"\n');
writeFileSync(conflictFile,header+'2026/01/02,07:40,75,29,36,23.5,7,3,1700,"'+marker+'"\n');
writeFileSync(normalFile,header+'2026/01/03,08:10,76,24,37,23.6,7,3.1,1710,"'+marker+'"\n');
NODE
npx --no-install wrangler d1 execute DB --env uat --local --persist-to "$state" --file "$tmp/seed.sql"
# Test-local patch: do not change committed application authentication code.
# Host and RP are scoped to a disposable HTTPS loopback Workerd runtime.
node --input-type=module - "$auth_source" <<'NODE'
import {readFileSync,writeFileSync} from "node:fs";
const path=process.argv[2];
let text=readFileSync(path,"utf8");
function exact(a,b){
  if(text.split(a).length!==2)throw Error("Unexpected passkey auth contract: "+a);
  text=text.replace(a,b);
}
exact('const ORIGIN="https://life-log-uat.ha-rookie.workers.dev";',
      'const ORIGIN="https://localhost:8787";');
exact('const RP_ID="life-log-uat.ha-rookie.workers.dev";',
      'const RP_ID="localhost";');
exact('const ip=request.headers.get("CF-Connecting-IP");',
      'const ip=request.headers.get("CF-Connecting-IP") ?? "127.0.0.1";');
writeFileSync(path,text);
NODE
npx --no-install wrangler dev --env uat --local --ip 127.0.0.1 --port 8787 \
  --local-protocol https --persist-to "$state" --inspector-port 9298 \
  --var PASSWORD_ONLY_UAT:true \
  --var ECLEAR_ENRICHMENT_LOCAL_ONLY:true \
  --var ECLEAR_ENRICHMENT_REVIEW_KEY:synthetic-local-hmac-never-deploy-0000000000000001 \
  --var IMPORT_LOCAL_ONLY:true \
  --var STEP_IMAGE_LOCAL_ONLY:true \
  --var STEP_IMAGE_REVIEW_KEY:synthetic-local-step-review-never-deploy-000001 \
  --var PRIVATE_SHARE_LOCAL_ONLY:true \
  --var MANUAL_ENTRY_LOCAL_ONLY:true \
  --var DRINK_DAY_LOCAL_ONLY:true \
  --var DRINK_DAY_REVIEW_KEY:synthetic-c2-local-test-only-never-deploy-000001 \
  --var MANUAL_REMOTE_WRITE_ENABLED:false >"$tmp/worker.log" 2>&1 &
worker_pid=$!
ready=0
for i in $(seq 1 50); do
  code=$(curl --insecure --silent --connect-timeout 2 --max-time 2 -o "$tmp/login.html" \
    -w '%{http_code}' https://localhost:8787/login || true)
  if [[ "$code" == "200" ]]; then ready=1; break; fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then
  echo "Local Workerd HTTPS startup failed" >&2
  tail -n 90 "$tmp/worker.log" >&2
  exit 1
fi
grep -Fq 'パスキーでログイン' "$tmp/login.html"
anon=$(curl --insecure --silent --max-time 4 -o /dev/null -w '%{http_code}' https://localhost:8787/api/dashboard)
[[ "$anon" == "403" ]] || { echo "Anonymous dashboard bypass: $anon" >&2; exit 1; }

node scripts/eclear-worker-browser-e2e.mjs \
  "$tmp/boot-cookie" "$tmp/eclear.csv" "$tmp/eclear-conflict.csv" "$tmp/eclear-normal.csv"
npx --no-install wrangler d1 execute DB --env uat --local --persist-to "$state" --json \
  --command "SELECT COUNT(*) AS n,SUM(CASE WHEN measured_at='2026-01-02T07:40:00+09:00' AND weight_kg=75 AND body_fat_pct=25 AND skeletal_muscle_pct=36 AND bmi=23.5 AND visceral_fat_level=7 AND bone_mass_kg=3 AND basal_metabolism_kcal=1700 THEN 1 ELSE 0 END) AS filled FROM body_measurements WHERE owner_id='owner'" \
  >"$tmp/results.json"
node --input-type=module - "$tmp/results.json" <<'NODE'
import {readFileSync} from "node:fs";
const payload=JSON.parse(readFileSync(process.argv[2],"utf8"));
const x=payload[0]?.results?.[0];
if(x?.n!==2||x?.filled!==1)throw Error("Local D1 readback does not match 1 enriched + 1 normal row");
console.log("PASS local D1: 1 enriched 7-field measurement preserved; 1 normal measurement; no duplicates");
NODE
npx --no-install wrangler d1 execute DB --env uat --local --persist-to "$state" --json \
  --command "SELECT (SELECT count(*) FROM activity_daily WHERE owner_id='owner' AND source_id='screenshot:steps') AS steps,(SELECT count(*) FROM step_image_receipts WHERE owner_id='owner') AS receipts,(SELECT count(*) FROM step_image_receipt_rows WHERE owner_id='owner') AS audits,(SELECT count(*) FROM step_image_asserts) AS asserts" >"$tmp/step-results.json"
node --input-type=module - "$tmp/step-results.json" <<'NODE'
import {readFileSync} from "node:fs";
const x=JSON.parse(readFileSync(process.argv[2],"utf8"))[0]?.results?.[0];
if(x?.steps!==107||x?.receipts!==16||x?.audits!==107||x?.asserts!==0)throw Error("Integrated screenshot D1 readback mismatch");
console.log("PASS STEP_IMAGE_D1_READBACK: original two plus 105 fresh synthetic records, 16 receipts, no assertion residue");
NODE
npx --no-install wrangler d1 execute DB --env uat --local --persist-to "$state" --json \
 --command "SELECT (SELECT count(*) FROM drink_day_batches WHERE owner_id='owner') AS batches,(SELECT count(*) FROM drink_day_batch_rows WHERE owner_id='owner') AS items,(SELECT count(*) FROM drink_day_batch_rows WHERE cups IS NULL) AS unknowns,(SELECT count(*) FROM drink_day_asserts) AS guards,(SELECT count(*) FROM drink_entries WHERE id='synthetic-c2-timed' AND observed_at='2025-01-02T20:00:00+09:00' AND cups=3) AS originals,(SELECT count(*) FROM drink_entries) AS timed,(SELECT count(*) FROM drink_day_amendments WHERE owner_id='owner') AS amendments" >"$tmp/c2-results.json"
node --input-type=module - "$tmp/c2-results.json" <<'NODE'
import {readFileSync} from "node:fs";
const x=JSON.parse(readFileSync(process.argv[2],"utf8"))[0]?.results?.[0];
if(x?.batches!==383||x?.items!==885||x?.unknowns!==382||x?.guards!==0||x?.originals!==1||x?.timed!==2||x?.amendments!==1102)throw Error("C2 SQL readback mismatch");
console.log("PASS C2_D1_READBACK: original + 366 dense + 15 fresh batches, 1102 amendments, original timed record preserved");
NODE
echo "PASS: real browser -> real Worker -> synthetic local D1, virtual WebAuthn; remote accesses: 0"

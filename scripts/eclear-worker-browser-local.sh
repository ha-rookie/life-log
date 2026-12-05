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
if(x?.steps!==2||x?.receipts!==1||x?.audits!==2||x?.asserts!==0)throw Error("Integrated screenshot D1 readback mismatch");
console.log("PASS STEP_IMAGE_D1_READBACK: two screenshot records, one receipt, two audits, no assertion residue");
NODE
npx --no-install wrangler d1 execute DB --env uat --local --persist-to "$state" --json \
 --command "SELECT (SELECT count(*) FROM drink_day_batches WHERE owner_id='owner') AS batches,(SELECT count(*) FROM drink_day_batch_rows WHERE owner_id='owner') AS items,(SELECT count(*) FROM drink_day_batch_rows WHERE cups IS NULL) AS unknowns,(SELECT count(*) FROM drink_day_asserts) AS guards,(SELECT count(*) FROM drink_entries WHERE id='synthetic-c2-timed' AND observed_at='2025-01-02T20:00:00+09:00' AND cups=3) AS originals,(SELECT count(*) FROM drink_entries) AS timed,(SELECT count(*) FROM drink_day_amendments WHERE owner_id='owner') AS amendments" >"$tmp/c2-results.json"
node --input-type=module - "$tmp/c2-results.json" <<'NODE'
import {readFileSync} from "node:fs";
const x=JSON.parse(readFileSync(process.argv[2],"utf8"))[0]?.results?.[0];
if(x?.batches!==2||x?.items!==3||x?.unknowns!==1||x?.guards!==0||x?.originals!==1||x?.timed!==2||x?.amendments!==4)throw Error("C2 SQL readback mismatch");
console.log("PASS C2_D1_READBACK: two batches, three kind rows, one unknown, four amendments, original timed record preserved");
NODE
echo "PASS: real browser -> real Worker -> synthetic local D1, virtual WebAuthn; remote accesses: 0"

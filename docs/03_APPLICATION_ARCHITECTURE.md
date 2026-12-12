# Application Architecture — ライフログ（仮）

## 1. 文書目的
アプリ内部の責務とデータ処理の正本。実装は未着手、以下は提案設計。

## 2. Logical Architecture
UI (React) → Use cases → pure analysis / domain rules → secured Worker API → D1 repository。
CSV parse/previewはBrowser責務だが、最終検証と書込みはWorkerで実施する。

## 3. Component Responsibilities
| ID | Component | Responsibility | Must Not Do |
| --- | --- | --- | --- |
| APP-001 | Today & Plan UI | 体重進捗・今日の記録・実験中の次の一手 | データ品質を推測で補う |
| APP-002 | Historical Analysis | 減量期／増量期を比較し根拠と欠測を提示 | 相関から因果を断定 |
| APP-003 | Hypothesis & Experiment | 行動目標、期間、評価指標、本人判断の管理 | 自動診断／自動判断確定 |
| APP-004 | CSV Preview | 列対応・型確認・警告・確認UI | 本人の確定前に書込 |
| APP-005 | Secured API | Access identity検証、所有者認可、入力再検証 | 未認証でDBアクセス |
| APP-006 | D1 Adapter | 冪等取込・測定・日別記録・実験の永続化 | 他アプリD1への接続 |

## 4. Dependency Rules
Domainはブラウザ/SQL/外部APIに依存しない。Workerでは本人認可確認後にDB処理。UIでの可否判断だけで認可を完了しない。循環依存禁止。

## 5. Routing / Screen Composition
| ID | Screen | Purpose | Main Actions |
| --- | --- | --- | --- |
| UI-001 | 今日・次の一手 | 直近体重・計画・簡易記録 | +1、訂正、計画確認 |
| UI-002 | 過去分析 | 増減期間と行動指標の比較 | 期間選択・根拠確認 |
| UI-003 | 仮説・検証 | 介入目標・比較期間の記録 | 計画・振り返り |
| UI-004 | 履歴・データ管理 | カレンダー、CSV取込・出力 | 取込プレビュー・確定・出力 |

## 6. State Management
- D1が本人の測定・生活・仮説・実験の正本。
- Browser内のCSVプレビュー状態は一時情報、取込の確定前は保存しない。
- 実健康データをservice workerやlocalStorageに恒久保存しない。
- 認証状態はAccessとWorkerの検証結果に従い、古いSessionはfail-closed。

## 7. Runtime Sequence
1. BrowserがUIを開く → 認証 → 本人allowlist → 認可済API。
2. CSV選択 → Browser検査とプレビュー → 本人確定 → APIバッチ再検証 → D1冪等保存 → 結果。
3. 既存記録比較 → 日付・出典・欠測を揃える → 支持／反証・不確実性の表示 → 本人が行動を選ぶ。

## 8. Data Model (planned)
| ID | Model | Key Fields | Persistence |
| --- | --- | --- | --- |
| DATA-001 | body_measurements | timestamp, weight, fat, source, quality flags | D1 |
| DATA-002 | lifestyle_days | day, meals, drinking_presence, notes | D1 |
| DATA-003 | drink_entries / outings | timestamp, category, quantity / session | D1 |
| DATA-004 | activity_daily | day, steps, source | D1 |
| DATA-005 | import_jobs / audit | hash, original source, result | D1 |
| DATA-006 | analysis_periods | period, metric, coverage, evidence | D1 |
| DATA-007 | behavior_hypotheses / experiments | hypothesis, action, baseline, outcome | D1 |

## 9. Interfaces
| ID | Interface | Direction | Contract |
| --- | --- | --- | --- |
| IF-API-001 | Record CRUD | Browser → Worker | authenticated, authorized, validated |
| IF-API-002 | CSV batch import | Browser → Worker | preview/confirm, idempotence |
| IF-API-003 | Analysis/experiments | Browser → Worker | results include coverage and uncertainty |

## 10. Error Handling
入力不正は検証エラー、欠測は不明、外部エラーは失敗と表示。失敗時に0を返して隠さない。再送で二重登録しない。

## 11. Identity / Session Boundary
External identity、Application user、Sessionを分離し、失効・不一致・不明identityは拒否。本人専用としownerの認可をサーバー側で行う。詳細のCookie/Access JWT methodはTBD。

## 11.1 First local vertical slice (#5)
- `src/client/App.tsx`: minimal React read-only Today screen; `/api/summary` fetch is no-store and missing weight renders as no record, not 0kg.
- `src/worker/auth.ts`: validates issuer/audience/RS256 signature/expiry and exact owner allowlist using Cloudflare Access JWKS; direct spoofable identity headers are never trusted. Missing config is always denied.
- `src/worker/index.ts`: every static and API path is authenticated before `ASSETS.fetch` or D1. No write routes.
- `src/worker/summary.ts`: owner-scoped parameterized D1 SELECT.
- `src/shared/legacy.ts`: converts legacy drinking 0→(no,0), 1→(yes,unknown cups), blank→(unknown,unknown cups); preview dedupe uses source identity or reliable cross-file fingerprint. D1 constraints protect row and fingerprint uniqueness.
- Body measurements preserve multiple readings on one day; activity sources are separate and never summed implicitly. Imported data itself is not processed by any API in this Issue.
- Unit tests use synthetic JWT signing and injection, not live credentials or Cloudflare resources.

## 12. Operational Boundary
本Issueは設計とCloudflare開発D1 Bindingの準備まで。実際のWorker / Schema / APIは後続Issueで実装する。

## 11.2 Synthetic CSV preview/confirm (#11)
- Canonical synthetic-only UTF-8 headers: lifestyle `local_day,drinking_presence,drink_cups,steps`; ECLEAR `measured_at,weight_kg,body_fat_pct`. Real vendor mapping remains TBD pending sample and Human approval.
- Browser previews transient CSV, row errors and explicit confirm; Worker re-parses, checks hash and authenticated owner, rejects invalid batch; no DB read/write on preview.
- Existing D1 schema, no remote Migration. A single D1 batch atomically writes owner, job and rows. File hash enforces same-file idempotence; trusted ECLEAR timestamp+measurements fingerprint handles cross-file duplicates; lifestyle day+source uniqueness applies.
- Lifestyle conflict policy: compare every existing source's owner/day values with NULL-safe SQLite `IS NOT`, including unknown versus explicit zero. If any value differs, return 409 `LIFESTYLE_CONFLICT` with day and changed fields; do not write an import job or any rows. Equal values from another file/source are skipped, not duplicated.
- Prevent concurrent check-then-write races by revalidating all lifestyle rows inside the atomic `import_jobs` insert with a `CASE` status guard. The existing `status` CHECK constraint rejects the reserved invalid `conflict` status, aborting the entire D1 batch. After rollback, return an explicit 409 upon re-reading the conflict.
- D1 batch SQL error must roll back *all* job/row writes, including mid-batch failure; failed confirmation can retry safely. The actual ephemeral Wrangler D1 integration suite executes migration SQL in a local workerd D1 proxy (`persist:false`, `remoteBindings:false`) and tests persistent state after conflict, rollback and retry. Existing imported file returns already_imported.
- No real data, Access live UAT, remote D1 or deployment in Issue #11.

## 11.3 Per-row import audit and explicit conflict resolution (Issue #13)
- Existing `import_row_audit`: every accepted CSV row is inserted **in the same local D1 transactional batch** as its destination record and `import_jobs` row. SQL classifies observed destination state as `inserted`, `skipped`, or `conflict`, with error_code `LIFESTYLE_CONFLICT_KEPT` for explicit conflict skips. Rejected/unconfirmed previews do **not** write jobs or audit rows.
- Initial lifestyle conflict returns 409 with day, differing fields and a reviewToken tied to owner + raw CSV digest + complete existing per-day source/key/value snapshot. UI offers Cancel or Keep existing conflicting rows and import others; no replacement. Confirmation carries exact token; stale owner/CSV/DB snapshots return `REVIEW_STALE` and require new review.
- All preflight owner/day snapshots are revalidated in the **same transaction** as job, destination rows and audit inserts: each date's expected row count and every stored source/key/NULL-safe value must match. Stale snapshots produce an invalid job status rejected by existing `import_jobs.status` CHECK; atomic rollback covers rows and audit. No Migration.
- Conflict resolution creates a `partial` job. Both `confirmed` and `partial` are idempotent by owner/source/file hash. The original per-row audit persists; retry creates none. Matching duplicate records are skipped, not double-counted.
- User choice in UI is not authorization. Worker-first signed Cloudflare Access issuer/audience/owner verification remains mandatory. No real CSV files, remote D1, Access, Preview/Production or main merge in this Issue.

## 11.4 Audit compatibility and no historical fabrication (#13)

- The pre-audit job marker `csv:<source>` is preserved for recognition only; audited-v2 jobs write `csv:audited-v2:<source>` to `import_jobs.source_id`. The destination's `source_id` is not changed.
- Confirmed legacy jobs with no audit replays are no-op, marked `auditStatus=legacy_unavailable`; no original row results are guessed. Audited jobs missing all or part of their audit fail closed, and legacy partial jobs without audit are not treated as successful.

## Audit history read-only slice (#17)
GET /api/import/history and /api/import/history/:jobId are gated by signed Access owner identity before DB access. Owner-bound SQL returns bounded keyset pages (max 25), no raw CSV, file hashes, source keys or owner selectors. Legacy zero-audit jobs are explicitly unavailable. Inserted rows may show persisted NULL vs 0; skipped/conflicted rows never fabricate original values. No migrations or remote changes.

Both list and detail now reconcile owner-scoped destination row count with recorded inserted audit outcomes. Any mismatch is labeled incomplete, and unverified detail summary counts are null. This detects missing inserted audits while destination rows remain. Legacy confirmed zero-audit jobs still read legacy_unavailable. Missing skipped/conflict audit records cannot be proven without an original expected-row count.

## Issue #19 — Fail-closed local CSV confirmation boundary (Draft PR)
- `POST /api/import/confirm` retains the signed Cloudflare Access JWT owner verification performed by `src/worker/index.ts` **before** inspecting the DB, any assets or request payload. A caller-supplied identity header, query parameter or form value cannot authorize writes.
- A separate **runtime-only** `IMPORT_LOCAL_ONLY === "true"` flag is required for the confirmation route; missing, false, mixed-case or other strings fail closed with HTTP 403 (`LOCAL_IMPORT_DISABLED`). This flag must be provided **only** in a trusted loopback-local development environment; it is deliberately absent from `wrangler.jsonc`, GitHub Actions secrets and all remote Worker configurations.
- The exact request URL hostname must be `localhost`, `127.0.0.1`, or `[::1]` (strict literal allowlist). `Origin` is mandatory and must equal `new URL(request.url).origin`; `Sec-Fetch-Site` may be absent or `same-origin`, never `cross-site` or `same-site`. Only HTTP(S) POST is considered. Host/Origin can be spoofed by non-browser clients and **do not** make a public deployment safe: never enable the runtime opt-in on a deployed Worker.
- On denial, the confirm route does not invoke `handleImport` or any D1 `prepare`/`batch` operation; signed-identity denial still occurs first. `/api/import/preview` remains read-only and gated by signed identity but **does not require** the write opt-in. Non-POST confirm requests return 405 with `Allow: POST`.
- The original CSV parser, review token, stale conflict handling, transactional row+audit batch, idempotence, legacy audit compatibility, `NULL` vs `0` and read-only history paths are unchanged. No schema migration, GitHub CI workflow, remote D1, Access, Secret, or deployment changes in this Issue.
- Synthetic regression uses a real ephemeral local Wrangler D1 (`remoteBindings:false`, `persist:false`) and locally signed test JWTs; all denial cases assert zero D1 calls. This is not evidence of live Cloudflare Access/remote D1 acceptance.


## Issue #25 — MVP-α weight trend read-only slice (Draft)
- `GET /api/weight/trend?from=YYYY-MM-DD&to=YYYY-MM-DD` is reached only after Worker-first signed Cloudflare Access owner verification. No anonymous assets/API fallback. Only GET; default last 30 JST days; both date params required together, max 366 calendar days, reject unknown/duplicate parameters.
- Read-only owner-bound D1 SELECT uses `unixepoch(measured_at)` with UTC boundaries for JST calendar dates, includes six prior days for 7-day average, and LIMIT 2001 (422 on overflow, no silent truncation). No raw source ID, fingerprint, owner ID or CSV contents in response. Errors are 400/405/422/503 with no-store.
- Daily representative is latest valid measured weight per JST date; same timestamp tie-break by ID. Exclude flagged anomalies, NULL/invalid weight and reported/estimated source. Preserve original measurement timestamp and label only as measured; never fabricate 0 for missing days.
- Seven-calendar-day average uses valid daily representative weights and is displayed only if at least four measured days in window; count n/7 remains visible for incomplete windows. Six-day prefetch is read-only and does not inflate the requested measured-day count.
- React SVG plot shows gaps, accessible text table, date selectors and editable UI-only goal 75–76kg. No goal persistence, new dependency, Migration or remote Cloudflare change. Actual Android device UAT remains Issue #31; this Draft alone is not evidence of live Access.


### User-selected chart granularity (MVP-α follow-up, 2026-11-06)
- The authenticated GET API and its maximum **366 JST calendar days** are unchanged. The React UI can switch between **日 / 週 / 月** without extra D1 endpoints or migrations. Each switch sets a transparent date interval: day=last 30 days, week=12 Monday-based weeks including the current incomplete week, month=12 calendar months including the current incomplete month. Date inputs remain editable; custom ranges may cover fewer/more periods within the 366-day bound.
- Daily mode shows the original observed daily representative and 7-day moving average (minimum 4 observed days). Weekly and monthly modes compute the mean of **one already-validated daily representative per actually observed day**; unrecorded days, weeks and months remain missing, never zero or interpolated. Counts show `observedDays/calendarDaysInRequestedInterval`, including partial edge weeks/months; a single-observation mean is expressly a reference value, not high-coverage evidence.
- Mobile display: 390px Chromium test harness verified 12 calendar-month averages fit a chart region of 312px without chart/page horizontal scrolling, while 12 weeks and 30 days retain keyboard-accessible horizontal scroll. Per-period table shows year/month or week label, exact measured-day count, and missing periods; SVG points carry accessible value/count labels.
- Browser evidence is from the **exact source Git Blob** for the UI, shared aggregation, and CSS, bundled with a **React16 compatibility harness and mocked synthetic API** rather than production React19 / Worker JWT / D1 / real Android. The real local-D1/JWT and CI tests remain separate; live Cloudflare/Android acceptance remains unverified.

#### Fixed MVP-α viewing blocks (current approved behavior, 2026-11-06)
- The present presets are **日 30 consecutive JST days**, **週 12 Monday-first calendar weeks**, **月 12 calendar months**, always ending at the present JST date for the latest incomplete week/month. The former day-90/week-26 presets are superseded.
- Manual start/end selections remain available but are constrained to **at most 30 days / 12 distinct Monday weeks / 12 distinct calendar months**, never beyond JST today, and always within the read-only API's 366-day upper bound. The API itself rejects future ranges.
- Previous/next navigation moves by the displayed number of days/weeks/months, across year and leap boundaries. It never invents future days; "最新へ" resets to the current preset. No writes or alteration of original timestamps. Monthly 12 points and the per-month measured-day table fit a 390px Chromium viewport without horizontal page or chart scrolling.
- The local Chromium check uses an exact-Blob React UI/CSS/shared-code mirror with synthetic fetch and a React16 compatibility adapter. This checks layout and controls, not full production React19 / Worker Access / Android; those require separate integration evidence.


### Issue #29 — manual-entry local-only vertical slice (2026-11-07)
- New authenticated owner-only `GET /api/manual/records` returns only the selected owner's **manual** weight timestamps and daily steps, bounded to 31 JST calendar days / 500 records, no-store. CSV rows are never exposed as editable manual rows.
- `POST/PATCH/DELETE /api/manual/weight` requires a true measured JST datetime (not a fabricated midnight), positive valid weight, UUID idempotency key, and only permits updates/deletes to `source_id=manual:weight`. `POST/PUT/DELETE /api/manual/steps` maintains one row per JST day in existing `activity_daily`; 0 steps differs from missing. A same-day non-manual activity or lifestyle step entry blocks writes with 409, never auto-overwriting CSV sources. Optimistic old-step checks detect stale edits.
- Every manual mutation first passes the existing **signed Access JWT + owner allowlist** and then independent trusted `MANUAL_ENTRY_LOCAL_ONLY=true` plus exact loopback URL and matching Origin/Fetch-Site. The runtime flag is not added to `wrangler.jsonc` or deployment configuration. `IMPORT_LOCAL_ONLY` stays separate and unchanged.
- Small-screen `ManualEntry` provides weight/time and date/steps forms plus edit/cancel for recent manual records, with messages only after server confirmation. On success `App` reloads its latest summary and remounts the read-only weight-trend view.
- Scope is a Draft branch only. Actual Cloudflare Access, deployed Worker and remote D1 writes, Preview/Production and personal-health data remain forbidden/unverified. No schema migration or new dependency. More complete Android acceptance remains Issue #31.


### Issue #29 — independent UAT write gate and conflict recovery (2026-11-07)
- **No Cloudflare configuration has been changed.** Current remote deployments (if any) are not enabled for manual writes. This Draft adds a dormant UAT-only policy: `MANUAL_REMOTE_WRITE_ENABLED=true`, `MANUAL_REMOTE_TARGET=uat`, and a trusted exact HTTPS `MANUAL_REMOTE_ORIGIN` must all be deliberately provisioned later under independent approval. The Worker still verifies Cloudflare Access JWT signature/issuer/audience/expiry and the one allowed owner **before any API or asset access**. This remote gate does not accept the local write flag `MANUAL_ENTRY_LOCAL_ONLY`; the CSV confirm flag is completely separate. There is no production mode.
- Remote writes additionally require the browser's exact Origin equal to the configured HTTPS origin and request origin, `Sec-Fetch-Site: same-origin`, JSON content type, and `X-Life-Log-Intent: manual-write-v1` custom header. The value is an **intent marker, not a shared secret or substitute for JWT**. Rejected cross-site/missing-header requests are denied before preparing any D1 query; do not add permissive CORS. Requests without Fetch Metadata fail closed in UAT.
- Weight PATCH/DELETE now use an atomic SQL compare-and-swap on source/owner/key **and the last observed measured_at + weight_kg**, with D1 affected-row verification. Step PUT/DELETE likewise reject 0-change stale edits. The client sends expected values derived only from the selected manual-history row. A lost response is not interpreted as a success: the UI reloads the authoritative history so the user can assess whether to retry. UUID-based weight POST and same-day steps POST remain replay-safe; no automatic second mutation.
- Release gate remains separate: provision an **isolated** UAT D1, approved exact HTTPS host, Access protection of **all** assets/API routes, configured secrets/bindings and audited backup/rollback before any remote write test. Verify actual Android Chrome and deployed Worker independently. A passing signed synthetic JWT + local D1/Chromium test is **not** proof of real Cloudflare Access policy or a deployed host. Production write enablement requires a future explicit design/approval.


## ECLEAR seven-field enrichment (Stage 2B; synthetic local D1 only)

The authenticated Worker exposes separate `POST /api/eclear/enrichment/preview` and
`POST /api/eclear/enrichment/confirm`. Neither endpoint is connected to the
existing v1 CSV import contract. Both are **disabled** unless the trusted
loopback-local Worker has `ECLEAR_ENRICHMENT_LOCAL_ONLY=true` and a distinct,
high-entropy `ECLEAR_ENRICHMENT_REVIEW_KEY` (minimum 32 UTF-8 bytes).
These settings **must not** be configured in UAT or Production. A matching
same-origin `Origin`, `Sec-Fetch-Site`, JSON content type and custom
`X-Life-Log-Intent: eclear-enrichment-v2` are required after signed Owner auth.
A remote Worker intentionally returns 403. No remote D1 migration is approved.

The client decodes official ECLEAR CP932/Shift_JIS bytes before submission; the
Worker re-parses the official ten columns. Each request is limited to 40 rows
and 64 KiB of UTF-8 CSV. Read-only preview uses the owner-scoped Stage 2A
classifier and computes a private snapshot digest of the complete incoming
seven values and the bounded owner measurement records. A five-minute HMAC
review token binds owner, CSV hash, snapshot and expiry. The token contains no
raw measurement values. Confirm independently re-reads and revalidates the
current snapshot, then executes all guarded checks, NULL-only UPDATE/new
INSERT, row/cell audit and final count assertions in a single D1 `batch()`
transaction. Failed assertions cause CHECK constraint failures and rollback.

The local-only migration `0005_eclear_enrichment_audit.sql` introduces separate
`eclear_enrichment_jobs`, `eclear_enrichment_row_audit` and
`eclear_enrichment_cell_audit`. The old `import_jobs` and `import_row_audit`
remain immutable. Existing measurement IDs, timestamps, provenance,
fingerprints, body weight, fat percentage and original job associations are
preserved when filling missing cells. New exact timestamps use the historical
ECLEAR v1 fingerprint; date-only ambiguities are treated as conflicts.
Duplicate file submissions with no new cells return unchanged without new
audit jobs. Conflict rows block the entire submitted chunk until re-reviewed.

No Android UI or real-UAT data operation is part of Stage 2B; Stage 2C is
tracked separately in Issue #142. Do not claim remote applicability from
local unit tests or a successful Draft PR CI.

## MVP-M07 — registered action experiment evidence (Issue #201)

- `GET /api/mvp/experiments/evidence?id=<UUID>` is read-only; existing Worker signed-owner/passkey session authorization remains mandatory **before** database access. The experiment lookup binds both `id` and `owner_id` and another Owner's id is indistinguishable from missing.
- Baseline and intervention use the **same observed JST calendar day count**. For a started plan, intervention is from its saved `starts_on` through `min(ends_on,today JST)`. Baseline is the same number of days ending immediately before `starts_on`. They never overlap. A plan not yet started returns `not_started` with null evidence: future measurements are not invented. A running plan is expressly marked `in_progress` (not the outcome of its future full duration).
- Both periods reuse M02/M03 representative-day aggregation and the canonical source precedence: ECLEAR for body weight, Google Fit for steps; other sources cannot masquerade as canonical historical records, and missing days are not zero. An old `drinking_presence=1` never implies a 1-cup drink.
- Each period's **trailing 7-calendar-day weight mean** requires a full seven-day observed calendar window and at least **4 separate measured days**. Otherwise the mean is `null`, with `observedDays` and `windowDays` reported so a one-day reading cannot be called a trend. This follows the existing REQ-003/MVP-α 4/7 threshold and does not impute missing days.
- UI displays the two dated windows, their first/last measured weight and coverage, 7-day mean and sufficiency, mean steps and source, drinking yes/no/unknown days, recorded cups and unknown/observed coverage, outings and meals. Read-only values are **observational evidence, not a causal effect estimate**; the user's saved `continue/revise/stop/unknown` decision is never auto-generated or modified.
- No new table, migration, cache, client permanent record, Cloudflare variable, authorization exception or automatic data upload. Android touch acceptance and richer plan modification remain separate from synthetic desktop/390px Chromium tests.

## Japanese lifestyle CSV single-target adapter (Issue #205, parent #20)

- Android browser decodes original bytes using the existing strictly fatal UTF-8/Shift_JIS decoder (optional UTF-8 BOM); the local form selects a source by **strict, unambiguous headers**, never by the filename. Japanese lifestyle requires \`日付\` and \`飲酒\`; it may include \`歩数\`, \`体重_kg\`, \`測定時刻\` in any order. Duplicate, mixed English/Japanese, or unknown header names are rejected before the confirmation button is enabled.
- This **single-target slice** maps 1 input source row to exactly 1 canonical \`lifestyle_days\` row (\`local_day,drinking_presence,drink_cups,steps\`). \`飲酒=1\` means drinking is observed but cups unknown, \`飲酒=0\` means explicitly sober with 0 cups, and blank means entirely unknown. \`歩数=0\` is an observed zero, blank is missing. Date validation must reject nonexistent calendar dates and duplicate days even across upload partitions.
- If optional \`体重_kg\` **or** \`測定時刻\` contains a nonempty value, the *entire file* is rejected before preview/import: the two-target fanout and date-time/precision contract have not been approved. No destination, field or timestamp is ever silently discarded or invented.
- Validated canonical chunks are re-parsed by the existing Worker on explicit Owner confirmation, with signed identity, same-origin write gate, original \`csv:audited-v2:lifestyle\` one-to-one row-audit convention, atomic batch and keep-existing conflict/replay behavior. Audit history may compare inserted destination count to inserted source-row audit count **only while** exactly one destination is written per row. Synthetic D1 tests must show a healthy audit marked available and an intentionally deleted inserted audit marked incomplete.
- The original file is decoded **on the device** and normalized/partitioned before Worker submission. The Worker hashes canonical chunk text; it does not receive nor attest the original source byte SHA-256. This distinction does not fulfill #23's literal raw-byte hash contract. A later two-target/audit-v3 stage requires a new explicit per-target cardinality and migration design before any remote rollout. Neither raw personal CSV nor private memo fields belong in GitHub tests, logs or URL parameters.

## Original UTF-8 source-byte provenance (Issue #209, bounded Stage 1 of #23)

- The **existing** Owner-authorized canonical CSV import remains the durable idempotence identity: \`import_jobs.file_sha256\` is always SHA-256 of the canonical UTF-8 chunk, not of the original file. Never replace it with raw-file hash, since changing BOM/CRLF must not duplicate measurements.
- For an original, **strict UTF-8** (fatal decoder) CSV of <=65536 bytes whose validation produces **exactly one canonical chunk**, the browser may submit \`originalBase64\` and \`originalSha256\` alongside the normal canonical \`csv\` and \`hash\`. Base64 is canonical (no whitespace/URL alphabet), hash matches the **unaltered bytes**, and the Worker independently re-normalizes the original and checks its only canonical chunk is identical to the submitted \`csv\`. Optional UTF-8 BOM and CRLF remain part of the verified original hash. Malformed UTF-8, UTF-16, invalid base64, source/header mismatch, multi-chunk or normalized mismatch are rejected before any D1 query/write.
- On the **first successful job**, the Worker persists an appended \`:raw-utf8-sha256:<64 lowercase hex>\` suffix to that job's existing \`csv:audited-v2:<source>\` marker in \`import_jobs.source_id\`; Owner-only audit-history pages may expose that SHA-256 to verify its source bytes. No new schema/Remote D1 Migration, no raw content stored, no actual CSV, private memo or source keys in API/history. The source marker does not replace the existing canonical \`file_sha256\` or any destination source ID.
- A later upload that produces an **identical canonical chunk** but different original encoding/BOM/newline must not create another job, overwrite its original proof or falsely claim the later bytes were recorded. A replay explicitly distinguishes a matching stored proof from a different/missing stored proof.
- A source file requiring partitioned upload, or original Shift_JIS/CP932 bytes, retains the current normalized canonical import **without** an original-byte proof. The UI must not present a verified original-byte hash for those cases. This bounded Stage 1 is not a claim of full original-file provenance or Stage 2 multi-target audit completion.
- Original file bytes remain transient in browser memory and the authenticated Worker request, are never logged, and the existing **local-only** confirmation route is not enabled on UAT/prod.

## CSV target audit v3 / date-only lifestyle weight (Issue #211, parent #20)

- New canonical source \`lifestyle_weight\`: required \`local_day,drinking_presence,drink_cups,steps,weight_kg\`. Device-side strict Japanese \`日付\` + \`飲酒\`, optional \`歩数\` + \`体重_kg\` in arbitrary order is accepted as two-target input only when at least one weight value is present; all-empty weight columns stay the earlier one-target \`lifestyle\` contract. Nonempty \`測定時刻\` is **rejected**, not silently ignored. All original-byte proof rules from #209 apply only to bounded, single-chunk verified UTF-8.
- Each input row always has one \`lifestyle_days\` target. An explicit nonblank \`体重_kg\` adds a second target in \`body_measurements\`, with \`measured_at=YYYY-MM-DD\`, \`source_kind=reported\`, \`source_timezone=Asia/Tokyo\`; the application MUST NOT fabricate a clock or claim a measured-device ECLEAR reading. A pre-existing body-weight observation for that owner/JST calendar day makes the optional weight target \`skipped\`, **never overwritten**. Existing ECLEAR source priority and the separate \`weight_day\` path remain intact.
- New additive-only \`migrations/0006_csv_target_audit_v3.sql\` adds (1) \`import_job_target_manifest\` with exact expected source row count and expected target count and (2) \`import_target_audit\` with an independently classified outcome per source row **and target type**, including attempted/inserted/skipped/conflict. Neither existing user row nor existing table may be modified by the migration. There is no backfill, no rewrite of v2 history or reclassification of legacy jobs.
- A v3 job's D1 \`batch\` must atomically insert the existing \`import_jobs\` row, manifest, one existing source-row audit, the mandatory lifestyle target audit and optional weight target audit, and all destination records. Target-audit \`inserted\` count must match the actual persisted destinations linked to that job, independently of the existing source-row-audit count. The manifest expected source/target counts detect deletion of an audit row (including skipped targets); loss of an inserted destination is additionally detected via the linked destination count. A v3 job is \`incomplete\` if any check fails, and is NEVER silently backfilled.
- \`import_row_audit\` remains one result per input source row for backwards-compatible summary and history. v3 target audit offers its own outcomes; old \`csv:audited-v2\` and truly pre-audit \`csv:<source>\` jobs keep their original semantics. After input validation and Owner authentication, the \`lifestyle\` day snapshot race guard remains effective. Batch exception or a stale review token fails closed and rolls back every inserted target, manifest and audit.
- \`GET /api/import/history\` remains Owner-scoped, paginated and \`no-store\`. v3 history reports target-audit status/counts without exposing raw CSV rows, owner IDs, original memo values or internal source keys. Old v2/legacy jobs are not retroactively rewritten.
- **Deployment distinction:** the UAT Worker may contain this new code while its existing CSV confirm guard remains localhost-only; UAT does not accept remote personal uploads. Applying a new remote D1 Migration requires a separate strict SQL provenance checksum, metadata-only preflight, unchanged existing-data proof and single-use deployment gate. If these cannot be verified, do not perform the Remote D1 Migration or claim physical Android import acceptance.


## Issue #227 — personal alcohol estimates, editable tequila and distinct evidence

For a personal low-friction workflow, the normal drink action requires kind, integer 1–50 cups and an observed JST time; original \`volume_ml\` and \`abv_pct\` columns remain **nullable** and are never overwritten by preset values. The volume/ABV fields remain optional in a collapsed detail panel. Existing rows, including size-only historical rows, must remain unchanged.

Known fixed **personal assumptions** (\`personal-2026-11-15-v1\`, not manufacturer averages):
- highball (restaurant), green-tea highball, lemon sour: 250 ml actual liquid × 5% = 10 g ethanol per cup;
- beer: 350 ml × 5% = 14 g per cup;
- tequila shot: 30 ml × 40% = 9.6 g per shot;
- Japanese sake: 100 ml × 15% = 12 g; wine: 120 ml × 12% = 11.52 g; straight shochu: 60 ml × 25% = 12 g, each explicitly provisional rather than the mixed-drink 5%;
- other alcohol: **unknown** without entered numbers; non-alcohol: exactly 0 g.
Formula: cups × actual liquid ml per cup × ABV percent / 100 × 0.8 g/ml. Missing entered component can be filled from personal estimate but is **always labeled estimated**; both provided numerical inputs yield “entered-values calculation”, not proof of an actual manufacturer measurement. Do not imply estimates are clinically safe exposure levels. Preserve null separately from 0; expose estimate provenance and version in compare/CSV.

The v0001-v0006 D1 schema is immutable for this iteration. Existing CHECK constraints permit the legacy kind \`other_alcohol\` but its \`drink_variant\` permits only \`beer\`. To avoid remote migration and any existing-data rewrite, new controlled subtypes are persisted as an explicit, allowlisted \`source_id\` discriminator (for example \`manual:drink:tequila_shot\`), while keeping \`drink_kind=other_alcohol\` as the backward-compatible base class, original \`source_row_key\` UUID, and immutable record id. This source identifier denotes a **manual drink type subsource**, not an external measurement provenance. Owner-only queries accept only \`manual:drink\` and enumerated subtype IDs; updates can move a record between subtypes and compare the exact original source_id to prevent lost updates. Unknown/free-text values never become SQL identifiers. Old beer remains represented by \`drink_variant=beer\`; do not infer tequila from 30ml/40%. Repeated UUIDs across sources fail closed rather than duplicate. Existing signed Owner authentication, CSRF intent, write policy and Worker scope remain unchanged.

A future normalized drink-kind schema may replace this bounded compatibility encoding via its own additive migration, but the current user-visible kind must round-trip through GET, correction, cancellation and CSV. Neither real user records nor UAT D1 data are accessed in tests.


## Read-only observation-quality metrics (Issue #229)

- GET /api/mvp/metrics (optional asOf=YYYY-MM-DD) is routed behind the existing signed Owner/passkey gate, with no write permission or new storage. Invalid/duplicate query keys, future dates and excessively old dates are rejected before querying D1. Queries bind Owner and a maximum 28-day JST window; LIMIT 10001 fails closed rather than treating truncated data as complete. Responses are private, no-store. No actual personal data is seeded by the app, tests or release.
- Windows 7/14/28 calendar days are derived in memory and all report their observation denominators. Missing data is null/missingDays, not observed zero. For weight, at most one non-anomalous measured row per JST day is used; ECLEAR precedes manual and legacy/reported/unsupported records do not silently substitute. A qualified 7-day weight average requires at least 4 separate measured days. Short-term and monthly summaries are observations, not predictive or causal claims.
- Google Fit steps precede manual steps, never added together on the same day. An observed 0 step count is real, not missing. Imported lifestyle CSV step values are not silently promoted into canonical Fit data.
- Every available ECLEAR body-composition column is returned with per-field observed-day counts: weight (kg), body-fat (%), skeletal-muscle (%), device BMI, visceral-fat level, bone mass (kg), basal metabolism (kcal). Estimated fat mass = weight×fat%/100, skeletal-muscle mass = weight×skeletal-muscle%/100, fat-free mass = weight×(1-fat%/100). These values remain consumer BIA-derived estimates. Values are never merged from different sources/measurements on the same day. Without a stored/configured height, calculated BMI and FMI are null, not fabricated.
- Alcohol observations retain separately entered-value calculated grams, personal-profile estimated grams, unknown alcoholic cups, and separately recorded nonalcoholic cups. The personal personal-2026-11-15-v1 assumptions are explicitly provisional; missing drink entries do not mean abstinence, and explicitly reported sober days differ from unknown days. This read-only projection does not change historical drink rows or permanently freeze/persist a new profile; downstream analyses must carry the version and this limitation.
- Synthetic ephemeral Wrangler local D1 tests cover Owner isolation, zero-vs-missing, same-day ECLEAR/Google Fit priority, BIA field/derived precision and tequila shot assumptions. Remote D1 data, UAT real Owner records, schema migrations, Secrets/vars and production are outside this implementation. #228 will consume the shared observed-only inputs for lag comparison; #230 supplies an appropriate mobile visualization.


## Non-overlapping weekly lag evidence (Issue #228)

- GET /api/mvp/lag (optional asOf=YYYY-MM-DD) is a read-only signed Owner/passkey route. Only the latest 12 **completed** Monday–Sunday JST weeks are included; a selected/current Sunday itself is conservatively omitted until the following day. Four time offsets are not fabricated: the explicitly explored prior intervals are 1, 2 and 4 whole weeks. A bounded 84-day SQL window is Owner-filtered, GET only and fails closed on large/invalid input. No user-row writes or new storage.
- Every week is computed using #229's shared canonical source precedence and its separate 7-day observation denominators. Weight weekly means require at least 4 measured JST days, and predictor walking and reported drinking weeks each require at least 4 observed days; missing days never become 0. Alcohol weeks with unknown alcoholic cups are excluded from grams-based comparisons. **Likewise, a lifestyle day explicitly recorded as drinking but lacking quantifiable drink details stays `alcoholG=null`; if any such day occurs in a week, that entire week is excluded from grams-based lag pairs rather than treating the unquantified drinks as 0g.** Fully documented non-drinking weeks remain genuine 0g and are eligible when other observation-quality criteria pass. Entered-derived and provisional personal-estimate grams remain differentiated, with the assumption version disclosed.
- A lag pair compares the *difference in observed weekly weight means* between the target week and the immediately preceding **different** week, against the change in the preceding weekly step average or recorded alcohol grams versus the predictor's earlier week. The included input week and outcome week do not overlap. Adjacent comparisons are serially correlated and multiple lag hypotheses are exploratory; they must not be sold as independent experiments.
- Results retain both supportive and counter-direction examples. The descriptive label is suppressed until at least six comparable week-pairs and six non-flat signs are observed; even then a 75% same-direction rule is only an explicitly disclosed heuristic, **not** statistical significance, a p-value, causal attribution, a medical conclusion or a kilogram forecast. With missing data, results remain undetermined and display the exact support/counter/flat and paired counts.
- Synthetic local D1 and pure tests cover 1/2/4-week window boundaries, fit/ECLEAR evidence via the #229 shared analyzer, negative/missing data, opposite-direction counterexamples, signed-Owner routing, and GET-only semantics. Real Owner data is never migrated or rewritten.


## #251 Phase 1 — observational hypothesis dashboard
- Under the existing Owner-only `#insights` route, the browser loads `GET /api/mvp/metrics` and `GET /api/mvp/lag` with same-origin credentials and no-store; there is no write endpoint, background mutation, cache or schema change.
- The 7/14/28-day summary exposes actual observed coverage for canonical ECLEAR weight and Fit steps. Explicit 0 steps are distinct from missing; a date without a drink record is not a confirmed non-drinking day. Alcohol values separate entered-value calculation, personal 5%/40% estimation, and unquantifiable cups.
- Completed non-overlapping JST weeks are graphed with gaps at missing values. Each chart shows its own observed min/max; the expandable evidence table shows source window and daily coverage. No future or missing outcomes are extrapolated.
- H1 displays 1/2/4-week *descriptive sign-count* support/counter/hold from #228; at least six valid comparisons are necessary, not sufficient for causal inference. H2 daily weight, H3 next-day same-weekday steps, H4 composition longitudinal inference, and H5 multivariate analysis remain **explicitly pending** (not falsely shown as successful). Parent #230 stays open.
- Synthetic 390px Chromium checks exact source separation, missingness, H1 evidence and all H1–H5 labels. Existing passkey and Owner auth protect the endpoints. Production, actual user row changes, Secrets/vars and Remote D1 migration are out of scope.


## #255 Phase 2 — per-JST-day paired observations for H2–H4
- The existing Owner-only `/api/mvp/metrics` read path now includes at most 28 canonical daily summaries without a new SQL query or storage change. Per-day records derive from the same ECLEAR/Fit-priority maps as the 7/14/28-day summaries, not duplicated alternatives. Each day retains missing vs actual zero; drinking is yes/no/unknown and `alcoholG=null` whenever alcohol was declared but no calculable drink detail exists.
- H2 contrasts observed next-day and 2-day weight differences after explicitly known drinking vs explicitly recorded no-drinking days. It withholds a directional label unless both delays have at least four measured pairs in each group and agree beyond a 0.2kg **exploratory display threshold**; neither significance nor causality is established.
- H3 compares observed next-day steps to the non-drinking next-day baseline for the **same weekday** only, requiring two control observations per weekday and at least four valid pairs before even a descriptive sign tendency. Missing days are never controls.
- H4 shows only changes in *consumer BIA estimated* fat/muscle mass where at least three fully measured days span >=14 days. Its verdict remains pending because home-device fluctuations do not prove actual tissue changes.
- H5 remains pending because food energy intake and sleep are unmeasured confounders. The UI never labels this a fitted multivariate model. All observations, sources and uncertainty remain owner-scoped read-only; local synthetic D1 + 390px Chromium test without any Remote D1 record processing.


## #259 Phase 3 — guarded H5 two-exposure descriptive groups
- H5 is computed entirely from the already Owner-scoped, read-only canonical 28-day array. It requires both today's observed Fit steps and calculable alcohol grams (explicit drinking/no-drinking; unknown status or unquantified cups excluded), plus today's and the next contiguous JST day's observed weight.
- Split complete pairs into four groups via within-window medians: steps above vs at/below median, alcohol above vs at/below median. Require at least 12 paired days and >=3 observations in **each** of four groups. If any group is undersized, hide group mean weight changes rather than extrapolating a relationship; never regard missing as 0.
- If qualified, display the four group counts and mean *next-day* observed weight difference as descriptive evidence only. No regression, health score, treatment suggestion, p-value, causality or future-weight estimate. H5's status remains **判定保留** because dietary intake, sleep, time trend, hydration and day-to-day autocorrelation are uncontrolled.
- The read-only dashboard links to the pre-existing M07 user-directed behavior experiment section without creating or saving experiments on its own. All validations use synthetic local fixtures and the 390px browser with zero external data writes.

## 13. AI連携：Google Sheets Bridge契約（Issue #299 / Proposed）

**Status:** Phase A design contract was merged via PR #304; Phase B1 read projection was merged via PR #308. Phase B2 Fake Sheets PR #309 is **open/unmerged**. No scheduled Google integration has been activated. Issue #310 / this separate design PR proposes Meta and publication clarifications; it does **not** authorize real Google/Cloudflare changes. Trust-boundary decision: [ADR-0008](adr/ADR-0008-chatgpt-sheets-sync-boundary.md)。既存のAPIエンドポイントはブラウザーOwner認証および独立したRemote write gateを必要とするため、CronがそのOrigin/Fetch Metadataを偽装して呼ぶ構成は禁止。サービス用の認証/認可と既存のdomain処理を分離して再利用する。

### 13.1 Components and IDs

| ID | Component | Single responsibility |
| --- | --- | --- |
| APP-020 | Snapshot projection | Owner限定の正本SELECT、出典・日付・品質・欠測/推定の選択と個人情報最小化 |
| APP-021 | Sheets adapter | 固定spreadsheetIdを使うGoogle OAuth Client。タイムアウト/429/失効処理。任意URL・任意範囲取得不可 |
| APP-022 | Command validator | 型・契約バージョン・長さ・許可操作・target/revision・owner固定を検証し、DB接続前に不正要求を拒否 |
| APP-023 | Domain service / command ledger | D1の業務更新と重複防止記録を同じトランザクションで確定。既存manual/MVPのsource/CAS制約を再利用 |
| APP-024 | Results publisher / sync health | D1 confirmed statusのみを確定応答として投影。未公開世代、古いスナップショットを明示 |

| ID | Data or interface | Constraint |
| --- | --- | --- |
| DATA-AI-001 | `Read_*` snapshots | bounded, generation-stamped, one source of truth: D1 |
| DATA-AI-002 | `Commands` | append-only intent, untrusted content, stable UUID + canonical payload |
| DATA-AI-003 | `Results`, `Sync_Status` | D1 ledger-backed results, sync freshness and error state |
| DATA-AI-004 | D1 command ledger (**future**) | one ledger row per `command_id` owner + digest, atomic business mutation |
| IF-AI-001 | ChatGPT Drive connector ↔ dedicated Sheet | Read_*/Commands/Results. Connected user's broad Drive authorization is not per-tab |
| IF-AI-002 | Sync Worker ↔ Google Sheets API | Service Account OAuth, individual-file sharing, fixed file ID and bounded API budget |
| IF-AI-003 | Sync Worker ↔ D1 | internal owner-only D1 operation, not public HTTP/browser cookie/JWT replay |
| IF-AI-004 | Cron scheduled job | scheduled-only, no externally callable mutation endpoint; UTC trigger and JST domain dates independent |

### 13.2 Workbook layout / schema v1 (A1 header names, exact columns)

Only one **dedicated private Google Spreadsheet** in v1. Permissions are at file level: separated tabs are a data-organization measure, not a security boundary. `contract_version` is `ai-sheets-v1`; change incompatible columns only with explicit version migration and stop on unknown version. Dates are ISO: UTC instants end in `Z`; a measured_at value must include explicit `+09:00` if expressed in JST; `local_day` is `YYYY-MM-DD` in Asia/Tokyo. No invented midnight for date-only weights. Data source types are categorical (no raw vendor file path).

| Tab | Header columns in order | Purpose |
| --- | --- | --- |
| `Meta` | `key,value,updated_at_utc` | 12 **exact** keyed rows (8 original + 4 proposed in #310): `contract_version,active_generation,generated_at_utc,data_through_jst,expected_counts_json,generation_digest,retention_from_jst,publication_state,coverage_to_jst,incomplete_day_jst,canonical_weight_keys_json,warnings_json`. Same 3 A1 columns, not a new tab, a secure receipt or a proof of D1 |
| `Read_Weight` | `generation_id,record_key,local_day,measured_at_jst,weight_kg,source_type,measurement_kind,value_state,revision` | Individual measurements incl. same-day repeats. Canonical daily representative must not be inferred by summing or hiding samples |
| `Read_Steps` | `generation_id,record_key,local_day,steps,source_type,source_priority,value_state,revision` | Fit source is canonical when available; don't add same-day duplicate sources |
| `Read_Meals` | `generation_id,record_key,local_day,lunch_kind,lunch_value_state,dinner_kind,dinner_value_state,late_meal,late_meal_value_state,source_type,revision` | Field-level NULL/unknown/absent vs observed zero and partially recorded meals; a single row-level state cannot represent partial input |
| `Read_Drinks` | `generation_id,record_key,observed_at_jst,drink_kind,cups,pure_alcohol_g,alcohol_value_kind,source_type,value_state,revision` | Drink-entry details; `pure_alcohol_g` may be estimate or unknown; no entries alone do **not** prove non-drinking |
| `Read_DrinkDays` | `generation_id,record_key,local_day,drinking_presence,drink_cups,drink_cups_value_state,source_type,revision` | Exactly **one row for every covered JST day**. Explicit 0=recorded no drinking, 1=drinking, blank/null=unobserved/unknown. Missing a whole covered-day row is a broken snapshot, **not** a confirmed 0 or acceptable silently missing day. Drinking may be recorded with unknown cups and no details |
| `Commands` | `contract_version,command_id,requested_at_utc,operation,record_type,target_key,expected_revision,payload_json,requested_by` | Append-only requested create/correct; no delete or SQL; `requested_by` is untrusted label, not verified identity |
| `Results` | `contract_version,command_id,payload_digest,state,record_key,committed_at_utc,last_checked_at_utc,error_code` | **Untrusted display projection** of a D1 ledger result; a Sheet editor can modify this row; independent verification required for a trusted success assertion |
| `Sync_Status` | `component,last_attempt_at_utc,last_success_at_utc,active_generation,data_through_jst,status,pending_count,failed_count,error_code` | Read/write sync observation, not a D1 business truth |

**Encoding rules:** For the proposed `spreadsheets.batchUpdate` API, set `updateCells.rows[].values[].userEnteredValue.stringValue/numberValue` explicitly and restrict the field mask to `userEnteredValue`; **do not pass `valueInputOption:RAW` to that method** (the `RAW` enum belongs to the distinct `spreadsheets.values.*` APIs). Numeric 0 is explicit; an empty/missing `userEnteredValue` clears that cell in the specified update range. Reject formula-leading and untrusted free text; literal typed cells are *not* a general defense against prompt injection. Schema, allowlisted worksheet IDs, size/row caps and exact A1 column order must pass preflight. `Commands` remains a future, separately approved input path. No arbitrary URL, SQL or unrestricted D1 access.

**Read window:** propose 90 JST days by default and <=366 days only after checking existing API limits, records/page, Sheets API quota and sensitive data retention. Body-composition fields beyond weight are **not included** in `Read_Weight` v1 and must not be claimed exported without a reviewed schema extension. `revision` is an opaque digest/freshness marker computed from identity + stored state; it is **not** authorization nor a bearer token. CSV export is source-row-oriented, not equivalent to this projected canonical data.

### 13.3 Command schema and owner semantics

- `operation`: `create` in Phase C, `correct` only after Phase D approval. Delete, bulk replace, upsert foreign source, and arbitrary target SQL are disallowed.
- `record_type`: initially `manual_weight`, `manual_steps`. `meal` / `drink` extensions require separate mapping/tests; do not accept unknown kinds.
- `create`: `target_key`, `expected_revision` must be empty; `payload_json` contains allowed domain fields, e.g. `{"measured_at_jst":"2026-01-12T08:00:00+09:00","weight_kg":68.4}` or `{"local_day":"2026-01-11","steps":6400}`. These are **synthetic examples**, never actual user records. UUID uniqueness generates deterministic destination identity for retry.
- `correct`: both stable `target_key` and `expected_revision` required; must originate from matching `Read_*` source. Compare in D1 with transaction/CAS, including source and owner predicate. If source is not editable manual, reject. **Corrections remain DISABLED until a separately approved owner-authenticated one-time consent matching command_id + canonical payload digest + expiry exists; a checkbox or approving row inside Google Sheets is insufficient.**
- `requested_at_utc`: attribution/age-check only, not proof of authentication, trustworthy enqueue timestamp, or permission. No `owner_id` field in Commands: Worker resolves fixed permitted owner internally after validating service execution context. Worker computes first-seen time itself and enforces a maximum request age / configured pause cutoff. After Cron disabled/credential revocation, stale inbox commands do not auto-apply when restored.
- Digest: canonicalize field order/types and UUID before hashing. D1 ledger unique `command_id` + full payload digest, owner and committed result. Same UUID/digest => stable replay outcome; same UUID/different digest => reject; separate concurrent Cron events must result in one effect. Atomic commit and readback required. `Results` can be reconstructed after Sheets write outage, never reverse the authority.
- Worker internal permission: allowlisted operations only, fixed spreadsheet ID from trusted binding and authorized scheduled execution context. A sheet editor can still insert false requests, alter rows before first observation, and edit results or read snapshots; caller identity cannot be cryptographically proven from a Sheet row alone. Correction approval method stays **TBD-AI-003**; trusted results/role isolation stay **TBD-AI-007**.
- Result statuses: `queued` (in sheet, not D1), `applied`, `duplicate`, `conflict`, `rejected`, `retryable_failure`, `unknown`. **On the Worker side**, only D1 committed/ledger verified `applied` or `duplicate` means successful. **On the ChatGPT side**, reading `Results` alone is not trusted D1 proof because it can be edited through the same workbook. Without an independent owner-authenticated D1 readback or verified receipt, report only `sheet reports applied (unverified)` and never claim an authoritative registration success.

### 13.4 Snapshot generation / consistency contract

**Proposed v1 external publisher: ONE complete request only.** Build a bounded Owner-scoped D1 snapshot, validate all five `Read_*` tabs, `Sync_Status`, `Meta`, canonical representative weight map and SHA-256 manifest **before** touching the Google file. A single `spreadsheets.batchUpdate` request contains the complete 7-tab typed `updateCells` operations (including the old-row clear range); the *entire request* is atomic, but Google may serve further collaborative edits immediately afterward. Its 2 MB payload size is **a recommended maximum / internal stop threshold, not an enforced Sheets hard limit**. If above that threshold or if a response is uncertain, refuse automatic publication rather than treating a partial/unknown outcome as success. The D1 read transaction is independent of Google and offers **no D1↔Sheets atomicity**.

**Multi-request/staged publishing is NOT approved for real v1.** With only the single physical `Read_*` worksheet per tab type, overwriting it in chunks exposes mixed generations **while `Meta.active_generation` still names the old one**. The B2 FakeSheets `publishStaged` in PR #309 only simulates a protocol and its private in-memory generation map is **not an implemented Google grid double buffer**. If a future workload cannot fit the one-request budget, stop: separately design and approve two real data slots/worksheet sets (or another physical publication layout), connector-aware reader selection, limits/retention and version migration before implementing any real staging. Do not silently switch to multiple independent API calls.

**Read/verification contract:** the proposed Meta `key,value,updated_at_utc` table has 12 exact keys, including four additive rows: `coverage_to_jst`, `incomplete_day_jst`, `canonical_weight_keys_json`, `warnings_json`. `retention_from_jst` corresponds to B1 `coverage_from_jst`; `canonical_weight_keys_json` maps JST day→existing `Read_Weight.record_key`, not an authorization token. For each day in the declared coverage interval, `Read_Steps`, `Read_Meals` and `Read_DrinkDays` each contain one row; missing row fails closed, explicit 0 differs from null/unknown. A verifier must check precise tab headers, record keys/generation IDs, day coverage, per-tab counts, source warnings and the *full* B1 digest, then re-read Meta to detect changed pointers. Even passing this check means only **internally consistent, untrusted Sheet copy**, never authenticated D1 truth (a workbook Editor can forge both data and same-workbook digest; read-twice is not an immutable multi-tab snapshot). Without an independently verified source, never claim D1 record success. Freshness requires a trusted reference time and an explicit age limit; `data_through_jst` is a completed-calendar cutoff, not evidence every life-log field was recorded. `generation_id` must not be reused for a different digest; a collision fails closed. No `Commands`/`Results` handling is authorized in B2.

No free-text notes, raw original CSV, owner/session IDs, secrets or record hashes that reveal original files go to Sheets; minimum fields only. An Editor can tamper with `Read_*`/`Meta` even after publication. Unless the connector consumes an authenticated/independently verifiable snapshot, treat values as data **claimed by the Sheet**, not as cryptographically proven D1 values. Exported health data copied into Google Drive remains accessible to authorized file editors and may outlive D1 deletions until explicitly removed. Retention and stop/revoke protocol are part of #303.

### 13.5 Security and synthetic validation plan

Review matrix S01–S21 in ADR-0008 and B2 synthetic B01–B17 as partial offline evidence, **not** real Google integration. Phase A changed documents only; Phase B1 code is merged, Phase B2 Fake Sheets PR #309 remains unmerged. Before running a service, synthetic local D1 + fake Sheets must verify failed Google 429/5xx, tampered cells/formulas, owner spoofing, duplicates, concurrent Cron, CAS stale edit, source conflicts, D1-committed/Results-lost recovery, JST date boundaries, generation failures and credentials revoked. Do not assert that running existing app CI constitutes tested sync logic.

The real credential selection, secret placement, Cron setup and additions to D1 are **not authorized** by this design PR. Rollout order: #300 Read → #301 Create → #302 Correct → #303 operator/acceptance. The user-facing Android date defaults in #289/#292 remain separate.

### 13.6 Critical review gates / safety invariants (2026-11-21)

- **Trust limitation:** This single private workbook has **file-level**, not tab-level, editing privileges. ChatGPT connector tools can modify a native Google Sheet when authorized by the connected account, but no actual workbook integration or fine-grained role separation has been tested. A service account producing `Results` does **not** make the cells tamperproof. A separate read-only data-publication identity/workbook versus writable command-inbox workbook, or an independently verified D1 receipt path, must be evaluated before claiming successful AI writes (ADR TBD-AI-007). A second workbook is a considered option, **not** approved provisioning in Phase A.
- **Command authenticity:** A `Commands` row is only an intention submitted by an editor; editor access does not establish the human owner’s specific approval. No unbounded automatic ingestion; Phase C create-only after explicit risk acceptance, per-run/cumulative bounds and schema allowlist. Phase D corrections need passkey-bound one-time approval outside the Sheet.
- **Data-state completeness:** `Read_DrinkDays` is mandatory for distinguishing a confirmed abstinence day from an unobserved day or a drinking day with unknown cups. `Read_Meals` uses field-specific state rather than converting partially recorded meals to completed.
- **Availability/cost:** Separate read snapshot refresh from Commands polling where suitable (daily vs provisional 15-min); don't rewrite 90-day health data 96 times/day by default. Google Sheets quota, new 2026 billing rules, Cloudflare Cron UTC, runtime limits and 429/503 backoff must be verified before choosing schedules; stop/freeze jobs on budget limit or lost credentials.
- **Recovery:** A stale/old `Commands` row remains untrusted after service resumption. Quarantine over-age/pause-window items rather than executing a backlog on credential restoration. Fail closed when full Sheet data/manifest is not read consistently, and never auto-promote an unknown sync outcome to successful.
- **Synthetics:** Future tests S15–S20 are added in ADR-0008 for tampered Results, pre-read command mutation, daily alcohol presence, backlogged commands, torn snapshots and lost connector readback. These are not executed in this docs-only PR.

## APP-026 — Screenshot candidate preview (#320 A0)
入力 {version:1, source:"screenshot_transcription", rows:[{date:"YYYY-MM-DD",steps:integer|null,weekday?:"月".."日"}]}。1–7行、UTF-8 8192 bytes以内、未知キー拒否、厳密日付・重複・未来・曜日・0..1000000を検証。JST今日未完了、null読取不明。年/日付を本人確認し、編集・除外はローカルstateのみ。画面切替/非表示/取消で破棄、登録API・永続化・自動clipboard・送信なし。App既存owner routeとdashboard成功時に表示。A1のsource_id/優先順位・競合・永続化、B OCR、C AI directは未決。ADR-0011参照。

## APP-027 — Step image core (#325)
POST /api/steps-image/{preview,confirm,receipt}（receiptはread-only）。候補 version=1/source=screenshot_transcription/confirmedDate=true/confirmedSource=true/rows:[{date,steps}]。confirmは candidate + operationId + reviewToken + confirmed=true。候補は日付順に正規化、過去JST日の整数0..300000。全出典activity/lifestyleの関連行を日単位上限12で比較し、異値/曖昧はhold、同値skip、空きのみinsert。review HMACはowner・passkey session hash・operationId・候補digest・完全snapshot digest・5分expiryを結合。confirmで再読後、D1 batch内でsession/expiry・各日の行数と完全行一致をCHECK assertionで保証し、receipt・行監査・新規データ・結果件数を一括確定。receiptは同一operation/digestを再実行せず返す。ACK不明はowner receipt照会、再送の自動化なし。ログ/画像/生tokenなし。A0 UI/consumer/AI契約/訂正取消は別。詳細ADR-0012。


## APP-028 — 統合画面と月間読取 (#370)
REQ-015–017。App/RecordCalendar/ManualEntry/MvpFeatures/StepImageRegistration。GET /api/mvp/record-month?month=YYYY-MM（JST、未来未観測、最大31日、Owner、no-store、D1 read batch）。Fit>manual>screenshot:steps、0≠null、CSV lifestyle歩数は参考のみ。体重・飲酒・食事・会食の原本は保持。画像候補はJSON貼付、日付/出典確認、照合、別の確定承認、receipt。remoteでは候補previewのみ、登録非表示。C1日付変更の未保存保護・結果不明保留。詳細設計は record-calendar-*.md / step-image-unified-ui.md。

## APP-029 — 日付のみ飲酒、訂正と共通read (#370)
REQ-018。POST /api/drink-day/{preview,confirm,receipt} と /api/drink-day-amend/{inspect,preview,confirm,receipt}。local_dayのみ、recorded_atは監査時刻。drink_day_batches/rows は原本・連番・digest・確定receipt、drink_day_amendments はtarget/revision/action/理由/before/after/source/receipt digestの追記。sourceとevent snapshotをHMACで束縛、D1 CHECK assertionで認証/expiry/競合を同一write batch内で再検証。再送同一結果、失効/不明結果は自動再送なし。変更履歴を検証して有効状態を再構築、source変化時にcoverage失効、取消原本非削除。C2の月間・比較各期間・履歴・metrics/lag・CSVは各rangeごとに同一D1 read batch（複数API間のglobal snapshotではない）。既存CSVとの重複は保留、included/additionalは本人判定、架空時刻・未知0化なし。詳細 design/drink-day-*.md。初期の amended-day 全面holdはeffective appendで置換済み。

## APP-030 — Private PWA共有と候補境界 (#370)
REQ-019。manifest/share-sw.jsは既存Owner/passkey・local-only、share/csvは2MB上限、短寿命メモリslotとclient/nonce/challenge/session proof、一回消費、既存CSV previewへ接続。未承認icon・Android install/OS shareは別Gate。Remote activation、AI Bridge、OCR、実データは対象外。#370のリリース候補の意味と残Gateは design/step-drink-release-candidate.md。

### APP-028/029 #372 refinement (proposed)
GET /api/step-drink-capabilities returns private no-store versioned booleans for STEP/C2 read/write from server config and Owner/passkey. UI never authorizes by hostname; receipt and edit controls separated. STEP receipt and C2 inspect/receipt do not depend on signing key when read is enabled. Preview/confirm require write + key + same-origin metadata; existing HMAC/session/source/revision batch guards preserved. C2 consumer routing uses read policy independently of writes. See design/step-drink-remote-activation.md.

### APP-029 performance contract A (approved local candidate)
Decode originals and project independent days in bounded groups of eight; preserve ordering and full canonical hash and chain validation. Index original and event groups by day/target; compare/experiment aggregate timed alcohol and lifestyle by day once. Full CSV audit bytes and unknown/zero semantics unchanged. No new API, no runtime bypass, no change to write/authorization paths. Same captured synthetic snapshot baseline A/B and complete regression. See remote activation design.

### APP-029 D
Audit index/operation JSON, 30-day/20-operation page bounds, complete immutable fields and digest validation. Analytics deferred 503, UI explicit unavailable, no stale data. Legacy availability endpoint exposes only analytics policy under existing owner auth; new audit still passkey-only. See daily release design.

## APP-031 — LC4 local adoption candidate (#397)
REQ-020; exact header extractors accept bounded, already-read value arrays and trusted reconciliation decisions, never fetch or modify masters. 0010 creates owner-scoped immutable projection/receipt ledger (DATA-008), index and downgrade guard. Enriched command contract v2 uses canonical source projection, explicit mutation operation, immutable receipt and exact current provenance verification; no HTTP route or authorization change. See design/life-capital-master-column-mapping.md, design/life-capital-provenance-ledger.md and ADR-0013. Production integration disabled/not registered; real migration and remote delivery separately approved.

### APP-031 / #400 verified period slice
Count extractor is pure, accepts exact known tab header/row arrays and trusted decisions, no connector access. Verified read uses one indexed latest-row statement, capped at 108 selected slots and 1 MiB total provenance bytes; explicit over-budget failure, no partial truncation. Canonical envelope decoder reuses ledger validation. Return compact typed slots and per-source definitions/freshness/allocation, not raw identifiers. No cross-query snapshot composition; narrow selection if over budget, full dense generation protocol deferred. App insights contains disabled panel; local fixture exercises ready and error states, no runtime route or authority change.

### APP-031 / #402
Trusted internal read session pins owner/period/manifest SHA-256 and immutable receipt metadata, orders pages <=4 rows and 128KiB, checks exact row digest/identity, then compares a new manifest including absent slots before returning compact verified period. Session is not serialized or exposed as HTTP. Enriched v2 accepts explicit amount correction with atomic prior receipt digest CAS and canonical change evidence; old receipts remain readable, older code cannot read new amount-change receipts. Local-only fixture and scoped CI profiler; no live configuration, routes, authority or schema changes.

### APP-031 / #404
0011 adds nullable accepted_receipt_digest and compact_json to DATA-008, with paired insert/binding and immutable accepted-row guard. Compact-enabled trusted command uses the same CAS INSERT as canonical receipt; readback verifies exact pair. No separate cache transaction. Read selected current slots in one SQL statement, compact metadata only, canonical owner/receipt/numeric binding and hash. No full raw transfer, no implicit promotion. Existing full-audit readers remain. Official panel labels acceptance-time evidence; disabled default.

### APP-031 / #406
Monthly import session is private process-local canonical command closure, not a serialized capability or cross-request authorization. Aggregate preview, exact confirmation, CAS and receipt/readback. Accepted registration uses one owner-scoped target/latest snapshot before insert and one after. Known successful insert compares exact persisted canonical bytes, compact bytes and numeric binding; independent verification for replay/superseded/uncertain paths. Full audit retained, no schema or route change.

### APP-031 / #408
Source-side extractor creates canonical version-1 bundle from validated source arrays. Worker-side decode revalidates projection and aggregate summary, digest and size. Confirmation binds stable prior receipt digest and preview diff (exclude mutable current/superseded indicator); registration rechecks basis/CAS, receipt lookup remains read-only. Local CLI uses unique isolated synthetic D1 state and existing migrations, no existing app DB or remote config. Hash is integrity, not signature or authorization.

### APP-031 / #410
Source-side value envelope v1 identifies display_text/sheets_serial/excel_1900 mode, exact scoped MonthlyImportInput, explicit scope basis and row review. Normalize only required cells, preserve IDs and existing decisions, pad omitted trailing blank cells, fail ambiguous dates/IDs/status. Use same nine extractors and canonical bundle/CLI. No schema, configuration or route changes.

### APP-031 / #412
Source handoff v1 privately carries exact page payloads, snapshot and extent claims, per-row status/identity reviews, independent metric targets and persistent owner/source map. Explicit scoped extraction and references, immutable random opaque keys. Existing value normalization and nine extractors produce the same canonical bundle; compare projection metrics to independent targets, only allow complete with authoritative scope evidence. Local synthetic CLI saves one private map+bundle+review package before export; export only canonical bundle, then existing preview/confirm/receipt. No network route/schema/credential changes. Claims are trusted caller evidence, not source attestation or auth.


### APP-031 / #414
The offline monthly session composes existing source handoff and strict bundle export, one request per closed month, nine explicit source slots. Private carry-forward holds latest successful prepared package per source (not an acceptance receipt); source unavailable or failed keeps its previous package without making it exportable. Owner/source/month match, explicit prior map and first-revision constraints, bounded input/output. `prepare-month` and `export-month` extend the synthetic-only CLI; existing independent preview/confirm/receipt remains per source. No master update, credential, endpoint, migration or live transport. Source evidence and private package authenticity remain trusted caller responsibilities.


### APP-031 / #416
Private native capture adapter validates existing exact mapped headers, grid bounds, requested/returned full-width range, response-completion assertion, stable modification snapshot, contiguous physical pages and explicit reviews keyed by physical row. Fully blank physical rows are omitted and counted; nonempty undated rows block. Repack logical offsets for existing #413 table contract, complete only when full grid capture claimed; bounded prefix has no authoritative extent. `capture-table` synthetic CLI writes private table+aggregate report; reuse #415 monthly session and per-source ledger gates. No connector credential, live network, actual writes, or source authority claim.


### APP-031 / #418
Local CLI private journal uses append-only generation files inside verified synthetic state, bounded history and bytes, hash-chain verification, exclusive atomic file publication after fsync and expected-generation CAS. No mutable pointer; recover latest contiguous verified generation and ignore unpublished temp files. Reuse previous private monthly session via #415; exact request byte hash and opaque caller request ID give replay identity. Existing bundle decoder, preview/confirm/receipt handle ledger data and difference checks; read current generation before preview/confirm, historical receipt remains read-only. No cross-filesystem/ledger atomic transaction or authentication claim; actual map/data activation excluded.


### APP-031 / #420
Synthetic journal owns the historical high-water month and generation CAS. Explicit correction targets an earlier previously prepared source/month, requires a higher source revision and nonzero expected ledger revision, and carries forward the latest global map; journal-mode session validates carried packages against closed as-of rather than target month. Only target prepared bundle exports. Ordinary standalone session remains strict. Local read-only delta planner compares supplied reviewed source context with latest prepared target history, builds private candidate-only request and returns aggregate statuses; no automatic confirmation, no live watcher. Ledger remains authoritative for accepted revision/receipt, not the journal.


### APP-031 / #422
ChatGPT master-update success is the operational trigger, not an independent watcher or modifiedTime detector. Carry actual changed source/month (old and new month for moved dates, evidence for deletion/correction) into existing reviewed monthly requests, one per affected closed month. Unknown scope or open month stays pending. Unified synthetic JSON tool dispatches existing journal and canonical bundle APIs; candidate plan output is exclusive private leaf under verified isolated synthetic state. Explicit confirm uses same basis/digest and ledger CAS. Master remains authoritative; report master and Life-log results separately, retry only failed transfer with stable request/identity. No autonomous monitoring, endpoint, auth or deployment.

#424 extends the existing tool with `master-updated`: caller-attested update result, explicit source/month changes, exact affected source slots and reviewed monthly request, expected generation and historical correction flag. Directly call existing plan and journal preparation; replay through existing request digest and CAS, then existing preview/explicit confirmation/receipt. No master write, monitoring, new store, route or remote activation.

#426 extends the synthetic tool with `transfer-batch`: validate the entire selected-source list and prepared journal slots before executing, use current generation for preview/confirm and allow historical read-only receipt. Invoke existing bundle preview/confirm/receipt sequentially per source using one isolated DB connection; return per-source result, selected-scope aggregate and unselected prepared sources. No new store, automatic confirmation, retry, live transport or cross-source transaction.

REQ-020/#428: accepted preview derives the exact expected immutable receipt digest using the same canonical transition as registration. A versioned receipt locator carries only source/month/batch ID/digest. The independent lookup reads target and current accepted rows in one owner-scoped snapshot, verifies full provenance and compact binding, and returns verified/current or superseded; missing/mismatch/unavailable never imply success. No original bundle or mutation replay required, no new ledger, route, auth or provider. Existing confirmation basis remains unchanged; locator is not authorization.

### #432 LC4 explicit Sites invocation candidate
APP-031 / REQ-020: proposed prepare/preview/confirm/receipt MCP boundary, scoped household closed month first release, existing source handoff and previewImportBundle/executeImportBundle/lookupAcceptedReceipt unchanged. Separate trusted service identity, exact owner-approved digest-bound operation, trusted server clock, durable source-side identity and independent receipt. No registered route or actual authority; see ADR-0020 for interface, stop/recovery and activation gates.

## #436 DATA-003 — outing enjoyment
既存outings.enjoymentを再利用しschema変更なし。既存owner/source/UUID境界、GETにenjoyment追加、既存PATCHにrating-only操作（enjoyment/expectedEnjoyment/expectedDay/expectedCategory/key）。1–5整数またはnull、現値CASと日付/分類一致、同じ目標値の再送はno-op。通常訂正はratingを保持。取消はratingの競合も確認、旧clientの省略はnull時のみ許可。既存owner/private/no-store/write gate、エラーはコードのみ。既存mutable outingの履歴方針を維持（新規監査履歴なし、ABAの検出や永続operation receiptなし）。本人手動CSVは記録済みratingのみ別行、opaque key付き、同期/AIへの追加送信なし。残る#399のデータ設計・監査/保持/分析は別契約。

## #438 — DATA-003 optional day details (local candidate)
Owner/day current projection and minimal operation receipt, additive 0012. Strict patch/null clear, revision CAS and atomic D1 batch, operation UUID + internal salted request digest, replay returns original revision; independent receipt lookup. No raw answers in receipt, no automatic external transfer, no changes to existing drinks/outings. Existing authenticated owner plus trusted local flag and loopback same-origin intent; remote fail closed. See design/drink-day-optional-details.md.

## #444 — cross analysis local aggregate
既存C2整合snapshot、record-month cup evidence、analysis-metricsの正本選択を再利用。任意項目の必要列とmanual outing ratingだけを同じsnapshotで読み、集計のみ返す。Owner passkey/loopback/既存local flag/C2 gate/intent。新規永続化・remote・外部同期なし。


## #472 — APP-031 personal records
Existing D1 additive 0013 owner-scoped typed personal projections and minimal immutable CAS operation receipts; stable builtin/custom labels, day domain snapshot, no raw prior answers, unknown tombstone. Existing passkey, exact UAT origin, same-origin intent and independent default-off read/write; no external transfer. Bounded day/month/year queries; verified attendance separately reused. Shared calendar and private optional record/summary UI. See design/life-capital-personal-records.md.

### APP-006 / UI-004 — Owner migration archive v1 (#499)
- Existing `GET /api/mvp/export?format=archive` is an additive, internal same-origin browser operation; normal date-window CSV stays unchanged. Require existing Owner passkey session, `Sec-Fetch-Site: same-origin`, exact `X-Life-Log-Intent: owner-export-v1`, exact single format parameter. Access-only, anonymous, cross-site, duplicate/extra query, non-GET are rejected before reading export records. No new auth, secrets, schema, deployment, or external endpoint.
- Data panel button explicitly initiates download; JSON attachment, private/no-store and nosniff, no remote writes or background upload. The browser saves one local file; error state never saves a partial artifact. Abort on leaving panel. The file is sensitive, not a public report or executable SQL.
- `owner-data-export.ts` uses a fixed allowlist of known business columns on migrations 0001,0004–0013; owner filter for every query (joined parent ownership for child audit rows). D1 batch provides one transactional read snapshot. Every required table returns count and records, including empty tables. Keep raw JSON columns as strings; no normalization or projection pretending to be original. No auth/session tables, source-file hashes/fingerprints, cryptographic receipt digests/salts, sync control commands, or transient assertion rows. This is a migration archive, not a full DB/credential backup; deleted records absent from retained history cannot be restored. Built-in labels remain code defaults; stored custom labels and explicit unknown/absent are exported.
- Per table max 5,000 rows (query sentinel 5,001); total max 20,000 records; serialized UTF-8 max 8 MiB. Batch unavailability, missing table/column, incomplete result, size limit, query failure -> non-attachment error; no silent truncation or automatically retried export. This separate bounded portability read does not enable or change any analytics or write flag. Actual remote snapshot size and read budget are bounded; account plan and shared usage are not independently verified under the owner's one-time recovery decision.
- Archive contract: `format: life-log-owner-archive-v1`, `exportedAt` UTC ISO, `timezone: Asia/Tokyo`, `complete: true` means only allowlisted data, `totalRows`, `tables: { [table]: { count, rows } }`. Explicit exclusions in manifest. No real record payload in GitHub, CI, or telemetry. Existing D1 is preserved until owner confirms verified import; no automatic reimport.


### APP-006 — #501 archive-only guarded UAT release
- Existing daily release, existing fixed Worker/D1 and non-MCP metadata/schema helpers; independent confirmation `DEPLOY LIFELOG ARCHIVE ONLY`. No migration/flag/secret/DO registration or automatic recovery. Only the reviewed application tree from #500 may be deployed; subsequent release-only changes are allowed only within the planned guard files. Exact current main and owner authorization, attempt 1; no ordinary push/PR activation. Manual dispatch is a fallback. One-shot accepts a separately owner-approved exact merge message with fixed parent and reviewed candidate, bound to the exact approved head, without a manual dashboard receipt. Do not trigger with the development merge unless separately authorized.
- Verify the full existing 0014 ledger with zero pending, all 25 exact archive projections and ownership columns; bounded read-only aggregate counts and conservative byte estimate, not personal records. No real data in CI logs. Verify fixed existing D1 and single active Worker version, record its ID for rollback; no automatic rollback. Preserve all normalized settings/bindings using existing prepareConfig and --keep-vars, omit vars/migrations/DO config. Health enable flags must be absent/false, no recovery grant or health namespace/binding; MCP unchanged. Recheck prior version and metadata before deployment, compare afterwards and test anonymous archive denial (no positive real read in CI).
- Owner correction: one-time recovery only, no manual dashboard receipt or repeated account-plan/usage confirmation. Existing account and resources only; do not change plans or create resources. Obtain active version automatically, recheck version/bindings before upload; cap aggregate preflight D1 rows read at 250,000, preserve all existing count and byte bounds, no automatic retries. Account-wide usage, billing and actual CPU/serialized size remain unverified; no zero-cost guarantee. Retire old system only after the archive is preserved and migration/record reconciliation confirmed by owner, with deletion separately scoped. No deletion in this change.
- Validation: isolated fixtures for authorization, preflight, schema/aggregate boundaries, bounded read budget, unchanged bindings, zero migration and guarded one-shot. Existing automatic CI only, separate Human Merge/Release gates; no actual environment action in development.

### #503 — One-time archive delivery recovery
The approved #502 downstream workflow was cancelled before any job. For this recovery only, append a deployment job to the existing main-push CI with dependencies on all three successful local CI jobs. Exact owner actor/trigger, attempt 1, fixed parent 5d9d6e90eca89e8728abae421043485123fcda3e, exact recovery merge title and approved second parent/tree, exact main, and only the four delivery files in the recovery delta. Ordinary pushes and PRs cannot deploy. Do not trigger the previous downstream one-shot for this title. Existing archive script preflight, no migration/flag/DO/secret change, no new resources, bounded reads, unchanged bindings and anonymous denial remain. No automatic retry. Real CPU/billing/owner download remain unverified until actual use. Old data retained until migration reconciliation.

### #505 — Owner archive recovery above 5,000 rows
The #504 push delivery ran but stopped before upload on ARCHIVE_TABLE_LIMIT. Retain the legacy bounded single-request archive; the same owner-only button now uses a manifest and keyset pages of 100 rows using SQLite rowid (not included in exported records), fixed 25 projections and ownership predicates. Exact request grammar, existing passkey/same-origin intent, private no-store. Manifest counts before/after, strict increasing cursor, exact fields, every table and exact counts checked in browser; assemble one original v1 JSON download only after all succeed. No fixed total row/byte cap; each page bounded, no retry, no partial download. This is not a transactional snapshot across requests: avoid editing during export; same-count changes cannot be ruled out. Schema-only deployment check including rowid, no aggregate-size admission limit; existing read budget, D1/metadata/health/anonymous controls unchanged. Fixed #504 parent and new exact recovery merge title; only planned seven files; existing push CI route. No migration/flags/DO/secrets/plan change or deletion. Actual browser memory/CPU and successful owner download remain to be verified.

### #507 — Archive delivery read-only transport recovery
#506 integrated CI passed; archive authorization/build passed, but REMOTE_TRANSPORT_FAILED stopped before the upload marker. This identifies a GET transport error in main SHA or D1 identity checks, not the exact endpoint. Keep paged archive implementation and all release conditions unchanged. Archive-only GET wrapper: at most three attempts for network exceptions or HTTP 429/502/503/504, fresh 20s signal, bounded 1s/3s delays (honor longer Retry-After by stopping rather than retrying), never retry non-GET or SQL/deploy. Stage names and retry status only, no URL/headers/payload. Exact #506 parent and new title, four recovery-only files; previous cumulative seven-file scope retained. No mutation, migration, Secrets/flags/DO/plan change or deletion. No retry of failed old run. Existing CI/push route; actual deployment remains unverified.

### #509 — Reuse exact reviewed PR CI for one-time archive delivery
#508 PR CI 4/4 and 656/656 passed on the exact merged tree. Repeated main Chromium checks passed functional cases but failed due to the known CDP Invalid InterceptionId; delivery did not execute. For the next exact recovery merge only, run the archive job without dependencies on duplicate main jobs, independently verify GitHub PR CI successful conclusions for both fixed workflows on the exact approved second-parent HEAD (same repository and pull_request event) before credentials; reject missing/ambiguous/non-success evidence, exact merged tree and fixed parent/title, exact current main. Normal integration CI still runs unchanged. No app modifications, no weakening of Cloudflare checks, no rerun of old deployment, no data mutation or deletion. Use existing read-only transport recovery. Ordinary pushes/PRs cannot deploy.

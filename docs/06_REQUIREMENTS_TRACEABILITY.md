# Requirements Traceability — ライフログ（仮）

## 1. 目的
初期要求、設計、実装、テストの対応を追跡する。Bootstrap時点では実装を済ませたと見なさない。

## 2. Status Definitions
- ACTIVE: 合意済・適用対象
- DEFERRED: 将来の別検討
- TBD: 詳細の合意・Evidence待ち
- NOT IMPLEMENTED: 設計のみで実コード・テストなし

## 3. Traceability Matrix
| Requirement | Summary | Design IDs | ADR | Issue | Implementation | Test | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| REQ-001 | 本人限定ログイン・API認可 | ARCH-001, ARCH-013, APP-005 | ADR-0001 | #1 / future | Not implemented | 未認証負テスト予定 | ACTIVE |
| REQ-002 | 過去記録の移行 | ARCH-002, DATA-001/004/005 | ADR-0001 | #1 / future | Not implemented | 重複・欠測検証予定 | ACTIVE |
| REQ-003 | 体重・行動の期間比較 | APP-002, UI-002, DATA-006 | ADR-0001 | #1 / future | Not implemented | 期間比較予定 | ACTIVE |
| REQ-004 | 飲酒・食事簡易記録 | APP-001, UI-001, DATA-002/003 | ADR-0001 | #1 / future | Not implemented | 入力/取消予定 | ACTIVE |
| REQ-005 | 仮説・行動検証 | APP-003, UI-003, DATA-007 | ADR-0001 | #1 / future | Not implemented | 支持・反証予定 | ACTIVE |
| REQ-006 | CSV継続取込 | APP-004, IF-API-002, DATA-005 | ADR-0001 | #1 / future | Not implemented | 不正・冪等予定 | ACTIVE |
| REQ-007 | データ再出力 | APP-006, UI-004 | ADR-0001 | #1 / future | Not implemented | Export予定 | ACTIVE |
| REQ-008 | AI写真解析（MVP対象外） | ARCH-003 | ADR-0001 | Future | Not implemented | PoC未実施 | DEFERRED |
| REQ-009 | 排便記録なし | UI-001/004 | - | #1 | No feature planned | 受入時確認 | ACTIVE |
| NFR-001 | Security fail-closed | ARCH-001, APP-005 | ADR-0001 | #1 / future | Not implemented | Access/Direct API予定 | ACTIVE |
| NFR-002 | Data integrity | ARCH-002, APP-006 | ADR-0001 | #1 / future | Not implemented | 欠測/重複予定 | ACTIVE |
| NFR-003 | Free performance | ARCH-003, APP-004 | ADR-0001 | #1 / future | Not implemented | CPU/行読書き実測予定 | ACTIVE |
| NFR-004 | Mobile usability | UI-001/004 | - | Future | Not implemented | Android実機予定 | ACTIVE |
| NFR-005 | Cloudflare月額0円目標 | ARCH-003 | ADR-0001 | #1 / future | Not implemented | Usage実測予定 | ACTIVE |
| NFR-006 | Health data privacy | ARCH-001, APP-005 | ADR-0001 | #1 / future | Not implemented | Logs/Repo監査予定 | ACTIVE |

## 4. Bootstrap Acceptance
- User-provided development D1 UUIDをwrangler.jsoncに配置し、存在を検証済みと表現しない。
- Cloudflare API TokenとD1 metadata GETの検証ワークフローを提案。実行はmain反映後の別工程。
- GitHub TemplateのProject validation通過を確認。Application Runtime・remote validation・deploymentは未実施。

## 5. Credential Verification Transition (Issue #3)
- Bootstrap時点の手動Workflow採用理由をADR-0001へ残し、トリガーのみADR-0002で変更する。
- PRではCloudflare Secretsを使用しない。既存Repository validationのみ実行する。
- GitHub mainへの承認済みpush後、GitHub ActionsがToken activeとD1 metadataのGETを自動実行する。実行結果が確認されるまではRemote D1認証・存在は **未検証**。
- D1の行読み書き、SQL、Migration、Worker Binding実行、DeployはこのWorkflowの検証範囲外。

## 5.1 Local bootstrap (#5)
- REQ-001 / NFR-001: Access JWT signature, issuer/audience/owner checks and Worker-first assets/API boundary implemented and tested with synthetic JWTs; live Access / all hostname routes remain **UNVERIFIED**, not delivered/accepted.
- REQ-002 / REQ-006 / NFR-002: local D1 schema and synthetic SQL with double-insert checks; actual CSV parser, import jobs orchestration, transactions and cross-file conflict workflow **NOT IMPLEMENTED**.
- REQ-003: read-only most recent body weight API and React UI; advanced period comparison **NOT IMPLEMENTED**.
- REQ-004: legacy drinking 1→unknown count, 0→confirmed zero; daily entry API and 1-tap UX **NOT IMPLEMENTED**.
- Production/Preview, real import, User Acceptance, remote D1, Cloudflare Access provisioning **NOT EXECUTED**.
- Validation: Issue #5 PR tests (Vitest, TypeScript+Vite, offline SQLite and Wrangler D1 local) require actual CI evidence; do not mark success from code presence.

## 6. Coverage Review
Release前に全ACTIVE要件の実装・テストEvidenceを確認し、未実装／未検証を明確に残す。

## 5.2 Reproducible build and negative authentication (Issue #7)
- REQ-001/NFR-001: add synthetic negative JWT signatures, identity spoofing, issuer/audience/time validity and all Worker route types; real Cloudflare Access integration remains NOT VERIFIED.
- CI reproducibility: `package-lock.json` + `npm ci` on both PR and main push (main execution only after separate approved merge). The existing Cloudflare credential GET-only workflow remains separate.
- No remote D1, Cloudflare Access configuration, Preview/Production deployment or actual user data is modified.

## 5.3 Synthetic CSV import vertical slice (#11)
- REQ-002/REQ-006/NFR-002: strict synthetic CSV mapping, preview-before-confirm, Worker-side revalidation, missing vs zero, per-file SHA-256 idempotence and ECLEAR cross-file reliable fingerprint. Atomic local D1 batch; real export columns remain TBD.
- NFR-001/NFR-006: Worker signed Access authorization before all import routes, owner-scoped parameterized SQL; no raw CSV in logs. Real Access and real personal data UAT NOT EXECUTED.
- Verification: Vitest CSV/Worker negative cases and existing PR CI (npm ci, TypeScript/Vite, SQLite and Wrangler --local); no Remote D1/Preview/Production.

## Issue #11 collision fix and real local D1 integration (unmerged)
- REQ-002/006 NFR-002: NULL-safe source-independent per-day lifestyle conflict comparison; conflicting values return HTTP 409 with day and differing field names, no job/row writes, no automatic overwrite or silent ignore. Equal duplicate days are skipped.
- Concurrency: a transactional job-status CHECK guard revalidates every day inside the D1 batch, closing the read-to-write race. SQL failure rolls back the entire batch. Main and remote still unchanged.
- `tests/import-worker.test.ts` runs actual ephemeral Wrangler D1, not only an in-memory mock, and verifies preview no-write, NULL vs zero, same-file retry, cross-file duplicate, conflict persistence, raced insertion, mid-batch SQL failure/rollback and clean retry.
- Actual user data, actual CSV vendor layout, remote D1, Cloudflare Access setup and deployment remain NOT VERIFIED / NOT EXECUTED.

## 5.4 Row-level audit and safe conflict decision (Issue #13)
- REQ-002/006, NFR-002: per-row `import_row_audit` has result inserted/skipped/conflict, source row number/key and conflict code; same D1 transaction as imported rows/job. Rejected and stale conflicts create no committed audit by design.
- APP-004/UI-004: explicit two-stage conflict resolution; owner selects Keep existing/skip conflicts or Cancel. No automatic replacement; no confirmation means no write. Review token binds owner, file hash and owner-scoped DB snapshots.
- APP-005/006/NFR-001: signed Worker-first owner auth unchanged; server recomputes token and D1 batch rechecks row count and NULL-safe stored source values for all dates, preventing preflight/write race. All job/data/audit rolled back on SQL failure. Partial same-file imports remain idempotent.
- Evidence: actual ephemeral local Wrangler D1 with synthetic CSV, authorization/invalid/stale/rollback/retry tests; TypeScript/Vite, SQLite Python and GitHub PR CI on final HEAD. Real vendor mapping, Cloudflare Access live UAT, Remote D1 and deployment not executed.

## 5.5 Backward-compatible idempotence for PR #12 jobs (Issue #13)

- Legacy discriminator: confirmed `import_jobs.source_id=csv:<source>` and no `import_row_audit` rows, matching the already-merged pre-audit code path, return `already_imported` + `auditStatus=legacy_unavailable` + `original=null`. Never fabricate counts, write audit backfills or reinsert rows.
- Newly audited jobs identify themselves with `source_id=csv:audited-v2:<source>`, without schema changes or destination source ID changes. Normal audited replay returns original audit summary.
- A partial/zero missing audit for new-format jobs, any incomplete audit in either format, or partial legacy jobs with no audit must fail closed (`INCOMPLETE_AUDIT`, 503).
- Verify on ephemeral local Wrangler D1 with pre-audit confirmed fixture, same-file replay, modern complete/empty/partially removed audits, and previous fault rollback, NULL≠0, owner, race and retry tests. Real personal CSV and Cloudflare remote bindings remain forbidden.

## Issue #17 audit history
- Owner-only GET job list and row detail; no unauthenticated DB access; SQL parameter binding and owner filter.
- Bounded cursor pagination (10 default, 25 max), invalid cursor rejection, no raw CSV/file hash/source key in API.
- Legacy confirmed zero-audit shown as unavailable; modern missing audit as incomplete; no fabricated skipped/conflict values; inserted lifestyle NULL distinct from zero.
- Synthetic local D1 integration and security regression tests; no merge or remote operations.

- Issue #17 follow-up: list/detail reconcile owner-bound persisted destination count against inserted audit outcomes; mismatch => incomplete and null summary counts. Synthetic ephemeral local D1 tests cover partially missing inserted audits for both sources, legitimate skipped/conflict non-inserts, and legacy zero-audit with persisted rows. Missing skipped/conflict audit records remain unprovable without the original expected-row count.

## Issue #19 — CSV confirmation local-only security gate (Draft PR)
- **NFR-001, NFR-006, REQ-002/006:** Signed owner JWT still gates all routes first. A trusted runtime opt-in `IMPORT_LOCAL_ONLY=true` plus loopback URL, exact same `Origin`, valid fetch-site context and POST method is required for `/api/import/confirm`. Missing or forged opt-in cannot be provided by the client. Disabled/mismatched confirm requests return 403 **before any D1 access**.
- **APP-004/005/006:** Preview requires signed identity but is still DB-write-free and does not require the new opt-in. Existing conflict, audit, idempotence and atomic synthetic local-D1 behavior is deliberately unchanged.
- **Evidence:** `tests/import-local-guard.test.ts` contains signed synthetic JWT acceptance/rejection and ephemeral Wrangler local D1 confirmation, replay, conflict, NULL-vs-zero and no-DB-on-denial tests. Existing `tests/import-worker.test.ts`, `tests/audit-history.test.ts` and required TypeScript/Vite, Vitest, Python SQLite, Wrangler `--local`, repository validation and app/D1 CI must remain successful on the Draft PR HEAD. Actual CI result is reported separately, never assumed from source code.
- **Not verified / prohibited:** Cloudflare Access live routing, real health CSV, Remote D1 SQL/reads/writes/Migrations, GitHub Secrets or Access configuration, Preview/Production deploy and main merge.

- **Runtime flag exposure note:** The runtime opt-in is deliberately absent from committed `wrangler.jsonc`, GitHub Actions configuration and deployment configuration. Enable it only in a locally controlled Wrangler process bound to loopback for synthetic UAT, then stop the process; request headers/cookies cannot supply the opt-in. The PR uses exactly the Issue #19 `Planned Files` paths and must pass its repository Scope Guard on the latest event/HEAD.


## Issue #25 — MVP-α daily weight trend (Draft PR; implementation pending CI)
- **REQ-003, NFR-002/NFR-004/NFR-006:** Owner-scoped bounded GET trend, JST day representative, 7-calendar-day average with 4/7 minimum, missing vs 0, measured-only and anomaly exclusion, 390px responsive chart plus accessible table, goal difference. Depends on existing signed JWT/owner gate and no-store.
- **Tests planned/added:** `tests/weight-trend.test.ts` covers day parsing, timezone boundaries, tie-break, 0/1–3/4+ observations and six-day prefetch; `tests/weight-trend-worker.test.ts` uses signed synthetic JWT and ephemeral Wrangler D1 with owner isolation, invalid params, no writes and safe errors.
- **Acceptance status:** Not accepted until the latest Draft PR HEAD has all required GitHub CI SUCCESS, repository Scope Guard, and browser evidence. Real Android UAT, real CSV, Remote D1, Cloudflare Access and deployment are not executed. M02/M03 are separate future issues.


### MVP-α follow-up: 日/週/月 charts and 12-month mobile view (2026-11-06)
- **REQ-003 / NFR-002 / NFR-004:** Users can choose 日 (30 days, raw daily observed values + qualified 7-day mean), 週 (12 Monday-first calendar weeks, mean of daily observed representatives), 月 (12 calendar months including the current partial month, all visible at 390px). Do not confuse 7-day rolling mean with weekly mean or assume missing dates are zero.
- **Unit / presentation tests:** `tests/weight-trend.test.ts` covers one-day-per-source-month representative selection, 12-month preset across year boundary, missing-month/month-length count, Monday-based cross-year week and empty-week gaps, SVG accessibility labels, and 390px CSS fit. Existing signed-owner/ephemeral local-D1 tests remain green if confirmed on latest HEAD.
- **Chromium synthetic component harness:** 14/14 checks passed at 390x844 including single-screen monthly chart, counts/gaps, keyboard weekly scroll, daily regression, 30-day/12-week navigation, goal edits, failed API and empty-state alerts. Exact UI/shared/CSS Git blob hashes were checked locally. Browser harness is React16-adapter + synthetic fetch, **not** project React19 end-to-end or Android Chrome real-device UAT; no remote Cloudflare request or deployment occurred. Preserve Issue #31 for real-device final acceptance.

#### MVP-α chart preset amendment and acceptance evidence (2026-11-06)
- **Contract correction:** 日=30 JST days with a 7-calendar-day mean (>=4 observed days), 週=12 Monday-start weeks, 月=12 calendar months, including a partially observed current week/month. The prior 90-day/26-week notes are historical and superseded. All aggregation uses one latest valid measured weight per JST day; missing/null observations are never zero.
- **Bounds and navigation:** User-editable date ranges are capped by mode (30 days, 12 distinct Mondays, 12 distinct calendar months), and may not end after JST today. Buttons shift exactly one displayed block backward/forward; next cannot exceed today; reset to latest. GET also rejects future ranges before any D1 query. Signed owner access, 366-day API maximum and no-store remain unchanged.
- **Acceptance tests:** `tests/weight-trend.test.ts` covers exact JST 30d/12wk/12mo presets, year/leap boundaries, 12 point monthly mean/count, 0-vs-null missing, invalid/future ranges, previous/next/reset and 390px CSS accessibility. `tests/weight-trend-worker.test.ts` covers signed-owner and anonymous denial, synthetic local D1 365-day read, future request refusal and the previous Issue #19 guard regressions. Actual latest-HEAD CI status must be checked separately.
- **Browser scope:** Synthetic 390px Chromium acceptance (not production React19, live Access or remote D1) is supported by a local harness, which verifies the monthly chart and details table fit, keyboard controls, errors, goals, nav and no data invention. Real Android UAT remains Issue #31.


### Issue #29 — simple manual weight / steps capture (Draft; 2026-11-07)
- **REQ-003, NFR-001/002/004/006:** Owner-scoped manual weight and steps in existing D1 tables. Explicit JST measured time/weight (no synthetic midnight); daily steps integer incl. 0, missing/null kept distinct. CSV-imported weight and step rows are never mutated; other-source step collisions return 409. Client refreshes the chart after a confirmed write.
- **Security contract:** signed-owner Worker route first, then separate `MANUAL_ENTRY_LOCAL_ONLY` trusted opt-in + loopback and exact Origin for all mutations, before any D1 read; existing import-confirm guard unchanged. Stable UUID weight creation key, deterministic manual step day and expected-old-steps checks cover duplicate replays and stale corrections. Read-only listing is 31 days max with no-store.
- **Planned test:** `tests/manual-entry.test.ts`: ephemeral Wrangler local D1 (synthetic) signed JWT negative tests, local flag / Origin / source conflicts, 0 steps, creation/replay/correction/delete, graph visibility, invalid/future input, React SSR input contract. GitHub CI status must be taken from the latest PR HEAD only.
- **Still NOT executed:** Remote D1, actual measurements, Cloudflare Access/Secrets changes, app deployment, main merge, Android device; these remain separate approvals. Do not mark Issue #29 completed until actual mobile end-to-end input and safe release are proven.


### Issue #29 — security hardening prior to dedicated Android UAT (2026-11-07)
- **NFR-001 owner authorization / CSRF:** pre-existing signed Access JWT + owner allowlist precedes all D1 access. A new, separately disabled-by-default `uat` write mode requires trusted `MANUAL_REMOTE_WRITE_ENABLED`, `MANUAL_REMOTE_TARGET`, HTTPS `MANUAL_REMOTE_ORIGIN`, exact `Origin`, `Sec-Fetch-Site`, JSON and custom CSRF-intent header. This is distinct from both local manual writes and CSV import; no Cloudflare change or remote test executed.
- **NFR-002 integrity:** weight updates/deletes compare owner/source/UUID and the previously displayed timestamp and kg in the same SQL mutation. Steps updates/deletes compare previous steps and verify affected-row count; stale actions return 409 and preserve the latest value, including equal-target stale retries. Client detects failures, re-reads the manual history and does not claim success for ambiguous outcomes. Existing CSV provenance is never silently mutated; missing remains distinct from 0 steps.
- **Synthetic acceptance:** signed owner/other-owner JWTs, missing and mismatched Origin/Fetch Metadata/CSRF intent, disabled/misconfigured UAT settings, stale weight/steps updates and cancel, bad date range, plus the existing React19 Chromium 390px full-App local D1 test. All test outcomes must be checked at final HEAD; not presumed.
- **Still separately gated:** exact UAT origin and isolated D1/Access resources; actual Android device, remote write authorization/secret provision, real health data, deployment and main merge. This Draft contains no enabling values in wrangler config and none are created remotely.


## MVP-γ/δ integration status (2026-11-08)

Issue #80 provides a shared implementation for the remaining MVP features, reusing the existing `0001_initial.sql` schema without migrating Remote D1.

| Requirement | Entry point / API | Acceptance evidence |
| --- | --- | --- |
| M04 #28 4種類の飲み物の+1・訂正・取消 | `MvpFeatures.tsx`, `/api/mvp/drinks` | `tests/mvp-features.test.ts`, Worker UAT test |
| M02 #26 2期間体重の変化・観測・欠測 | `/api/mvp/compare` | synthetic D1 period calculation and UAT |
| M03 #27 歩数・飲酒有無・食事の比較 | 同じ比較API・UI | missing != 0; selected source and observed day counts |
| M07 #30 仮説1件・行動実験・本人判定 | `/api/mvp/experiments` | synthetic D1, one-active-plan boundary |
| M08/09 #31 CSV再出力 | `/api/mvp/export` | owner-scoped UTF-8 BOM + CRLF, 既存6列に `value_state` を追加して `null` / `present` を明示、数値0と未取得を区別、数式インジェクションをエスケープ、重複した `from` / `to` を拒否 |

- This code does **not** infer past alcohol cup counts from legacy drinking_presence=1.
- Comparison shows observational association only; no causal or weight-loss-effect assertions.
- Writes retain the existing Owner auth, Origin/Fetch Metadata/custom intent checks and explicit trusted UAT/local allowlist. No local import gate bypass.
- **Never claim Android form interaction completed solely because CI and UAT APIs pass.** Live Android physical form use requires a distinct observed acceptance result.
- Raw ECLEAR/Google Fit/Box data conversion remains source-specific and must not be guessed or marked imported without provenance. Existing M08 data migration may remain incomplete.


## M06 addendum — meals, late-night eating and outings (2026-11-08)

- `/api/mvp/meals`: owner-only daily lunch/dinner (home/restaurant/takeout/NULL) and late-meal (0/1/NULL), optimistic same-value compare-and-swap for edits/deletes. Only `source_id=manual:meals` is mutable, and existing CSV rows are never overwritten.
- `/api/mvp/outings`: work/bar/other participation events, independent from alcohol drinks; owner source-only edit/delete, stable UUID retries.
- `/api/mvp/compare` uses field-wise source choice: a manual meal observation cannot erase drinking_presence recorded by a separate CSV row. Displays explicit outing counts and late-meal observed counts.
- `MvpFeatures`: Android-friendly food/venue input, correction, cancellation with separate drink counts.
- `tests/mvp-features.test.ts`: verifies NULL vs 0, correct data source, stale edits 409, drink presence preserved, and no double counting.
- `scripts/uat-mvp-e2e.mjs`: temporary synthetic meal/outing rows are deleted automatically and all counts checked.
- This is a technical acceptance with synthetic data; an actual Android form interaction by the user is not silently treated as observed.

## 2026-11-08 Source-of-truth decision: Google Fit steps / ECLEAR weight (#89)

- **Historical daily steps: Google Fit is canonical.** If the lifestyle CSV or
  manually sourced rows disagree on the same day, the observed Google Fit daily
  step count wins in period analysis. Never add duplicate sources. A Fit-recorded
  zero is an observed zero, not missing. A lifestyle CSV-only step row is not
  silently used to fill a Fit gap; an explicitly entered manual step count is
  still available as separately sourced observation where Fit is absent.
- **Historical measured weight: ECLEAR is canonical.** The daily trend and
  period comparison use genuine ECLEAR measurements ahead of manual measurements
  on the same JST day, regardless of which timestamp is later. The ECLEAR
  day's latest measurement and stable ID tie-breaker remain in force. Old
  TXT/XLSX/lifestyle values are source-provenance records, not automatic
  replacements for missing ECLEAR data. A user-entered measured weight is
  eligible for days without ECLEAR, with explicit manual provenance.
- Source identifiers currently recognized for ECLEAR:
  `eclear`, `eclear:*`, `csv:eclear*`; for Google Fit:
  `fit`, `fit:*`, `google_fit`, `google_fit:*`,
  `google-fit`, `google-fit:*`, and `csv:fit*` / `csv:google_fit*`
  / `csv:google-fit*`. Imported records must preserve the original
  source_id and must not overwrite or delete alternative originals.
- **Verified source overlap:** 638 ECLEAR measurements; 573 legacy TXT
  datetime keys fully contained in ECLEAR. Fit 2,645 dated records,
  2,638 nonblank step values. All 163 lifestyle dates overlap Fit,
  of which 55 identical step values and 108 divergent values.
- UAT D1 aggregate inventory run
  [#42465872453](https://github.com/ha-rookie/life-log/actions/runs/42465872453):
  zero imported weight/step/lifestyle records, one registered passkey. This
  authority rule is application code and test guidance; it **does not**
  claim the private Box/Sheets originals have been imported.


## 2026-11-11 ECLEAR Stage 2C Android preview and confirmation (#142)

- **Scope**: Stage 1 (#138), read-only matching Stage 2A (#140), and local-only atomic write Stage 2B (#143) are merged. This Stage 2C is UI-only; it neither changes the v2 Worker endpoints nor enables remote health-data writes.
- **Files**: `src/client/App.tsx` separates the existing "体重・体脂肪率を通常取込" operation from "体組成の不足項目だけ補完". `src/client/EclearEnrichment.tsx` handles separate preview → explicit owner confirmation → independent v2 confirm → read-only preview recheck. `src/shared/source-adapter.ts` validates the original ECLEAR 10-column source, partitions 40 records per request and omits memo before network submission, including quoted multiline memos.
- **Reported counters**: new measurements, existing eligible records, missing cells to fill, same-value skipped cells, conflicts (categorized), and blank source fields. Blank ≠ observed numeric zero. Conflicts cannot be silently overwritten or batch-partially committed.
- **Write safety**: timeout / 401 / 403 / 409 / checksum mismatch / readback mismatch must not display success. No automatic resend after an uncertain mutation. The file picker is disabled while a request is pending. Once a confirmed chunk is applied, a fresh owner-scoped v2 read-only preview must return no new or missing cells. Parts are verified individually; a later failure leaves earlier results explicitly identified as already confirmed.
- **Mobile**: 390px CSS has responsive two-column counters, wrapped file names and full-width ≥48px action controls; no internal build metadata on the main page.
- **Evidence**: `tests/source-adapter.test.ts` and `tests/eclear-enrichment-ui.test.tsx` cover synthetic source sanitization, 40-row boundaries, rendering, counters, failure messages and responsive CSS contract. These are **not a substitute** for a real Chromium 390px E2E or an actual Android acceptance. Do not mark physical device acceptance complete without a browser/device run.
- **Release boundary**: Backend v2 requires `ECLEAR_ENRICHMENT_LOCAL_ONLY=true` and a separate HMAC key on trusted loopback; UAT/Production remain disabled. No Remote D1 migration, real-user data modification, Secrets or UAT deployment in this PR. Parent #124 remains open until authorized real-device and real-data acceptance.

### M08/M09 CSV再出力の値状態（#267）
- 各行は `record_type,observed_at_or_day,value,unit,source,detail,value_state` の7列。最初の6列の並びは維持し、`value_state` は `null`（DB NULL/undefined）か `present`（DBの空文字、数値0、その他の値）とする。値自体は引用エスケープされた元の文字列のまま。
- エクスポートはOwnerに紐づく保存済みの各出典の**原本再出力**で、ECLEAR/Fit優先で1日に正規化する分析データとは異なる。複数出典を足したり、同日重複を正本と誤認してはならない。
- `from` と `to` を正確に1個ずつ要求する。未知キー・重複キー・日付不正はHTTP 400。Ownerの既存GET保護に従い、レスポンスはprivate/no-store。UTF-8 BOM、CRLF、数式先頭の無害化は維持する。
- 合成ローカルD1のテストだけを用いる。UAT実ユーザー記録に触れず、本番デプロイやMigration、Secrets/vars変更を伴わない。

## AI連携設計のTraceability（Issue #299 / Proposed only）

Baseline main `9a6bf549707c0d726dd5b65e4fc0c7334799f340`。Phase Aの設計PRは**runtime未実装**であり、ここに示すtestは将来実装/CI証跡の受入契約。現在のOwner JWT/Passkey UAT書込みゲートを変更しない。技術選択とsynthetic test matrixは [ADR-0008](adr/ADR-0008-chatgpt-sheets-sync-boundary.md) を参照。

| Requirement | Architectural design | Interface / Data | Issue | Validation planned | Current evidence/status |
| --- | --- | --- | --- | --- | --- |
| REQ-010, NFR-009 | ARCH-020/021/022/023, APP-020/021/024 | IF-AI-001/002/003, DATA-AI-001 | #300 | Fake Sheets/合成D1、S08–S10, S13–S14, S17/S19、生成世代と期間上限、ECLEAR/Fit優先・日別禁酒を区別 | Proposed; sync not implemented |
| REQ-011, NFR-007/008 | ARCH-021/022/023, APP-021/022/023 | IF-AI-002/003/004, DATA-AI-002/004 | #301 | S01–S04, S06–S09, S11–S16, S18/S20、原子ledger、重複なし、偽Results拒否・サービス認証 | Proposed; sync not implemented |
| REQ-012, NFR-007/008 | ARCH-022/023, APP-022/023 | IF-AI-003, DATA-AI-002/004 | #302 | S03/S05/S06/S09/S15–S16、CAS/stale、Sheet外本人承認、既存manual/CSV source保護 | Proposed; sync not implemented |
| REQ-013, NFR-009/010 | ARCH-021/024, APP-024 | IF-AI-002/004, DATA-AI-003 | #303 | S04/S10–S21、監査復元、長期停止→旧コマンド拒否、切断/復旧、Google API制限・Cloudflare Free Cron CPU実測・費用確認 | Proposed; sync not implemented |
| NFR-007/008/009/010 (Phase A) | ADR-0008 + ARCH-020..024 / APP-020..024 | DATA-AI-001..004 / IF-AI-001..004 | #299 | docs-only Scope Guard, references/ID review; existing repository CI may run but is not sync E2E | **Design PR only; Human review pending** |

**Security stop:** TBD-AI-007 (writable Sheet has untrusted Results, no independent D1 success proof) and TBD-AI-008 (resume/backlog/snapshot controls) are **blocking** for activating writes. Sheet `Results` alone is not D1 proof; read-only and write-enabled acceptance are independent.

**Evidence gap / stop:** No Google credential/shared workbook, Cron Worker, D1 ledger schema, synthetic sync E2E, production release or user acceptance is created in #299. Independent Phase implementations and permissions are required. The established #31 Android MVP acceptance is not replaced.

## #320 — REQ-015 / APP-026 / ADR-0011
 tests/step-image-candidates.test.ts と tests/step-image-import-ui.test.tsx で合成JSONの検証、NULL/0、編集・除外、明示未登録表示を確認予定。既存CIと別のAndroid受入・独立レビューを維持。A1/B/Cは未実装。

## #325 — REQ-016 / ARCH-026 / APP-027 / ADR-0012
src/worker/step-image-import.ts / index.ts、0007 migration、tests/step-image-import.test.ts、scripts/validate-schema.py。合成local D1の認証/CSRF、無変更preview、0/上限/日付、競合・stale、原子rollback、owner/session、receipt/replayを検証予定。実運用とUI・全consumer・AI bridge・訂正取消・独立レビューは未成立。


## #370 — 統合リリース候補 Traceability (proposed)
| Requirement / Design | Runtime / schema | Acceptance evidence |
|---|---|---|
| REQ-015/016 / APP-026–028 / ADR-0011/12 | StepImageRegistration, step-image-import, steps-trend, summary, metrics, 0007 | step-image-*.test.*, steps-trend-worker, dashboard, integrated browser/SQL readback, zero vs null, fit priority |
| REQ-017 / APP-028 | RecordCalendar, ManualEntry, MvpFeatures, record-month | record-calendar, record-month, real browser old month / dirty / save refresh |
| REQ-018 / APP-029 / ARCH-027 | drink-day-batch/amend/read/effective, metrics/lag/mvp, 0008/0009 | drink-day-*.test.*, real browser registration, source change 409, correction UI/receipt/cancellation, CSV and same-day step, immutable D1 readback |
| REQ-019 / APP-030 | private-share, private-share-auth, manifest, share-sw | private-share tests, actual local controlled SW preview, one-use/no auto-write/no cache |
| NFR-001/002/006, ARCH-027 | owner/passkey, default disabled gate, migrations | validate-schema.py, release-candidate-compatibility.test.ts, full existing CI |

Inherited #369 exact 755c33ae880f4dbfa00c11ee335522624c0417ac: 427/427, 50 suites, actual 390px Owner/Worker/D1 E2E. Final #370 candidate evidence must be checked on its own SHA. Independent review, Android physical acceptance, remote activation/migration, AI Bridge/OCR remain unfulfilled or separate. Prior "planned" statements above describe historical slice evidence, not current release status.

## #372 remote-ready delta (proposed)
| REQ-016/018, ARCH-027, APP-028/029 | step-drink-capabilities, index, STEP/C2 handlers and UI | step-drink-capabilities.test.ts, existing local D1/browser, release-candidate-compatibility, UI tests; actual Android/Worker CPU pending |

| #372 contract A / REQ-018 / ARCH-027 / APP-029 | drink-day-effective/read, mvp-features | same-snapshot reference A/B in step-drink-capabilities.test.ts; dense 30/90/366, source drift/corruption/NULL/0, complete CSV/audit and full CI; actual CPU/Android still separate |

| REQ-018/019 D / ARCH-027 / APP-029 | #372 / #374 | daily availability, audit index/operation, Android audit UI, compatibility and security tests | Candidate D; actual CPU/device separate |

| #372 O-L | scripts/d1-schema-readonly.check.mjs; step-drink-release-preflight.check.mjs | isolated actual migration metadata, ordered state/approval and CPU/cost evidence fixtures | Local only; remote evidence pending; independent review N/A (prohibited) |

## Current governance correction (2026-12-05)
Independent review is prohibited and not applicable. No reviewer request, Copilot/Codex review or fabricated review evidence. Earlier references are historical and superseded. Development Convergence is based on scoped acceptance, exact candidate SHA and CI; Human Merge Gate is separate and remains mandatory. Operation evidence uses candidateHead (validated PR HEAD), approvedMain (resulting main SHA), convergenceVerified and humanMergeApproved, not independentReview. Daily metadata workflow uses candidate_head/CANDIDATE_HEAD. No remote or configuration authorization is implied.

## #397 LC4 local adoption candidate
| Requirement | Design | Implementation | Validation | Status |
| --- | --- | --- | --- | --- |
| REQ-020 / NFR-001/002/003/005/006 | APP-031 / DATA-008 / ADR-0013 | life-capital-master-extractor, source-adapters, provenance-ledger, enriched-commands, 0010 | life-capital-local-adoption.test.ts, validate-schema.py, local CI | Candidate only; seven remaining source extractors, actual reconciliation, performance, formal UI and remote release pending |

| REQ-020 / #400 | APP-031 / DATA-008 | life-capital-count-extractor, verified-model/read, LifeCapitalDashboard, App | life-capital-verified-adoption.test.ts, Chromium E2E | Local candidate: source mapping and bounded read; actual cell semantics, per-request CPU, dense paging and remote acceptance remain |

| REQ-020 / #402 | APP-031 / DATA-008 / ADR-0014 | dense-read, amount-correction, verified-read, enriched-commands | life-capital-dense-lifecycle.test.ts, local CDP and SQLite capacity evidence | Local candidate; CPU/retention/real source and release gates separate |

| REQ-020 / #404 | APP-031 / DATA-008 / ADR-0015 | 0011, accepted-compact/read, provenance/enriched command | life-capital-accepted-compact.test.ts, local schema and targeted CPU | Local candidate; actual activation/CPU/transport remains gated |

| REQ-020 / #406 | APP-031 / DATA-008 / ADR-0016 | monthly-import, enriched-commands, provenance-ledger | life-capital-monthly-import.test.ts, existing regression and targeted registration CPU | Local candidate; live transport and Free runtime separate |

| REQ-020 / #408 | APP-031 / DATA-008 / ADR-0017 | import-bundle, monthly-import, local import CLI | life-capital-monthly-import.test.ts | Local synthetic; live connector authority and Free runtime gated |

| REQ-020 / #410 | APP-031 / DATA-008 / ADR-0018 | master-values, bundle, prepare-values CLI | life-capital-master-values.test.ts | Local synthetic; actual full coverage and live transport gated |

| REQ-020 / #412 | APP-031 / DATA-008 / ADR-0019 | source-handoff, prepare-handoff/export-handoff local CLI | life-capital-source-handoff.test.ts, CLI smoke | Local synthetic; actual source-wide evidence/transport/Free runtime gated |

| REQ-020 / #414 | APP-031 / DATA-008 / ADR-0019 | monthly-session, prepare-month/export-month | life-capital-monthly-session.test.ts | Synthetic local; actual coverage/identity operation/live transport separately gated |

| REQ-020 / #416 | APP-031 / DATA-008 / ADR-0019 | sheet-capture, capture-table local CLI | life-capital-sheet-capture.test.ts | Synthetic capture; external source/independent totals and live transport gated |

| REQ-020 / #418 | APP-031 / DATA-008 / ADR-0019 | private journal, journal-prepare/status/preview/confirm/receipt CLI | life-capital-private-journal.test.mjs, life-capital-import-cli.test.mjs | Local synthetic only; live transport and actual authority separately gated |

| REQ-020 / #420 | APP-031 / DATA-008 / ADR-0019 | historical journal-correct, journal-plan, journal-mode carry | life-capital-private-journal.test.mjs | Local candidate; real source watching/transport/actual map gated |

| REQ-020 / #422 | APP-031 / DATA-008 / ADR-0019 | ChatGPT master-update handoff policy, unified local tool operation | life-capital-tool-operation.test.mjs, life-capital-import-cli.test.mjs | Synthetic candidate; live transport gated, monitoring excluded |
| REQ-020 / #424 | APP-031 / DATA-008 / ADR-0019 | caller-triggered master-updated tool action, existing journal | life-capital-tool-operation.test.mjs, life-capital-import-cli.test.mjs | Synthetic local candidate; live caller/transport and real identity activation gated |

| REQ-020 / #426 | APP-031 / DATA-008 / ADR-0019 | selected-source transfer-batch preview/confirm/receipt, existing journal and ledger | life-capital-tool-operation.test.mjs, life-capital-import-cli.test.mjs | Synthetic local candidate; real authority and transport gated |
| REQ-020 / #428 | APP-031 / DATA-008 / ADR-0017 | accepted receipt locator and independent owner-scoped digest lookup | life-capital-monthly-import.test.ts | Code candidate; transport and actual registration gated |
| REQ-020 / #432 | APP-031 / DATA-008 / ADR-0020 | Proposed Sites MCP transport and first household release contract | Existing #429 core tests reused; private draft/actual transport/authority/live receipt pending | Design only; no runtime registration or activation |

## #436 — REQ-004 / DATA-003 / UI-001
#399の初回限定、既存outings.enjoyment→mvp-features GET/PATCH/DELETE/CSV→MvpFeatures 任意追記。tests/mvp-features.test.ts（local D1）とscripts/eclear-390-chromium-e2e.mjs（合成UI）。CI/実機/merge/配信未確定。#399全体の充足を意味しない。

| REQ-004 / #438 | DATA-003 / optional day details | 0012, shared validator, worker local API | drink-day-optional-details.test.ts, validate-schema.py | Local candidate only; UI/analysis/retention/release separate |

| #444 / #399 | REQ-004 / DATA-003 | local cross analysis GET, canonical C2 and observed-only aggregates | tests/drink-outing-cross-analysis.test.ts | local backend; UI and actual release separate |


| REQ-020 / #472 | APP-031 personal LC1/LC2/LC5 | 0013, shared/worker personal records, calendar-linked UI and period summary | tests/life-capital-personal.test.ts, existing CI | Code-only; actual schema/release/Android and external source integration separate |

### REQ-007 / APP-006 / UI-004 — #499 owner migration archive
| Requirement | Implementation | Validation | Status |
|---|---|---|---|
| REQ-007 all retained in-scope data export | `src/worker/owner-data-export.ts`, existing export route / data panel | synthetic `tests/owner-data-export.test.ts`, `tests/worker.test.ts`, existing CSV regression; per-table count, NULL/0, owner-only, missing table/error/limits | Candidate; actual passkey browser download, real archive/import, and release separately gated |

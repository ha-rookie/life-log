# Requirements — ライフログ（仮）

## 1. 文書目的
本書は機能／非機能要件の正本。構成・ファイルはArchitecture文書、運用操作はCLOUDFLARE_SETUP.mdに分離する。

## 2. 対象ユーザー
本人1名。スマートフォンのAndroid Chromeを優先し、PCブラウザにも対応する。

## 3. 解決する課題
食事・飲酒・歩数と体重増減の関係を過去実績から検討し、行動仮説の実行と検証を回す。単なるデータ収集やカロリー推定自体は目的でない。

## 4. 利用シナリオ
| ID | シナリオ | 成功条件 |
| --- | --- | --- |
| REQ-001 | ログイン後に本人の記録を閲覧・編集 | 未ログインの画面・API・データ閲覧不可 |
| REQ-002 | 既存履歴をCSV等からインポート | 元出典・日時・欠測を維持し冪等登録 |
| REQ-003 | 減量期・増量期を比較 | 体重変化、行動指標、欠測を同一期間で比較 |
| REQ-004 | 飲酒の杯数等を最小操作で記録 | 追加・訂正・取消と日付修正が可能 |
| REQ-005 | 行動仮説を試して評価 | 行動・期間・評価基準・支持／反証を確認 |
| REQ-006 | CSVを継続取り込み | プレビュー、エラー、重複判定、明示確定 |
| REQ-007 | 個人データを出力 | CSVで再エクスポート可能 |

## 5. 機能要件
| ID | 要件 | 優先度 | 受け入れ条件 | 状態 |
| --- | --- | --- | --- | --- |
| REQ-001 | 本人認証と全経路のアクセス制御 | Must | 未認証UI/API/Assets/別ホストは拒否 | Planned |
| REQ-002 | 既存履歴の移行 | Must | 生活記録・体組成・旧体重・歩数の出典と重複管理 | Planned |
| REQ-003 | 体重推移と比較分析 | Must | 測定数・代表値・欠測が明示される | Planned |
| REQ-004 | 飲酒・食事区分の簡易記録 | Must | 飲酒なし／未入力／杯数不明を区別 | Planned |
| REQ-005 | 仮説・行動実験の記録と効果検証 | Must | 支持と反証、継続・修正・終了を記録 | Planned |
| REQ-006 | CSVプレビューと安全な取込 | Must | 本人確定前に書込みなし、再取込で二重計上なし | Planned |
| REQ-007 | CSV再出力・削除の設計 | Must | 本人のデータ持ち出しが可能 | Planned |
| REQ-008 | 画像AIカロリー下書き | Later | 別PoC後に本人確認で保存、数値は推定扱い | Deferred |
| REQ-009 | 排便記録を持たない | Must | 画面・DB項目に設けない | Planned |

## 6. 非機能要件
| ID | 分類 | 要件 | 測定・確認方法 |
| --- | --- | --- | --- |
| NFR-001 | Security | UI/API/CSVも含め本人のみ。認証・認可を別判定、fail-closed | 未ログイン直アクセスの負ケース |
| NFR-002 | Integrity | 欠測≠0、過去飲酒有無≠杯数、重複投入は冪等 | データ移行と再実行テスト |
| NFR-003 | Performance | Workers FreeのCPU/リクエスト枠を意識した分割取込 | ローカル・専用環境で計測 |
| NFR-004 | Usability | 小画面・ワンタップ中心。頻繁な手入力を強制しない | Android実機受入 |
| NFR-005 | Cost | Cloudflare月額0円を設計目標とし有料化しない | アカウント共用枠の実測 |
| NFR-006 | Privacy | 個人健康データをCIや公開Issueに置かない | 内容・ログ・キャッシュ監査 |

## 7. データ・外部情報要件
- Source: Boxの生活CSV、体組成CSV/TXT、旧体重Excel、Google SheetsのGoogle Fit由来歩数。原本は不変更。
- 現時点の確認記録数はNotion企画 v0.7に記載。実際の移行・重複解決は未実施。
- Google Fit新規CSV列はサンプル入手後に確定する。
- 時刻はAsia/Tokyo基準、実測／自己申告／推定と元ファイルの識別子を保持。
- 欠損はnull、明示的な非飲酒のみ0。写真を自動送信・保存しない。

## 8. 制約
- React/Vite + Workers + 専用D1、Cloudflare Access候補。
- まずローカル開発と合成データ、Preview/ProductionはDB・Secrets分離。
- 有料サービス/API・デプロイ・Cloudflare資源変更は別承認。
- Private Repositoryでも秘密値や実健康データをGit履歴に入れない。

## 9. Out of Scope
画像AI、排便、商用化、既存三麻スコアのD1やSecretsの転用。

## 10. 未決事項
| ID | 論点 | 決定者 | 条件 | 状態 |
| --- | --- | --- | --- | --- |
| TBD-001 | Accessの本人認証方式と保護対象ホスト | Human | deploy前 | Open |
| TBD-002 | Production/Preview専用D1とURL | Human | 環境作成前 | Open |
| TBD-003 | 実Google Fit CSVの列仕様 | Human+AI | サンプル取得後 | Open |
| TBD-004 | 体重代表値と最低測定数、実験比較ルール | Human+AI | 分析実装前 | Open |

## 11. 要件変更管理
ID・状態を維持し06_REQUIREMENTS_TRACEABILITY.mdへ反映する。新規仕様は別Issueに分離する。

## 12. AI連携（Issue #299、Proposed / not released）

ChatGPT Plus の既存Google Drive接続を使う **任意・別途承認対象の外部連携**。現行MVP認証・入力画面の挙動は変更しない。理由・選択肢と未確定点は [ADR-0008](adr/ADR-0008-chatgpt-sheets-sync-boundary.md) を参照。

### Proposed functional requirements

| ID | 要求 | 優先度 | Acceptable result | 状態 |
| --- | --- | --- | --- | --- |
| REQ-010 | D1正本からAI用の限定read snapshotを生成 | Later | owner出典、JST、欠測/推定/実測、生成時刻・世代を保持し、異なる/古い世代を成功と扱わない | PROPOSED / #300 |
| REQ-011 | Sheet上の新規登録依頼を検証して非同期反映 | Later | 依頼追記とD1確定を分離。同一command idの効果は高々1回、確定結果はD1 ledgerで検証。**Sheet結果のみではD1完了を断言しない** | PROPOSED / #301 |
| REQ-012 | 既存の手入力記録を古い値で上書きせず訂正 | Later | target key + expected revisionの原子的比較; CSV/ECLEAR/Fit原典・非対象項目は不変。**Sheet外で実際の本人が特定命令を承認した証拠を要求する方式の承認が先行** | PROPOSED / #302 |
| REQ-013 | 同期監査・復旧・停止を本人に説明可能にする | Later | queued/applied/unknown/conflict/rejectedを区別、遅延と直近成功時刻が明示。Google障害でも既存アプリは稼働 | PROPOSED / #303 |

### Proposed non-functional requirements

| ID | 分類 | 要求 | 検証計画 |
| --- | --- | --- | --- |
| NFR-007 | Security | Google Service Account / Sync Worker / ChatGPT Connector / Browser Ownerを別主体として扱う。Sheetセルや要求ヘッダーでOwnerを選択できず、1つのprivate documentと限定操作のみ | ACL/偽セル/別owner/資格失効の合成負テスト |
| NFR-008 | Integrity | D1とledgerの原子性、改変/重複command idの拒否、CAS、正本出典優先、欠測≠0、段階的snapshot公開 | 並行実行、再送、部分失敗、JST境界の合成D1テスト |
| NFR-009 | Privacy | Google Sheetsに健康データの副本が残ることを明示し、最小列・対象期間・データ保持/失効/削除手順を設計 | Workbook公開権限、コピー期間、ログ・数式対策のレビュー |
| NFR-010 | Cost/Availability | Google API quota / billing、Cloudflare Free Cron CPU 10ms制約、定期実行の障害/429を考慮。Free枠の実行可能性を証明するまで運用開始としない。課金・配信・Secrets設定は別承認 | quota再確認、CPU/サブリクエスト測定、予算停止条件、rate-limit/Google障害テスト |

### Boundaries / outstanding decisions

- サービス側のWorkerには **別の認可境界**を実装し、現行Passkey / Cloudflare Access及びRemote UAT write gateを緩めない
- Google Sheetsを本人認証・D1の正本・確実なFIFO queue・改ざんできないResultsとはみなさない。単一Workbookはファイル単位権限であり結果・READタブもEditorが編集できるため、独立したD1確定照合方法が確立するまで成功表示は未検証。新規登録は最初はmanual体重/歩数に限定し、訂正や飲酒/食事の拡張は個別の受入ゲートを通す
- 正本は ECLEAR 体重 / Google Fit 歩数。他出典のデータは勝手に置換しない
- `TBD-AI-001`〜`TBD-AI-008` は ADR-0008 に記載。日別の明示禁酒・飲酒あり（杯数不明）・未記録は `Read_DrinkDays` で区別する。Phase Aの文書作成だけでは運用開始・実データ接続・Google認証設定を意味しない

## REQ-015 — 歩数画像の構造化候補プレビュー（#318 / #320 A0）
本人のデータ管理画面に候補JSONを明示貼付し、最大7日を確認・編集・除外できる。年を本人が確認し、未知/nullと0、当日未完了を区別。登録・既存値との競合解決・OCR・画像送信は別契約。REQ-001/006・NFR-001/002/006維持。

## REQ-016 — 画像転記歩数の本人確定 (#318 / #325)
D01–D07 Human承認済み (2026-12-04)。完了済みJST日最大7日、0〜300000、出典 screenshot:steps、Fit > manual > screenshot、同値skip・異値hold。本人確認前の保存なし、原子確定と永続receipt/監査、再送は同一結果。#325は合成local D1のみ、A0 #322とは独立。UI/全consumer/AI出典契約/訂正取消/OCR/実運用は別ゲート。


## REQ-017 — 日別記録・月間カレンダー（#289 / #370）
Owner限定でJST日別の観測状態（未観測、明示0、未知、競合）を月単位に読み、歩数・食事・飲酒・会食の入力日を共有する。未保存入力の日付変更は本人確認、処理中・結果不明は保留。過去日を再取得し保存後再表示。既存Remote manual write gateを変更しない。

## REQ-018 — 日付精度の飲酒記録と訂正（#289 / #370）
実時刻がない飲酒に時刻を付与しない。追加分を酒類別に登録し、未知杯数と非飲酒を区別する。既存時刻付き/CSV原本を維持し、訂正・取消は追記監査、重複判定は出典fingerprintに束縛。競合・出典変更は保留し、確定はOwner/passkey、原子batch、永続receipt。月間/履歴/比較/分析/lag/CSVに同じ有効状態を反映。既存CSV合計と重なる新規飲酒の追加は保留。新規writeとC2 readはlocal-only、remote有効化は別承認。

## REQ-019 — Private PWA CSV共有（#317 / #370）
Owner/passkey・trusted local runtimeで一時的な一回限りの受信と明示プレビュー。自動登録、raw永続化、公開asset例外なし。Human Upload・Android OS共有受入・remote activationは未承認。

REQ-015/016の統合UI・browser consumersは候補版で実装済み（APP-028）。旧A0独立画面は検証互換のみ。歩数の画像転記訂正取消・AI Bridge・OCRは別契約。#370はコード収束候補で、実運用開始ではない。

## #372 — STEP/C2 remote-ready candidate (Human approved local implementation only)
REQ-016/018: Android HTTPS Owner/passkey may use independently configured STEP/C2 receipt/read and preview/confirm capabilities; disabled by default. C2 read remains on once data exists, including after write stop. No remote settings, migration, deployment, real data or PWA scope under this contract. See ARCH-027 and design/step-drink-remote-activation.md.

### REQ-018/019 daily-first D (approved candidate)
Mandatory daily entry, correction, calendar, 30-day history, receipts and complete stored audit retrieval; long analysis separately available. No silent fallback, no change to full MVP completion. See daily release design.

## REQ-020 — LC4 external-master local adoption candidate (#373 / #397)
Closed JST month, explicit source coverage and source-as-of, stable opaque event identity, reconciled master projection, immutable owner-scoped receipts and cancellation/correction history. Local candidate only; household and attendance first. Unknown is not zero, no automatic omission/cancellation, no duplicated outflow or work time, no real import or remote authorization. NFR-001/002/003/005/006 remain; actual performance and official UI are separate acceptance gates.

### REQ-020 / #400 — remaining master counts and verified analysis
Nine source contracts: remaining count sources require exact header arrays, explicit trusted per-row decisions, source precedence, stable opaque event identity and reconciled complete count; actual coverage and value formats remain unverified. A selected closed period must have a bounded verified read; legacy numeric-only evidence, absent, partial, zero, budget/error and stale states are distinct. The insights slot is disabled by default; no live read/API or synthetic production values. Local measured latency/row/byte evidence does not attest Worker CPU or Free feasibility.

### REQ-020 / #402 — dense generation and amount correction
For closed-period analysis exceeding a single bounded read, verify all selected immutable receipts under one manifest generation, include absent/legacy slots, reject stale or incomplete generation; no partial result. Explicit household same-month confirmed amount correction requires prior receipt/revision, V/M reconciliation, reason, authority and immutable old/new evidence. No implicit amount mutation or live source write. Measure synthetic storage growth and actual local Worker CPU without equating either with production limits.

### REQ-020 / #404 — acceptance-time compact analysis
Store verified monthly compact values atomically with the canonical receipt at acceptance. Distinguish acceptance-time verification from full re-audit, missing compact from legacy numeric-only, and absent from zero. One bounded current snapshot; no implicit backfill or older-revision fallback. Keep runtime capability disabled until actual read/write budget and transport approval.

### REQ-020 / #406 — monthly import and registration
Trusted local caller selects one source and closed JST month, uses existing exact-header reconciliation, previews changes without writes, explicitly confirms owner/command/source/month/revision, then receives exact receipt status. Missing confirmed rows require reconciliation rather than implicit cancellation. No live transport or real master ingestion. Optimize duplicate canonical validation on known successful accepted writes without weakening independent audit or uncertain-result recovery.

### REQ-020 / #408 — reconstructible monthly import
Export one source/closed JST month as bounded canonical JSON containing normalized evidence, schema/header version, reconciliation summary and mutation. No original workbook rows or private identifiers in the bundle. Explicit confirmation binds owner, bundle digest, exact command and prior receipt basis. Reconstruct preview and exact retry independently after process exit. Local synthetic CLI only; no production route or external authorization implied.

### REQ-020 / #410 — master value normalization
Accept bounded, explicitly rendered one-month source values, preserve exact header and opaque identity mapping, normalize dates/months/durations/integer values without guessing epochs or units. Explicit status review and coverage evidence, no silent promotion, omission or truncation. Reuse reconciliation and versioned bundle; no real data ingestion or live authorization.

### REQ-020 / #412 — scoped source handoff
Select a closed month from explicit paged source data. Complete requires contiguous authoritative extent, stable snapshot and independent metric reconciliation. Missing evidence stays partial/unknown or blocked, not zero. Reuse private stable opaque identity mappings, no row-position IDs or unkeyed raw-ID hash. Produce a reviewed local handoff package and extract only existing canonical bundle for registration; no live transport or real write.


### REQ-020 / #414 — closed-month multi-source preparation
A single local source-side request must enumerate all nine sources, with unavailable/blocked sources explicit. Reuse prior private source packages across monthly requests rather than reinitializing identities or supplying a second map. Keep prior packages for later retries; export only a successfully prepared bundle for the current source/month, never a retained older bundle. No implicit confirmation, real data change or live transport.


### REQ-020 / #416 — native range capture
Convert explicitly completed native spreadsheet range responses into reviewed handoff table pages without fabricating row offsets. Require contiguous physical ranges, full grid width for blank-row evidence, consistent source snapshot and explicit terminal grid coverage. Nonempty rows with invalid/missing dates block; partial coverage remains partial. Physical row coordinates locate reviews only, never define event identity.


### REQ-020 / #418 — durable local request and identity continuity
Persist reviewed monthly sessions in an isolated synthetic local journal, preserving private stable identity mappings across process restarts. Exact request replay must return the original generation; stale or conflicting requests fail. Read-only request status and receipt recovery must not register data. Preview and explicit confirm reuse existing canonical bundle/ledger CAS. Existing master updates and real activation remain separate.


### REQ-020 / #420 — historical correction and delta planning
Explicit historical correction of an already prepared closed source/month must retain the latest global stable map, immutable request history and unrelated later packages. Require target revision and explicit confirmation through the existing ledger. Generate private delta candidates from supplied reviewed source revisions/as-of; stale or ambiguous evidence is not an automatic change or zero. Do not treat prepared history as registration evidence or enable actual source watching/transport.


### REQ-020 / #422 — ChatGPT master-update handoff and unified tool operation
User requests ChatGPT to update the existing authoritative master as needed. Only after confirmed master update success, initiate Life-log transfer for affected source/month from the actual operation; do not detect updates through polling or metadata comparison. One local tool operation interface reuses private journal and ledger plan/prepare/correct/status/preview/confirm/receipt; explicit confirmation remains. Failed or ambiguous update blocks transfer, and failed Life-log transfer does not repeat the master update. Live transport separately gated.

### REQ-020 / #424 — caller-triggered local transfer
A successful caller-attested master update with opaque operation UUID and explicit old/new affected months initiates existing journal preparation only for a reviewed closed month and exactly its affected sources. Failed/unknown update, unknown scope or open month never prepares. Same operation UUID/month yields the same request ID; existing generation and byte-exact replay guards apply. Report master and transfer separately; confirmation and verified receipt remain separate. Synthetic only; no live authority claim.

### REQ-020 / #426 — selected-source registration and results
A caller may preview, explicitly confirm or read receipts for 1–9 unique prepared sources of an existing request in one bounded phase. Preview is never registration; confirmation requires individual saved bases and explicit true flags. Each result uses existing canonical ledger evidence; selected-source partial outcomes and unselected sources are explicit. Retry only Life-log, not the master; no cross-source atomicity or live transport claim.

### REQ-020 / #428 — 確定Receiptの独立照会
登録前の検証済みpreviewはsource/month/batch IDと予定の確定Receipt digestを含む短いversioned locatorを返す。応答喪失時は元Bundle・マスターの再取得や登録再実行なしで、信頼済みowner contextから既存D1の確定Receiptと最新revisionを読み取り照合する。一致したcurrent/supersededのみverified、未存在・不一致・取得不能は成功としない。locatorは認可証明・署名ではない。実接続・有効化は別gate。

### REQ-020 / #432 — 初回実ChatGPT連携候補（設計のみ）
独立した本人限定Sites-hosted MCPから明示依頼で既存正本更新成功後の対象閉月を連携し、既存登録・独立Receiptを再利用する。初回は家計2026-07のみの候補（実登録・範囲確定は別承認）。原本・D1正本、安定ID永続化、既存Owner認可、確認digest、CAS、欠測/不明の意味を維持。Sites公開/実接続/認証/Secrets/Remote D1/課金/実データ/配信は未承認。方式と残gateはADR-0020を参照。

## #436 — REQ-004 会食の任意満足度（#399 初回）
既存参加記録を先に通常保存し、後日でも既存イベント単位で満足度1–5を任意記録・訂正・解除できる。未入力はnull。飲酒有無/杯数・参加数とは独立。入力追加なしでも既存操作完了。残りの任意項目・分析は#399で別設計。

## #438 / #399 — REQ-004 日別の任意情報
既存飲酒・会食入力は不変。JST日別の目的、予定量、気分、自己評価、翌日影響、メモは独立した任意観測。未記録nullと明示なし/0を区別。交流満足度は既存event。ローカル保存候補のみ、UI/分析/遠隔有効化は別。

## #444 / #399 — 横断分析（local）
日別任意情報・飲酒・交流・翌日観測の集計を明示的に要求できる。7/28/90完了JST日、観測数・欠測理由、単位別・日別/会食別分離。因果・診断・安全量判定なし。月次LC4は独立。


## #472 — REQ-020 LC1/LC2/LC5 non-MCP personal records
Reuse the existing selected JST day. Optional one-tap activity and venue presence, stable editable/disableable labels, explicit absent versus unknown, optional venue exchange/memo; no inferred drinking, duration or relationship. Manual monthly work integer minutes, total includes overtime, null distinct from zero, current provisional, closed confirmed, verified external attendance takes priority without summing. Month/year observed distinct days, per-label/domain/exchange and work coverage; no mixed-unit or missing-zero totals. Existing normal entry/LC4/health remain unchanged. Code only; remote activation separate. See design/life-capital-personal-records.md.


## REQ-020 — API First client-independent LC4 transport (#496)

Owner requirement #373 comment 7650771712: ChatGPT reads existing sources and uses Life-log REST API; MCP, Sites and Google Sheets synchronization are optional/not development targets. Reuse canonical nine-source closed-month projection, revision correction, independent receipts, owner-only authorization and durable source identity map. New versioned REST routes are independently disabled by default; no live activation or source data movement. Explicit cancellation/deletion not exposed. Health direct APIs and client connectivity are separate residuals. See `openapi-life-capital-v1.json` and existing ADR-0017/0019; this supersedes the Sites-required direction only, not historical first-household behavior.

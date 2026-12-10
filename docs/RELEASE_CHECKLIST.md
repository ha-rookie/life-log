# Release Checklist

## 0. Releaseの定義

**Merge成功 / Deploy成功だけではRelease完了としない。**

Release完了は、承認済みmainがProductionへ配信され、実際のProduction URL・主要フロー・公開品質を確認し、必要なら設計書を同期した状態とする。

```text
CI success
↓
Development Convergence
↓
Human approval
↓
Merge
↓
Production Deploy
↓
Production verification
↓
実機確認
↓
設計書同期
↓
Release Convergence
↓
Issue Close / Lessons Learned
```

Convergenceの定義と判定方法は `docs/CONVERGENCE_GATE.md` を正本とする。

正式Release前にUser Testを行うProjectでは、Release Candidate Gate / User Test Readyを追加で使う。User Test Readyは正式Release完了を意味しない。

## 0.5 Risk / Impact 適用範囲

このChecklistは**Production Releaseへ影響する変更のFull Checklist**として扱う。すべてのPRへ全項目を機械的に要求しない。

- Runtime impact = No: Production Release Checklistは原則不要。Issue / PRのValidationで完了判定する
- Runtime impact = Yes かつ Low / Medium: 該当するSectionだけ適用する
- High: 原則Full Checklist。適用除外がある場合は理由を記録する
- UI / Mobile / Sensor / Asset / Security / Public Repository等は、IssueのImpact Flagsに応じて該当Sectionを追加する
- Design / Operation Meaning = Yes: main確定後にNotion最終設計同期を確認する
- Design / Operation Meaning = No: Notionを形式的に更新せず、Issue / PRへ更新不要を記録する

Human Merge approval、Evidence Before Claim、必要なProduction Verification、Development / Release ConvergenceはRisk軽量化の対象外とする。ただしProduction Releaseがない変更ではRelease Convergenceを `Not Applicable` とできる。

## 1. 設計・Issue

- [ ] 要件と非対象が明確
- [ ] 設計書更新済み、または更新不要の理由を記録
- [ ] 受け入れ条件が検証可能
- [ ] Security・SEO・データ・運用影響を確認
- [ ] rollback / recovery方法を確認
- [ ] 公開範囲（検索公開 / URL限定共有）を決定

## 1.5 Public Repository Gate（Public化する場合）

### Public化前

- [ ] `.github/workflows/fork-monitor.yml` がdefault branchに存在
- [ ] RepositoryのIssuesが有効
- [ ] Secret / token / credential / 個人情報 / 非公開資料 / 公開禁止Assetを公開しないことを確認

### Public化直後

- [ ] HumanがGitHub UIでRuleset `main protection` を作成
- [ ] 管理権限を持つPAT / GitHub App / WorkflowでRulesetを自動作成していない
- [ ] AIは作成後のRulesetをRead-only APIで実測確認
- [ ] Enforcement = Active
- [ ] Target = Default branch
- [ ] Bypassなし
- [ ] Restrict deletions = ON
- [ ] Require a pull request before merging = ON
- [ ] Required approvals = 0
- [ ] Require conversation resolution before merging = ON
- [ ] Allowed merge methods = Merge / Squash
- [ ] Block force pushes = ON
- [ ] PR用CIがある場合、Repository固有のRequired status checksを登録
- [ ] Required status checks採用時、Require branches to be up to date before merging = ON

GitHub TemplateのSettings / Rulesetは派生Repositoryへ引き継がれないため、Public化するRepositoryごとに作成する。Template Repository自身をPublic化する場合も同じ。

### 実測確認

- [ ] GitHub API等でvisibility = publicを確認
- [ ] default branch上のFork monitor実体を確認
- [ ] Rulesetの存在とenforcement = activeを確認
- [ ] default branch対象、deletion禁止、PR必須、conversation resolution、merge method、force push禁止を確認
- [ ] bypassなしを確認
- [ ] Required status checks採用時、check名とup-to-date設定を確認
- [ ] **Public Repository Gate = Passed** をIssue / PRへ記録

## 2. Code・CI

- [ ] lint・test・build成功
- [ ] 静的データ検証成功
- [ ] 秘密情報なし
- [ ] 主要回帰なし
- [ ] 同一原因の不要なrerunをしていない
- [ ] review対象head SHAを特定

## 2.5 Development Convergence

Human Merge approvalへ進む前に `docs/CONVERGENCE_GATE.md` に従って確認する。

- [ ] IssueのGoal / In Scope / Out of ScopeとRequirement / Designが矛盾していない
- [ ] Planned Filesと実変更fileが一致している
- [ ] 必要な設計変更が正本へ反映されている
- [ ] Requirement / Designに対応する実装がある
- [ ] 受け入れ条件に対応するValidation / Evidenceがある
- [ ] 未実行のCI / Preview / 実機確認等を成功扱いしていない
- [ ] 既知の矛盾・未解決Stop Conditionが残っていない
- [ ] **Development Convergence = Converged** をPRへ記録

Development ConvergenceはProductionの正しさを証明したことにはならない。Production Releaseがある場合、Release Convergenceはこの時点では `Pending` とする。

## 3. Preview

Previewが必要な変更の場合:

- [ ] Preview Deploy成功
- [ ] スマホ実機確認
- [ ] 必要に応じシークレットモード確認
- [ ] PreviewからProductionデータへ書き込まない
- [ ] Previewが検索index対象になっていない
- [ ] Production Analyticsを汚染しない
- [ ] 人間承認と承認head SHAを記録

Preview省略をHuman decisionした場合:

- [ ] 省略理由をIssue / PRへ記録
- [ ] Productionで代替確認する項目を明記

## 3.5 Environment / Test Data Safety

Remote resource、Test data、Performance fixtureを利用する変更では、`docs/RISK_AWARE_CI.md` の Environment Isolation / Safe Test Execution原則に従って確認する。

該当する場合:

- [ ] Production / Preview / Test / Performance等、利用するenvironmentのroleが明確
- [ ] 対象resourceがenvironment roleと一致している
- [ ] resource nameだけでなく、利用可能なstable identifierやaccount / project context等で誤接続を防止できる
- [ ] unknown / missing bindingが暗黙にProductionへfallbackしない
- [ ] Preview / Test / PerformanceからProduction dataへ意図しないwriteを行わない
- [ ] large fixture / load test dataをProductionへ投入しない
- [ ] seed / reseed / cleanup / destructive testが通常CIの無条件実行から分離されている
- [ ] seed / reseedはidempotentまたはguardedで、duplicate投入や意図しない再投入を防止できる
- [ ] cleanup / reset等のdestructive operationは、対象environment / resourceが不明な場合に停止する
- [ ] large fixtureを毎回clean / reseedする必要性を確認し、再利用可能なら不要な再生成を避ける
- [ ] Performance fixtureの保持 / 再生成 / 破棄方針が決まっている
- [ ] benchmark実行とfixture preparation / cleanupのlifecycleが分離されている
- [ ] remote benchmark / load testを実行する場合、明示実行とし、External Resource Budgetも確認した

static / local-onlyでRemote resourceやTest data lifecycleを持たないProjectでは、このSectionを `Not Applicable` とできる。

具体的なCloud / Database command、resource ID、seed script、cleanup実装はProject側の正本で管理する。

## 4. UI・Asset

UI / Asset変更がある場合:

- [ ] 折り返し、選択、focus、disabledを確認
- [ ] 色だけに依存していない
- [ ] 承認済みAssetまたは承認済み生成元を使用
- [ ] 画像欠落・参照切れなし
- [ ] 小サイズ/モバイルで意味が伝わる

OGP変更時:

- [ ] OGP metadataと実画像が一致
- [ ] Productionの `og:image` を取得可能
- [ ] LINE等の実共有先でカード確認、または確認不可理由を記録

favicon / App Icon変更時:

- [ ] favicon
- [ ] Apple Touch Icon
- [ ] 192x192
- [ ] 512x512
- [ ] maskable icon
- [ ] 正本から再生成可能、または原本hashを記録

## 5. SEO・Public Trust

検索公開する場合:

- [ ] title・description・canonical
- [ ] OGP・favicon
- [ ] robots.txt
- [ ] sitemap.xml
- [ ] Productionが意図せずnoindexになっていない
- [ ] JSON-LDの要否を確認
- [ ] About / Footer
- [ ] Disclaimer / Privacyの要否
- [ ] Source / 一次情報導線の要否

URL限定共有の場合:

- [ ] Productionのnoindex/nofollowを確認
- [ ] Search Console登録を延期するか記録
- [ ] About / Privacy等の公開品質は維持

## 6. Security

- [ ] Recommended Security Headers baselineを確認
- [ ] CSP
- [ ] HSTS
- [ ] X-Frame-Optionsまたは同等設計
- [ ] X-Content-Type-Options
- [ ] Referrer-Policy
- [ ] Permissions-Policy
- [ ] X-Permitted-Cross-Domain-Policies
- [ ] Pages Functions / Workersがある場合、動的レスポンスも確認
- [ ] 初回公開 / Header変更 / 大きなArchitecture変更 / 公開ドメイン変更に該当する場合、SSL.org等で外部Security Headers診断を実施
- [ ] 外部診断の対象URL・実施日・Recommended項目の結果・追加対応判断をIssue / PRへ記録

## 7. Cloudflare・Runtime

- [ ] Variables・Secrets・Bindings
- [ ] ProductionとPreviewの境界
- [ ] Production Deploy成功
- [ ] stable Production URLを特定
- [ ] deployment URL / deploy historyを確認
- [ ] 前回正常版を特定可能
- [ ] Rollback手順確認

## 8. Production Verification

Deploy成功後、**stable Production URLを実測**する。

共通の機械検証は `docs/PRODUCTION_VERIFICATION.md` と `scripts/verify-production.sh` を使用する。Deploy成功だけでProduction Verifiedとしない。

最低限:

- [ ] HTTP 200
- [ ] HTTPS
- [ ] 正しいApplication / stable marker
- [ ] 最新main相当の画面・機能
- [ ] 主要静的Asset
- [ ] 主要ユーザーフロー
- [ ] API / Pages Functions / Workersの実レスポンス
- [ ] Security Headers
- [ ] console / networkに重大エラーなし
- [ ] 通常スマホブラウザ
- [ ] シークレットモード

アプリの特性に応じて:

- [ ] 位置情報
- [ ] DeviceMotion / DeviceOrientation
- [ ] カメラ / マイク
- [ ] 外部API
- [ ] ローカル保存
- [ ] Offline / cache

## 8.5 Release Candidate Gate / User Test Ready（User Test実施時のみ）

正式Release前に外部Tester / 社内Testerへ候補版を渡す場合、`docs/playbooks/release.md` のRelease Candidate Gateに従う。

`User Test Ready` はDevelopment Convergence、Production Verified、正式Releaseのいずれとも同義ではない。既存Evidenceを使って「このcandidateをTesterへ渡してよいか」を判断するGateとする。

開始前:

- [ ] Development Convergence = `Converged`
- [ ] User Test対象commit / merge commitを一意に特定
- [ ] User Test対象environment / URLを特定
- [ ] 必要なCI / build / automated validationが成功
- [ ] 対象environmentで主要flowを確認
- [ ] Smartphone / Browser等、対象利用形態に必要な実機確認を完了
- [ ] Authentication / Authorizationを持つ場合、主要境界を確認
- [ ] shared data / mutationを持つ場合、Data Integrity / stale / concurrency等の主要Riskを確認
- [ ] Performanceが成立条件の場合、必要な代表測定を確認
- [ ] known issueをseverity分類
- [ ] **known blocker = 0**
- [ ] Majorを残す場合、影響範囲・回避策・User Test継続可否をHumanが判断
- [ ] **User Test Ready = Ready** を記録

User Test開始時:

- [ ] candidate SHAをtag / prerelease / commit record等のbaselineへ固定
- [ ] baselineに対象environment / URL、Gate結果、known issuesを紐付け
- [ ] version名やtag名はProject固有とし、特定形式を必須化しない

User Test中:

- [ ] feedbackを最低限 `defect` / `improvement` に分類
- [ ] Blocker相当または継続不適切な重大defect発見時はUser Test Readyを取り消す
- [ ] 修正後はDevelopment Convergenceと影響範囲のEvidenceを再確認し、RC Gateを再判定
- [ ] 修正版は既存baselineを上書きせず、新しいcandidateとして追跡可能にする

User Testを行わないProjectでは、このSectionは `Not Applicable` とする。

## 9. PWA（採用時のみ）

- [ ] manifest取得
- [ ] icon参照
- [ ] service worker
- [ ] installability
- [ ] ホーム画面追加
- [ ] standalone起動
- [ ] 主要ユーザーフロー
- [ ] update / cacheの重大問題なし

PWA非採用の場合は「非採用」と判断を記録する。

## 10. Analytics（採用時のみ）

- [ ] Production受信
- [ ] Previewを本番計測から除外
- [ ] smoke testイベントと実利用イベントを区別可能
- [ ] Privacy記載と実装が一致
- [ ] 個人識別/位置情報等の収集範囲を確認

Analytics非採用の場合は「非採用」と判断を記録する。

## 11. Google Search Console（検索公開時のみ）

- [ ] Property作成
- [ ] 所有権確認
- [ ] 確認ファイルをProductionで取得可能
- [ ] URL検査
- [ ] 公開URLライブテスト
- [ ] index request
- [ ] sitemap.xml送信

公開直後に完了しないもの:

- [ ] 翌日以降にindex状態を確認
- [ ] 下位ページのクロール状態を確認
- [ ] 検索パフォーマンス観測開始

Search Consoleの後日観測はRelease失敗とは扱わない。公開後運用タスクとして追跡する。

## 12. Production実態と設計書の同期

Production確認後:

- [ ] 実装と設計書の差分を確認
- [ ] 公開URL / Project名 / Architectureが設計書と一致
- [ ] Human decision（index / Analytics / PWA等）を設計書へ反映
- [ ] 変更された運用手順を更新
- [ ] 公開後に判明した制約をKnown Issueへ反映

「実装が正しくて設計書が古い」状態も未完了として扱う。

## 12.5 Notion最終設計同期

- [ ] mainの確定実装とNotion最終設計の差分を確認
- [ ] 設計・仕様・運用変更がある場合はNotionを同期
- [ ] 設計変更がない場合はIssue / PRへ「Notion更新不要」を記録
- [ ] Open Issueだけで実装状態を判断せず、対応Branch / PR / mainを確認

## 12.75 Release Convergence

Production Releaseがある場合、Issue Close前に `docs/CONVERGENCE_GATE.md` に従って確認する。

- [ ] 対象main / merge commitがProductionへ配信されている
- [ ] Production Verificationが該当範囲で成功している
- [ ] 必要な実機・主要ユーザーフロー・外部IF確認が完了している
- [ ] Production実態とRequirement / Design / Operationが矛盾していない
- [ ] 必要な設計・Notion同期が完了している
- [ ] 後日観測が必要な項目は別Issue / Taskとして分離されている
- [ ] **Release Convergence = Converged** を記録

Production Releaseがない変更では `Release Convergence = Not Applicable` と記録する。

## 13. Issue Close Evidence

Issue / PRへ最低限残す:

- Production URL
- 対象commit / merge commit
- Production deploy run
- Production smoke結果
- 実機確認内容
- Human approval
- Development / Release Convergence結果
- User Testを行った場合はcandidate baseline / User Test Ready結果
- 既知の未完了事項
- rollback先

後日観測が必要なものは別Issue / Taskとして分離する。

## 14. Lessons Learned / Notionへの昇格

Release後、今回の事象が他アプリでも再利用できるか判断する。

- [ ] 個別アプリ固有 → 当該Repositoryだけに残す
- [ ] 再発可能な障害 → TROUBLESHOOTINGへ
- [ ] 手順として再利用可能 → docsへ
- [ ] 強制できる規約 → Template validation / CIへ
- [ ] 複数アプリ横断の判断知識 → Notion「AI駆動開発｜実践・設計ハブ」へ

Known Issue → 手順 → Template → CI の順に、再発する判断コストを減らす。

## 15. Release完了判定

以下を満たしてRelease完了とする。

- [ ] CI成功
- [ ] Development Convergence = Converged
- [ ] Human approval
- [ ] Merge
- [ ] Production Deploy
- [ ] Production Verification
- [ ] 必要な実機確認
- [ ] 設計書同期
- [ ] Release Convergence = Converged
- [ ] Issue Close Evidence
- [ ] 後日観測タスクの分離

User Testを実施した場合でも、`User Test Ready` やUser Test完了だけで正式Release完了とはしない。

Production Releaseがない変更では、Production関連項目とRelease Convergenceを `Not Applicable` とし、IssueのValidationとDevelopment Convergenceで完了判定する。

### D daily-first scope
R1 is partial #31, not full MVP. Exact SHA, Development Convergence, local regression, separate authorized migration/activation and real CPU/cost/Android required. See daily release design. No gate waived.

### O-L gate
Offline validator is advisory evidence checking, not an execution permit. Missing/expired/replayed approval or backup/drain/receipt/target/version mismatch blocks. Preserve C2 reads after data exists; analytics off during R1. No O-R or Human Merge authorization.

### O-R gate
Local collector tests precede independent exact-HEAD review and Human Merge. Actual metadata dispatch, backup/drain, migration, deployment, read activation, keys/vars and limited write, real acceptance, recovery each require separate authorization. No automated remote writes or new deploy phase in O-R. Do not use existing password-only deployment to infer STEP/C2 enablement. Stop when authorized operator or safe preservation evidence is absent.

## Current governance correction (2026-12-05)
Independent review is prohibited and not applicable. No reviewer request, Copilot/Codex review or fabricated review evidence. Earlier references are historical and superseded. Development Convergence is based on scoped acceptance, exact candidate SHA and CI; Human Merge Gate is separate and remains mandatory. Operation evidence uses candidateHead (validated PR HEAD), approvedMain (resulting main SHA), convergenceVerified and humanMergeApproved, not independentReview. Daily metadata workflow uses candidate_head/CANDIDATE_HEAD. No remote or configuration authorization is implied.

# #444 / #399 横断分析 v1 — 本人承認7466682497

2026-12-07。#439 main統合済み、#443 UIは独立。第一sliceはread-only API。明示GET /api/drink-outing-analysis?days=7|28|90、JST当日除外、Owner passkey + loopback + existing manual local flag + C2 read capability + dedicated intent。単一readC2Snapshotに既存計測・歩数・生活・時刻飲酒、日別任意のplan/mood/control/hangover/impact、manual outing ratingを含める。memo/receipt/outing IDは新規query対象外。既存C2内部検証はそのまま。上限10000 rows/各query、失敗は全体503/422、旧集計へのfallbackなし。

杯数はrecord-monthのdrinkStatus、矛盾/欠測/杯数不明を保持。純アルコールgは入力容量・度数からの計算のみ、CSV飲酒ありの集計量や簡易推定は除外、明示なしのみ0、C2追加/含む/取消は既存resolveDateEvidence。観測された記録量であって完全な実飲酒を保証しない。計測・歩数は既存analysis-metrics daily (28日ずつ区切り同一snapshot) の正本優先。最後の完了日は翌日が期間外、当日途中の歩数/体重は使用しない。予定は単位/記録timing別、両値ある組のみ、欠測理由・母数、差中央値は5件以上。会食eventはrating分布・欠測件数、同日のmanual event全てrating既知の場合のみ日平均を使用し平均4以上/未満で杯/gを比較（暫定分類、医学基準なし）。翌日体重差は当日・翌日の実測、歩数は翌日観測、self-reportはsource日、飲酒あり/明示なし別。各比較群5ペア未満なら両中央値非表示。母数・欠測理由表示、因果・診断・予測・安全量・リスク相殺なし。月次LC4は既存独立分析のみ（日割りなし、今回APIに含めない）。UIは次slice。合成データのみ、Human Merge Gate、実環境変更禁止。

## #450 — v2 prospective groups
Existing v1 four unit/timing groups preserved, add separate six groups cups/g × before_known_timed/not_before_known_timed/unknown. Use same snapshot and current plan recordedAt, valid same-day server instant. Conflicts, invalid clock/uncertain source yield unknown; any valid timed positive at/before instant means not before, strictly later timed positive only with no date-only positive/aggregate/unresolved evidence means before. No timed positive means unknown. Effective cancellations/late arrivals reclassify on next explicit read. No physical drinking or commit-order proof. Same observed pairs/min5, no duplicate days, no additional query, no raw times or IDs in output. Coordinated version2 UI/API, existing intent unchanged. Retention unchanged, no LC4/export/remote changes.

## #468 — protected UAT usage

Existing v2 snapshot and aggregate-only response unchanged. Remote analysis requires enabled optional read, active existing passkey owner session, exact existing UAT origin, same-origin metadata and intent, existing C2 read and analytics availability. Existing loopback route remains. UI uses existing capability response, no call when unavailable. No new query, metric or storage. Actual release separate from code integration.

## #470 — independent optional analytics capability

R1 broad analytics remains independently disabled where configured. Optional remote cross-analysis requires existing C2 read, optional read and OPTIONAL_DRINK_REMOTE_ANALYTICS_ENABLED=true at exact UAT origin with active owner passkey. Local behavior and broad analytics policy unchanged. Existing 7/28/90 bounds, snapshot, row limits and private aggregate response retained. Advertise optional analysis capability independently; UI falls back to original local policy only on loopback. No additional automatic request or new query. Actual CPU/cost not asserted.

# LC-D1 monthly external projection (candidate, #384 / #373)
## Boundary
ChatGPT reads existing authoritative masters; they remain unchanged. Transport-neutral staged plan only, no registered route, D1 table, connector, credential or network. Actual delivery may reuse #298 Commands/Results if isolation, capacity and authorization are proven; otherwise a separately authorized limited import API/MCP. No existing health source precedence changes. Future durable ledger, owner-bound CAS transaction, audit/receipt and aggregate readback are required before actual activation.
## Source mapping
| source | metrics | meaning |
| --- | --- | --- |
| household | outflow_yen | independently reconciled actual household outflow only; not total consumption, exclude internal transfer; do not add purchase/food records |
| amazon / rakuten | orders | distinct confirmed orders, not line or email counts; exclude canceled/unknown |
| travel | travel_segments | confirmed utilized segments only, not booked/planned, not number of trips |
| dining | visits | confirmed food visits, no inference of social ties |
| uber | orders | fulfilled orders, canceled excluded, refunds not a separate order |
| kobo | books | confirmed purchased books, not books read or knowledge |
| attendance | work_minutes, overtime_minutes | integer minutes, overtime is separate regime-dependent metric; no assumption of comparability |
| golf | rounds | actual recorded rounds, not inferred frequency |
## Contract
Version 1, source + JST month (closed month relative to trusted asOfMonth), sourceRevision positive integer monotonic per source/month (assigned by future adapter, not inferred from file timestamp), batchId opaque synthetic identifier, expectedRevision current projection revision (0 for first). Exact metric set, unit fixed by registry. Coverage complete/partial/unknown per metric; unknown null, partial positive observed count/subtotal, zero only complete. Values bounded nonnegative safe integers. Missing rows cannot erase old state by absence: all metrics explicitly supplied; a later unknown or partial value is a visible new snapshot, not deletion of raw history. Future historical ledger preserves prior accepted snapshots. No primary-purpose inference or cross-source addition; financial amount only household, other sources are activity indicators. No raw data, URLs, personal identifiers, free text. A normalized canonical JSON array with registry order and SHA-256 digest identifies the exact batch contents. Duplicate current batch with same digest is replay, differing digest rejected, stale expected revision and non-increasing sourceRevision rejected. Older batch replay cannot succeed unless it is current; durable batch history needed for lifetime idempotency. Caller-supplied state is not authority; future server must retrieve state under authenticated owner, commit CAS atomically and issue durable receipt. Staged result is never proof of database persistence.
## Verification
Synthetic tests for strict allowlist, shape, zero/missing/partial, date/month boundaries, source/metric identity, determinism, replay conflict, stale revision, and nonmutation. No live data or real connection. LC-D1 is a partial implementation; migration, full transport, classification and Android UI remain separate.

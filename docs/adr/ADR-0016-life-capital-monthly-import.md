# ADR-0016: local monthly import and accepted registration

Status: Proposed (#406 local only)

Use existing nine exact-header extractors and explicit reconciliation; aggregate preview is read-only, a private process-local closure binds the canonical command to exact confirmation and owner. No cross-request capability or live API. Stale CAS and exact replay/ACK recovery remain. For accepted registration avoid repeated full canonical decoding only when a known successful insert is read back with byte-exact expected package and current identity from one owner-scoped snapshot. Prior and independent replay/superseded/uncertain evidence remain fully verified. Reuse existing conditional insert and keep audit. No schema changes, no data truncation, no actual connector or remote activation. Targeted write measurement only; no claim of Free budget if inconclusive.

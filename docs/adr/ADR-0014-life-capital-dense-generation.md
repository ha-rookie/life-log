# ADR-0014: bounded dense generation and immutable amount change

Status: Proposed (#402, local only)

Keep single-statement read for small periods; use a trusted internal session for dense periods. Bind all eligible slots including absent to an owner/period manifest digest, pin immutable receipts, enforce page size and exact decoding, and recheck full generation before final result. Reject partial aggregate, offset paging of mutable latest rows, and client-supplied trust tokens. No external transport or persisted session introduced. Amount correction is a distinct operation in canonical receipt with exact prior digest CAS and V/M reconciliation. Old receipts remain readable by new code; old decoder cannot handle new change kind, so no downgrade after activation. Retention and CPU remain measured acceptance gates, not inferred from wall time or logical bytes. No deletion, remote D1, billing, auth or deployment. Local synthetic only.

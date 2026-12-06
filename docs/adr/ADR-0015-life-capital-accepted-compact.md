# ADR-0015: acceptance-time compact projection

Status: Proposed (#404 local only)

Use additive nullable columns on the existing immutable receipt row, not a separately mutable cache. Canonical verification and compact projection occur before the same conditional insert. Exact receipt/compact binding and replay, one latest snapshot and bounded compact hash verification on read. No implicit legacy promotion or stale fallback; accepted_at_write does not claim fresh full evidence audit. Keep full audit and dense diagnostic paths. Old rows preserved, compact stream cannot downgrade. No automatic purge or real migration/activation. Roll back by disabling capability, preserving schema/history, not by dropping data. Measure only materially changed paths; Free runtime separately gated.

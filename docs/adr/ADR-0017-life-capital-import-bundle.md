# ADR-0017: versioned source-side import bundle

Status: Proposed (#408 local only)

Keep Drive masters canonical. Reuse exact-header adapters at the trusted source boundary; export only normalized projection, aggregate reconciliation and versioned SHA-256 binding. No raw workbook cells or URLs, no origin/authentication claim. Explicit owner-scoped confirmation binds exact bundle/command, stable prior receipt and preview basis. Reconstruct across invocations; revalidate, fail stale, same-ID retry and read-only receipt check. CLI uses newly initialized dedicated synthetic local D1, not deployed app or existing local database. No schema/workflow/credential changes, no repeated CPU tuning. Real source mapping/transport/authority and activation remain separate gates.

# ADR-0019: scoped monthly handoff and stable opaque identity

Status: Proposed (#412 local only)

Keep raw source values and private mapping at the trusted source side. Explicit contiguous page/extent/snapshot evidence, independent metric reconciliation, and separate incomplete coverage. Native ID+logical occurrence or reviewed stable reference maps to a random immutable opaque key, not raw-ID hash. Reject ambiguous identities and missing maps for revisions. One private handoff package carries mapping and reviewed canonical bundle; export only bundle to existing receipt path. No live connector, remote write or authorization grant. Actual source-wide coverage and Free runtime not established by synthetic acceptance. No profiling rerun.

## #474 — general browser transfer

Existing canonical bundles for all nine sources and closed JST months may be selected individually, prepared at trusted source side with private map retained. Existing previewImportBundle/executeImportBundle and lookupAcceptedReceipt are the only write/readback paths. Browser preview shows source/month, source as-of, requested coverage, counts, reconciliation and metric before/after, revision and change counts; explicit confirmation binds digest, retained map and downloaded receipt locator. Duplicate/uncertain result -> independent receipt, no blind retry. Current versus superseded receipts explicit. Source/month validation through canonical core. Same-origin owner passkey, independent read/write default off, exact UAT/loopback; bounded JSON, no general service route. No external master access, raw identity map upload, new persistence, MCP changes, migration or activation. Actual source reconciliation and ongoing preparation workflow remain distinct.

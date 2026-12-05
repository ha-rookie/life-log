# ADR-0012: Step screenshot registration boundary
- Status: Human design direction D01–D07 approved 2026-12-04; branch proposal pending review/merge
- Related #318 / #325, REQ-016, ARCH-026, APP-027; #322 A0 independent, no merge prerequisite for isolated core.

## Decision
Distinct screenshot:steps source, JST past dates only, 0..300000 max seven. No image/EXIF/OCR, no false Fit or manual identity. Existing Fit > manual > image canonical policy approved, consumer changes separate; do not change existing selectors or manual conflict rules here. All existing non-null values must equal incoming for skip; differing or multiple differing values hold. NULL existing screenshot slot also held (no silent overwrite). Explicit date/source confirmation, fresh preview and confirm. HMAC review token (synthetic key injected only in test) binds owner, exact existing passkey session, operation, normalized input, snapshot, expiry. No remote branch; existing router + passkey session + local-only flag and CSRF metadata. No actual secret configuration.

## Atomicity / recovery
Additive receipt and per-day audit with owner+operation FK, counts, digest and reason. Exact snapshot counts and each row's source/id/key/value (including NULL and lifestyle) checked within same transaction; passkey validity and expiry checked inside batch. CHECK assertion failure rolls back whole batch. No ignore on inserts. Receipt lookup verifies audit count, expected decisions and request digest; same operation/digest returns receipt without writing even after token expiry, different digest rejects; unknown ack resolved only by read. Keep receipts across correction, never resurrect data; correction/retraction and retention later. Bound 12 stored rows/day; reject excess. Local CI cannot establish actual Free CPU. No secrets, remote D1, deployment or live health data. UI, consumers, AI bridge, correction and OCR independent. Stop before release until coherence and independent review/Human Merge Gate.

## Core review refinements
Receipt row reason is explicitly new_image/same_value; for equal existing values use Fit>manual>image>other>legacy as audit reference only (no consumer changes). An ambiguous batch failure without verified receipt returns 503 CONFIRM_UNVERIFIED, never automatic retry. Concurrent winner after initial lookup can be recovered by a second owner-scoped receipt read; no token bypass for new writes.


#370: UI and browser consumers integrated, source priorities retained. Screenshot correction/retraction, AI Bridge and OCR remain separate. Candidate remains local-only for writes, not remote release authorization.

#372 refinement: independently authorized remote UAT read/receipt and write capability, exact trusted origin plus Owner/passkey, separate review keys. Local-only CSV/PWA rules unchanged. Receipt recovery independent of signing-key rotation; existing HMAC and atomic guard unchanged. Human approved code-only implementation and operational drain/reconcile, not configuration, merge or release. See design/step-drink-remote-activation.md.

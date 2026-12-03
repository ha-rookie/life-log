# #323 private PWA share browser PoC (synthetic, not release)
2026-12-04. Parent #317, follow-up #319/PR #321. Independent main-based test contract; ADR-0010 remains proposed on #321.
## Boundary
Test fixture only: ephemeral loopback HTTP server, authenticated private page/manifest/SW by synthetic HttpOnly session cookie, browser-generated client identifiers, actual SW interception of same-origin multipart POST. No public application asset, real auth replacement, D1 or real CSV. Manifest share_target declares POST but is deliberately not claimed installable (no approved icons; no Android WebAPK). 
## Handoff
Use fetch event.clientId for controlled fetch, resultingClientId for navigation if present; fail closed if missing. Request size bound, exact synthetic CSV. One live slot, one-use random nonce; no CSV in URL/log/cache/storage. Bind claim to event.source.id and fresh synthetic server session tag; consume before asynchronous verification to prevent replay, cancel/expiry invalidates slot. Shortened test TTL; best-effort timer when worker alive plus access-time expiry, no assumption timers run while suspended. Reject network fallback. Actual OS cold launch, browser lifecycle/restart, session integration and Android MIME/install remain separate gates.
## Evidence
Real Chromium controlled fetch and form-target navigation, two client IDs, wrong nonce, replay, cancellation, expiry, session revocation, zero network share POSTs and no caches. Local test server and disposable profile only, no production paths. If form navigation is unsupported, report explicitly and do not claim parent runtime readiness. No merge/deployment.

Initial iframe-controlled-client case timed out in CI. The subsequent browser fixture uses a named top-level window (closer to a standalone share target), tests page authorization and controller separately, and records the remaining Android/OS gap. This is not evidence that iframe handoff works.

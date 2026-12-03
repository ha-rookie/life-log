# ADR-0010: Private PWA CSV share target
- Status: Proposed (Human direction approved 2026-12-04; actual browser feasibility pending)
- Related: #317 / #319, REQ-014 / ARCH-025 / APP-025

## Context and options
Android OS share reduces file-picker friction. Server POST would expose health bytes to network; persistent cache/IndexedDB adds retention risk; both rejected for this contract. A private same-origin SW memory handoff is preferred, but WebAPK install/update and authenticated asset retrieval are not proven.

## Decision
Approve synthetic-only handoff model: exact POST /share/csv, single bounded CSV, client binding + one-use nonce, trusted auth decision, 60s TTL, no forwarding/storage, no writes. Fixture accepts only known synthetic bytes. Actual browser client binding, identity freshness and SW lifecycle must be demonstrated before registration. No auth/public asset exception; fallback to existing picker. 

## Validation and revisit
Synthetic negative tests, existing CSV validation, Scope Guard, independent review. Separate Android/device and actual authentication acceptance before parent implementation; fail closed if incompatible. No live API, D1, Secrets, deploy, image assets or merge authorized.
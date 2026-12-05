# ADR-0011: Screenshot steps candidate boundary
- Status: Proposed (A0 direction Human approved 2026-12-04, A1 decision deferred)
- Related: #318 / #320, REQ-015 / APP-026

## Context / options
Existing local_day,steps CSV is classified as Fit, so using it for screenshot transcription misrepresents source. Manual save also cannot preserve acquisition method without new design. Direct AI registration requires #301 and independent trust/CPU gates. 

## Decision
A0 accepts strict versioned JSON only by explicit paste; validate and edit locally, exclude rows, display not registered, no API calls, no persistence or image/OCR. Unknown or current-day values remain labelled, never converted to zero or claimed final. Human confirms year/date. Future A1 chooses durable provenance/priority/atomic confirmation; OCR and direct AI separate. No existing data/schema/authorization changes.

## Validation
Synthetic parser/UI tests and existing CI, mobile acceptance and independent review separately; no live records or deployment. Revisit A1 only after all canonical consumers and audit rules reviewed.

#370: A0 now incorporated in unified StepImageRegistration; approved A1 boundary ADR-0012 and APP-028 govern candidate. Historical standalone preview is not the active UI.

# Lesson assignments live outside the Slide bundle

## Why
Owner decision (2026-12-03): mid-lesson and end-of-lesson assignments (exercises and questions) are not part of the Slide bundle. They need complex API calls (server-side grading, Retry variants, Credits, persistence), which a sandboxed Slide document cannot and must not make. They are stored as their own JSON document per Lesson and loaded through the API separately from the Slide manifest. The player shows each assignment by tracking the media clock and the Slide position: it pauses, opens the assignment over the paused Slide, then resumes.

Today `lesson-player` says the Slide manifest carries checkpoints and `lesson-test` stores the end-of-lesson Lesson test in Postgres, but no spec says that mid-lesson assignments exist, that no assignment content may live in Slide HTML, or how assignments are scheduled on the timeline. This change records that.

## What Changes
- New **Lesson assignment document**: one versioned JSON document per Lesson with `lesson_id`, `version`, `manifest_version` and `entries`. Each entry has `id`, `kind` (`mid` or `end`), `slide_id`, `slide_index`, exactly one of `at_ms` or `at_slide_end`, a `payload_ref` and, for `mid`, `skippable`. Answer keys and explanations stay server-side until the Learner submits.
- `end` entries are the Lesson test. Its content, session, grading, pass rule, Retry variants and resume rules are unchanged; only how it is located on the timeline is new.
- The document and payloads are loaded by separate, authorized API requests, never inside the Slide manifest or a Slide document.
- Slide HTML MUST NOT embed assignment content, answer keys, form controls or grading logic. Publication validation rejects such a Slide.
- The player schedules entries on its own media clock, pauses Slide and Narration, and opens a modal assignment layer above the Slide iframe. Seeking or stepping past a pending entry stops at that entry. Resume restores pending entries. Cached Lessons carry the redacted document offline.
- Storage, backup, export and deletion follow the Lesson test data rules.

## Capabilities
### Modified Capabilities
- `lesson-player`: manifest boundary, Slide validation, assignment document, scheduling, seek, resume, offline, analytics, backup.
- `lesson-test`: the Lesson test is the `end` entries of the Lesson assignment document; mid-lesson answers share its grading and storage.
- `immersive-lesson-mode`: assignment modal in immersive mode; gestures cannot skip a pending entry.
- `analytics`: Lesson assignment events.
- `data-backup`: Lesson assignment documents and progress in the inventory.

## Impact
- Client (`apps/client`): assignment loader and cache, clock scheduler, modal layer above the Slide iframe, seek clamp, resume. No change to the sandbox, `/lesson-frame.html` or the `postMessage` protocol.
- API (`services/api`): `lesson_assignment_documents` and `lesson_assignment_progress` tables (one migration), redacted document and payload endpoints, mid-entry submit endpoint reusing Lesson test grading and operation keys, publication validation of Slides against the document.
- Engine (`engine`): returns assignment entries beside the Slides, never inside Slide HTML; validator rejects embedded assignment content.
- Proto (`proto`): the lesson generation response carries assignment entries as their own message, not as Slide fields. Changes in `services/api` and `engine` land together.
- Infra: none. The tables are in the nightly Postgres dump.

Implementation is out of scope for this change; it records the decision and the requirements.

## Related ADRs
- ADR 0005 (Motion HTML Slides in sandboxed iframes) — relied on.
- ADR 0017 (the Lesson test is on by default) — relied on.
- ADR 0022 (sandboxed lesson frame with its own policy) — relied on.
- ADR 0029 (this decision) — new.
- Open change `knowledge-retention` (ADR 0028, not merged): its checkpoint interaction cards are native cards outside the sandbox and fit this model as `mid` entries; see `design.md`.

## Data backup
The document, payloads and per-Learner progress live in Postgres beside Lesson test data, in the nightly dump and restore drill, documents and payloads kept and deleted with their Lesson; entry states and answers exported with the account and removed within 30 days of account deletion. Device caches hold only the redacted document and payloads and are disposable.

## Analytics (PostHog)
`lesson_assignment_shown`, `lesson_assignment_resolved`, `lesson_assignment_seek_held` and `lesson_assignment_load_failed`, with ids and closed enums only. `end` entry answers keep the existing `lesson_test_*` events.

## Model testing and reliability
Assignment entries are generated with the Lesson. Golden set task `lesson_assignments` adds deterministic checks (anchors resolve to the manifest, times in range, payloads valid, no answer key in the client projection, no assignment content in any Slide). Lesson test checks are unchanged.

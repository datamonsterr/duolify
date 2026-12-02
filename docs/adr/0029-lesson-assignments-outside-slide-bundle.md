# ADR 0029: Lesson assignments live outside the Slide bundle

- Status: Accepted (owner, 2026-12-03)
- Date: 2026-12-03
- Change: `openspec/changes/lesson-assignments`

## Context

A Lesson is a Slide manifest plus Motion HTML Slide documents in object storage, played in `<iframe sandbox="allow-scripts">` with no network except the asset origin (ADR 0005, ADR 0022). The Lesson test sits in Postgres. Mid-lesson exercises are planned (see the open `knowledge-retention` change). Assignments need grading, Retry variants, Credits and persistence, which are authorized API calls a sandboxed Slide cannot and must not make. Putting questions or answer keys into Slide HTML would also leak answers to the device and make offline caches carry keys.

## Decision

- Mid-lesson (`mid`) and end-of-lesson (`end`, the Lesson test) assignments are one versioned JSON document per Lesson, the Lesson assignment document, stored in Postgres apart from the Slide bundle.
- Each entry is anchored to a Slide (`slide_id`, `slide_index`) and a time on that Slide's clock (`at_ms`) or the Slide end. Payloads are referenced by `payload_ref`; answer keys never reach the client before submission.
- The client loads the document and payloads through authorized API requests separate from the manifest. Slide HTML never embeds assignment content or grading; publication validation rejects it.
- The player schedules entries on its own media clock, pauses Slide and Narration, opens the assignment as a modal over the paused Slide, then resumes. Seeking forward cannot skip a pending entry; resume restores pending entries.

## Consequences

- No change to the sandbox, the frame policy or the `postMessage` protocol; Slide `checkpoint` messages do not drive assignments.
- New tables `lesson_assignment_documents` and `lesson_assignment_progress` join the backup inventory, export and erasure with Lesson test data.
- The generation contract returns assignment entries as their own message; Engine and API validate anchors against the manifest.
- `knowledge-retention` interaction cards become `mid` entries of the document when both changes land.

# Design: Lesson assignments outside the Slide bundle

## Context
A Lesson today is a Slide manifest plus Slide documents in object storage, and a Lesson test in Postgres. Slides run in `<iframe sandbox="allow-scripts">` with no network except the asset origin and talk to the player only through `play`, `pause`, `seek`, `rate`, `ended` and `checkpoint`. Assignments need authorized API calls for grading, Retry variants, Credits and persistence, so they cannot live in the sandbox.

## Goals
- One place for all assignment content per Lesson, separate from the Slide bundle.
- Deterministic placement on the timeline without trusting Slide scripts.
- No answer key on the device before submission, online or offline.

## Non-goals
- New assignment kinds, grading models or prices.
- Changes to the sandbox, the frame page policy or the `postMessage` protocol.

## Decisions

### Document shape
Stored server-side (with keys):

```json
{
  "lesson_id": "uuid",
  "version": 3,
  "manifest_version": 7,
  "entries": [
    { "id": "a1", "kind": "mid", "slide_id": "s4", "slide_index": 3,
      "at_ms": 5200, "skippable": true, "payload_ref": "q_7f2" },
    { "id": "t1", "kind": "end", "slide_id": "s9", "slide_index": 8,
      "at_slide_end": true, "payload_ref": "lesson_test" }
  ]
}
```

The client projection is the same shape. `payload_ref` resolves through the API to a payload without `answer_index`, explanation or rubric. `end` entries resolve to the Lesson test session. Entries are ordered by Slide index, then `at_ms`, with `at_slide_end` last on its Slide, then document order.

### Storage
Postgres, not object storage. `lesson_assignment_documents(lesson_id, version, manifest_version, document jsonb, created_at)` is immutable per version; mid payloads sit beside Lesson test Questions. `lesson_assignment_progress(learner_id, lesson_id, version, entry_id, state, resolved_at)` holds `pending`, `answered` or `skipped`. Same backup, export and deletion as Lesson test data.

### API (indicative)
- `GET /v1/lessons/{lesson_id}/assignments`: redacted document and the Learner's entry states.
- `GET /v1/lessons/{lesson_id}/assignments/{entry_id}`: redacted payload.
- `POST /v1/lessons/{lesson_id}/assignments/{entry_id}/answers`: submit with an operation key; returns result, correction and explanation.
- `POST /v1/lessons/{lesson_id}/assignments/{entry_id}/skip`: mid entries with `skippable` only.

Authorization is the same Postgres check as the manifest. The manifest cache does not hold the document.

### Scheduling on the clock
The player already owns one media clock per Slide (`Synchronized playback and clock control`). The scheduler compares that clock with the next pending entry for the current Slide. Slide `checkpoint` messages are neither needed nor trusted to open an entry; an entry may share a time with a checkpoint. `at_slide_end` fires after `ended` and after Narration has finished, before the next-step control or the autoplay countdown.

### Seek
Moving the position forward past a pending entry (seek bar, next Slide, Slide list, swipe, double tap, hotkey) holds at the earliest pending entry: the player moves to its Slide and time, pauses and opens it. Backward moves are free. Resolved entries do not reopen.

### Offline
The redacted document and payloads are cached with the Lesson. Multiple-choice answers given offline are queued with operation keys and graded on reconnect; the modal says the result will come when online. Entries that need the server to respond (free-text grading) show an offline state with Skip for `mid` and "Continue later" for `end`.

### Reconciling with `knowledge-retention` (open, ADR 0028)
That change places interaction cards (`guess_first`, `explain_why`, `free_recall`) at Slide checkpoints as native cards outside the sandbox, always skippable and never gating. Under this decision those cards are `mid` entries of the Lesson assignment document with `skippable: true`. Whichever change archives second updates its wording to use the assignment document as the store.

## Risks
- A Learner who seeks a lot meets holds. Mitigation: only pending entries hold, and `mid` entries can be skipped explicitly.
- Document and manifest drift after a Slide regeneration. Mitigation: `manifest_version` and publication validation; the API never serves a document whose anchors do not resolve.

# Tasks

## 1. Tests first
- [ ] 1.1 E2E: a Lesson with one `mid` entry and the Lesson test; the player pauses at `at_ms`, shows the modal over the Slide, resumes from the same time after answering; the Lesson test opens at the last Slide's end.
- [ ] 1.2 E2E: seek, next Slide and Slide list past a pending entry hold at it; seeking back is free; an answered entry does not reopen.
- [ ] 1.3 E2E: leave during a pending entry, reopen; the entry opens before playback continues.
- [ ] 1.4 E2E: offline replay of a cached Lesson shows entries from the cache; queued answers are graded once on reconnect.
- [ ] 1.5 Integration (API): document and payload endpoints never return `answer_index`, explanations or rubrics; unenrolled Learner gets 404; manifest responses contain no assignment content.
- [ ] 1.6 Integration (API): publication validation rejects a Slide with assignment prompt text, a choice set, form controls or answer-key markers.
- [ ] 1.7 Integration (API): mid submit is idempotent by operation key; skip only on `skippable` entries.
- [ ] 1.8 Unit (client): scheduler ordering, `at_slide_end` after Narration, seek hold, resume.
- [ ] 1.9 Unit (engine): validator for anchors, times and embedded assignment content.

## 2. Analytics
- [ ] 2.1 Emit `lesson_assignment_shown`, `lesson_assignment_resolved`, `lesson_assignment_seek_held`, `lesson_assignment_load_failed` with the catalogue properties; opt-out respected.

## 3. Data backup
- [ ] 3.1 Migration for `lesson_assignment_documents` and `lesson_assignment_progress`, above the newest on main (`mise run ci:migration-versions`).
- [ ] 3.2 Add both tables to the backup inventory, restore drill fixture, account export and erasure.

## 4. Golden set
- [ ] 4.1 Add `lesson_assignments` cases to the Hugging Face dataset with deterministic checks; pass `mise run engine:eval`.

## 5. Implementation
- [ ] 5.1 Proto: assignment entries as their own message in the lesson generation response (API and engine in one PR).
- [ ] 5.2 Engine: produce entries; validator.
- [ ] 5.3 API: tables, endpoints, grading reuse, publication validation.
- [ ] 5.4 Client: loader, cache, scheduler, modal layer, seek hold, resume, immersive integration.

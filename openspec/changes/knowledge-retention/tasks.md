Each group is one ticket and one PR. TDD order: e2e, integration, unit, code. Depends on `lesson-quality-pipeline` (Lesson plans, teaching core).

## 1. Motion timeline (proto, engine, client; KR-1)

- [x] 1.1 E2E: a fixture Lesson with a `draw` and a cue-timed `highlight` plays, seeks back, and honours reduced motion.
- [x] 1.2 Proto `Slide.timeline`; engine schema and validator (D8); prompt rule in the teaching core: prefer timeline steps over handwritten `@keyframes`.
- [x] 1.3 Client `lesson-player/timeline.ts` runtime (WAAPI, `fill: both`), injected like `motionBridge`; cue resolution from alignment.
- [x] 1.4 Golden rows; `engine:test`, `engine:eval`, `client:test`.

## 2. Interaction cards and grader (proto, engine, api, client; KR-2)

- [x] 2.1 E2E: Guess first, Explain why (text and voice), Free recall, Skip, grader failure, offline.
- [x] 2.2 Proto Lesson `interactions` and `interactions_unavailable_reason`; post-acceptance `lesson_interactions` pass (platform-absorbed, fails open to no cards — inline generation dropped `lesson_slides` live pass rate from 13/13 to 12–15/16); `GradeFreeText` RPC with strict schema and repair.
- [x] 2.3 API grade endpoint: platform-paid, 3 per Lesson, 30 per day, free-text retention of 30 days; checkpoint wiring in the manifest.
- [x] 2.4 Client cards at checkpoints, outside the frame; voice input reuse.
- [x] 2.5 Grader golden rows (ai-reliability delta); analytics.

## 3. Confidence tap, topic schedule and daily Review (api, client; KR-3)

- [x] 3.1 E2E: pass creates schedules; Review next day mixes Courses; confident miss is due the next day; Review keeps the Streak.
- [x] 3.2 Migration `topic_schedules`; scheduler (D4); Review endpoints from stored variants; confidence on attempts.
- [x] 3.3 Client Review entry on Home, session screen, confidence tap on test, retry and review.
- [x] 3.4 Backup, export and erasure; analytics.

## 4. Tutor hint ladder, answer guard and teach-back (engine, api, client; KR-4)

- [x] 4.1 Browser scenarios cover hints for unanswered test and retry questions and links to missed points in the Teach it back summary (#454).
- [x] 4.2 Engine tutor policy, deterministic answer check, one regeneration within the quote, checked hint template and style-only Teach it back persona (#454).
- [x] 4.3 The API sends unanswered test and retry question IDs and correct choice text on the private Engine hop (#454). Review coverage remains part of the Review implementation.
- [x] 4.4 Lesson-end Teach it back entry, text-free analytics and seven critical repository mock eval cases (#454).
- [x] 4.5 Publish the seven KR-4 cases to the pinned Hugging Face dataset when write access is available. Published as `kr-4-recorded.jsonl` on the `datamonsterr/duolify-golden` main branch (commit a8498df); they are recorded mock cases that `engine:eval` runs from `evals/fixtures/golden.sample.jsonl`, so they stay out of the live `golden.jsonl` pin.

## 5. Teaching core additions (engine; KR-5)

- [x] 5.1 Concreteness fading, one analogy with "where it breaks", and a "rests on: A, B" line in the lesson core (about 60 tokens). Judge criteria added to the LQ-6 rubric.

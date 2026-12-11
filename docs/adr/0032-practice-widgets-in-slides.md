# ADR 0032: Ungraded practice widgets live inside Slides

- Status: Accepted (Course Studio epic lead, 2026-12-10, within ADR 0029 and ADR 0031)
- Date: 2026-12-10
- Change: `openspec/changes/course-studio` (spec `studio-fun-kit`)
- Builds on: ADR 0010, 0029, 0031

## Context

Studio Lessons must be interactive, not only watched. ADR 0029 keeps graded items and keys out of the Slide bundle so the client never sees a key before submit, and the `.duo` validator rejects exam content in scenes. Small tap-to-reveal, flip, match and "guess first" moments are practice, not assessment, and need instant local feedback without a server round trip.

## Decision

- Practice widgets (`tap-reveal`, `flip-cards`, `drag-match`, `quick-check`, `predict`) are trusted registry code compiled into the Slide. Their answer is in the Slide on purpose.
- They are never scored, never stored, never counted as Lesson assignments and never gate: Continue is always there. Only an outcome event without text goes to PostHog.
- Anything graded (mid-lesson exercise, Lesson test, Course exams) stays an ADR 0029 assignment document (`quiz.add`, M4). `exam.content_in_scene` still applies outside practice widget slots.
- Scenes name cast roles (`host`, `sidekick`, `guest`); the compiler binds them to the Learner's Characters (ADR 0010) or the Default cast.

## Consequences

- The player bridge gains a `hold` and `widget_interacted` message pair; the sandbox and CSP stay unchanged.
- A Learner can read a practice answer from the Slide source. That is acceptable because nothing depends on it.

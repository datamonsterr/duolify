## MODIFIED Requirements

### Requirement: Test content
Each generated Lesson SHALL include a Lesson test of multiple-choice Questions, each with a `topic_id`, a prompt, choices, one correct answer and an explanation. Every Question MUST belong to exactly one topic, and every topic MUST be taught by at least one Slide of the Lesson. The Lesson test SHALL be the `end` entries of the Lesson's Lesson assignment document (see `lesson-player`), anchored at the end of the last Slide, and MUST be stored and served by the API separately from the Slide manifest and Slide documents; no Question, choice, answer or explanation may appear in Slide HTML. The Learner MUST NOT receive `answer_index` or the explanation before submitting an answer to that Question.

#### Scenario: Test loaded
- **WHEN** the client fetches a Lesson test
- **THEN** Questions include prompt and choices but not the correct answer or explanation

#### Scenario: Test opened from the timeline
- **WHEN** the last Slide of a Lesson ends and its Narration finishes
- **THEN** the player opens the Lesson test session from the `end` entries over the paused final Slide, loaded through the API and not from any Slide

### Requirement: Test data backup and retention
Test sessions, answers (including variant answers), first-try results, variant Questions, Lesson assignment entry states and mid-lesson answers MUST be stored in Postgres, covered by the nightly dump, and kept for the life of the account. Account deletion MUST remove them within 30 days. Lesson assignment documents and mid-lesson assignment payloads are Lesson content: they MUST be stored in Postgres beside the Lesson test Questions, covered by the nightly dump, and kept and deleted with their Lesson.

#### Scenario: Restore
- **WHEN** the restore drill runs
- **THEN** test sessions, answers, Lesson assignment documents, entry states and completion state match the dump

## ADDED Requirements

### Requirement: Mid-lesson assignments share grading but not the pass rule
Answers to `mid` entries of the Lesson assignment document SHALL be graded server-side by the API, applied once per operation key bound to Learner, Lesson, document version, entry id and answer, and returned with the correction and explanation only after submission. Mid-lesson answers MUST NOT change the Lesson test pass rule, MUST NOT mark the Lesson completed, award XP or resolve a Lesson test topic, and MUST NOT gate the Lesson test. A `skippable` `mid` entry MAY be skipped only by an explicit Learner action, which the API records. Any paid action a mid entry triggers MUST follow the existing Credits rules; this requirement adds no price.

#### Scenario: Mid answer replayed
- **WHEN** the same mid answer is sent twice after an offline reconnect
- **THEN** it is stored and graded once and the entry state is `answered`

#### Scenario: Mid answers do not pass the Lesson
- **WHEN** a Learner answers every mid entry correctly but has not passed the Lesson test
- **THEN** the Lesson is not completed and no XP is awarded

### Requirement: Mid-lesson assignment analytics events
The API SHALL NOT emit `lesson_test_*` events for `mid` entries. Mid entry outcomes SHALL be reported by the client with `lesson_assignment_resolved` from the `analytics` spec. Prompts, choices and selected answer values MUST NOT be sent.

#### Scenario: Mid answer graded
- **WHEN** a mid answer is graded wrong
- **THEN** `lesson_assignment_resolved` (`outcome=incorrect`) is emitted and no `lesson_test_answer_wrong` event is emitted

### Requirement: Mid-lesson assignment reliability
Mid-lesson assignment payloads SHALL pass the same deterministic Question checks as Lesson test Questions (one correct choice, no duplicate choices, answer index in range, explanation present, `topic_id` of a topic the Lesson teaches) as part of Golden set task `lesson_assignments`. A payload that fails MUST be repaired once and otherwise fail the job.

#### Scenario: Duplicate choices
- **WHEN** a generated mid payload has two identical choices after one repair
- **THEN** the generation job fails and the Lesson is not published

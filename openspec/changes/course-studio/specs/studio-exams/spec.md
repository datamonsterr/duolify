## ADDED Requirements

### Requirement: Exam tools on assignment documents
The Studio SHALL provide `quiz.add`, `test.set`, `exam.create`, `item.add` and `item.variant`. They MUST write ADR 0029 Lesson assignment documents (and a Course-level exam document of the same shape), never the `.duo` scene document. Item types MUST be single, multi, order, match, fill-blank, short-answer (rubric) and chart-reading. Each item MUST carry `objective_ref` and `rationale`.

#### Scenario: Mid-lesson item
- **WHEN** `quiz.add` anchors an item to a scene checkpoint
- **THEN** a `mid` entry with `slide_id` and `at_ms` or Slide end appears in the assignment document and the scene holds only the anchor

#### Scenario: Lesson test
- **WHEN** `test.set` is called with items
- **THEN** the `end` entries replace the Lesson test items and validate against the assignment schema

#### Scenario: Retry variants
- **WHEN** `item.variant(item_id, n)` is called
- **THEN** n paraphrased variants of the stem and options are stored with the same key and objective

### Requirement: Course mid and final exams
The Studio SHALL build one Course-level mid exam and one final exam from Lesson objectives. Both MUST be non-gating, the final exam MUST feed a completion badge, and generation MUST be included in the Course build price with no extra Credits. Course exams are published as a separate assignment document after the Lessons: Lessons publish without waiting for them, the exam stage shows pending until the exam document is published, and both exams MUST exist before the build is marked complete.

#### Scenario: Exam built with the course
- **WHEN** a Course build is marked complete
- **THEN** a mid exam and a final exam exist and no extra Credits were charged

#### Scenario: Exam does not gate
- **WHEN** a Learner fails the mid exam
- **THEN** the next Lesson stays unlocked

### Requirement: Objective coverage
Every Lesson plan objective SHALL have at least one test or exam item, and misconceptions SHOULD appear as distractors. Coverage MUST be a validator blocker on the publish of the exam document, not on Lesson publish.

#### Scenario: Uncovered objective
- **WHEN** an objective has no item
- **THEN** validation reports a coverage blocker and publishing the exam document is refused; Lesson publish is unaffected

### Requirement: Keys never reach the client early
Answer keys MUST NOT appear in `.duo`, in SSE ops, in tool results returned to the client, in the Slide bundle or in any client cache before the Learner submits. Publication validation MUST reject Slide HTML that embeds assignment content.

#### Scenario: Lesson checkpoint item streamed
- **WHEN** an `item.add` op for a Lesson checkpoint is streamed to the build view
- **THEN** the streamed op may show the stem and options and omits the key and rationale

#### Scenario: Course exam item streamed
- **WHEN** an `item.add` op for a Course mid or final exam is streamed
- **THEN** the stream and the build view carry only counts and metadata (kind, item type, objective count), never stem, options, key or rationale

#### Scenario: Key in scene text
- **WHEN** a scene's text contains the text of an item's correct option marked as key
- **THEN** coverage reports a blocker

### Requirement: Exam analytics events
The API SHALL send `studio_exam_built` (`course_id`, `kind`, `item_count`, `objective_coverage`), `studio_exam_started`, `studio_exam_submitted` (`kind`, `score_bucket`) and `studio_completion_badge_earned` (`course_id`) through the PostHog wrapper, never item text.

#### Scenario: Final exam submitted
- **WHEN** a Learner submits the final exam
- **THEN** PostHog receives `studio_exam_submitted` with a score bucket and no item text

### Requirement: Exam data backup and retention
Course exam documents and progress SHALL be stored beside `lesson_assignment_documents` and `lesson_assignment_progress`, join the nightly backup, export and erasure, and follow the Lesson test retention rules. Short-answer text follows the free-text retention of `knowledge-retention`.

#### Scenario: Erasure
- **WHEN** a Learner erases their account
- **THEN** their exam progress and free-text answers are deleted

### Requirement: Exam model testing and reliability
The Golden set SHALL include `studio_exam` cases checking objective coverage, a single correct key for single-choice items, distractors from misconceptions, and no key leakage. Cases with a wrong key or a leaked key MUST fail as critical. Short-answer grading MUST fail open to a self-check list as in `knowledge-retention`. A model timeout MUST NOT block Lesson publish: Lessons stay playable, the exam stage stays pending, a retry is queued, and the build is not marked complete until both exams are published.

#### Scenario: Wrong key
- **WHEN** an eval case has an item whose stored key is not the correct answer
- **THEN** the case fails as critical

#### Scenario: Exam build times out
- **WHEN** exam generation times out
- **THEN** Lessons are published and playable, the build view shows the exam stage as pending, a retry is queued and the build is not marked complete

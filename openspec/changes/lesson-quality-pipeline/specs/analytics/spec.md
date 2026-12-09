## ADDED Requirements

### Requirement: Lesson quality pipeline events
The client SHALL emit `outline_clarify_shown` {question_count} once per displayed clarification set; the API SHALL emit `outline_clarify_answered` {skipped} once per answer. The system SHALL also emit `lesson_length_changed` {course_id, from, to}, `lesson_estimate_shown` {course_id, lesson_length, credits, surface} and `review_question_answered` {lesson_id, source_lesson_id, correct}. `$ai_generation` SHALL add `lesson_length`, `plan_present` and `quality_warnings` (codes). Question ids, question text, answers and clarification text MUST NOT be sent to PostHog.

#### Scenario: Clarification answered
- **WHEN** a Learner answers a clarifying question
- **THEN** `outline_clarify_answered` carries only the skipped flag

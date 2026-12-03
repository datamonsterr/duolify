## ADDED Requirements

### Requirement: Course builder event catalogue
PostHog SHALL accept the following event catalogue only with internal Learner UUID, registered platform/app_version/source IDs and known session_id/course_id/lesson_id. Domain properties SHALL be opaque IDs, integer counts/revisions or closed enum IDs from this table; no free text SHALL be accepted. `event_id` SHALL identify a persisted transition for API terminal-event deduplication. Client observations SHALL NOT duplicate API transition outcomes.

| Event | Owner | Additional allowlisted properties |
|---|---|---|
| `builder_session_started` | API | session_id, schema_version |
| `builder_session_resumed` | client | session_id, session_revision, stage_id |
| `builder_stage_changed` | API | session_id, session_revision, from_stage_id, to_stage_id, event_id |
| `builder_answer_saved` | API | checkpoint_id, answer_revision, selected_count, event_id |
| `builder_checkpoint_edited` | API | checkpoint_id, answer_revision, stale_checkpoint_count, event_id |
| `builder_plan_requested` | API | plan_revision, brief_revision, lesson_count, event_id |
| `builder_plan_ready` | API | plan_revision, unit_count, lesson_count, event_id |
| `builder_plan_failed` | API | plan_revision, reason_id, event_id |
| `builder_course_created` | API | plan_revision, event_id |
| `builder_preview_ready` | API | plan_revision, version_id, version_number, slide_count, event_id |
| `builder_preview_failed` | API | job_id, reason_id, event_id |
| `builder_preview_opened` | client | version_id, version_number |
| `builder_revision_requested` | API | base_version_id, revision_request_id, chip_ids, event_id |
| `builder_revision_ready` | API | base_version_id, version_id, version_number, changed_slide_count, event_id |
| `builder_revision_failed` | API | base_version_id, revision_request_id, reason_id, event_id |
| `builder_revision_blocked` | API | base_version_id, reason_id, event_id |
| `builder_version_selected` | API | version_id, version_number, session_revision, event_id |
| `builder_approval_requested` | API | approval_id, quote_id, pricing_version, plan_revision, version_id, event_id |
| `builder_approval_succeeded` | API | approval_id, quote_id, plan_revision, version_id, event_id |
| `builder_approval_failed` | API | approval_id, reason_id, event_id |
| `builder_build_started` | API | approval_id, job_id, lesson_count, event_id |
| `builder_build_completed` | API | approval_id, job_id, completed_lesson_count, event_id |
| `builder_build_failed` | API | approval_id, job_id, completed_lesson_count, remaining_lesson_count, reason_id, event_id |
| `builder_limit_reached` | API | action_id, limit_id, retry_after_seconds, event_id |
| `builder_job_stopped` | API | job_id, completed_count, event_id |
| `builder_session_expired` | API | session_id, version_count, event_id |

`stage_id` SHALL be one of guided/details/plan_create/preview_refine. `chip_ids` SHALL contain only short/ex/simple/voice/quiz. `reason_id` SHALL be a registered ID for stale_revision, stale_plan, stale_version, busy, invalid_output, unsupported_schema, timeout, stopped, insufficient_credits, quote_expired, expired, limit, provider_unavailable, storage_failure or input_blocked. `limit_id` SHALL be one of session, learner_window, learner_day, platform_concurrency, platform_requests or platform_spend, identifying the configured limit that rejected the work, and `action_id` SHALL be plan, preview, revision or approve. `checkpoint_id` SHALL be a registered Brief field ID (topic, goal, include_topics, skip_topics, level, maths, viewing_conditions, language, duration, lesson_length, days_per_week, character_id or lesson_styles). `stale_checkpoint_count` SHALL count confirmations or plans an edit invalidated. `builder_revision_blocked` reports an input-guard refusal of revision feedback with reason_id input_blocked and no feedback text. `retry_after_seconds` SHALL be a count. No provider messages, titles, topic, answers, feedback, rationale, diffs, Character text, prompts, HTML, URLs or content hashes SHALL be added to events.

#### Scenario: Private refinement
- **WHEN** a Learner combines two refinement chips with free-text feedback
- **THEN** revision events contain registered chip IDs and version IDs only, with no feedback text or its contents

### Requirement: Builder analytics consent and usage accounting
All builder events and `$ai_generation` SHALL honor current opt-out and existing non-blocking wrappers. Provider attempts SHALL report actual token counts, cost units and latency counts with request/attempt/model/provider IDs and funding_mode ID platform or approval. Existing usage metric property names SHALL remain as defined by the AI reliability catalogue, with no prompt or completion capture. Free work SHALL NOT fabricate credits_reserved/settled/released; approval ledger events SHALL remain owned by the existing financial outbox. Analytics delivery SHALL NOT determine lifecycle correctness.

#### Scenario: Platform-funded fallback
- **WHEN** a permitted preview attempt uses a fallback model before Approve
- **THEN** opted-in usage reports actual attempt counts/cost with platform funding ID and no learner-spend event

#### Scenario: Opt-out and delivery failure
- **WHEN** the Learner opts out or PostHog becomes unavailable
- **THEN** opt-out suppresses and clears queued events, outages do not break builder requests, and persistent state remains authoritative

### Requirement: Builder analytics data backup and reliability
Event dedupe and financial outbox references SHALL be included in the builder Postgres/financial backup and retention inventory; they SHALL contain no learner content. Account erasure SHALL delete personal pending telemetry and request PostHog person deletion; restore tombstones SHALL prevent replay for erased Learners. Builder AI usage SHALL follow the Golden set, attempt/fallback/cost and promotion requirements in course-builder-chat; telemetry SHALL NOT enable an unqualified model or retain its input/output.

#### Scenario: Restored outcome
- **WHEN** a successful approval is replayed after restoring its outbox state
- **THEN** it produces neither a duplicate financial outcome nor analytics for an erased Learner

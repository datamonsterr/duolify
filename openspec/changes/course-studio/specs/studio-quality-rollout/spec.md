## ADDED Requirements

### Requirement: Judge criteria
The validator SHALL run an offline gate before rollout and a sampled production check, using one binary call per criterion on a different model family than the author model. Criteria MUST be clarity, accuracy, story coherence, character consistency and visual relevance (plus variety across Courses). A failed criterion is a gate failure offline and a warning in production. The offline gate MUST fail closed: a skipped or errored criterion counts as not passed. Only the sampled production check is fail-open.

#### Scenario: Judge on a different family
- **WHEN** the judge runs for a GLM-authored Lesson
- **THEN** it uses a model from another family and records provider and model

#### Scenario: Judge unavailable
- **WHEN** the judge call fails or times out
- **THEN** in production sampling the Lesson is not blocked, the check is recorded as skipped and an alert counts it
- **AND** in the offline eval gate the criterion counts as not passed and the gate fails

### Requirement: Human checklist page
For each built Course the system SHALL generate a checklist page from validator stages one to four, with a link to each scene at the flagged time. The page MUST be reachable by the owner and QA only.

#### Scenario: Flagged scene
- **WHEN** lint flags a scene
- **THEN** the checklist lists it with a link that opens the scene at the flagged time

#### Scenario: Not for learners
- **WHEN** a Learner opens a checklist URL for a Course they do not own
- **THEN** the API answers not found

### Requirement: Flag and A/B rollout
Studio authoring SHALL ship behind a flag and be A/B tested against the current HTML pipeline on the same briefs. The default MUST switch to Studio only when the judge score is at least the control's and the schema-valid rate is at least 98%.

#### Scenario: Criteria met
- **WHEN** the A/B report shows judge score at least control and schema-valid rate of 98% or more
- **THEN** the report marks the switch as allowed

#### Scenario: Criteria missed
- **WHEN** either criterion is missed
- **THEN** the flag default stays off

#### Scenario: Flag kill switch
- **WHEN** the flag is turned off
- **THEN** new builds use the HTML pipeline and existing Studio Courses keep playing

### Requirement: Quality metrics gates
Rollout SHALL report and enforce: judge score at least the current pipeline and at least 0.9 times the Claude-HTML baseline; cost per Lesson at most 1.2 times the current pipeline; lint blockers reaching Learners 0; layout overflow in shipped scenes 0; 7-day and 30-day Review accuracy not below control; time to first playable Lesson p50 at most 60 seconds.

#### Scenario: Blocker reaches a learner
- **WHEN** a published Lesson has a lint blocker
- **THEN** the release gate fails and an alert fires

### Requirement: Quality and rollout analytics events
The API SHALL send `studio_variant_assigned` (`variant`: `studio` or `html`, `flag_version`), `studio_judge_scored` (`criterion`, `pass`, `judge_family`) and `studio_checklist_opened` through the PostHog wrapper, never scene text. The A/B report MUST be computed from these events and `$ai_generation`.

#### Scenario: Variant recorded
- **WHEN** a build starts
- **THEN** PostHog receives `studio_variant_assigned` with the variant

### Requirement: Quality and rollout data backup and retention
Judge scores, checklist data and variant assignments SHALL be stored in Postgres per Course version, join the backup and erasure with the Course, and judge raw rationales MUST be kept at most 30 days.

#### Scenario: Rationale purge
- **WHEN** a judge rationale is older than 30 days
- **THEN** it is purged and the score remains

### Requirement: Quality model testing and reliability
The judge SHALL have its own Golden set cases with known good and known bad scenes and MUST agree with human labels on at least 85% of them. Same briefs MUST be used for both A/B arms. Judge drift, defined as a drop of 5 percentage points or more in agreement with owner labels between eval runs on the Golden set, MUST fail `mise run engine:eval`. Judge cost MUST be bounded per Lesson, and sampled production checks MUST have a rate cap.

#### Scenario: Judge disagrees with labels
- **WHEN** agreement with human labels is below 85%
- **THEN** the eval fails and the gate stays closed

#### Scenario: Judge cost cap
- **WHEN** the judge budget for a Lesson is exhausted
- **THEN** remaining criteria are skipped and recorded, and the offline gate treats them as not passed

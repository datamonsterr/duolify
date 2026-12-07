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
Rollout SHALL report and enforce: judge score at least the current pipeline on the same briefs and at least 0.9 times the Claude-HTML baseline; the render check and the screenshot judge pass; cost per Lesson at most USD 0.02; lint blockers reaching Learners 0; layout overflow in shipped scenes 0; 7-day and 30-day Review accuracy not below control; time to first playable Lesson p50 at most 120 seconds. The cost and latency limits are provisional (owner decision 2026-12-08, authoring mode (c)) and MUST be revisited before the M6 default switch; the quality limits are not relaxed.

#### Scenario: Cheap but worse fails
- **WHEN** a Studio eval run costs USD 0.015 per Lesson but its judge score is below the HTML pipeline on the same briefs
- **THEN** the gate fails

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

### Requirement: Screenshot judge
The judge SHALL score rendered output, not only text: it receives headless screenshots of each Slide at its key timeline points plus the narration transcript. It MUST make one binary call per criterion, on a model family different from the generator, calibrated on owner-labelled anchors (kappa at least 0.6, ADR 0027). Criteria: accuracy, depth, logical flow, visual relevance and element layout (the TheoremExplainBench dimensions), the teaching-core criteria and style consistency with the Course Style Lock. Render-check and rule-check failures are blockers before the judge runs.

#### Scenario: Visual defect the text judge missed
- **WHEN** a Slide's chart title names two series but the screenshot shows one
- **THEN** the visual relevance criterion fails with the Slide reference

### Requirement: Golden set v1
Golden set v1 SHALL hold about 100 cases scored on rendered output: 60 single-Lesson briefs (6 domains x 2 levels x the Style Packs that fit, each with must-have elements, forbidden content, key facts with sources and expected test objectives), 8 multi-Lesson Courses of 4 Lessons (Style Lock, glossary and notation consistency, recipe reuse), 12 steering cases (future Lessons only) and 20 hard cases (long LaTeX, a 12-node system diagram, a dense table, a 4-series chart, a title that invites a chart-title mismatch, mixed-language terms, right-to-left text, small-phone layout). Each case reports: schema valid (first and after fixes), render checks, rule checks, screenshot judge, knowledge transfer (a student model answers the Lesson test from transcript and screenshots, against a no-Lesson baseline) and cost, tool calls and time to first Lesson. Rows follow the existing eval rules (Hugging Face golden rows, pinned datasets). 10 to 20 topics from TheoremExplainBench or Code2Video MMMC MAY run as an outside check; their content is not copied into the set.

#### Scenario: Lesson N does not drop
- **WHEN** a multi-Lesson case runs
- **THEN** the judge score of Lesson 4 is not lower than Lesson 1 beyond the drift threshold, and the case fails otherwise

#### Scenario: Knowledge transfer
- **WHEN** the student model answers the Lesson test with and without the Lesson
- **THEN** the report records both scores and the gain

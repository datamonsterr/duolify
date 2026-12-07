## ADDED Requirements

### Requirement: Op stream over SSE
The API SHALL stream ops of a building Course to its owner over SSE, resumable from a sequence number, and MUST send only ops the owner is authorized to see. The stream MUST NOT carry prompts, answer keys or other Learners' data.

#### Scenario: Resume after disconnect
- **WHEN** the client reconnects with the last sequence number it applied
- **THEN** the stream resumes at the next op with no gap and no duplicate

#### Scenario: Foreign course stream
- **WHEN** a Learner opens the stream of another Learner's Course
- **THEN** the API answers not found

### Requirement: Build view
The client SHALL show a stage list (Plan, Story, Lesson n of N, Exams, Checks), a live scene canvas rendered with the same runtime as the player, and a collapsible panel of plain-language lines derived from ops by the message catalogue ("Added a bar chart: water vs ice density"). It MUST NOT show raw prompts. The build view MUST be free of extra Credits.

#### Scenario: Element lands
- **WHEN** an `element.add` op arrives
- **THEN** the canvas shows the element and the panel adds a plain-language line

#### Scenario: No extra charge
- **WHEN** a Learner watches a build
- **THEN** no Credits are reserved or settled for the view

### Requirement: Play while building
A Learner SHALL be able to play any finished Lesson while later Lessons build, and MUST be able to Stop. Stop MUST keep finished Lessons and follow the existing Credits reserve and settle rules.

#### Scenario: Play Lesson 1 early
- **WHEN** Lesson 1 is finished and Lesson 8 is still building
- **THEN** the Learner can play Lesson 1 and the build continues

#### Scenario: Stop
- **WHEN** the Learner stops a build
- **THEN** finished Lessons stay playable, unfinished work is discarded and unused Credits are released

### Requirement: Failed lesson fallback
A Lesson that fails validation after retries SHALL show "Rebuilding lesson n" and then use a simpler layout set from layout defaults. The Learner MUST never see a blank Slide.

#### Scenario: Lesson fails checks
- **WHEN** Lesson 3 fails blockers after the retry limit
- **THEN** the view shows "Rebuilding lesson 3" and the Lesson ships with default layouts that pass validation

### Requirement: Build view e2e exit gate
The end-to-end flow brief, watch, play Lesson 1 before Lesson 8 completes SHALL pass in CI. The time-to-first-playable p50 gate lives in `studio-tools` model testing and reliability and is measured over eval runs and telemetry, not in this test.

#### Scenario: Brief to playable
- **WHEN** the e2e test submits a brief
- **THEN** Lesson 1 is playable while a later Lesson is still building

### Requirement: Build view analytics events
The client and API SHALL send `studio_build_started`, `studio_build_stage_changed` (`stage`), `studio_build_viewed` (`seconds_watched_bucket`), `studio_lesson_played_during_build`, `studio_build_stopped` (`lessons_finished`) and `studio_build_completed` (`duration_ms`, `fallback_count`) with `course_id`, never text.

#### Scenario: Stopped build
- **WHEN** a Learner stops a build
- **THEN** PostHog receives `studio_build_stopped` with the finished-Lesson count

### Requirement: Build view data backup and retention
Stream cursors MAY be kept in Redis for 24 hours. Durable build state is the op log and Course data, which follow the backup, export and erasure rules of `studio-tools`. The plain-language panel text MUST be derived on the fly and not stored.

#### Scenario: Cursor expiry
- **WHEN** a cursor is older than 24 hours
- **THEN** the client resumes from the op log by sequence number

### Requirement: Build view model testing and reliability
The message catalogue lines SHALL be deterministic templates, not model output. The stream MUST survive an agent timeout by showing the fallback path, and the e2e suite MUST include a model timeout case and an SSE drop case. Any model call behind a build keeps the `studio-tools` eval thresholds.

#### Scenario: Agent timeout mid-build
- **WHEN** the model times out during Lesson 2
- **THEN** the view shows the rebuild state, then the fallback Lesson, and the stream stays connected

## ADDED Requirements

### Requirement: Four-stage authoritative builder lifecycle
The Course builder SHALL expose Guided questions, Details, Plan & create, and Preview & refine. The API SHALL enforce the state diagram and guards in `design.md`, persist each accepted transition with increasing session revision, and reject unauthorized, busy or stale mutations before provider calls or reservations. Only an explicit Create action SHALL save the Course and enrollment once; only successful Approve SHALL start remaining-Lesson generation. Reads and SSE SHALL NOT finalize work.

#### Scenario: Create and resume
- **WHEN** a Learner confirms Create on the saved current plan and reloads during first-preview generation
- **THEN** the same Course, enrollment, job and stage resume with no duplicate work or learner charge

#### Scenario: Stale second device
- **WHEN** another device edits the session before a mutation using the prior revision
- **THEN** the mutation conflicts and the canonical session can be reloaded without losing the newer answers

### Requirement: Guided answers and editable Checkpoints
The builder SHALL collect topic, single-choice purpose, multi-select focus and separate exclusions, then schedule, Lesson length, Character and styles. Native accessible input blocks SHALL collapse into receipts. Checkpoints SHALL show grouped done/now/next states, counts and stale dependencies consistently in chat, desktop panel and mobile sheet. Edits SHALL retain still-valid later answers and invalidate dependent confirmation and outputs.

#### Scenario: Upstream edit
- **WHEN** the Learner edits duration through a receipt or Checkpoint
- **THEN** the input reopens, the estimate updates and the dependent plan is marked for re-check rather than silently confirmed

### Requirement: Brief v2 and legacy hash compatibility
New confirmed briefs SHALL use schema v2 and the field definitions, canonicalization and legacy serialization policy in `design.md`: duration `2w|1m|3m|ongoing`, days_per_week integer 1–7, lesson_length `3|5|10`, required nullable character_id and unique lesson_styles drawn from stories/quiz/hands/visual. Existing fields and include/skip separation SHALL survive client/API/proto/Engine/storage/export round trips. Absent schema version SHALL mean v1, with original canonical bytes and hash unchanged; immutable old rows SHALL NOT be backfilled. Editing v1 SHALL create a separately confirmed v2 revision.

#### Scenario: Legacy confirmed hash
- **WHEN** a stored v1 brief with empty or non-ASCII fields is verified after migration
- **THEN** its hash and consent remain valid using the old serialization and no new default fields enter its canonical bytes

#### Scenario: Explicit no guide
- **WHEN** a v2 brief confirms character_id null
- **THEN** plain narration is used, while legacy absent selection continues to resolve the Default cast and v2 omission is rejected

### Requirement: Schedule-sized plan and bounded ongoing horizon
The system SHALL use `max(6, round(weeks * days_per_week * 0.9))` with positive halves rounded upward, one month equal to four weeks and ongoing equal to an initial eight-week horizon. The API SHALL return a policy version and authoritative estimate and require the full outline to match it exactly. The plan SHALL preserve goals, focus and exclusions, stable IDs and Lesson goals and include a concise expandable rationale. Ongoing automatic expansion SHALL remain out of scope.

#### Scenario: One month at four days
- **WHEN** the confirmed schedule is 1m and four days per week
- **THEN** both displayed estimate and full generated outline contain 14 Lessons

#### Scenario: Boundaries and ongoing
- **WHEN** schedules are 2w/1 day, ongoing/7 days and 3m/7 days
- **THEN** the respective plans have 6, 50 and 76 Lessons rather than an unbounded ongoing Course

### Requirement: Versioned typed blocks and allowlisted actions
Every builder turn SHALL conform to the versioned envelope, exact 13-type catalogue, payload fields, action allowlist and bounds in `design.md`. Types SHALL be text.rich, ask.single, ask.multi, ask.scale, ask.character, ask.receipt, plan, progress.live, confirm.credits, preview.lesson, preview.diff, status.error and checkpoint. No alignment-example type SHALL be added. There SHALL be at most one active answer/confirmation input per turn. The API SHALL own lifecycle blocks and validate Engine suggestions; the client SHALL NOT infer controls from prose. Unsupported schema/payload versions SHALL fail safely with refresh/update recovery and no executable unknown actions.

#### Scenario: Unknown payload
- **WHEN** a client receives an unsupported block or action
- **THEN** it renders a safe unsupported-response message and cannot submit the unknown action

#### Scenario: Unsafe rich text
- **WHEN** an Engine response includes executable HTML, duplicate IDs or a second active question
- **THEN** validation rejects it within bounded repair/fallback rather than rendering it

### Requirement: Responsive accessible builder presentation
The builder SHALL implement the S04 Desktop/Responses/Mobile layouts with 760px maximum chat column, 36px avatar and 12px gap, shared bubble/block alignment, 18px turn spacing, 8px block spacing and 620px maximum blocks. Desktop SHALL provide a four-stage header and collapsible Checkpoints/Preview panels; mobile SHALL provide the progress strip and two-tab bottom sheet. Keyboard, screen readers, RTL, dark theme, safe areas and sheet focus restoration SHALL work. Multi-select SHALL show checkmarks and selection count; single choice SHALL submit immediately.

#### Scenario: Mobile sheet
- **WHEN** a keyboard or screen-reader user opens Preview from the progress strip and dismisses the sheet
- **THEN** tabs expose selection, focus stays within the open sheet and returns to the trigger after dismissal

### Requirement: Inline Character selection
The builder SHALL allow owned Character selection, inline free creation and explicit plain narration. Saving a new Character SHALL select it without leaving the builder; cancel SHALL preserve the brief. Generation SHALL pin an approved owned version, preserve safety boundaries and record a safe fallback for an unavailable selected Character. Explicit null SHALL remain plain narration rather than invoke Default cast.

#### Scenario: Create guide inline
- **WHEN** a Learner saves a valid Character in the inline flow
- **THEN** its ID is selected and the confirmed brief and subsequent job snapshot preserve the approved version

### Requirement: Free Create and complete first preview
Planning, Create course, first-preview generation and playback SHALL be platform-funded with no learner Credit reservation or deduction. Create SHALL bind the current confirmed plan, persist one Course with its outline/enrollment and enqueue only Lesson 1. A ready preview SHALL contain a complete validated Motion HTML Lesson, Lesson test and retry pool. Stop/failure SHALL retain validated checkpoints for retry, without offering partial “Keep 3 slides” or partial approval. Progress SHALL report real durable work, not simulated per-Slide completion.

#### Scenario: Zero balance
- **WHEN** a Learner with zero Credits creates a Course and previews Lesson 1 within free limits
- **THEN** it succeeds without learner reservation and no remaining-Lesson job starts

#### Scenario: First Lesson fails
- **WHEN** generation stops after three saved Slides
- **THEN** the failed Lesson offers retry only and cannot become an approvable three-Slide Lesson

### Requirement: Immutable preview revisions and explicit version selection
Each revision SHALL name an owned current-plan base version and idempotency key, append an immutable complete version with structured artifact-backed diff, and leave all earlier manifests, Slides, tests, retry pools and Cast snapshots unchanged. Stale bases SHALL conflict; failed or stopped revisions SHALL preserve the previous usable head and selection. Any ready current-plan version SHALL remain selectable after reload, with playback reset to its saved manifest. Preview playback SHALL NOT award XP, Streaks, test passes or Lesson completion. “Warmer voice” SHALL change narration style text only, without synthesized audio or voice consent.

#### Scenario: v1 and v3
- **WHEN** a Learner produces v3 and switches back to v1
- **THEN** the original v1 bytes and tests play, v3 remains available and approval names the explicit selected version

#### Scenario: Duplicate revision
- **WHEN** the same revision request is delivered twice
- **THEN** it produces one new version and consumes one request attempt rather than overwriting its base

### Requirement: Editing details after creation
Before approval, changing details SHALL create a new confirmed brief and plan revision within the same Course and mark prior-plan previews stale. The builder SHALL preserve history and valid answers, re-check dependencies and generate a complete preview of the new plan after confirmation. Old previews SHALL remain inspectable but unapprovable. Approved Courses SHALL use existing Course steering outside this builder-edit scope.

#### Scenario: Change focus after v2
- **WHEN** the Learner changes focus after creating the Course and preview v2
- **THEN** a new plan revision stays in that Course, v1/v2 are stale, and approval is disabled until a current-plan preview is ready

### Requirement: Explicit selected-version approval and charging
Approve SHALL bind the explicitly selected complete current-plan version, plan revision, expected session revision and fresh immutable quote to the existing configured creation reservation price. Choosing an older nonstale version SHALL be valid. Reservation, approved snapshot and build intent SHALL commit atomically and idempotently. Stale concurrent approval, insufficient balance or expired quote SHALL start no remaining build and reserve nothing. Approval SHALL NOT silently switch to the newest preview. E12 sign-off on free-until-Approve, numeric platform budgets and partial-build settlement/refund terms SHALL remain an OPEN QUESTION and gate production funding until recorded.

#### Scenario: Concurrent approval
- **WHEN** a second device changes selection or plan before the first device approves
- **THEN** the first request conflicts before spending and requires review of the canonical current state

#### Scenario: Duplicate Approve
- **WHEN** an accepted approval is retried with its original idempotency key
- **THEN** it returns the same snapshot and reservation with no second charge or build

### Requirement: Prebuild after approval while access stays gated
After successful Approve, the selected version SHALL become Lesson 1 and durable jobs SHALL prebuild remaining Lessons from the approved snapshot. Build order SHALL be bounded and retryable; completed Lessons SHALL NOT be regenerated on retry. Prebuilding SHALL NOT unlock Lessons or award completion: access to Lesson N+1 SHALL require the recorded pass of Lesson N. Existing steering SHALL prevent serving outdated unstarted prebuilt content without mutating completed or immutable approved history. One approval ceiling SHALL cover the build; no automatic per-Lesson reservations or top-ups SHALL occur. Undelivered reserved amounts SHALL be released on terminal failure; precise partial-build settlement/refund terms SHALL require the unresolved E12 sign-off before production enablement.

#### Scenario: Prebuilt locked Lesson
- **WHEN** Lesson 2 is built and the Learner has not passed Lesson 1
- **THEN** learner playback/test access to Lesson 2 is refused even though the authorized worker already stored its content

#### Scenario: Restart remaining build
- **WHEN** a worker restarts after completing Lesson 2 but before completing Lesson 3
- **THEN** validated Lesson 2 is reused and only unfinished work resumes within the approved funding terms

### Requirement: Distributed free-usage and revision limits
The API SHALL enforce configured finite revision-attempt, learner request/session, platform request/USD and concurrency limits before provider work, as defined in `design.md`. Atomic counters/budget reservations SHALL survive multiple replicas, restarts and Redis loss. Duplicate requests SHALL NOT consume twice; failed provider attempts SHALL count against bounded attempts. Missing or invalid configuration SHALL disable provider work. Limit rejection SHALL retain all saved versions and expose a structured reason and actionable retry timing without charging the Learner.

#### Scenario: Two replicas at the revision limit
- **WHEN** concurrent requests compete for the last allowed revision attempt
- **THEN** at most one starts provider work and the rejected request can still open existing versions

### Requirement: Builder data backup, retention and erasure
The system SHALL implement the `design.md` data inventory: Postgres sessions/answers/turns/feedback/Checkpoints/brief and plan revisions/version/diff/Cast/job/approval references in encrypted nightly general dumps (14 days), protected checksum-pinned object copies, owner export and classified anonymization. Unapproved sessions, created Courses and previews SHALL expire after 30 days of Learner inactivity without an extra deletion grace or background-job extension. Approved Course data SHALL follow Course lifetime and deletion grace; account erasure SHALL cancel jobs and erase personal rows/objects immediately through durable purge, preserving only pseudonymous seven-year financial history (35-day financial backups). Restore SHALL apply erasure tombstones and expiry before serving; no deleted data SHALL be resurrected. Redis/local caches SHALL be disposable. Implementation SHALL update `docs/data-inventory.md`, privacy and restore coverage together.

#### Scenario: Abandoned created Course
- **WHEN** a created builder Course remains unapproved for 30 days without Learner activity
- **THEN** reads and late job publication are refused and its sessions, previews, feedback, checkpoints and unshared objects are purged

#### Scenario: Restore versions and deletion
- **WHEN** a synthetic backup with v1/v3, a pending build and an erased account is restored
- **THEN** surviving manifests and Cast hashes resolve, the erased account remains absent, expiry runs and replay does not duplicate approval charges

### Requirement: Builder PostHog analytics
The client and API SHALL emit only events/properties in the builder `analytics` delta, use authenticated UUID/common properties, honor current opt-out and deduplicate terminal results by persisted transition ID. All properties SHALL be IDs, counts or registered enum/reason IDs; learner text, prompts, answers, feedback, rationale, Character content, HTML and provider errors SHALL be excluded. Every provider attempt SHALL report content-free actual usage, including platform-funded attempts, without fabricating learner financial events. Analytics failure SHALL NOT affect lifecycle or recovery.

#### Scenario: Private opted-out revision
- **WHEN** an opted-out Learner submits feedback and generates a new preview
- **THEN** no builder or AI PostHog event is sent and persisted state still completes normally

### Requirement: Builder model testing and reliability
Planning and revisions SHALL have published pinned Hugging Face Golden set cases and production-processor fixtures covering the matrix in `design.md`. All critical schema, estimate, hash, immutability, privacy, funding and gating checks SHALL score 1.00; task thresholds SHALL be recorded in `evals/thresholds.toml` with builder planning/revision at 1.00. Subsequent AI changes SHALL pass `mise run engine:eval`; live release SHALL require final-fingerprint promotion evidence under ADR 0019. Model attempts SHALL obey configured input/output, USD, per-call and end-to-end deadlines, at most one repair/retry and one evaluated fallback within the smaller configured budget. Terminal failure SHALL preserve answers/prior valid versions/completed Lessons as appropriate and expose explicit recovery; invalid output SHALL never publish. Missing promotion SHALL leave deterministic entry and stored-content playback usable. No live evidence or dataset publication SHALL be fabricated in CB01.

#### Scenario: Malformed primary and exhausted budget
- **WHEN** primary planning or revision output fails validation and no budget remains
- **THEN** no fallback starts, no invalid version publishes and saved inputs or the prior valid preview remain available

#### Scenario: Acceptance gates
- **WHEN** the later implementation is qualified
- **THEN** e2e → integration → unit → implementation tests cover the task inventory, mock full-stack runs pass and live runs explicitly skip only missing credentials rather than hiding configured failures

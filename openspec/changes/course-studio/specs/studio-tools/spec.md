## ADDED Requirements

### Requirement: Studio tool catalogue
The Studio SHALL expose typed tools in these groups: read and discover (`catalog.search`, `catalog.get`, `course.get`, `plan.get`, `cast.list`, `preview.render`, `validate`), course and story (`course.set_theme`, `cast.assign`, `story.set`, `lesson.create`, `lesson.reorder`, `lesson.remove`), scene building (`scene.add`, `scene.update`, `scene.remove`, `scene.move`, `element.add` (text or widget: chart, diagram, equation, code, table, counter, icon, `image` from the asset library, callout), `element.update`, `element.remove`, `chart.add`, `diagram.add`, `character.place`, `dialog.say`, `narrate`, `animate`, `camera`, `transition.set`, `sfx.add`, `checkpoint.add`) and lifecycle (`build.stage`, `ops.undo`, `ops.diff`, `publish`). Each tool MUST have a JSON Schema with closed enums and length caps.

#### Scenario: Out-of-vocabulary argument
- **WHEN** a call passes a value outside the closed enum or over a cap
- **THEN** the call is rejected with the offending path and nothing is appended to the op log

#### Scenario: Catalogue is compact
- **WHEN** `catalog.search` returns presets
- **THEN** each entry has id, one-line purpose, slots and variants, and no markup

### Requirement: Op log
Every write tool SHALL append one op to a per-Course append-only log with a per-Course sequence number, tool, arguments, changed paths, actor and idempotency key. The scene document at any sequence number MUST equal the fold of ops up to it. Undo MUST append an inverse op.

#### Scenario: Replay
- **WHEN** the ops of a Course are folded from sequence 1
- **THEN** the result equals the stored scene document

#### Scenario: Undo
- **WHEN** `ops.undo` targets an op
- **THEN** an inverse op is appended and the original op stays in the log

#### Scenario: Played lesson frozen
- **WHEN** a write targets a Lesson the Learner has played
- **THEN** the call is refused and the document is unchanged

### Requirement: Tool authorization and idempotency
The API SHALL authorize every call server-side: a Learner MAY touch only their own Course or Course copy. Every write call MUST carry an idempotency key, and a repeated key MUST return the first result without appending an op.

#### Scenario: Foreign course
- **WHEN** a call targets a Course owned by another Learner
- **THEN** it is refused as not found and no op is appended

#### Scenario: Retried call
- **WHEN** the same idempotency key is sent twice
- **THEN** one op exists and both calls return the same result

### Requirement: Self-correct results
Every write result SHALL return the changed paths and any lint warnings, so the agent can correct itself in the same loop.

#### Scenario: Overflow warning
- **WHEN** a text element exceeds the word limit of its region
- **THEN** the result carries a lint warning with the path and the limit

### Requirement: Agent loop budgets
The Studio agent loop SHALL have a hard cap on tool calls and tokens per Lesson. On reaching a cap it MUST run `validate` and fill remaining gaps from layout defaults instead of stopping with an empty scene. The loop MUST use the authoring mode chosen by the M0 spike (single-shot structured output or tool loop) and MUST keep the tool catalogue in both modes.

#### Scenario: Cap reached
- **WHEN** the tool-call cap is reached before all scenes exist
- **THEN** missing scenes use layout defaults and the Lesson still passes validation

### Requirement: Validator stages one to three
`validate` SHALL run, cheapest first, schema (documents and ids at pinned versions), lint (words per region, at most 40 visible words per Slide per ADR 0027, dialog length, at least one visual or character per scene, cues exist, no overflow or overlap from `preview.render`, contrast, duration band, hook-explain-example-check-summary) and coverage (every Lesson plan key point in at least one scene, misconceptions used as distractors, no answer key in scene text). From M4, stage 3 MUST also enforce objective coverage from `studio-exams` (every objective has at least one test or exam item); before M4 that check is absent from `validate`. Blockers MUST stop `publish`; warnings MUST appear in the report.

#### Scenario: Blocker stops publish
- **WHEN** a scene overflows its region
- **THEN** `publish` is refused and the report names the scene path

#### Scenario: Missing key point
- **WHEN** a Lesson plan key point appears in no scene
- **THEN** coverage reports a blocker naming the key point

### Requirement: Studio tools analytics events
The engine and API SHALL send `studio_tool_called` (`course_id`, `lesson_id`, `tool`, `ok`, `error_code`, `duration_ms`), `studio_lesson_built` (`course_id`, `lesson_id`, `tool_calls`, `tokens`, `self_corrections`, `fallback_used`, `valid_first_pass`, `duration_ms`) and `$ai_generation` through the PostHog wrapper, never prompts or scene text.

#### Scenario: Lesson built
- **WHEN** a Lesson finishes building
- **THEN** PostHog receives `studio_lesson_built` with counts and no text

### Requirement: Studio tools data backup and retention
The op log SHALL live in Postgres, join the nightly backup, export and erasure, and be deleted with the Course. Op arguments that hold Learner steering text MUST follow the `course-steering` retention rules. Preview frames from `preview.render` MUST NOT be stored.

#### Scenario: Course deleted
- **WHEN** a Course is deleted
- **THEN** its op log is deleted with it

### Requirement: Studio tools model testing and reliability
The Golden set SHALL include tool-use cases (`studio_build`, `studio_selfcorrect`) over the 20 brief cases. Tool calls per Lesson p95 MUST be at most 60, tool errors MUST be recoverable in the same loop in at least 90% of cases, time to first playable Lesson p50 MUST be at most 60 seconds, and a model timeout MUST fall back to layout defaults. Thresholds MUST fail `mise run engine:eval`.

#### Scenario: Tool-call budget exceeded in eval
- **WHEN** p95 tool calls per Lesson exceeds 60 in an eval run
- **THEN** the eval fails

#### Scenario: Unstable tool calling
- **WHEN** the model returns malformed tool arguments three times in a row
- **THEN** the loop falls back to layout defaults for the scene and records `fallback_used`

## ADDED Requirements

### Requirement: Scene document schema v1
A Course version SHALL be authored as a `.duo` scene document with `schema` equal to `duolify.studio/course@1`, stored as JSON. Every value MUST be a registry id at a pinned version, a closed enum, typed data, or text within its length cap. A document MUST NOT contain markup, CSS, URLs or script. Exam and assignment content MUST NOT appear in the document; scenes hold only `checkpoint` anchors and `exams` pointers (ADR 0029).

#### Scenario: Valid document
- **WHEN** a document with registry ids at pinned versions, enum values and capped text is validated
- **THEN** schema validation passes

#### Scenario: Markup in text
- **WHEN** a text value contains `<`, a URL or a style declaration
- **THEN** validation fails with the JSON path of the value

#### Scenario: Unknown or unpinned id
- **WHEN** a scene references `bg:lab` without a version, or an id absent from the registry
- **THEN** validation fails with the JSON path of the reference

#### Scenario: Exam content in a scene
- **WHEN** a scene carries a question, an option or an answer key
- **THEN** validation fails and nothing is stored

### Requirement: Preset registry v1
The registry SHALL be versioned and stored in the repository. v1 MUST contain at least 4 themes, 16 backgrounds, the Default cast plus Learner Characters on the ADR 0010 rig, 12 layouts, the visual widgets (bar, line, pie, scatter and area charts, flow, tree, cycle, venn and sequence diagrams, equation, code block with line focus, table, number counter, icon set, `image` (asset-library reference, no generation), callout, progress), about 24 animation presets in the enter, emphasis, exit and motion families, 8 transitions, camera moves, 8 sound effects and 6 storyline templates. Each preset MUST have a fixture scene and a screenshot baseline. Theme palettes MUST come from `docs/design` tokens only.

#### Scenario: Preset without fixture
- **WHEN** a preset is added without a fixture scene or screenshot baseline
- **THEN** the registry check fails and the pull request cannot merge

#### Scenario: Minimum counts
- **WHEN** the registry check runs
- **THEN** it fails if any kind has fewer presets than the v1 minimum

#### Scenario: Pinned versions survive updates
- **WHEN** a preset gets a new version
- **THEN** documents pinned to the old version still compile with the old version

### Requirement: Deterministic trusted compiler
The compiler SHALL turn one scene into one Motion HTML Slide and one Slide manifest entry, and MUST produce identical bytes for identical input and registry versions. It MUST run in trusted code, never in a model, and its output MUST play in the existing player, sandbox and publication path without change. The Slide manifest MUST NOT carry assignments.

#### Scenario: Byte-stable fixture course
- **WHEN** the fixture course is compiled twice, on different days and machines
- **THEN** every output file is byte-identical and the content-addressed keys match

#### Scenario: Plays in the existing player
- **WHEN** the compiled fixture course is loaded in the lesson player
- **THEN** it plays, pauses, seeks and ends through the unchanged `postMessage` protocol

#### Scenario: Unresolvable reference
- **WHEN** the compiler meets a reference that validation would have rejected
- **THEN** it refuses to emit output and returns the path

### Requirement: Narration-relative timeline cues
Scene timelines SHALL support the cues `d<n>.start`, `d<n>.end` and `d<n>.word:<w>` relative to narration, and the compiler MUST lower animation, camera and transition steps to the `knowledge-retention` timeline runtime (KR-1, #444). The change MUST extend that runtime and MUST NOT add a second one. A cue that cannot resolve MUST fall back to the start of its dialog line and raise a lint warning.

#### Scenario: Word cue
- **WHEN** a `highlight` step is set at `d2.word:numbers` and alignment contains that word
- **THEN** the highlight starts at that word's time

#### Scenario: Missing word
- **WHEN** the word is absent from the alignment
- **THEN** the step starts with the dialog line and validation reports a warning

#### Scenario: Seek and reduced motion
- **WHEN** the Learner seeks back past a cue-timed step or enables reduced motion
- **THEN** the step state follows the KR-1 runtime rules

### Requirement: Screenshot tests
Every preset and every layout fixture SHALL have a screenshot test run through `mise run qa:run`, and a compiled fixture course MUST pass a layout check with zero overflow and zero overlap.

#### Scenario: Baseline drift
- **WHEN** a compiled fixture differs from its baseline beyond the threshold
- **THEN** the test fails

### Requirement: Scene format analytics events
The API SHALL send through its consent-aware PostHog wrapper `studio_scene_compiled` (`course_id`, `lesson_id`, `scene_count`, `schema_version`, `registry_version`, `duration_ms`) and `studio_compile_failed` (`course_id`, `reason_code`), never text from scenes.

#### Scenario: Compile succeeds
- **WHEN** a Lesson compiles
- **THEN** PostHog receives `studio_scene_compiled` without scene text

### Requirement: Scene format data backup and retention
Scene documents SHALL be stored in Postgres per Course version and joined with the compiled Slide bundle in object storage. They MUST join the nightly backup, export and erasure with Course data, and MUST be deleted with the Course. Registry presets are repository content, not learner data.

#### Scenario: Erasure
- **WHEN** a Learner erases their account
- **THEN** their Course scene documents are deleted with their Courses

#### Scenario: Restore
- **WHEN** the database is restored from backup
- **THEN** every Course version recompiles to the same bytes it had before

### Requirement: Scene format model testing and reliability
The Golden set SHALL contain at least 20 brief cases for `.duo` generation. The schema-valid rate on first full pass MUST be at least 95% and at least 99% after self-correct. A failed validation MUST fall back to the layout defaults for the failing scene, a Lesson MUST have a token and tool-call budget, and cost per Lesson MUST NOT exceed the current GLM HTML pipeline by more than 20%. Failing the thresholds MUST fail `mise run engine:eval`.

#### Scenario: Threshold missed
- **WHEN** the schema-valid rate on first pass is below 95%
- **THEN** the eval fails and the pull request cannot merge

#### Scenario: Provider timeout
- **WHEN** the model call times out
- **THEN** the loop retries once, then falls back to layout defaults and records the fallback

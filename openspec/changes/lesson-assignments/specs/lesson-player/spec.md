## MODIFIED Requirements

### Requirement: Slide format and manifest
Each Slide MUST be one self-contained Motion HTML document (HTML, CSS, JS) that plays a few seconds. A Lesson MUST have a Slide manifest listing Slides in order with `slide_id`, `duration_ms`, asset URLs, checkpoints and narration fields (`narration_text`, `narration_status`, `audio_url` and `alignment_url` when status is `ready`). Checkpoints are timing markers only. The Slide manifest and every Slide document MUST NOT contain Lesson assignment content: no assignment prompts, choices, answer keys, explanations, rubrics, grading logic or the Lesson assignment document. The Engine and API MUST validate Slide HTML before it is stored.

#### Scenario: Valid Lesson stored
- **WHEN** the Engine returns a Lesson
- **THEN** the API stores each Slide in object storage, writes the Slide manifest, and stores the Lesson assignment document separately in Postgres

#### Scenario: Invalid Slide HTML
- **WHEN** a Slide references an external network origin other than the asset origin
- **THEN** validation fails and the Slide is regenerated or the job fails

## ADDED Requirements

### Requirement: Lesson assignment document
Every Lesson SHALL have one Lesson assignment document, a versioned JSON document stored apart from the Slide bundle, that lists every mid-lesson and end-of-lesson assignment. It MUST contain `lesson_id`, `version`, `manifest_version` and `entries`. Each entry MUST contain `id` (unique in the document), `kind` (`mid` or `end`), `slide_id`, `slide_index`, exactly one of `at_ms` (milliseconds on that Slide's clock, from 0 to below its `duration_ms`) or `at_slide_end: true`, and `payload_ref`; a `mid` entry MUST also contain `skippable`. `end` entries are the Lesson test and MUST be anchored at the end of the last Slide. `slide_id` and `slide_index` MUST resolve to the same Slide of the manifest version named by `manifest_version`. A document version MUST be immutable once stored. The document and payloads sent to the client MUST NOT contain answer keys, explanations or rubrics before the Learner submits an answer to that entry.

#### Scenario: Valid document stored
- **WHEN** a generated Lesson has two mid entries and a Lesson test
- **THEN** the API stores a document with three entries anchored to manifest Slides, the `end` entry at the last Slide's end

#### Scenario: Anchor does not resolve
- **WHEN** an entry names a `slide_id` that is not in the manifest version, or an `at_ms` at or beyond that Slide's `duration_ms`
- **THEN** validation fails and the Lesson is repaired or the job fails; no partial document is published

#### Scenario: Client projection
- **WHEN** the client loads the document and an entry payload
- **THEN** it receives anchors, prompts and choices but no `answer_index`, explanation or rubric

### Requirement: Separate authorized assignment load
The client SHALL load the Lesson assignment document and each entry payload through API requests separate from the Slide manifest and Slide requests. The API MUST authorize these requests against Postgres exactly as it authorizes the manifest, never from a cache, and MUST answer an unauthorized or unenrolled request with 404. The in-process manifest cache MUST NOT hold the document or payloads. Answers MUST be submitted to the API, which MUST grade them server-side and return the result, correction and explanation only after submission.

#### Scenario: Unenrolled Learner
- **WHEN** a Learner who is not enrolled requests the document of a Lesson another Learner just opened
- **THEN** the API returns 404 and no entry, anchor or payload

#### Scenario: Manifest has no assignments
- **WHEN** the client reads the Slide manifest
- **THEN** the response contains no assignment entries or payloads, and the player requests the document separately

### Requirement: Slides never embed assignments
Publication validation SHALL reject a Slide that embeds assignment content or grading: a `<form>`, `<input>`, `<select>` or `<textarea>` element; an answer-key field such as `answer_index`, `correct_answer`, `is_correct` or `explanation` in script or data attributes; an assignment prompt of the same Lesson, after normalization; three or more choices of one entry shown together; or a `postMessage` type outside the playback protocol. Teaching the concept an assignment tests is allowed. A rejected Slide MUST be regenerated or the job MUST fail, and the Lesson MUST NOT be published with it.

#### Scenario: Quiz inside a Slide
- **WHEN** a generated Slide renders a question with clickable choices
- **THEN** validation rejects the Slide and the Lesson is not published until it is regenerated without them

#### Scenario: Slide teaches the answer
- **WHEN** a Slide explains the fact that a later assignment asks about, without its prompt or choice set
- **THEN** validation passes

### Requirement: Assignments scheduled on the media clock
The player SHALL schedule entries by the Slide position and the learner-controlled media clock, not by messages from the Slide. When the current Slide is an entry's Slide and the clock reaches its `at_ms`, or the Slide reaches `ended` and its Narration has finished for `at_slide_end`, the player MUST pause the Slide animation and Narration and open the assignment in a modal layer placed above the Slide iframe. The paused Slide MUST stay visible behind the layer, the sandbox and its policy MUST NOT change, and the Slide document MUST receive no assignment data. Entries at the same position MUST open one after another in document order. When the entry is resolved the player MUST close the layer and resume from the paused time only if playback was running before the entry opened; for `at_slide_end` it MUST continue with the normal next-step control or autoplay countdown. A Slide `checkpoint` message MUST NOT open or resolve an entry.

#### Scenario: Mid entry at a time
- **WHEN** Slide 4 plays and the clock reaches an entry's `at_ms` of 5200
- **THEN** animation and Narration pause at 5200, the assignment opens over the paused Slide, and after the Learner answers playback resumes from 5200

#### Scenario: Entry at Slide end
- **WHEN** a Slide with an `at_slide_end` entry ends and its Narration finishes
- **THEN** the assignment opens before the next-step control or autoplay countdown appears

#### Scenario: Lesson test at the end
- **WHEN** the last Slide ends
- **THEN** the `end` entries open the Lesson test session over the paused final Slide

### Requirement: Seeking cannot skip a pending assignment
An entry is pending until it is answered or, for a `skippable` `mid` entry, explicitly skipped by the Learner. Moving the position forward past a pending entry, by the seek bar, next Slide, the Slide list, gestures or keys, MUST hold at the earliest pending entry: the player MUST move to its Slide and time, pause, and open it. Moving backward MUST be free. Answered or skipped entries MUST NOT reopen on replay or seek. Seeking MUST NOT mark an entry skipped, and `end` entries MUST NOT be skippable.

#### Scenario: Seek past a pending entry
- **WHEN** the Learner drags the seek bar from 2000 to 9000 ms on a Slide with a pending entry at 5200
- **THEN** the position stops at 5200 and the assignment opens

#### Scenario: Slide list jump
- **WHEN** the Learner picks Slide 8 from the Slide list while an entry on Slide 4 is pending
- **THEN** the player shows Slide 4 at the entry's time with the assignment open

#### Scenario: Replay after answering
- **WHEN** the Learner replays a Slide whose entry is already answered
- **THEN** the Slide plays through without opening the entry

### Requirement: Resume restores pending assignments
Entry states (`pending`, `answered`, `skipped`) SHALL be stored per Learner on the server and mirrored in the local resume state. When a Lesson reopens at a saved position, the player MUST open the earliest pending entry anchored at or before that position before playback continues. A Learner who leaves with an entry open MUST see that entry again on return. The `end` entries MUST resume through the Lesson test session rules.

#### Scenario: Leave during an assignment
- **WHEN** the Learner closes the app while a mid entry is open and returns later
- **THEN** the Lesson reopens on that Slide at the entry's time with the entry open

#### Scenario: Position past a pending entry
- **WHEN** a saved position on Slide 6 follows a pending entry on Slide 5
- **THEN** the player opens the Slide 5 entry first

### Requirement: Assignments in the offline cache
When a Lesson is cached, the client MUST cache the redacted Lesson assignment document and payloads with its manifest, Slides and assets, and MUST NOT cache answer keys, explanations or rubrics. Offline, the player MUST still pause at entries and open them from the cache. Answers given offline MUST be queued with operation keys, shown as awaiting grading, graded once on reconnect, and the entry MUST count as answered only after the API accepts the answer. An entry that cannot be answered offline MUST offer Skip if it is a `skippable` `mid` entry and otherwise stay pending. A cached Lesson without a cached document MUST still play its Slides, MUST NOT record any entry as resolved, and MUST load the document and open pending entries on the next online resume.

#### Scenario: Offline answer
- **WHEN** the Learner answers a mid entry offline and reconnects
- **THEN** the answer is graded once, the result is shown on the next open of the Lesson, and no duplicate answer is stored

#### Scenario: Cache has no keys
- **WHEN** the device cache of a downloaded Lesson is inspected
- **THEN** it contains assignment prompts and choices but no answer keys or explanations

### Requirement: Assignment player analytics events
The client SHALL emit `lesson_assignment_shown`, `lesson_assignment_resolved`, `lesson_assignment_seek_held` and `lesson_assignment_load_failed` with properties from the `analytics` spec. `end` entry answers MUST keep the existing `lesson_test_*` events and MUST NOT emit `lesson_assignment_resolved`. Events MUST NOT contain prompts, choices, answers or Slide text.

#### Scenario: Mid entry answered
- **WHEN** a mid entry opens on the clock and the Learner answers it
- **THEN** `lesson_assignment_shown` (`trigger=clock`) and `lesson_assignment_resolved` (`outcome=correct` or `incorrect`) are emitted with ids and no text

### Requirement: Assignment data backup and retention
The Lesson assignment document, entry payloads and per-Learner entry states and answers MUST be stored in Postgres with the Lesson test data, never in object storage with the Slide bundle, and MUST follow the `lesson-test` backup and retention rules: nightly dump, restore drill, account export of entry states and answers, documents and payloads kept and deleted with their Lesson, and entry states and answers removed within 30 days of account deletion. Device caches MUST be disposable and MUST NOT be the only copy.

#### Scenario: Restore
- **WHEN** the restore drill runs
- **THEN** documents, entry states and answers match the dump and every entry anchor still resolves to the restored manifest

### Requirement: Assignment generation reliability
Lesson assignment documents SHALL have Golden set cases (task `lesson_assignments`) and MUST pass `mise run engine:eval`. Deterministic checks: schema valid, ids unique, every anchor resolves to the manifest, `at_ms` within the Slide duration, `end` entries at the last Slide's end, every payload valid, no answer key in the client projection, and no Slide fails the embedded-assignment check. A document that fails MUST be repaired once and otherwise fail the job, releasing reserved Credits under the existing generation rules.

#### Scenario: Repair fails
- **WHEN** a generated document still has an unresolved anchor after one repair
- **THEN** the generation job fails without publishing the Lesson and reserved Credits are released

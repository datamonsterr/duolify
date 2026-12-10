## ADDED Requirements

### Requirement: Practice widgets inside Slides
The registry SHALL ship interactive practice widgets as `widget` presets: `widget:tap-reveal` (1 to 4 cards, a front line and a hidden line each), `widget:flip-cards` (2 to 6 term and meaning pairs), `widget:drag-match` (3 to 5 left and right pairs, shuffled by a seeded order the compiler derives from the scene id), `widget:quick-check` (one prompt, 2 to 4 choices, one marked choice, one short reason per choice) and `widget:predict` (one prompt, 2 to 4 options, no correct choice, the reveal follows). Practice widgets are ungraded: the player MUST NOT score them, store the Learner's choice, or count them as Lesson assignments, and graded items stay in ADR 0029 assignment documents (ADR 0032). Every widget MUST be usable by tap, keyboard and screen reader, and MUST show a Continue control so it never gates the Lesson. All widget text is capped plain text; widget behaviour is trusted compiler code from the registry, never model output.

#### Scenario: Widget holds the timeline
- **WHEN** a Slide reaches a practice widget's `hold` cue
- **THEN** the timeline pauses, the widget is interactive, and Continue or finishing the widget resumes playback

#### Scenario: Never gating
- **WHEN** the Learner taps Continue without touching the widget
- **THEN** the Lesson goes on and nothing is recorded as wrong

#### Scenario: Reduced motion
- **WHEN** reduced motion is on
- **THEN** reveals and matches change state without movement and stay fully usable

#### Scenario: Graded content refused
- **WHEN** a scene puts an assignment, exam item or answer key outside a practice widget's own slots
- **THEN** validation fails with `exam.content_in_scene` and the JSON path

### Requirement: Cast slots and dialogue bubbles
Scenes SHALL refer to Characters by cast role (`host`, `sidekick`, `guest`), never by a fixed Character id. The compiler MUST bind each role to the Course cast: the Learner's own Characters from `custom-characters` (ADR 0010) when the Course has them, else the Default cast; a suppressed or invalid Character falls back to its Default cast persona. `widget:dialogue` shows 2 to 6 speech bubbles, each with a speaker role, a pose from the rig's closed pose list and a line of at most 90 characters, timed by `d<n>` cues.

#### Scenario: Learner cast
- **WHEN** a Course whose cast has a Learner Character in the `host` role is compiled
- **THEN** every `host` placement and bubble uses that Character's art and name

#### Scenario: No Learner cast
- **WHEN** the Course has no Learner Characters
- **THEN** the roles bind to the Default cast and the Slide still renders

### Requirement: Fun and interactive authoring contract
The Studio authoring prompt SHALL tell the model to compose only from the kit and to make Lessons playful: one running joke or running example per Course stored in Course Memory and called back at least once per Lesson, at least one `widget:dialogue` with cast banter per Lesson, and a practice widget or checkpoint at most every third scene. Lint MUST report `pace.no_interaction` (warning) when more than 3 scenes in a row have no practice widget or checkpoint, `cast.no_dialogue` (warning) when a Lesson has no dialogue, and `fun.no_callback` (warning) when a Lesson after the first never references the Course running joke. Jokes MUST NOT mock the Learner, groups of people or the topic's difficulty, and the input guard rules apply to every line.

#### Scenario: Missing interaction is self-corrected
- **WHEN** the agent writes 4 scenes in a row without a widget
- **THEN** the write result carries `pace.no_interaction` with the scene paths and the agent adds one in the same loop

#### Scenario: Cap reached without interaction
- **WHEN** the loop hits its cap and a run of more than 3 scenes has no interaction
- **THEN** the layout-default fill inserts a `widget:tap-reveal` built from that scene's key point

### Requirement: Fun kit analytics events
The client SHALL send `studio_widget_interacted` (`course_id`, `lesson_id`, `slide_index`, `widget`, `outcome` one of `revealed`, `matched`, `answered`, `skipped`) and the engine SHALL add `widgets`, `dialogues` and `callbacks` counts to `studio_lesson_built`. Events MUST carry no widget text and no Learner choice.

#### Scenario: Learner skips a widget
- **WHEN** the Learner taps Continue on an untouched widget
- **THEN** PostHog receives `studio_widget_interacted` with `outcome` `skipped` and no text

### Requirement: Fun kit data backup
Practice widgets SHALL add no Learner-owned data: choices stay in the Slide's memory and are dropped when it closes. Widget content lives in the scene document and follows its backup, export and erasure rules. Presets are versioned in the repository.

#### Scenario: Slide closed
- **WHEN** the Learner leaves a Slide after answering a quick check
- **THEN** no answer is stored on the device or the server

### Requirement: Fun kit model testing and reliability
The golden set SHALL include `studio_build` cases that check, on the built document, that every Lesson has at least one practice widget or checkpoint per 3 scenes, at least one dialogue, cast roles only, and a callback after Lesson 1. The cheap model (`glm-5.3-flash`, ADR 0030) MUST meet these on at least 90% of cases after self-correct, measured by `mise run engine:eval`. A model failure falls back to layout defaults, and with the `studio_authoring` flag off Lessons keep the HTML pipeline.

#### Scenario: Eval below threshold
- **WHEN** fewer than 90% of `studio_build` cases meet the interaction and dialogue checks
- **THEN** `mise run engine:eval` fails

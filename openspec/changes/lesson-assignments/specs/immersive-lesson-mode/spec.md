## ADDED Requirements

### Requirement: Assignments in immersive mode
In immersive mode a Lesson assignment SHALL open in the same modal layer above the Slide stage as in the framed player, with the paused Slide visible behind it, and the control layer hidden while it is open. Gestures (double tap, swipe), the control layer and keys MUST follow the `lesson-player` seek rule: moving forward past a pending entry holds at it. While an assignment is open, gestures MUST NOT reach the Slide or change Slides, the lock MUST NOT hide the assignment or disable its own controls, and the Tutor chat answer panel MUST NOT open over it. Entry scheduling, resume and offline behaviour MUST be identical to the framed player.

#### Scenario: Swipe past a pending entry
- **WHEN** the Learner swipes to the next Slide while the current Slide has a pending entry later on its clock
- **THEN** the player moves to the entry's time, pauses and opens it instead of changing Slide

#### Scenario: Assignment open in landscape
- **WHEN** a mid entry opens during immersive playback
- **THEN** it appears over the paused Slide stage and the control layer stays hidden until the entry is resolved

### Requirement: Immersive assignment analytics events
Immersive mode SHALL emit the `lesson_assignment_*` events of the `analytics` spec with the same properties as the framed player, and `lesson_assignment_seek_held` MUST report `via` (`swipe`, `double_tap`, `control`, `keyboard`). Events MUST NOT contain prompts, choices or answers.

#### Scenario: Swipe held
- **WHEN** a swipe is held at a pending entry
- **THEN** `lesson_assignment_seek_held` is emitted with `via=swipe`

### Requirement: Immersive assignment data backup and retention
Immersive mode SHALL create no assignment data of its own. Entry states and answers MUST be the `lesson-player` and `lesson-test` records and follow their backup and retention.

#### Scenario: Erasure
- **WHEN** a Learner who answered assignments in immersive mode erases their account
- **THEN** their entry states and answers are removed with the Lesson test data within 30 days

## ADDED Requirements

### Requirement: Lesson assignment analytics catalogue
The catalogue SHALL include these client events with common properties:
- `lesson_assignment_shown`: `course_id`, `lesson_id`, `slide_index`, `entry_id`, `entry_kind` (`mid`, `end`), `anchor` (`at_ms`, `slide_end`), `trigger` (`clock`, `seek_hold`, `resume`), `offline`.
- `lesson_assignment_resolved`: `course_id`, `lesson_id`, `slide_index`, `entry_id`, `outcome` (`correct`, `incorrect`, `skipped`, `queued_offline`), `seconds_open` bucket, `offline`. Only for `mid` entries.
- `lesson_assignment_seek_held`: `course_id`, `lesson_id`, `slide_index`, `entry_kind`, `via` (`seek_bar`, `next`, `slide_list`, `swipe`, `double_tap`, `control`, `keyboard`).
- `lesson_assignment_load_failed`: `course_id`, `lesson_id`, `reason` (`offline_uncached`, `unauthorized`, `server_error`, `anchor_mismatch`).

Properties SHALL be opaque identifiers or closed enums. Events SHALL honor opt-out and MUST NOT contain prompts, choices, selected or correct answers, explanations or Slide text. `end` entry answers SHALL keep the existing `lesson_test_*` events.

#### Scenario: Opted-out Learner
- **WHEN** a Learner who opted out answers a mid entry
- **THEN** no `lesson_assignment_*` event is delivered

#### Scenario: Seek held
- **WHEN** the Learner drags the seek bar past a pending entry
- **THEN** `lesson_assignment_seek_held` (`via=seek_bar`) and `lesson_assignment_shown` (`trigger=seek_hold`) are emitted

### Requirement: Lesson assignment analytics data retention
Lesson assignment events SHALL follow the PostHog retention and opt-out rules of this spec and MUST NOT be the only record of an entry state or answer; Postgres holds those records.

#### Scenario: Event dropped
- **WHEN** a `lesson_assignment_resolved` event fails to deliver
- **THEN** the entry state and answer in Postgres are unchanged

## ADDED Requirements

### Requirement: Navigation and settings events
The catalogue SHALL include:
- `ui_navigation_selected` with `destination` (learn, courses, friends, leagues, notes, bookmarks, credits, profile, settings, streak, marketplace, moderation_notices) and a new `surface` property (sidebar, bottom_tabs, header, profile_hub, sub_nav, shortcut).
- `settings_section_viewed` with `section` (account, learning, appearance, notifications, privacy, billing, about) and `entry` (list, tab, deep_link, legacy_hash).
- `setting_changed` with `setting_id` (the settings field name from a closed list) and `section`, emitted after the save succeeds.
- `setting_save_failed` with `setting_id` and `section`.
Properties MUST be closed enums, MUST include the common properties (UUID identity, platform, app_version, `source=client`) and MUST NOT include the setting's value, any URL, route parameter or Learner text. `ui_appearance_changed` stays as it is and is still emitted for theme changes. Opt-out MUST stop all of them; turning analytics consent off MUST NOT emit `setting_changed` for that change.

#### Scenario: Reminder change
- **WHEN** an opted-in learner turns reminders on and the save succeeds
- **THEN** one `setting_changed` event with `setting_id=reminder_enabled` and `section=notifications` is delivered, with no reminder time

#### Scenario: Navigation surface
- **WHEN** a learner opens Settings from the Profile hub
- **THEN** `ui_navigation_selected` carries `destination=settings` and `surface=profile_hub`

### Requirement: Click depth metric
Dashboards SHALL derive navigation health from existing events with no new stored data: the share of `ui_navigation_selected` by `surface`, the share of settings changes by `section`, and the median number of `ui_navigation_selected` events between `ui_screen_viewed(learn)` and `setting_changed` in one session. A median above 4 opens a follow-up ticket.

#### Scenario: Weekly review
- **WHEN** the weekly product review runs
- **THEN** the dashboard shows the navigation surface mix and the median taps to a settings change

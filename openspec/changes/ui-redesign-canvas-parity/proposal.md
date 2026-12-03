# E22: UI redesign — canvas parity

## Why
The live client has drifted from the approved canvas (E13 to E16 boards). The 2026-12 audit (`docs/design/reviews/ui-redesign-epic/audit.md`) found the same failures on most routes:
- action pile-ups with several primaries per view;
- a Steer panel that overlaps the path;
- Quick notes unreadable in dark mode;
- ledger IDs, revision numbers and pricing versions in learner copy;
- a trimmed desktop sidebar;
- a flat finish screen with a red Continue;
- emoji used as icons.

The owner approved the epic and its decisions. This change records the "after" design and the rules implementation tickets must meet.

## What Changes
- **Design boards.** Add the E22 canvas page (`docs/design/canvas/E22-UI01…UI12`, plus `E22-BeforeAfter`): desktop 1440 and phone 390 for every view in sub-issues UI-1 to UI-12, in light, and in dark where the audit found a dark-mode problem.
- **New components.** Add N1 course overflow menu, N2 support rail, N3 stat tile and N4 activity row label map to `canvas/Components.dc.html` and `docs/design/design-system.md`.
- **New tokens.** Add T1 `color.light/dark.border-decorative` and T2 `size.toast-offset` to `tokens.json`, `theme.css` and the prototype, with token parity kept.
- **Owner decisions:**
  1. Restore Friends, Leagues and Bookmarks in the desktop sidebar; the IA is unchanged.
  2. Example courses appear on My courses only as the empty state; otherwise they live in Discover.
  3. Ask tutor stays on the course path (course-level entry) and in the player.
  4. The pricing version moves into a "Pricing details" disclosure next to each quote; `pricing_version_exposed` and `action_quote_shown` still fire when the quote is shown.
  5. N1–N4 and T1–T2 are approved.
- **Design-system rules for implementation:**
  - canvas parity per view;
  - one primary action per view;
  - no internal identifiers in learner copy;
  - a support rail at 75rem;
  - toast placement;
  - the completion moment;
  - audited dark-mode routes;
  - unchanged analytics through layout moves.

## Capabilities

### New Capabilities
None.

### Modified Capabilities
- `design-system`:
  - "Shared application shells" now requires the support rail at 75rem.
  - New requirements for canvas parity, one primary action, the course overflow menu, learner-safe copy and the pricing disclosure, example course placement, toast offset and decorative borders, the completion moment, wallet activity labels, audited dark-mode routes, and analytics continuity.

## Impact
- **This change:** `docs/design/**` and this OpenSpec change only. No app code, API, proto, engine or infra changes.
- **Follow-up tickets (UI-1 to UI-12, filed after the owner reviews the canvas):** these change `apps/client/src/**` presentation only (shell, path, player, sheets, test, finish, courses, create, wallet, social, notes, settings) and their e2e tests.

## Data backup
None. The change is presentation only and adds no tables, columns or stored preferences. Design sources and the committed screenshots are backed up by Git.

## Analytics (PostHog)
- No new events.
- These existing events must keep firing with the same names and properties after their controls move:
  - `ui_screen_viewed`, `ui_navigation_selected`, `ui_sheet_opened`, `ui_control_activated`, `ui_recovery_selected`, `ui_appearance_changed`
  - `action_quote_shown`, `pricing_version_exposed`, `example_courses_viewed`, `course_preview_viewed`, `credits_upsell_shown`
  - `bookmark_added`, `quick_note_deleted`, `quick_note_reviewed`
  - `captions_toggled`, `narration_played`, `narration_muted`, `narration_speed_changed`
  - `lesson_test_started`, `lesson_test_submitted`, `lesson_test_answer_wrong`, `lesson_test_passed`
- Moving a control into the course overflow menu (N1) or a disclosure must not change the event it emits.

## Model testing and reliability
No AI. Prompts, model routing, golden sets and `engine:eval` are untouched. The tutor, steering and guided-chat surfaces change presentation only. Their estimates, fallbacks, Stop control and refund messaging stay as specified in their own capabilities.

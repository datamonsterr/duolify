## MODIFIED Requirements

### Requirement: Shared application shells
The client SHALL expose Learn, Courses, Friends, Leagues, Quick notes, Bookmarks, Credits, Profile and Settings through a sidebar at 48rem and five labelled bottom tabs below 48rem. More SHALL link secondary destinations and remain current on their routes. The sidebar SHALL list every one of these destinations, with Marketplace added when its flag is on. From 75rem the app shell SHALL show the support rail (N2, 280px) as the single home for streak, daily goal, streak freezes, credits and league; below 75rem the same values SHALL be reachable from the header stats and More. Route, scroll and in-progress child state SHALL survive resize. Navigation SHALL reserve its rendered height and safe areas at 320px and 200% text.

#### Scenario: Mobile More navigation
- **WHEN** a learner opens Credits from More
- **THEN** existing pricing remains available, More is current, and browser Back returns to More

#### Scenario: Desktop sidebar lists every destination
- **WHEN** a signed-in learner opens any shell route at 1440 by 900
- **THEN** the sidebar links Learn, Courses, Friends, Leagues, Quick notes, Bookmarks, Credits, Profile and Settings, and the current route has `aria-current="page"`

#### Scenario: Support rail by width
- **WHEN** the window is resized from 1440 to 1100 pixels wide on the Learn route
- **THEN** the support rail is shown at 1440 and hidden at 1100, and streak, credits and daily goal stay reachable from the header stats

## ADDED Requirements

### Requirement: Canvas parity for redesigned views
Each view covered by E22 sub-issues UI-1 to UI-12 SHALL match the structure, components and tokens of its board in `docs/design/canvas/E22-*.dc.html` at 1440 and 390 pixels wide, in light mode, and in dark mode where the board draws dark. A ticket's PR SHALL attach a before and after capture of its views taken with the audit capture spec.

#### Scenario: Learn path matches its board
- **WHEN** the learn path of a course with a current lesson is opened at 1440 by 900
- **THEN** it shows the course header, the unit banner with Steer and Outline chips, 72px path nodes with the START bubble beside the current node, and the support rail, as on `E22-UI03-Path`

#### Scenario: Before and after evidence
- **WHEN** a UI ticket PR is opened
- **THEN** its body has a before and after table for every view it changes

### Requirement: One primary action per view
Each view, sheet or dialog SHALL show at most one primary (filled green) action. Other actions SHALL be secondary, quiet links, or items of an overflow menu. Destructive confirmation dialogs MAY use the danger action in place of the primary.

#### Scenario: Learn path primary
- **WHEN** the learn path renders with a ready current lesson
- **THEN** the current node is the only primary control on the page

#### Scenario: Finish screen primary
- **WHEN** a learner passes a lesson test
- **THEN** the finish screen shows one green Continue and Back to learn path as a secondary, and no red button

### Requirement: Course overflow menu
The course header SHALL offer a course overflow menu (N1) holding Share course, Preview publication draft, Course Cast and Download library. It SHALL open as a popover from 48rem and as a sheet below 48rem, move focus to the first item, support arrow keys and Escape, and restore focus to its trigger on close. An unavailable item SHALL stay listed, disabled, with its reason. Ask tutor SHALL stay visible in the course header as a secondary action and SHALL stay available in the lesson player.

#### Scenario: Keyboard use
- **WHEN** a keyboard user activates "More course actions" and presses Escape
- **THEN** the menu opens with focus on Share course, then closes and focus returns to the trigger

#### Scenario: Disabled with reason
- **WHEN** the course library is not ready to download
- **THEN** Download library is shown disabled with "Available after the course finishes generating"

### Requirement: Learner-safe identifiers and pricing disclosure
Learner-facing text SHALL NOT show ledger references, request or job identifiers, revision numbers, raw ledger kinds or pricing version strings. Wallet activity rows SHALL use the activity row label map (N4). A quote SHALL show its pricing version inside a "Pricing details" disclosure next to the quote; showing the quote SHALL still emit `action_quote_shown` and `pricing_version_exposed` with the same properties as before.

#### Scenario: Wallet activity labels
- **WHEN** a learner with a reserved, settled and released lesson charge opens Credits
- **THEN** the rows read "Reserved · Lesson 3", "Lesson 3 · Astronomy basics" and "Unused reserve returned", and no row contains a UUID or ledger kind

#### Scenario: Pricing evidence kept
- **WHEN** the create-course confirm step shows its cost quote with the disclosure collapsed
- **THEN** `action_quote_shown` and `pricing_version_exposed` are emitted once, and opening "Pricing details" shows the approved pricing version and effective date

### Requirement: Example course placement
My courses SHALL show example courses only as its empty state, when the learner has no enrolled course. Otherwise example courses SHALL appear in Discover. `example_courses_viewed` SHALL fire wherever the examples are shown.

#### Scenario: Learner with a course
- **WHEN** a learner enrolled in one course opens My courses
- **THEN** no example course is listed there, and the examples remain available in Discover

#### Scenario: New learner
- **WHEN** a learner with no course opens My courses
- **THEN** the empty state shows Buo, one "Create a course" primary and the example courses

### Requirement: Decorative border and toast offset tokens
Decorative card edges, dividers and sheet grabbers SHALL use the `border-decorative` color token, and control boundaries SHALL keep the `line` role. Toasts SHALL sit `size.toast-offset` above the bottom of the viewport so they never cover a sticky footer or the phone tab bar. `tokens.json`, `theme.css` and the prototype SHALL stay in token parity.

#### Scenario: Toast clears the player footer
- **WHEN** a learner bookmarks a slide in the lesson player at 390 by 844
- **THEN** the toast's bottom edge is at least 96px above the viewport bottom and does not overlap the footer actions

#### Scenario: Token parity
- **WHEN** `node docs/design/prototype/check.mjs --tokens` runs
- **THEN** it passes with `border-decorative` and `size-toast-offset` present in all three sources

### Requirement: Lesson completion moment
The finish screen SHALL show the check medallion, a short brand line, stat tiles (N3) for XP and streak, the daily goal bar and the next-lesson state. Its only animation SHALL be motion M1 using duration and easing tokens, and reduced motion SHALL show the end state immediately.

#### Scenario: Reduced motion finish
- **WHEN** reduced motion is on and a learner finishes a lesson
- **THEN** the medallion, XP and streak tiles render in their final state without transforms or counting

### Requirement: Audited dark-mode routes
Every route in the E22 audit SHALL render in dark mode using only `color.dark` tokens and contrast pairs from `docs/design/design-system.md`, with no light-mode fields, chips or headings left on dark surfaces.

#### Scenario: Quick notes in dark
- **WHEN** Quick notes is opened in dark mode at 1440 and 390
- **THEN** headings, the search field, chips and the empty state pass an axe color-contrast check

### Requirement: Analytics continuity through layout moves
Moving a control between a toolbar, overflow menu, sheet, disclosure or support rail SHALL NOT rename, drop or duplicate the PostHog event it emits, and SHALL NOT add learner content to event properties.

#### Scenario: Share moved into the overflow menu
- **WHEN** a learner chooses Share course from the course overflow menu
- **THEN** the same event and properties are emitted as when Share was a button on the path

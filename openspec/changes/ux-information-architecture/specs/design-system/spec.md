## MODIFIED Requirements

### Requirement: Responsive navigation and breakpoints
UI SHALL use mobile layout below 48rem, sidebar layout at 48rem and above, and an optional support rail at 75rem and above. Focused lesson and test routes MUST prioritize instructional space. Navigation MUST expose the same five primary destinations at each size and MUST NOT cover focused controls or content.

#### Scenario: Narrow learn path
- **WHEN** a learner opens the path at 320 CSS pixels
- **THEN** bottom navigation, readable lesson labels and the start control fit without horizontal scrolling

#### Scenario: Same destinations at each size
- **WHEN** the window is resized from 1440 to 390 CSS pixels
- **THEN** the sidebar's five destinations become the five bottom tabs in the same order

### Requirement: Shared application shells
The client SHALL expose exactly five primary destinations, in this order, through a sidebar at 48rem and above and five labelled bottom tabs below 48rem: Learn, Courses, Friends, Notes, Profile. Secondary destinations SHALL be reached from their parent: Leagues from a sub-navigation on Friends, Bookmarks from a sub-navigation on Notes, Credits, Settings and Moderation notices from a hub list at the top of Profile, and Marketplace (while its release flag is on) from Courses. The parent destination SHALL be current on its secondary routes (`/leagues` marks Friends, `/bookmarks` marks Notes, `/credits`, `/credits/billing`, `/settings` and `/settings/*` mark Profile). The header SHALL keep the streak and Credits chips at every size. The desktop sidebar footer SHALL keep the language menu, theme toggle and shortcuts button and add a Settings button. There SHALL be no More destination; `/more` SHALL redirect to `/profile`. A support rail MAY appear at 75rem. Route, scroll and in-progress child state SHALL survive resize. Navigation SHALL reserve its rendered height and safe areas at 320px and 200% text.

#### Scenario: Credits from Profile on a phone
- **WHEN** a learner on a phone opens Profile and then Credits
- **THEN** existing pricing remains available, Profile is current, and browser Back returns to Profile

#### Scenario: Old More link
- **WHEN** a learner opens `/more`
- **THEN** the app shows Profile with its hub list and the address is `/profile`

#### Scenario: Leagues under Friends
- **WHEN** a learner opens `/leagues`
- **THEN** Friends is the current destination and the Friends sub-navigation marks Leagues as current

### Requirement: Settings screen
Settings SHALL group its controls into seven sections, in this order: Account (social identity, sessions), Learning (language, time zone, daily goal, narration, narration speed, captions, autoplay, auto-send after dictation, full screen on rotate, characters, your guide), Appearance (theme, reduce motion, text size, UI sounds, haptics, reset), Notifications (reminders, reminder time), Privacy & data (analytics consent, social privacy, export and delete), Plan & billing (links to the Credits wallet and Manage billing) and About (app version, keyboard shortcuts, replay tour, open-source notices). Every settings field SHALL appear in exactly one section, and no control SHALL appear twice. Language SHALL be a single segmented control listing the supported locales. Each control SHALL save when it changes; text and number fields SHALL save 600 ms after the last keystroke or on blur. There SHALL be no Save button. Each section SHALL show loading, an inline saved status and a recoverable error that keeps the draft and offers Retry. Desktop SHALL show the sections as tabs; phones SHALL show a list of sections that opens one section at a time. Profile SHALL retain its form editor and Update by chat entry.

#### Scenario: Autosave
- **WHEN** a learner turns reminders on
- **THEN** the change is saved without another tap, "Saved" is announced, and the value survives reload

#### Scenario: Save failure
- **WHEN** a settings update fails
- **THEN** the last saved value remains identifiable, the draft is retained, and the learner can retry

#### Scenario: No duplicates
- **WHEN** a test walks every section
- **THEN** each settings field and each Replay tour control is found exactly once

## ADDED Requirements

### Requirement: Click depth from Home
Every main function SHALL be reachable from Home (`/`) in at most 4 clicks or taps at 1440 by 900 and at 390 by 844, counting each pointer activation until the function's screen is shown or, for a setting, until the changed value is saved. Main functions: start or continue a lesson, create a course, open another course, streak, friends, leagues, Credits wallet, buying Credits, profile, ask the tutor, Quick notes, bookmarks, settings, theme, language, daily goal, reminders, narration, analytics consent, sessions and data export. A Playwright test SHALL walk each path, count the activations and fail above 4; it SHALL run in the `client:e2e` CI job.

#### Scenario: Reminders on a phone
- **WHEN** the test starts on Home at 390 by 844 and turns reminders on
- **THEN** it takes at most 4 taps (Profile, Settings, Notifications, Reminders) and the setting is saved

#### Scenario: A deeper path fails the build
- **WHEN** a change moves a main function to a fifth tap
- **THEN** the click-depth test fails naming the function, the viewport and the count

### Requirement: Settings deep links
Each settings section SHALL have a path: `/settings/account`, `/settings/learning`, `/settings/appearance`, `/settings/notifications`, `/settings/privacy`, `/settings/billing` and `/settings/about`. `/settings` SHALL show the section list on phones and Account on desktop. The legacy hashes SHALL redirect: `#look` to appearance, `#audio` and `#goals` to learning, `#privacy` to privacy, `#account` to account. `/settings/sessions` and `/settings/characters` SHALL keep working. On a phone the system Back gesture SHALL close an open section and return to the list.

#### Scenario: Legacy hash
- **WHEN** a learner opens `/settings#goals`
- **THEN** the address becomes `/settings/learning` and the Learning section is shown

### Requirement: Signed-out preferences
One signed-out preferences provider SHALL cover the landing page, the sign-in chat and the shared course preview. A locale chosen on any of them SHALL apply to all three, set `dir` on the document, persist across reloads until sign-in, and be handed to the account's preferences at sign-in when the account has no saved locale.

#### Scenario: Arabic before sign-in
- **WHEN** a visitor picks Arabic on the landing page and opens sign-in
- **THEN** the sign-in chat renders in Arabic with `dir="rtl"`, and after sign-in the account locale is Arabic

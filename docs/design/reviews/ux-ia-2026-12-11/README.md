# Information architecture and click depth (Epic 3, 2026-12-11)

Audit and decisions from the archived OpenSpec change `ux-information-architecture`. Requirements now live in [design-system](../../../../openspec/specs/design-system/spec.md) and [analytics](../../../../openspec/specs/analytics/spec.md). Delivered in #595 (navigation and click-depth gate), #596 (follow-ups), #597 (signed-out preferences) and #598 (settings).

## Context
Read from `origin/main` at 675e6905 (2026-12-11).

Routes (`apps/client/src/App.tsx`): `/`, `/courses`, `/courses/create`, `/course/$courseId`, `/courses/$courseId/cast`, `/marketplace`, `/marketplace/$courseId`, `/moderation`, `/moderation/notices`, `/moderation/blocked/$courseId`, `/lesson/$lessonId`, `/lesson/$lessonId/test`, `/review`, `/profile`, `/profile/setup`, `/credits`, `/credits/billing`, `/more`, `/friends`, `/friends/invite/$token`, `/leagues`, `/notes`, `/bookmarks`, `/settings`, `/settings/sessions`, `/settings/characters`, `/streak`, `/analytics`, `/sign-in`, `/sso-bridge`, `/c/$token`.

Navigation (`features/shell/navigation.ts`): sidebar groups Learning (Learn, Courses, Marketplace when flagged, Friends, Leagues, Quick notes, Bookmarks) and Account (Credits, Profile, Settings, Moderation notices when any); sidebar footer tools (language menu, theme toggle, shortcuts). Phone bottom tabs: Learn, Courses, Friends, Notes, More; More lists Leagues, Bookmarks, Credits, Profile, Settings, Marketplace, Moderation notices. Header chips: streak, daily XP (wide only), Credits. Home also has a "Progress" link to `/streak`.

Settings (`features/accounts/Settings.tsx`): tabs `look` (language, theme, reduce motion, text size, shortcuts, your guide, reset), `audio` (narration, speed, captions, autoplay, auto-send dictation, full screen on rotate, UI sounds, haptics), `goals` (free-text locale, time zone, daily XP, daily minutes, reminders, reminder time, or the guided daily goal row), `privacy` (analytics consent, social privacy, export and delete), `account` (social identity, sessions link, characters link, replay tour). Theme saves on tap; everything else waits for one Save button. The section is a URL hash. Phones show a list of sections and a second Replay tour button.

## Click depth audit
Counting rule: start on Home (`/`) with the shell loaded and the tour done. Count every pointer activation (click or tap) until the function's screen is shown, or for a setting until the new value is saved. A native select counts as 1. Typing does not count. "Desktop" is 1440 by 900 (sidebar and support rail), "phone" is 390 by 844 (bottom tabs).

| Main function | Desktop before | Phone before | Desktop after (measured) | Phone after (measured) |
|---|---|---|---|---|
| Start or continue a lesson | 1 (path node) | 1 | 1 | 1 |
| Create a course | 2 (Courses, Create) | 2 | 2 | 2 |
| Open another course | 2 (Courses, course) | 2 | 2 | 2 |
| Streak | 1 (header chip) | 1 | 1 | 1 |
| Friends and friend streaks | 1 | 1 | 1 | 1 |
| Leagues | 1 | 2 (More, Leagues) | 2 (Friends, Leagues) | 2 |
| Credits wallet | 1 | 1 (header chip) | 1 (header chip) | 1 |
| Buy Credits (shop) | 2 | 2 | 2 | 2 |
| Profile | 1 | 2 (More, Profile) | 1 | 1 |
| Ask the tutor | 2 (lesson, ask) | 2 | 2 | 2 |
| Quick notes | 1 | 1 | 1 | 1 |
| Bookmarks | 1 | 2 (More, Bookmarks) | 2 (Notes, Bookmarks) | 2 |
| Settings | 1 | 2 (More, Settings) | 1 (sidebar gear) | 2 (Profile, Settings) |
| Theme | 1 (sidebar tool) | 4 (More, Settings, Look, Dark) | 1 (sidebar), 3 in Settings | 4 (Profile, Settings, Appearance, Dark) |
| Language | 2 (sidebar menu) | 5 (More, Settings, Look, select, Save) | 2 (sidebar menu) | 4 (Profile, Settings, Learning, Arabic) |
| Daily goal | 4 (Settings, Goals, field, Save) | 5 | 3 (Settings, Learning, preset) | 4 |
| Reminders | 4 (Settings, Goals, toggle, Save) | 5 | 3 (Settings, Notifications, toggle) | 4 |
| Narration | 4 (Settings, Audio, toggle, Save) | 5 | 3 (Settings, Learning, toggle) | 4 |
| Analytics consent | 4 (Settings, Privacy, toggle, Save) | 5 | 3 | 4 |
| Sessions | 3 (Settings, Account, Sessions) | 4 | 2 | 4 |
| Export data | 3 (Settings, Privacy, Export) | 4 | 2 | 3 |

Before: 6 functions above 4 taps on a phone, 9 sidebar entries (11 with Marketplace and notices). After: none above 4, 5 primary destinations. The after columns are measured by `apps/client/e2e/click-depth.spec.ts`, which fails above 4 in the `client:e2e` CI shards. Manage billing is 2 from the Credits chip (Credits, Manage) and is not a gated case.

## Heuristic audit
The Google "demolab" UI/UX skill was not found (Epic 2 searched). Like Epic 2, this audit uses the Google Labs stitch-skills taste-design rules and Nielsen's heuristics:
- Recognition over recall and Hick's law: 9 to 11 sidebar entries and a 7-entry More list make the Learner scan; 5 destinations match the phone tab bar and Duolingo-style apps.
- Consistency: desktop and phone exposed different sets (Profile and Settings one click on desktop, two on a phone); the same five now apply everywhere.
- Error prevention and user control: one Save button for a whole tab loses changes when the Learner leaves; autosave per control with an inline status removes that.
- Aesthetic and minimalist design: duplicate locale fields and duplicate Replay tour buttons go.
- Match with the real world: settings sections use the names Learners know from phone settings (Account, Notifications, Privacy).

## Decisions
| Decision | Choice | Why |
|---|---|---|
| Primary destinations | Learn, Courses, Friends, Notes, Profile | The most frequent tasks; matches the existing `Ctrl/Cmd+1..4` order and adds Profile as 5 |
| Leagues and Bookmarks | Sub-navigation on Friends and Notes; routes kept | Related content, one extra tap, deep links unchanged |
| Credits | Header chip (all sizes) and Profile hub | Wallet stays 1 tap; buying stays 2 |
| Settings sections | Account, Learning, Appearance, Notifications, Privacy & data, Plan & billing, About | Names Learners know from phone settings; each holds 2 to 8 controls |
| Learning section | Language, time zone, daily goal, narration, speed, captions, autoplay, auto-send dictation, full screen on rotate, characters, your guide | Everything about how lessons run |
| Appearance section | Theme, reduce motion, text size, UI sounds, haptics, reset | How the app looks and feels |
| Notifications section | Reminders, reminder time | Kept apart so the OS permission prompt has a home |
| Plan & billing section | Links to the Credits wallet and Manage billing | No billing state moves into Settings |
| About section | App version, keyboard shortcuts, replay tour, open-source notices | One home for each, removing duplicates |
| Language control | Segmented control with the two locales | One tap instead of select plus Save |
| Save model | Autosave on change; text and number fields save 600 ms after the last keystroke or on blur; inline "Saved" status; failure shows the error with Retry and keeps the draft | Removes the 4th tap and lost changes |
| Deep links | `/settings/$section` paths; hash redirects | Shareable, back gesture still closes a section on phones |
| `/settings` on desktop | Shows Account | First section; tabs show the rest |
| More | Removed, `/more` redirects to `/profile` | No dead route |

## Risks
- Learners used to More: the redirect keeps old links working and Profile holds the same rows.
- Autosave sends more writes: one PATCH per change, debounced for text; the settings API already accepts partial updates.
- Parallel epics touch `App.tsx` and catalogues: PRs stay small and merge often.

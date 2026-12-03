# E22: UI redesign — bring the live app back to the canvas

> Owner-approved (decisions below). Filed as GitHub issues after the design PR (#472) merged: one `epic` issue with UI-1..UI-12 as sub-issues. Labels: `epic`, `area:client`, `area:design`. Each ticket below is a proposed sub-issue with labels `area:client` (+ `area:design` where boards change) and `ready-for-agent` once the OpenSpec change exists. Per `docs/agents/issue-tracker.md`, the next step is an OpenSpec change (proposed id `ui-redesign-canvas-parity`), `openspec validate --strict`, then `/to-tickets`.

Spec: [`openspec/changes/ui-redesign-canvas-parity`](../../../../openspec/changes/ui-redesign-canvas-parity/proposal.md). Design: canvas page **E22 UI redesign** (`docs/design/canvas/E22-*.dc.html`), renders in [boards/](boards/), frame crops in [after/](after/), side-by-side in [boards/E22-BeforeAfter.png](boards/E22-BeforeAfter.png). Evidence: [audit.md](audit.md), screenshots in `screenshots/` (paths below are relative to this folder).

**Goal**: every main view in `docs/design/information-architecture.md` matches its canvas board in structure and tokens, in light and dark, at 1440 and 390: one primary action per view, no internal data in learner copy, no emoji icons, and the learn path and finish screen carry the brand's chunky, game-like moment.

**Acceptance**:
- Every ticket merged; `client:lint`, `client:test`, `client:e2e` and the `client:e2e-stack` flow suite pass.
- An "after" capture with [capture.flow.ts.txt](capture.flow.ts.txt) (same 4 variants) is attached to each PR as a before/after table, per the design-context skill.
- axe scan has no new violations on the routes in the audit, including Quick notes in dark mode.
- No new hex, font-size, radius or shadow literals outside `docs/design/theme.css` / `tokens.json` in changed files.

**Out of scope**: new features, pricing or copy policy changes (E12), slide content and Motion HTML templates (E20/E21), the mascot rig, marketing site, Tauri-native chrome, the moderator console (needs a moderator session; audit separately), RTL-specific redesign beyond keeping logical properties.

**Analytics**: no new events. Existing screen and action events must keep firing with the same names after layout moves (tickets list the ones at risk).

**Data and backup**: none (presentation only).

**AI reliability**: no AI. Tickets that touch tutor, steering or guided-chat UI change only presentation; engine prompts and golden sets are untouched.

## Design direction

Grounded in `brand.md` and the 2026-11-09 theme revision. No new palette, font or style.

- **Product**: turns any topic into short daily lessons, tests and streaks.
- **Character**: chunky, patient, curious.
- **World**: a tabletop of rounded game tiles with solid darker edges, orbit lines and small annotations.
- **Moments** (the only places with rich color): the learn path (path nodes, unit banner, START bubble) and the finish screen (check medallion, XP / streak / topics tiles, next lesson). Buo appears in guided chat, empty states and completion only.
- **Signature**: the 4px solid edge (`elevation.press`, `primary-edge`, `secondary-edge`, `lime-edge`) on actions, path nodes and stat tiles. Cards and panels use the decorative `#E3E3E3` border role and no edge.
- **Rules every ticket follows**:
  - One primary (`Chunky 3D button`, primary) per view or sheet. Others are secondary, quiet links, or move into an overflow (see N1).
  - Role colors only for their meaning: green = action, blue = selection/info, yellow = XP/complete, orange = streak, violet = credits. Red only for errors and destructive confirmations, never for "Continue".
  - Icons from `features/design/Icon.tsx` (24px grid, 2px stroke). No emoji or text glyphs (`▶ ✓ ➤ 📝 🔖 🎤 ✦`).
  - Copy in brand voice: sentence case, no `!`, plain prices, no IDs, version strings or internal states.
  - Unavailable controls keep the dashed outline **only** with an "unavailable" label and reason (design-system.md); unselected tabs and enabled secondary buttons never use dashed outlines.
  - Desktop buttons size to their label; full width only on mobile and inside sheets.
  - Motion from `tokens.json` (`press`, `fast`, `normal`, `slow`, `standard`, `enter`), reduced motion collapses to `none`.

Skill rules that conflict with the project and are **not** applied: unslop's 400–500 heading weights and "no uppercase labels" (the owner chose 900-weight rounded type and uppercase chunky button labels), and unslop's "neutral chrome, one accent" (role colors are the brand). See audit "Skill rules overridden".

## Problems found, ranked by impact

| Rank | Problem | Main evidence |
| --- | --- | --- |
| 1 | Action pile-up: no single primary on path, create, player, friends, courses | `screenshots/s08-path-lesson-ready--desktop-light.png`, `screenshots/flows/F2-07-creation-cost.png`, `screenshots/s09-player--mobile-light.png` |
| 2 | Steer panel overlapped by course buttons and path (blocks a paid flow) | `screenshots/e16-steer--desktop-light.png` |
| 3 | Dark mode: invisible headings and light fields on Quick notes | `screenshots/s21-notes--desktop-dark.png` |
| 4 | Internal IDs, version strings and queue jargon in learner copy | `screenshots/s16-wallet--desktop-light.png`, `screenshots/s09-sheet-ask-tutor--mobile-light.png`, `screenshots/flows/F5-07-wrong-answer-explained.png` |
| 5 | Learn path and learn shell drift from S08/D1 (no support rail, glyph nodes, banner) | `screenshots/s08-path-after--desktop-light.png` vs `screenshots/canvas/S08-Path.png` |
| 6 | Player controls off-screen on desktop; button wall on mobile | `screenshots/s09-player--desktop-light.png`, `screenshots/flows/F7-06-slide-bookmarked.png` vs `screenshots/canvas/S09-Player.png` |
| 7 | Desktop sidebar hides Friends, Leagues, Bookmarks (and Marketplace) | any `--desktop-*` shot; `apps/client/src/features/shell/navigation.ts` |
| 8 | Header stats duplicated / unlabeled; tour points at a stray pill | `screenshots/s03-courses--mobile-dark.png`, `screenshots/flows/F14-03-tour-step-2-of-5.png` |
| 9 | Finish and test feedback lack the canvas moment; red Continue | `screenshots/flows/F8-09-xp-earned-on-the-completion-screen.png` vs `screenshots/canvas/S12-Finish.png` |
| 10 | Emoji and text glyphs as icons | `screenshots/s21-notes--desktop-dark.png`, `screenshots/s09-sheet-ask-tutor--mobile-light.png` |
| 11 | Inline guided chats misaligned and clipped (profile, share) | `screenshots/profile--desktop-light.png`, `screenshots/e15-share--desktop-light.png` |
| 12 | Mid-word breaks, dashed "disabled" look on enabled controls, native selects, missing H1s, H1 focus box on load | `screenshots/e15-market--desktop-light.png`, `screenshots/s14-friends--mobile-light.png`, `screenshots/s23-settings--desktop-light.png` |
| 13 | 124 hex / 74 font-size / 62 radius / 40 shadow literals outside tokens | `apps/client/src/**/*.css` |

### Pre-existing bugs on main

Found while capturing "before" shots for the 2026-12 UI PR review (#454, #416). Not caused by those PRs. Each one is folded into the sub-issue that owns the code, with a "Bug on main" row in [boards/E22-BeforeAfter.png](boards/E22-BeforeAfter.png).

| Bug | Where | Sub-issue | Before | After |
| --- | --- | --- | --- | --- |
| B1. Secondary buttons turn green on hover with unreadable blue text: `.btn:hover` sets `--primary-hover` and `.btn.sec` never resets it. Fix: `.btn.sec:hover:not(:disabled){background:var(--raised)}` | `apps/client/src/styles.css:872-883` | UI-2 | `screenshots/bug-sec-hover--desktop-light.png` ("TEACH IT BACK") | [after/ui02-sec-hover.png](after/ui02-sec-hover.png) |
| B2. "Lesson complete!" heading is inline `#2B2B2B`, invisible in dark; "Back to your path" stays a white button in dark | `apps/client/src/features/lessontest/LessonTest.tsx:461` | UI-11 (UI-7 owns the finish redesign) | `screenshots/bug-finish--desktop-dark.png`, `screenshots/bug-finish--mobile-dark.png` | [after/ui11-finish-desktop-dark.png](after/ui11-finish-desktop-dark.png), [after/ui11-finish-phone-dark.png](after/ui11-finish-phone-dark.png) |
| B3. About 40 raw hexes in 81 inline style blocks; "Back to notes", "Export markdown" and "Delete" render white in dark | `apps/client/src/features/notes/NotesPage.tsx` | UI-11 | `screenshots/bug-note-detail--mobile-dark.png` | [after/ui11-note-detail-phone-dark.png](after/ui11-note-detail-phone-dark.png) |
| B4. Empty "TUTOR:" persona chip when the cast list is empty | `apps/client/src/features/chat/TutorChat.tsx` | UI-6 | `screenshots/bug-tutor-chip--mobile-light.png` | [after/ui06-tutor-test-phone.png](after/ui06-tutor-test-phone.png) |

### Follow-ups from PR review

Found in reviews of the 2026-12 client PRs (guided chats #424 and the UI PRs). Line numbers are as of main `20925e61`; re-check before editing. Each one is folded into the sub-issue that owns the view.

| Follow-up | Where | Sub-issue |
| --- | --- | --- |
| F1. Arabic Notes page blank on phones: the visually hidden "Search notes" label uses `position:absolute; left:-9999px`, which in RTL widens the scroll area so the page scrolls to empty space | `apps/client/src/features/notes/NotesPage.tsx:536` | UI-11 |
| F2. Notes list not themed for dark mode (list rows, search field, chips) | `apps/client/src/features/notes/NotesPage.tsx` | UI-11 |
| F3. Course Cast shows raw `err.message` to learners | `apps/client/src/features/characters/CourseCast.tsx:54`, `:135` | UI-8 |
| F4. Character library: a 503 on list load says "Try again" with no action beside it | `apps/client/src/features/characters/CharacterLibrary.tsx:275-283` (alert block `:204-227`) | UI-8 |
| F5. Character library: local validation error is too vague (reported in review as "Character request failed") and the message starts with the code `invalid_spec:` | `apps/client/src/features/characters/CharacterLibrary.tsx:103-107` | UI-8 |
| F6. Character library: the edit alert renders above the list, off-screen above the edit form at 390 | `apps/client/src/features/characters/CharacterLibrary.tsx:204`, form `:275` | UI-8 |
| F7. Signed-out locale split: `LandingShell` mounts its own `UiPreferencesProvider`, so choosing Arabic on landing sets `dir=rtl` but the sign-in chat and share preview stay English | `apps/client/src/features/landing/LandingShell.tsx:11` | UI-11 (no existing issue found with `gh issue list --search LandingShell`) |

## Sub-issues

Order is the suggested build order. UI-1 and UI-2 unblock most others.

### UI-1: Shell — full IA navigation, support rail and one stats home

- **Views**: all signed-in routes (shell), Learn home D1, More, mobile header.
- **Current**: desktop sidebar lists 6 of 9 IA destinations (no Friends, Leagues, Bookmarks; Marketplace only when flagged, and missing from More). Streak / credits / daily goal are unlabeled pills in the sidebar; no 280px support rail at ≥75rem. Mobile header shows "Credits / 226 credits" on every route and Courses repeats a gem pill. More is underlined links with multicolor icons. Every routed H1 shows a 3px focus box on load.
- **Target**: `C11 Navigation` + `C17 Responsive shells` as drawn in `canvas/D1-Learn.png` and `canvas/S08-Path.png`: sidebar Learn, Courses, (Marketplace when flagged), Friends, Leagues, Quick notes, Bookmarks, divider, Credits, Profile, Settings. Support rail (`size.supportRail` 280px) at ≥75rem with `C3 Header stats` (streak, daily goal, credits, league). Mobile header: course switcher left, streak + credits stats right (labelled for screen readers), shown once. More rows use the nav row style, icons in text color. Keep programmatic H1 focus for screen readers but drop the visible ring when focus is not keyboard-initiated.
- **Acceptance**:
  - At 1440 every IA destination is reachable from the sidebar with `aria-current=page`; at 390 the five tabs plus More cover the rest.
  - Rail visible ≥1200px, hidden below; every rail item also has a route.
  - Credits balance appears once per viewport.
  - No focus ring on H1 after a mouse navigation; ring still visible after keyboard navigation (test both).
  - Existing `implement_responsive_navigation_shells` tests updated, e2e nav spec covers 1440/390.
- **Analytics at risk**: screen and nav tracking in `lib/analytics.ts` keyed by `Destination` / `ScreenId` from `features/shell/navigation.ts`; ids must not change.
- **Before**: `screenshots/s08-path-lesson-ready--desktop-light.png`, `screenshots/more--mobile-light.png`, `screenshots/s03-courses--mobile-dark.png`
- **After**: `docs/design/canvas/E22-UI01-Shell.dc.html` ([render](boards/E22-UI01-Shell.png))

### UI-2: Foundations cleanup — tokens only, icons only, button rules

- **Views**: all (CSS and shared components).
- **Current**: 124 hex, 74 font-size, 62 radius, 40 raw shadow literals; 194 inline styles; 19 emoji in TSX; text glyphs `▶ ✓ ➤ ✦`; enabled tabs and secondary buttons drawn with the dashed "unavailable" outline (`button:disabled` rule plus `aria-disabled` reuse); desktop buttons stretch full width; labels break mid-word (`overflow-wrap: anywhere` on buttons and tabs); native `<select>` and range inputs unstyled. Bug on main (B1): `.btn:hover` paints every `.btn.sec` primary-hover green under `--info` text (`styles.css:872-883`).
- **Target**: replace literals with `theme.css` variables (worst files first: `setup-chat.css`, `accounts.css`, `wallet.css`, `gamification.css`); emoji and glyphs → `Icon` with accessible names; dashed outline only on truly unavailable controls with visible reason; buttons `inline-size: auto` from 48rem up; `overflow-wrap: normal` + `hyphens: manual` for button/tab labels; `C2 Inputs` styling for select and range (track `raised`, fill `primary`, thumb with `primary-edge`). Secondary hover keeps a surface fill: `.btn.sec:hover:not(:disabled){background:var(--raised)}`, text stays `--secondary`, in light and dark.
- **Acceptance**:
  - A lint script (or stylelint rule via mise task) fails on new color/size/radius literals outside token files; the remaining allowlist is documented.
  - `grep` for emoji ranges in `apps/client/src/**/*.tsx` (non-test) returns 0.
  - No label in the audit set wraps mid-word at 390 or 1440 ("SEARCH", "Friends · 0", "Requests · 0").
  - Visual check of `Components.dc.html` states vs a Storybook-free component test page or e2e screenshot.
  - B1: hovering any enabled `.btn.sec` keeps a `--raised` background and readable `--secondary` text in light and dark (component test plus e2e hover screenshot).
- **Before**: `screenshots/e15-market--desktop-light.png`, `screenshots/s14-friends--mobile-light.png`, `screenshots/s03-courses--desktop-light.png`, `screenshots/bug-sec-hover--desktop-light.png` (B1)
- **After**: `docs/design/canvas/E22-UI02-Foundations.dc.html` ([render](boards/E22-UI02-Foundations.png)); B1 frame [after/ui02-sec-hover.png](after/ui02-sec-hover.png)

### UI-3: Learn path — canvas S08 parity and one primary

- **Views**: Course path `/course/$courseId`, Learn home `/`.
- **Current**: five chunky buttons (Steer, Preview publication draft, Share, Ask the tutor, Download library) and a "Course Cast" link stack above the path; unit banner shows "KEEP EXPLORING / Sample unit" only; START bubble sits above the node; play and done use `▶` / `✓` text; 900px of empty canvas to the right at 1440.
- **Target**: `C4 Learn path node` (72px, 7px edge, icon from `Icon`, START bubble beside the current node, zig-zag kept), unit banner `primary` with eyebrow "Unit 1 · n of m complete" and two inline outline chips (Steer, Outline) as in `canvas/S08-Path.png`. The current node is the only primary on the page. Share, Preview publication draft, Course Cast and Download library move into the course overflow menu (N1). Ask tutor stays as a course-level entry (blue secondary in the course header, route `/course/$courseId/chat`) and in the player (owner decision 3). Needs-credits, generating, failed, offline and locked node states per S08 mobile boards.
- **Acceptance**:
  - One primary-filled control above the fold on the path at 1440 and 390.
  - Node states covered by component tests; locked nodes not focusable, state text present.
  - Every moved action reachable in ≤2 interactions; e2e flows F2–F8 and E15/E16 specs updated, still green.
- **Analytics at risk**: `ui_control_activated` for the moved controls (keep control ids), `course_preview_viewed`.
- **Before**: `screenshots/s08-path-lesson-ready--desktop-light.png`, `screenshots/s08-path-lesson-ready--mobile-light.png`, `screenshots/s08-path-after--desktop-light.png`
- **After**: `docs/design/canvas/E22-UI03-Path.dc.html` ([render](boards/E22-UI03-Path.png))

### UI-4: Steer panel overlap fix and sheet presentation

- **Views**: Steer (E16) from the course path, mobile and desktop.
- **Current**: Steer expands inline while the course action buttons render on top of its content; its chat floats over the unit banner and first node; "Re-plan remaining outline" sits at the bottom of a broken stack.
- **Target**: Steer opens in `C12 Sheet` (full-width on phone, dialog ≤600px on desktop) per `canvas/E16-Steer.png`: scope radio (Next lesson / Rest of course), 500-character counter, fork warning for shared copies, estimate, one primary. Path stays visible behind the backdrop. Focus trapped and restored.
- **Acceptance**:
  - No element overlaps another inside the steer sheet at 1440/390 (e2e bounding-box assertion).
  - Escape closes unless a job is executing; focus returns to the Steer chip.
  - Existing steering e2e specs pass.
- **Before**: `screenshots/e16-steer--desktop-light.png`, `screenshots/e16-steer--mobile-light.png`
- **After**: `docs/design/canvas/E22-UI04-Steer.dc.html` ([render](boards/E22-UI04-Steer.png))

### UI-5: Lesson player — focused shell, toolbar and sticky footer

- **Views**: Player `/lesson/$lessonId`, last slide, immersive mode entry.
- **Current**: at 1440×900 the slide frame is a borderless ~520px blank area and all controls, including "Take lesson test", are below the fold; breadcrumb reads the literal "Course · Lesson"; controls are a wrapping row of uppercase buttons, a native blue slider and "MUTE"; on mobile 11 buttons wrap over three rows; the bookmark toast covers the toolbar.
- **Target**: `canvas/S09-Player.png` focused shell: Exit (icon + label), real course/unit/lesson breadcrumb, `C7 Progress`, "Slide n of m". Slide frame (`size.slideFrame`) on a `surface` card with the dark instructional frame, captions card, `C8 Audio controls` (replay, round play/pause, scrubber, speed, mute as icon buttons with tooltips), then an icon action row with labels (Captions, Transcript, Bookmark, Ask tutor, Quick note). Previous / Next (or "Take lesson test" on the last slide) in a sticky footer, the only primary. Transcript as a side panel ≥75rem, sheet below. Toasts sit above the sticky footer.
- **Acceptance**:
  - At 1440×900 and 390×844 the primary footer action is visible without scrolling on every slide.
  - Breadcrumb shows course and lesson titles from the manifest.
  - Keyboard shortcuts (Space, ←/→) unchanged; hotkey e2e spec green.
  - Reduced motion: no press displacement, no sheet travel.
- **Before**: `screenshots/s09-player--desktop-light.png`, `screenshots/s09-player-last-slide--desktop-light.png`, `screenshots/s09-player--mobile-light.png`, `screenshots/flows/F7-06-slide-bookmarked.png`
- **After**: `docs/design/canvas/E22-UI05-Player.dc.html` ([render](boards/E22-UI05-Player.png))

### UI-6: Player sheets — Ask tutor and Quick note

- **Views**: Ask tutor sheet, Quick note sheet, course tutor chat route.
- **Current**: tutor sheet shows "Lesson paused" in warning colors, an unexplained "i" button, the internal label "TUTOR: PROVISIONAL GLINT", a "far" fragment, short/long reply as radio circles inside buttons, `➤` send and `🎤 Talk`. Notes empty state says "Tap Add note" while the button is "Quick note". Bug on main (B4): `TutorChat` shows an empty "TUTOR:" persona chip when the cast list is empty (seen on the lesson-test hint sheet).
- **Target**: `canvas/S09-Sheets.png` / `S19-Tutor.png`: `C12 Sheet` header "Ask tutor" + close icon, info-tone "Paused while a panel is open", context chip naming the slide, `C9 Chat bubbles`, estimate before send, Stop always reachable, reply length as a segmented control, send and voice as `Icon` buttons. Quick note sheet: labelled textarea, "Enrich with AI" checkbox with its credit estimate, one primary "Save quick note". Character display names only when the learner chose a character; with an empty cast no persona chip renders and Buo is the default avatar (B4).
- **Acceptance**:
  - No internal identifiers in the sheet (test asserts text against a deny-list pattern: UUIDs, `provisional`, version ids).
  - F6, F7, F15 flows green; chat e2e specs green.
  - B4: with an empty cast, `TutorChat` renders no persona chip (unit test) and the lesson-test hint sheet shows Buo.
- **Analytics at risk**: `tutor_sheet` / `tutor_short` / `tutor_long` properties, `action_quote_shown`, `bookmark_added`, `captions_toggled`, `narration_*`.
- **Before**: `screenshots/s09-sheet-ask-tutor--mobile-light.png`, `screenshots/s09-sheet-ask-tutor--desktop-light.png`, `screenshots/s09-sheet-quick-note--mobile-light.png`, `screenshots/bug-tutor-chip--mobile-light.png` (B4)
- **After**: `docs/design/canvas/E22-UI06-Sheets.dc.html` ([render](boards/E22-UI06-Sheets.png)); B4 frame [after/ui06-tutor-test-phone.png](after/ui06-tutor-test-phone.png)

### UI-7: Lesson test and finish — teaching feedback and the completion moment

- **Views**: Lesson test `/lesson/$lessonId/test` (question, correct, correction, retry variant), Finish.
- **Current**: test header pills "Resolved 0 of 1 · Retry queue 1"; progress bar empty grey; correction Continue is a red filled button with a green edge; a generic smiley replaces Buo. Finish: "Lesson complete!", one XP box, only a secondary "Back to your path", no streak tile, no next-lesson card.
- **Target**: `canvas/S10-Test.png`: `C7 Progress` filled by resolved concepts, plain "Question 2 of 5" and "You'll see this idea again" for queued retry variants, `C6 Test choices`, `C5 Feedback banners` (success / danger tone with icon and title), Continue always the primary green button. `canvas/S12-Finish.png`: check medallion, "One idea clearer." (brand copy), XP / streak / topics stat tiles (N3), daily-goal bar, next-lesson card (preparing / needs credits / failed states), Continue primary + Back to learn path secondary. Buo appears beside feedback and on finish.
- **Acceptance**:
  - No red filled button on any test state; danger only on the banner.
  - Finish shows streak and next-lesson state from existing API data; F4, F5, F8 flows green.
  - Reduced motion: finish shows a static check.
- **Before**: `screenshots/flows/F5-07-wrong-answer-explained.png`, `screenshots/s10-test--desktop-light.png`, `screenshots/flows/F8-09-xp-earned-on-the-completion-screen.png`, `screenshots/s10-s12-test-result--mobile-light.png`
- **After**: `docs/design/canvas/E22-UI07-Test-Finish.dc.html` ([render](boards/E22-UI07-Test-Finish.png))

### UI-8: Courses and create flow — one path to a new course

- **Views**: Courses `/courses` (My courses / Discover), Create `/courses/create` (brief, preview, outline, confirm), Marketplace `/marketplace`, Character library and Course Cast (review follow-ups F3–F6).
- **Current**: Courses has no H1, shows example courses above enrolled ones under "My courses", two full-width primaries per example card, "Remove course" as plain text, a dashed unselected tab, and a floating mobile "Create a course" covering cards. Create starts with ~600px of empty space above the first bubble, an unlabeled sparkle icon button, step 4 is a wall of muted lines with internal terms and two primaries with text wedged between buttons; the check-in toast covers the actions. Marketplace "SEARC/H" wraps, empty state reads "This course isn't available.", full-width Retry primary.
- **Target**: `canvas/S03-Courses.png`: H1 "Courses", enrolled course tiles (`Card / course tile`) with progress first, example courses only as the empty state when the learner has no course, otherwise in Discover (owner decision 2), one "Create a course" primary in the header. `canvas/S04-Create.png`: guided chat column anchored to the top with `C14 Guided chat` and the `C15 Live summary` panel beside it ≥75rem, stepper Brief · Preview · Outline · Create, confirm step as a plain cost summary card (`Wallet / offer`: "Up to 55 credits from your daily and purchased credits; unused credits return") with one primary. Marketplace: label-sized Search, empty state "No courses match. Create this course" per E15-Market.
- **Acceptance**:
  - No revision numbers or spend-order arrows in learner copy (deny-list test). The pricing version moves into a "Pricing details" disclosure and `pricing_version_exposed` / `action_quote_shown` still fire when the quote is shown (owner decision 4).
  - One primary per create step; F2 flow green; `courses-*` e2e specs green.
- **Analytics at risk**: `example_courses_viewed`, `action_quote_shown`, `pricing_version_exposed`.
- **Follow-ups from PR review (F3–F6)**:
  - F3 `CourseCast.tsx:54`, `:135`. Current: `setError(err.message)` shows server and network text verbatim. Target: map errors to learner copy ("Couldn't load the cast. Check your connection and retry.") with a Retry button; raw text only in the console/Sentry. Acceptance: unit test that a thrown `Error("upstream 503: …")` renders the mapped copy, not the message.
  - F4 `CharacterLibrary.tsx:275-283` (alert `:204-227`). Current: a 503 on list load says "Try again" with no action next to it. Target: list-load failure renders an inline error state in the list slot with a "Retry" button that reloads; copy says what failed. Acceptance: integration test mocks a 503 on list, asserts the error state has a working Retry that loads the list.
  - F5 `CharacterLibrary.tsx:103-107`. Current: local `invalid_spec` validation reads as a vague request failure ("Character request failed" in review) and prefixes the code. Target: title "Check this character" with the specific field problems listed next to the fields; no error codes in learner copy. Acceptance: unit test for an invalid draft asserts the new title, per-field messages, and no `invalid_spec` text.
  - F6 `CharacterLibrary.tsx:204`, form `:275`. Current: the edit alert renders at the top of the library, off-screen above the edit form at 390. Target: edit errors render inside the form above the actions and receive focus. Acceptance: e2e at 390 asserts the alert is in the viewport after a failed save.
- **Before**: `screenshots/s03-courses--desktop-light.png`, `screenshots/s03-courses--mobile-dark.png`, `screenshots/s04-create-start--desktop-light.png`, `screenshots/flows/F2-07-creation-cost.png`, `screenshots/e15-market--desktop-light.png`
- **After**: `docs/design/canvas/E22-UI08-Courses-Create.dc.html` ([render](boards/E22-UI08-Courses-Create.png))

### UI-9: Credits wallet and shop — plain money language

- **Views**: Credits `/credits` (Wallet, Browse prices, Course creation costs), `/credits/billing`.
- **Current**: "Approved pricing · usd-voice-preview-2026-11-23", four equal stat cards including "0 · 0", activity rows "Settled · 6f138569-…:content:164", check-in grants shown with source "Purchased", tab labels wrap to two rows on mobile, extra "View credit options" button beside tabs.
- **Target**: `canvas/S16-Wallet.png` / `S17-Shop.png`: Available balance as the one large figure (credit role), daily meter (`C7` in credit-icon fill) with local reset time, purchased and reserved as smaller rows, activity rows "Reserved · Lesson 3 · Astronomy basics" with tabular amounts and the right source ("Daily", "Check-in", "Purchased"). Pricing version only in a details disclosure for support. `C10 Offer card` on the shop.
- **Acceptance**:
  - No UUIDs or version strings visible outside a "Details" disclosure (deny-list test).
  - Activity row label maps every ledger kind (reserve, settle, release, grant, purchase, check-in) to learner copy; unit test per kind.
  - F9 flow green.
- **Analytics at risk**: `pricing_version_exposed` must keep firing (it is the evidence that the approved pricing version was shown).
- **Before**: `screenshots/s16-wallet--desktop-light.png`, `screenshots/s16-wallet--mobile-dark.png`, `screenshots/s17-shop-billing--desktop-light.png`
- **After**: `docs/design/canvas/E22-UI09-Wallet.dc.html` ([render](boards/E22-UI09-Wallet.png))

### UI-10: Social and progress — streak, leagues, friends, profile

- **Views**: Streak `/streak`, Leagues `/leagues`, Friends `/friends`, Profile `/profile`, Share dialog (E15).
- **Current**: Streak count in plain black with "Today is done" in an input-like box and an orphan "Learning analytics and exports" line. Leagues is a bare table where everyone is "Learner" with dashed pager buttons. Friends mobile splits tab labels mid-word and shows "ADD" and "ADD A FRIEND" primaries. Profile stacks two guided chats inline, offset from the column, with clipped bubbles. Share asks "Who can open this course?" then "Change who can open it?".
- **Target**: Streak per `canvas/S13-Streak-Leagues.png`: streak number in `streak` role with flame icon, freezes "n of 2 · applied automatically" with next milestone, calendar with `C13` states. Leagues: ranked rows with avatar initial, display name or username, XP tabular, labelled promotion zone. Friends per `canvas/S14-Friends.png`: one primary "Add a friend", tabs as `C11` segmented control that scrolls or abbreviates without mid-word breaks, friend rows with friend-streak status. Profile: summary rows (goal, level, daily time) with Edit opening the guided chat in a sheet. Share per `canvas/E15-Share.png`: radio cards + Copy link, no chat.
- **Acceptance**:
  - F12 flow green; share e2e specs green.
  - No guided chat rendered inline on Profile; chat opens in a sheet and its summary panel matches C15.
- **Before**: `screenshots/s13-streak--desktop-light.png`, `screenshots/s13-leagues--mobile-light.png`, `screenshots/s14-friends--mobile-light.png`, `screenshots/profile--desktop-light.png`, `screenshots/e15-share--desktop-light.png`
- **After**: `docs/design/canvas/E22-UI10-Social.dc.html` ([render](boards/E22-UI10-Social.png))

### UI-11: Dark mode and settings pass

- **Views**: Quick notes (list and note detail), Bookmarks, Settings, lesson finish, signed-out landing locale, plus every route in dark at 1440/390.
- **Current**: Quick notes H1 and empty-state heading near-invisible in dark, search field and "Not reviewed" chip stay light, white divider, `📝` empty icon. Settings has no H1, tabs wrap to two rows at 1440, the theme segmented control has no label and the Language label floats right of it, native selects, a detached Save bar. Bugs on main: (B2) the finish heading "Lesson complete!" is inline `#2B2B2B` (`LessonTest.tsx:461`), invisible in dark, and "Back to your path" stays a white button; (B3) `NotesPage.tsx` has 81 inline style blocks with about 40 raw hexes, so "Back to notes", "Export markdown" and "Delete" render white in dark.
- **Target**: all colors from mode tokens (`color.dark`), no `#fff`/`#F5F5F5` literals; Notes list + detail per `canvas/S21-Notes.png` with an `Icon` empty state and Buo line; note actions as secondary buttons on `--surface`, Delete with `--danger` text (B3). Finish heading and actions from mode tokens (B2; UI-7 owns the finish layout). Settings per `canvas/S23-Settings.png`: H1 "Settings", tabs Appearance / Lessons & audio / Reminders / Privacy & social / Plan & account, label-left rows (Theme: System Light Dark; Language; Reduce motion with its explanation; Text size), save inline per section or autosave with toast.
- **Acceptance**:
  - axe passes on every audited route in dark, Quick notes included (remove the exclusion noted in `reviews/ux-simplify-2026-11-24/dark-contrast.md`).
  - Text/background pairs only from the contrast table in `design-system.md`.
  - F10 flow green.
  - B2 and B3: no inline color literals left in `LessonTest.tsx` or `NotesPage.tsx`; axe in dark covers the finish screen and the note detail.
- **Follow-ups from PR review (F1, F2, F7)**:
  - F1 `NotesPage.tsx:536`. Current: "Search notes" label is hidden with `position:absolute; left:-9999px`; in Arabic (RTL) at 390 the page scrolls to the empty off-screen area and looks blank. Target: use the shared visually-hidden class (clip pattern, no offset) for every hidden label. Acceptance: e2e with locale `ar` at 390 asserts the Notes H1 is in the viewport and `scrollWidth <= clientWidth`; grep for `-9999px` in `apps/client/src` returns 0.
  - F2 `NotesPage.tsx` (list). Current: Notes list rows, search field and chips keep light colors in dark. Target: list uses mode tokens per `canvas/S21-Notes.png` dark frames. Acceptance: covered by the dark axe scan on Quick notes (list and detail).
  - F7 `LandingShell.tsx:11`. Current: landing wraps itself in its own `UiPreferencesProvider`, so a locale chosen on landing sets `dir=rtl` only there; the sign-in chat and share preview render English. Target: one signed-out preferences provider above landing, sign-in and share preview, persisting the chosen locale until sign-in, then handing it to account preferences. Acceptance: e2e picks Arabic on landing, opens sign-in and a share preview, asserts `dir=rtl` and Arabic copy on both.
- **Before**: `screenshots/s21-notes--desktop-dark.png`, `screenshots/s21-notes--mobile-dark.png`, `screenshots/s23-settings--desktop-light.png`, `screenshots/bug-finish--desktop-dark.png` (B2), `screenshots/bug-note-detail--mobile-dark.png` (B3)
- **After**: `docs/design/canvas/E22-UI11-Dark-Settings.dc.html` ([render](boards/E22-UI11-Dark-Settings.png)); B2 frames [after/ui11-finish-desktop-dark.png](after/ui11-finish-desktop-dark.png), [after/ui11-finish-phone-dark.png](after/ui11-finish-phone-dark.png); B3 frame [after/ui11-note-detail-phone-dark.png](after/ui11-note-detail-phone-dark.png)

### UI-12: Purposeful motion (tokens only)

- **Views**: Finish, path return, sheets and dialogs, progress bars, test feedback.
- **Current**: sheets and dialogs appear with no entry; native `<progress>` bars jump; finish is static; test feedback appears instantly. Mascot and skeleton loops already respect reduced motion.
- **Target**: the five accepted items in audit "Motion": M1 finish medallion + XP tween (`slow`), M2 path node done → next current (`normal`), M3 sheet/dialog entry (`normal`, `enter`; exit faster), M4 progress fill via `scaleX` (`normal`, `standard`), M5 feedback banner rise (`fast`–`normal`). Only `transform` and `opacity`. Nothing on nav, tabs, hotkeys, lists or tables.
- **Acceptance**:
  - All durations and easings reference tokens; reduced motion (OS or learner setting) sets them to `none` (test with `emulateMedia({ reducedMotion: "reduce" })`).
  - No animation longer than 420ms; no looping animation added.
- **Before**: `screenshots/flows/F8-09-xp-earned-on-the-completion-screen.png`, `screenshots/e15-share--desktop-light.png`, `screenshots/flows/F5-07-wrong-answer-explained.png`
- **After**: `docs/design/canvas/E22-UI12-Motion.dc.html` ([render](boards/E22-UI12-Motion.png))

## New components and tokens (approved)

Approved by the owner (decision 5). Added in the design PR: N1–N4 on `canvas/Components.dc.html` and in the `design-system.md` component inventory; T1 `color.light/dark.border-decorative` (#E3E3E3 / #2E4148) and T2 `size.toast-offset` in `tokens.json`, `theme.css` and the prototype, with token parity passing.

| ID | Name | Kind | States | Why |
| --- | --- | --- | --- | --- |
| N1 | Course overflow menu | Component (variant of C12 sheet on phone, popover on desktop) | closed, open, item disabled with reason | Holds Share, Preview publication draft, Course Cast, Download library so the path keeps one primary (UI-3) |
| N2 | Support rail | Component (extends C17) | loading, offline as-of, zero credits | IA defines a 280px rail but no component exists in code (UI-1) |
| N3 | Stat tile | Component (extends C3) | XP, streak, topics, freeze earned; with role-colored header band | Finish and streak need the tiles drawn on S12/S13 (UI-7, UI-10) |
| N4 | Activity row label map | Copy component | one per ledger kind | Plain wallet labels instead of raw references (UI-9) |
| T1 | `color.light/dark.border-decorative` | Token | — | `#E3E3E3` decorative border is documented in prose but is not a token; literals spread instead (UI-2) |
| T2 | `size.toast-offset` (96px) | Token | — | Toasts must clear the player sticky footer and mobile tab bar (UI-5) |

## Owner decisions

1. **Navigation**: restore Friends, Leagues and Bookmarks in the desktop sidebar. UI-1 restores them; the IA stays unchanged.
2. **Example courses**: shown on My courses only as the empty state (learner has no course); otherwise they live in Discover.
3. **Ask tutor**: kept both as a course-level entry on the path and in the player.
4. **Pricing version**: moves into a "Pricing details" disclosure next to each quote; `pricing_version_exposed` / `action_quote_shown` still fire when the quote is shown.
5. **New components and tokens**: N1–N4 and T1–T2 approved.

# UI audit: unslop, taste and motion (2026-12-03)

Audit of the live web client at `main` (`52f8f08c`) against `docs/design/brand.md`, `design-system.md`, `information-architecture.md`, `screens.md`, `tokens.json` and the canvas boards. It feeds [epic.md](epic.md).

## Method

- **Stack.** The disposable full-stack e2e stack (`infra/e2e/stack.sh`) with `ENGINE_PROVIDER_MODE=mock`, as its own Compose project (`duolify-design`, port 18571), built from the `qa-52f8f08c` images. No AI credits spent. The stack was taken down afterwards.
- **Flow suite.** `client:e2e-stack` ran all 19 flows green (5.8 min). Selected step screenshots (desktop 1280×900, light) are in `screenshots/flows/<flow>-<nn>-<step>.png`.
- **Matrix capture.** A one-off Playwright spec ([capture.flow.ts.txt](capture.flow.ts.txt), copy it into `apps/client/e2e-stack/` to rerun for "after" shots) signed up a learner, created a course, played lesson 1, took the test and then visited every route at 1440×900 and 390×844 in light and dark (`emulateMedia`, reduced motion). Files: `screenshots/<view>--<desktop|mobile>-<light|dark>.png` (126 files).
- **Canvas.** Every `docs/design/canvas/*.dc.html` board rendered without the canvas runtime to `screenshots/canvas/<board>.png`. Rendering is faithful except the Nunito web font falls back.
- **Skills.** `unslop` (signs, nine passes), `design-taste-frontend` (app-UI rules only), `find-animation-opportunities` (gate: frequency, purpose, speed, function). Where a skill conflicts with the project guideline, the guideline wins (see below).
- **Limits.** The mock engine makes one unit with one lesson and one-question tests, with "Sample" slide text in an unstyled serif. The zig-zag path, multi-unit banners and real Motion HTML slides could not be seen live, so those views are judged against the canvas and CSS. Moderator console needs a moderator role; the learner sees "This page isn't available". Mobile Tauri shells were not run.

## Direction (unslop, grounded in brand.md)

- **Product.** Turns any topic a person wants to keep learning into short daily lessons, tests and streaks.
- **Character.** Chunky, patient, curious. (brand.md: bright, curious, precise, optimistic, respectful of time.)
- **World.** A tabletop of rounded game tiles with solid darker edges, orbit lines and small annotations (brand.md "Palette and illustration").
- **Moments.** The learn path (nodes, unit banner, START bubble) and the finish screen (check, stat tiles, next lesson). Buo the mascot appears only in guided chat, empty states and completion.
- **Signature.** The 4px solid edge under every tile (`elevation.press`, `*-edge` tokens), used on actions, path nodes and stat tiles only, not on every box.

### Skill rules overridden by the project guideline

| Skill rule | Project rule that wins |
| --- | --- |
| unslop: headings 400–500, no 800/900 | `design-system.md` type scale: title/heading/display at 900 (owner's theme revision 2026-11-09) |
| unslop: no uppercase tracked labels | Short button labels uppercase with 0.8px tracking; small eyebrows allowed |
| unslop: quiet neutral chrome, one accent | Duolingo-style role colors (green action, blue selection, yellow XP, orange streak, violet credits) are the brand. The fix is to use each role only for its meaning, not to drop them |
| taste: marketing hero rules | Ignored: app UI only. Welcome is the only marketing-like screen |

Everything else in the skills applies: 4px grid, equal things equal, one primary action per view, no emoji as icons, no internal IDs in copy, sentence case, no `!`, tabular numbers, nested radius, motion with a purpose.

## Cross-cutting findings, ranked by impact

Impact = how many views × how often a learner sees it × how badly it breaks trust or the core loop.

| # | Finding | Views | Evidence |
| --- | --- | --- | --- |
| 1 | **Action pile-up, no single primary action.** Course path stacks five buttons (Steer, Preview publication draft, Share, Ask the tutor, Download library) plus a "Course Cast" link above the path. Create step 4 has two primaries plus inline text between buttons. Player mobile shows 11 chunky buttons. Friends mobile has two primaries ("ADD", "ADD A FRIEND"). Courses shows full-width primary START on example cards next to "Create a course". | Path, Create, Player, Friends, Courses, Market, Settings | `s08-path-lesson-ready--desktop-light.png`, `--mobile-light`, `flows/F2-07-creation-cost.png`, `s09-player--mobile-light.png`, `s14-friends--mobile-light.png`, `s03-courses--desktop-light.png` |
| 2 | **Steer panel renders under the course action buttons.** Opening Steer overlaps "Preview publication draft", "Share course", "Ask the tutor" and "Download library" over the panel text; the steer chat floats over the unit banner and path node. Blocks a paid flow. | Path / E16 Steer | `e16-steer--desktop-light.png`, `--mobile-light` |
| 3 | **Dark mode breaks on several routes.** Quick notes H1 and empty-state heading near-invisible (dark text on `#131F24`), search field and "Not reviewed" chip stay light, white column divider. The ux-simplify dark-contrast review excluded Quick notes. | Notes (also check Bookmarks, guided chat) | `s21-notes--desktop-dark.png`, `--mobile-dark`, `reviews/ux-simplify-2026-11-24/dark-contrast.md` |
| 4 | **Internal data in learner copy.** Raw ledger references `Settled · 6f138569-…:content:164`, pricing version `usd-voice-preview-2026-11-23`, "Confirmed revision 1", "Check-in Credits → purchased/subscription 55", "Original terms …", "TUTOR: PROVISIONAL GLINT", test pills "Resolved 0 of 1 · Retry queue 1", "0 · 0" purchased/subscription. brand.md: prices explicit and plain. Note: `pricing_version_exposed` in `lib/analytics.ts` suggests the version string is shown on purpose; move it to a disclosure rather than delete it (owner question). | Wallet, Create confirm, Tutor sheet, Test | `s16-wallet--desktop-light.png`, `flows/F2-07-creation-cost.png`, `s09-sheet-ask-tutor--mobile-light.png`, `flows/F5-07-wrong-answer-explained.png` |
| 5 | **Learn path drifts furthest from the canvas.** No support rail at ≥75rem (streak, daily goal, credits, league summary), unit banner lacks "Unit 1 · n of m complete" and inline Steer/Outline chips, START bubble sits above the node instead of beside, play icon is a `▶` text glyph, completed node uses `✓` text, no course switcher header. | Path, Learn home | `s08-path-*.png` vs `canvas/S08-Path.png`, `canvas/D1-Learn.png` |
| 6 | **Player chrome: controls fall below the fold and read as a form.** At 1440×900 the slide frame is a borderless 520px blank area and every control (play, next, Take lesson test) is off-screen. Breadcrumb is the literal "Course · Lesson". Controls are a wrapping row of uppercase chunky buttons, a native blue range slider and text "MUTE", instead of the canvas toolbar (round play, scrubber, speed, icon actions with labels, sticky Previous/Next footer). | Player, Sheets | `s09-player--desktop-light.png`, `s09-player-last-slide--desktop-light.png`, `flows/F7-06-slide-bookmarked.png` vs `canvas/S09-Player.png` |
| 7 | **Desktop navigation drops IA destinations.** Sidebar shows Learn, Courses, Quick notes, Credits, Profile, Settings. Friends, Leagues, Bookmarks (and Marketplace when flagged) are unreachable from desktop nav; `/more` has no desktop entry. IA and canvas list all of them. Source: `features/shell/navigation.ts` `learningNavigation`. | Shell (all desktop) | any `--desktop-*` shot vs `canvas/S08-Path.png` sidebar, `information-architecture.md` |
| 8 | **Header stats duplicated and unlabeled.** Mobile header says "Credits / 226 credits" on every route, Courses repeats a gem pill "226" beside it. Desktop sidebar has unlabeled pills "🔥 1", "◆ 226", "⚡ 15 / 20" while the IA puts these in the support rail. The tour's "Your daily goal and streak" target is a floating underlined pill at the top of Learn. | Shell, Courses, Learn | `s03-courses--mobile-dark.png`, `flows/F14-03-tour-step-2-of-5.png` |
| 9 | **Finish and test feedback lack the canvas moment.** Finish: "Lesson complete!" with `!`, one XP box, only a secondary "Back to your path", no streak tile, no next-lesson state, no primary Continue. Test: correction CTA is a red danger button with a green edge, a generic smiley stands in for Buo, empty grey progress bar. brand.md: corrections teach, never punish. | Finish, Test | `flows/F8-09-xp-earned-on-the-completion-screen.png`, `flows/F5-07-wrong-answer-explained.png` vs `canvas/S12-Finish.png`, `canvas/S10-Test.png` |
| 10 | **Emoji and text glyphs as icons.** `📝` empty state (Notes), `🔖` toast, `🎤` Talk, `➤` send, `▶` play, `✓` done, `✦` sparkle icon button for guided create. brand.md: emoji are not the production icon set. 19 emoji in `.tsx`. | Notes, Bookmarks, Player, Tutor, Path, Create | `s21-notes--desktop-dark.png`, `flows/F7-06-slide-bookmarked.png`, `s09-sheet-ask-tutor--mobile-light.png`, `s04-create-start--desktop-light.png` |
| 11 | **Guided chat embedded everywhere, misaligned.** Profile stacks two chat widgets inline, offset from the column, with clipped bubbles ("Use this level?") behind the quick-reply tray. Share dialog asks "Who can open this course?" then "Change who can open it?" for one setting. | Profile, Share, Steer, Create | `profile--desktop-light.png`, `e15-share--desktop-light.png` |
| 12 | **Layout and type mechanics.** Words break mid-word ("SEARC/H", "Friend/s · 0", "Reque/sts"). Disabled buttons use dashed outline so "Discover" tab, "Previous" and "Explore this topic" look broken. Full-width secondary buttons on 1000px desktop rows (Steer, Back to courses, Retry). Native `<select>` and range inputs unstyled. Settings has no H1 and labels detached from controls. Courses has no H1. Every H1 shows a 3px focus box on load (programmatic focus with `[tabindex="-1"]:focus-visible`). | Market, Friends, Courses, Player, Settings, all | `e15-market--desktop-light.png`, `s14-friends--mobile-light.png`, `s23-settings--desktop-light.png`, `d3-moderator--desktop-light.png` |
| 13 | **Unthemed one-off values in CSS.** 124 hex literals outside tokens (42 in `setup-chat.css`), 74 literal font sizes, 62 literal radii, 40 raw box-shadows, 194 inline `style={{}}` in TSX. | All | `apps/client/src/**/*.css` |
| 14 | **Toasts overlap content.** Check-in toast and bookmark toast sit over primary controls (Create preview buttons, player toolbar) instead of a reserved toast area. | Create, Player | `flows/F2-05-course-preview.png`, `flows/F7-06-slide-bookmarked.png` |

## Per-view audit

`D` desktop 1440, `M` mobile 390, `L`/`K` light/dark. Unslop signs use the skill's names.

| View (IA / canvas) | Screenshots | Unslop + taste | Drift from canvas / guideline |
| --- | --- | --- | --- |
| Welcome S01 | `s01-welcome--*` | Centered template stack with empty lower half; no Buo or tile illustration; age checkbox drawn as a circle (reads as radio); three link-styled footers. Copy is good. | Canvas S01: split hero with the orbit-and-tiles illustration, three role-colored step chips, mobile CTAs pinned to the bottom; S02 guided chat has a step rail and a "What I've understood" summary panel. |
| First-run welcome + tour | `d1-learn-home--*`, `flows/F14-0*` | Modal with four stacked actions (one disabled dashed). Tour step 2 points at a floating pill. | IA: support rail holds goal/streak; tour should point there. |
| Learn home D1 | `d1-learn-home--*` | Same as path; no rail. | D1 board: sidebar + main + 280px rail. |
| Courses S03 | `s03-courses--*` | No H1; examples above enrolled courses on "My courses"; two full-width primaries per example; "Remove course" plain text in card; dashed unselected tab; mobile floating Create overlaps cards. | Canvas S03: My courses lists enrolled courses with unit/lesson progress; Discover links into the marketplace. |
| Create S04–S07 | `s04-create-start--*`, `flows/F2-0*` | Empty 600px gap above the first chat bubble; sparkle icon-only button; preview iframe unstyled; step 4 is a wall of muted lines with internal terms; two primaries; text between buttons; toast covers actions. | Canvas S04 and S01/S02 pattern: chat column, step rail, live summary panel (C15). |
| Path S08 | `s08-path*--*` | Five-button pile-up; glyph icons; START above node; huge empty right side at 1440. | See finding 5. |
| Player S09 | `s09-player*--*`, `flows/F7-06` | Controls off-screen on desktop; uppercase button wall on mobile; native slider; "Course · Lesson" placeholder; mascot top-right decorative. | Canvas: icon toolbar (C8), sticky footer, transcript side panel on desktop. |
| Sheets S09 | `s09-sheet-ask-tutor--*`, `s09-sheet-quick-note--*`, `flows/F6-0*` | Tutor: "Lesson paused" in warning colors (not a warning), "i" button, internal character name, radio inside a button for reply length, `➤`/`🎤`. | Canvas S09-Sheets/S19: "Paused while a panel is open", context chip naming the slide, estimate before send, Stop always reachable. |
| Test S10 / S11 | `s10-test*--*`, `flows/F4-0*`, `flows/F5-0*` | Jargon pills; red primary on correction; smiley icon; progress empty while answering. Choice cards are close to canvas C6 (good). | Canvas S10: radio choices, correction persists until "Continue test", retry variant queued with explanation. |
| Finish S12 | `s10-s12-test-result--*`, `flows/F8-09` | Flat; no primary; `!`. | Canvas S12: check medallion, XP/streak/topics tiles, next-lesson card, Continue + Back. |
| Streak S13 | `s13-streak--*` | No hero; streak number in black; "Today is done" in an input-like box; orphan "Learning analytics and exports" line; full-width "Show as list". | Canvas S13: streak in streak role color, freezes "1 of 2 · applied automatically" with next milestone, local-time calendar. |
| Leagues S13 | `s13-leagues--*` | Bare table; all rows "Learner"; dashed pager buttons. | Canvas S13: ranked rows and a labelled promotion zone. |
| Friends S14 | `s14-friends--*`, `flows/F12-0*` | Two primaries; tab labels split mid-word on mobile; "ADD" unlabeled; empty detail column. | Canvas S14: friend rows with avatar, streak and today's status. |
| Wallet S16 | `s16-wallet--*`, `flows/F9-0*` | Four equal stat cards; UUID ledger; pricing version string; source "Purchased" on check-in rows. | Canvas S16: activity rows read "Reserved · lesson 3", source and amount; no raw IDs. |
| Shop S17 | `s17-shop-billing--*` | Same tab pile; see wallet. | Canvas S17 offer cards (C10). |
| Notes / Bookmarks S21–22 | `s21-notes--*`, `s21-bookmarks--*`, `flows/F7-0*` | Dark mode broken; `📝`; copy says "Add note" while button is "Quick note". | Canvas S21: notes list with filters; the source link names the lesson. |
| Settings S23 | `s23-settings--*` | No H1; tabs wrap to two rows at 1440; theme segmented control has no label; Language label floats right; native selects; Save as a separate bottom bar. | Canvas S23: tabs Appearance, Lessons & audio, Reminders, Privacy & social, Plan & account; Appearance row "System Light Dark" with Reduce motion explained. |
| More | `more--*` | Underlined links with multicolor icons; no row affordance; Marketplace missing. | IA: More holds Leagues, Bookmarks, Credits, Profile, Settings as ordinary links; Marketplace belongs in the sidebar/Discover (E15-Market). |
| Marketplace E15 | `e15-market--*` | "SEARC/H" wrap; empty state copy "This course isn't available."; full-width Retry primary. | Canvas E15-Market: no-results state offers "Create this course"; enrolled copies show version/update state. |
| Share E15 | `e15-share--*` | Repeated question; grey quick-reply tray; otherwise solid. | Canvas E15-Share: radio cards that explain who can see, then Copy link / New link / Revoke link. No chat. |
| Steer E16 | `e16-steer--*` | Overlap bug (finding 2). | Canvas E16: scope radio, 500-character counter, fork warning for shared copies. |
| Profile | `profile--*` | Two inline chats; misaligned; underlined link + full-width button. | IA: personal view, per-course level link. |
| Not found / Moderator D3 | `not-found--*`, `d3-moderator--*` | Full-width secondary button; focus box on H1. | D3 not reachable as learner (expected). |

## Motion (find-animation-opportunities)

Existing motion: chunky press (`--duration-press`, 3px), toast-in, guided-chat bubble-in, tutor-in, course skeleton shimmer, mascot rig (48 keyframes, gated by preferences), steering/market/sharing small rises. 20 CSS files honor `prefers-reduced-motion`. Sheets and dialogs appear with no entry; progress bars are native `<progress>` and jump.

Accepted (all use existing tokens `duration.normal` 240ms, `duration.slow` 420ms, `ease.enter`, `ease.standard`; all collapse to `duration.none` under reduced motion):

| # | Where | Gate (frequency / purpose / speed / function) | Recipe |
| --- | --- | --- | --- |
| M1 | Finish S12: check medallion and XP tile | Rare / delight / 420ms / no reading blocked | Medallion `scale(.9)→1` + opacity, then XP number tween 0→N over 420ms with `tabular-nums`; streak tile follows 60ms later. One accent only, no confetti. |
| M2 | Path node becomes done when returning from finish | Occasional / state indication / 240ms / helps | Node fill crossfades current→accent and the next node's lock fades out; START bubble moves to the next node with `transform` only. |
| M3 | Sheets and dialogs (tutor, quick note, share, steer) | Occasional / spatial consistency / 240ms enter, 160ms exit / helps | Mobile: `translateY(100%)→0` with `ease.enter`; desktop dialog: opacity + `scale(.97)→1`. Backdrop opacity only. Use `@starting-style` or the existing sheet component. |
| M4 | Daily goal, slide progress and test progress bars | Occasional / state indication / 240ms / helps | Replace native `<progress>` fill with a `transform: scaleX()` fill on the C7 progress component, `ease.standard`. |
| M5 | Test feedback banner (correct / not quite) | Tens per lesson / feedback / 140–240ms / helps | Banner rises 8px + fades from the bottom; no shake, no color flash, no sound by default. |

Rejected: sidebar and tab switching (100+/day), hotkeys overlay (keyboard-initiated), course cards stagger on Courses (frequent, information-dense), wallet table rows (data to read), mascot idle loops outside chat and completion (continuous motion forbidden by design-system.md), skeleton shimmer kept only while loading.

## Code facts used above

- Navigation subsets: `apps/client/src/features/shell/navigation.ts` (`learningNavigation`, `accountNavigation`, `moreDestinations`).
- Focus ring on every routed H1: `apps/client/src/styles.css` rule `[tabindex="-1"]:focus-visible`.
- Path node glyphs and START: `apps/client/src/LearnPath.tsx`, `.node*` in `styles.css` (zig-zag via `.node-row:nth-child(even)` exists).
- Emoji: `ImmersiveLayer.tsx` (5), `CourseReviews.tsx` (3), `BookmarksPage.tsx` (2), `LessonPlayer.tsx` (2), `LearnPath.tsx`, `VoiceButton.tsx`, `NotesPage.tsx`, `StepWidget.tsx`, `CourseCard.tsx`, `CheckoutReturn.tsx`, `TutorChat.tsx`, `SetupChat.tsx`.
- Hex literals outside tokens: `setup-chat.css` 42, `accounts.css` 18, `mascot.css` 16, `styles.css` 9, `sharing.css` 7, `characters.css` 7.

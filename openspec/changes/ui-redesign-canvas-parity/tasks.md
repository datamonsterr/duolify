## 1. Design (this change)
- [x] 1.1 Record owner decisions 1–5 in `docs/design/reviews/ui-redesign-epic/epic.md`
- [x] 1.2 Add T1 `border-decorative` and T2 `size.toast-offset` to `tokens.json`, `theme.css` and the prototype; `node docs/design/prototype/check.mjs --tokens` passes
- [x] 1.3 Add N1–N4 to `canvas/Components.dc.html` and the component inventory in `design-system.md`
- [x] 1.4 Draw boards `E22-UI01` to `E22-UI12` (desktop 1440, phone 390, dark where audited) and `E22-BeforeAfter`; register them on canvas page `p10`; commit PNG renders
- [x] 1.5 `openspec validate ui-redesign-canvas-parity --strict` passes
- [ ] 1.6 Owner reviews the canvas; then file the epic and run `/to-tickets` (one sub-issue per UI-n)

## 2. UI-2 Foundations (first)
- [x] 2.1 E2E: no label wraps mid-word at 390 and 1440 on the audited routes; enabled tabs and secondary buttons have no dashed outline
- [x] 2.2 Integration: style lint fails on new color, font-size, radius or shadow literals outside token files
- [x] 2.3 Unit: emoji scan of non-test TSX returns 0; `Icon` names cover the replaced glyphs
- [x] 2.4 Code: replace literals with tokens (worst files first), emoji and glyphs with `Icon`, button and tab label wrapping, select and range styling
- [x] 2.5 Bug on main: add `.btn.sec:hover:not(:disabled){background:var(--raised)}` (`styles.css:872-883`) so secondary buttons keep a readable surface on hover; component test asserts the hover background is not `--primary-hover`

## 3. UI-1 Shell
- [x] 3.1 E2E: desktop sidebar lists every IA destination with `aria-current`; support rail at 1440 and hidden at 1100; More lists the rest on phone
- [x] 3.2 Integration: rail cards read the same values as header stats (streak, goal, credits, league), offline as-of state
- [x] 3.3 Unit: navigation config includes Friends, Leagues and Bookmarks; rail loading and zero-credit states
- [x] 3.4 Code: restore sidebar items, add the N2 support rail, remove duplicate stat pills

## 4. UI-3 Learn path and UI-4 Steer
- [ ] 4.1 E2E: one primary on the path; N1 keyboard flow; Steer opens as dialog (desktop) and sheet (phone) without overlapping the path; `ui_sheet_opened` and existing share, preview, cast and download events unchanged
- [ ] 4.2 Integration: needs-credits, generating, failed, offline and locked node states
- [ ] 4.3 Unit: N1 disabled-with-reason items; node state to label mapping
- [ ] 4.4 Code: S08 path nodes and unit banner, course header with Ask tutor and N1, Steer dialog and sheet

## 5. UI-5 Player and UI-6 Sheets
- [ ] 5.1 E2E: focused shell with Exit, progress and sticky footer at 1440 and 390; toast at `size.toast-offset`; tutor and note sheets pause playback; narration and caption events unchanged
- [ ] 5.2 Integration: last slide footer, revisit mode, tutor estimate before send, Stop reachable
- [ ] 5.3 Unit: toast placement and queue; sheet focus trap and restore
- [ ] 5.4 Code: player layout, toolbar, footer, tutor panel (desktop) and sheet (phone), Quick note sheet in dark
- [ ] 5.5 Bug on main: `TutorChat` renders no persona chip when the cast is empty (main shows an empty "TUTOR:" chip); Buo stays the default avatar; unit test for the empty-cast case

## 6. UI-7 Test and finish
- [ ] 6.1 E2E: "Question n of m", feedback banners with icon and title, finish with N3 tiles and one green Continue; `lesson_test_*` events unchanged
- [ ] 6.2 Integration: next-lesson preparing, needs-credits and failed states on finish
- [ ] 6.3 Unit: N3 tile variants and contrast pairs
- [ ] 6.4 Code: test layout, feedback banner, finish screen

## 7. UI-8 Courses, create and marketplace
- [ ] 7.1 E2E: examples only in the empty state; one Create a course primary; create confirm with cost card and Pricing details; `action_quote_shown`, `pricing_version_exposed`, `example_courses_viewed` fire once
- [ ] 7.2 Integration: deny-list test for revision numbers and spend-order arrows in learner copy
- [ ] 7.3 Unit: course tile states; disclosure keeps version text in the DOM
- [ ] 7.4 Code: Courses H1 and tiles, create focused shell, marketplace search and empty state
- [ ] 7.5 Review follow-ups F3–F6 (Characters): `CourseCast.tsx:54`, `:135` map errors to learner copy with Retry instead of raw `err.message`; `CharacterLibrary.tsx:275-283` list-load 503 shows an error state with a working Retry; `invalid_spec` titled "Check this character" with per-field messages and no codes; edit errors render inside the form and are visible at 390

## 8. UI-9 Wallet
- [x] 8.1 E2E: one available figure, daily meter, activity rows with N4 labels and no UUIDs, Pricing details disclosure; `pricing_version_exposed` fires
- [x] 8.2 Integration: check-in grants show "Check-in", purchases "Purchased", subscription grants "Subscription"
- [x] 8.3 Unit: N4 label map for every ledger kind
- [x] 8.4 Code: wallet layout, tabs on one row at 390, label map

## 9. UI-10 Social and progress
- [x] 9.1 E2E: streak calendar, leagues ranked rows with promotion zone, friends tabs unbroken with one primary, profile summary rows, share dialog with radio cards and Copy link
- [x] 9.2 Integration: friend streak status per row; profile chat opens only from Update by chat
- [x] 9.3 Unit: N3 tiles on friend detail
- [x] 9.4 Code: streak, leagues, friends, profile, share views

## 10. UI-11 Dark mode and settings
- [ ] 10.1 E2E: axe color-contrast passes in dark on every audited route, Quick notes included
- [ ] 10.2 Integration: settings tabs (Appearance, Lessons & audio, Reminders, Privacy & social, Plan & account) autosave; `ui_appearance_changed` unchanged
- [ ] 10.3 Unit: dark token mapping for fields and chips
- [ ] 10.4 Code: dark fixes, Quick notes empty state with icon and Buo, settings layout
- [ ] 10.5 Bug on main: `LessonTest.tsx:461` finish heading and "Back to your path" use mode tokens instead of inline `#2B2B2B` / white; `NotesPage.tsx` inline styles (about 40 raw hexes) move to token classes so note actions render on dark surfaces; axe in dark covers the finish screen and the note detail
- [ ] 10.6 Review follow-ups F1, F2: `NotesPage.tsx:536` hidden label uses the clip-based visually-hidden class (no `left:-9999px`) so Arabic Notes is not blank at 390; Notes list themed from mode tokens in dark
- [ ] 10.7 Review follow-up F7: `LandingShell.tsx:11` own preferences provider replaced by one signed-out provider covering landing, sign-in chat and share preview; e2e picks Arabic on landing and asserts `dir=rtl` and Arabic copy on sign-in and share preview

## 11. UI-12 Motion (last)
- [x] 11.1 E2E: reduced motion (OS or setting, stricter wins) renders end states; no animation outside M1–M5
- [x] 11.2 Integration: M2 path node transition after finishing a lesson
- [x] 11.3 Unit: motion tokens resolve to `duration.none` under reduced motion
- [x] 11.4 Code: M1–M5 with transform and opacity only

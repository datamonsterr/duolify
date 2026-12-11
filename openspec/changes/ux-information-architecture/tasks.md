## 1. Spec and audit
- [x] 1.1 IA map, click-depth audit and heuristic audit in `design.md`

## 2. Navigation restructure (area:client)
- [x] 2.1 E2E: `click-depth.spec.ts` walks Home to each navigation function at 1440 by 900 and 390 by 844 and fails above 4 clicks
- [x] 2.2 Integration: shell renders the five destinations at both sizes; `/more` redirects to `/profile`; Friends and Notes sub-navigation; Profile hub rows
- [x] 2.3 Unit: `currentDestination` for `/leagues`, `/bookmarks`, `/credits`, `/settings/*`; `screenForPath('/courses/create')` is `course_create`; `ui_navigation_selected` carries `surface`
- [x] 2.4 Code: navigation, AppShell, Profile hub, sub-navigation, `Ctrl/Cmd+5`, remove More

## 3. Settings regrouping (area:client)
- [ ] 3.1 E2E: click-depth cases for theme, language, daily goal, reminders, narration, analytics consent, sessions, export at both sizes; deep link and legacy hash redirects
- [ ] 3.2 Integration: autosave per control, failure keeps the draft with Retry, `ui_appearance_changed` unchanged, `setting_changed` and `settings_section_viewed` emitted (closes `ui-redesign-canvas-parity` 10.2)
- [ ] 3.3 Unit: section map covers every settings field exactly once
- [ ] 3.4 Code: seven sections, `/settings/$section` routes, remove the free-text locale field and the duplicate Replay tour

## 4. Signed-out preferences (area:client)
- [ ] 4.1 E2E: pick Arabic on landing; sign-in chat and share preview show `dir=rtl` and Arabic copy; after sign-in the account locale is Arabic (closes `ui-redesign-canvas-parity` 10.7)
- [ ] 4.2 Code: one signed-out preferences provider above landing, sign-in and share preview

## 5. Small follow-ups
- [ ] 5.1 Deleting a Quick note asks for confirmation
- [ ] 5.2 Lesson-complete copy comes from the catalogues (Arabic)
- [ ] 5.3 `/credits/billing` copy comes from the catalogues

## 6. Close-out
- [ ] 6.1 Final PR carries the measured before/after click-depth table
- [ ] 6.2 Sync specs and archive the change

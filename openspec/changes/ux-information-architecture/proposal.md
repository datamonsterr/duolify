# Unslop the UX: information architecture and click depth

## Why
Epic 3 of the UX pass (2026-12-11): every main function must be reachable in 2 to 4 clicks or taps from Home, and settings must sit in the categories Learners expect. Today the desktop sidebar lists 9 destinations plus Marketplace and Moderation notices, phones hide 5 of them behind More, and Settings mixes unrelated controls under five tabs (`look`, `audio`, `goals`, `privacy`, `account`) with one Save button. Changing the language, a reminder or narration on a phone takes 5 taps. Settings also has duplicates: a free-text "Locale" field next to the Language control, two "Replay tour" buttons, and theme and language controls both in the sidebar and in Settings with no shared label. The audit and the before/after click table are in `design.md`.

## What Changes
- **Primary navigation** shrinks to five destinations at every size: Learn, Courses, Friends, Notes, Profile. The desktop sidebar and the phone bottom tabs show the same five. Leagues moves under Friends, Bookmarks under Notes (each as a two-item sub-navigation on the page), Credits and Settings under Profile (a Profile hub list), and Moderation notices under Profile. The header Credits and streak chips stay, so the wallet and the streak stay one tap from every screen. Desktop keeps a Settings icon in the sidebar footer.
- **More is removed.** `/more` redirects to `/profile` so old links and bookmarks still work.
- **Settings is regrouped** into seven sections: Account, Learning, Appearance, Notifications, Privacy & data, Plan & billing, About. Every control saves on change (autosave) with an inline status; the Save button goes. This supersedes the tab names in `ui-redesign-canvas-parity` task 10.2 and closes it.
- **Deep links**: each section has a path (`/settings/account`, `/settings/learning`, `/settings/appearance`, `/settings/notifications`, `/settings/privacy`, `/settings/billing`, `/settings/about`); the old hashes (`#look`, `#audio`, `#goals`, `#privacy`, `#account`) redirect to the new paths. `Ctrl/Cmd+5` opens Profile in the desktop app next to the existing `Ctrl/Cmd+1..4`.
- **Dead and duplicate entries removed**: the free-text Locale field, the second Replay tour button, the More page, the unreachable `course_create` screen id (`screenForPath` matched `/courses/new`, the route is `/courses/create`).
- **Signed-out preferences** (review follow-up F7 of `ui-redesign-canvas-parity`, task 10.7): one signed-out preferences provider covers landing, the sign-in chat and the share preview, and hands the chosen locale to the account after sign-in.
- **Click-depth gate**: a Playwright test walks from Home to each main function at 1440 by 900 and 390 by 844, counts clicks and fails above 4. It runs in the `client:e2e` CI shards.
- **Analytics**: `ui_navigation_selected` gains a `surface` property; new `settings_section_viewed`, `setting_changed` and `setting_save_failed` events.

## Capabilities

### Modified Capabilities
- `design-system`: "Shared application shells", "Settings screen" and "Responsive navigation and breakpoints" change; new requirements for click depth, settings deep links and signed-out preferences.
- `analytics`: navigation and settings events.

## Impact
Client only: `apps/client/src/features/shell`, `features/accounts/Settings.tsx` and its sections, `features/social`, `features/notes`, `features/accounts/AccountProfile.tsx`, `features/landing`, `features/hotkeys/shortcuts.json`, `App.tsx`, the message catalogues, and new e2e specs. The settings fields and the settings API do not change. No API, proto, engine or database change.

## Data backup
No new table, column or stored value. Settings keep their current fields, stored with the Learner profile in Postgres, exported with the account, removed on erasure and covered by the nightly dump and restore drill. Navigation state stays disposable memory state. The signed-out locale stays in the browser's local storage (as `VisitorPreferences` does today) and is cleared after it is handed to the account.

## AI reliability
No AI is involved: no prompt, model, golden-set case, fallback or Credits change. Evals are not affected.

## Related changes
- `ui-redesign-canvas-parity` (E22): tasks 10.2 and 10.7 are delivered here. Layout primitives (Stack, Cluster, ActionBar, PageHeader, OverflowMenu) from Epic 2 are reused; no new action rows.
- `simplify-ux-gestures-hotkeys`: the app-wide shortcut requirement gains `Ctrl/Cmd+5` for Profile.

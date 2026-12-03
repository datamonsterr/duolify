# Design: E22 UI redesign — canvas parity

## Context
E13 to E16 produced canvas boards, tokens and a component inventory. Since then the client has been built feature by feature, and the views have drifted. Evidence:
- the 126 route screenshots and 51 flow screenshots in `docs/design/reviews/ui-redesign-epic/screenshots/`, captured on the mock stack;
- the audit in `audit.md`.

The epic `epic.md` in the same folder splits the work into UI-1 to UI-12 and records the owner's decisions.

## Goals / Non-Goals
**Goals**
- One reviewed "after" design per view, drawn only with existing components and tokens plus the approved N1–N4 and T1–T2.
- Rules that implementation tickets can test: one primary, no internal IDs, canvas structure, dark mode on audited routes, analytics unchanged.

**Non-Goals**
- New features, pricing or copy policy (E12).
- Slide content and Motion HTML templates (E20/E21).
- The mascot rig and the moderator console.
- RTL redesign beyond logical properties.
- Any app code in this change.

## Decisions

### D1. Boards are the source of truth per view
- Each sub-issue has one board, `docs/design/canvas/E22-UI0n-*.dc.html`, on canvas page `p10` "E22 UI redesign".
- Each board shows desktop 1440 and phone 390. It also shows dark where the audit found a dark-mode problem: learn home, tutor sheet, courses, wallet and Quick notes.
- `E22-BeforeAfter.dc.html` pairs each current screenshot with its design frame. Its PNG renders live in `docs/design/reviews/ui-redesign-epic/boards/` and the frame crops in `after/`.
- Alternative considered: redraw the original S/E boards in place. Rejected, because the originals stay as the historical spec, and E22 boards cite them by ID (S08, S09, S12, …).

### D2. One primary per view; secondary actions move into N1
- The learn path keeps the current node as its only primary.
- Share, Preview publication draft, Course Cast and Download library move to the course overflow menu (N1): a popover on desktop and a C12 sheet on phone.
- Ask tutor stays visible as a blue secondary in the course header (owner decision 3).
- Steer opens as a dialog on desktop and a sheet on phone, never as an inline panel over the path.

### D3. Support rail is a real component (N2)
- The IA already defines a 280px rail. N2 makes it the single home for streak, daily goal, freezes, credits and league from 75rem (1200px).
- Below 75rem the same values live in the header stats and More.
- Duplicate pills in the sidebar and the header are removed.

### D4. Learner copy never shows internal identifiers
- Ledger references, request IDs, revision numbers and pricing version strings leave learner-facing text.
- The wallet uses the N4 label map.
- The pricing version moves into a "Pricing details" disclosure next to each quote (owner decision 4). It is still in the DOM and still triggers `pricing_version_exposed` when the quote is shown, so approved-pricing evidence is kept.

### D5. Focused shell for the player, test, finish and create confirm
- These views use the C17 focused shell: an Exit control, progress and a sticky footer, with no sidebar.
- Toasts sit `size.toast-offset` (96px) above the bottom edge, so they clear the sticky footer and the phone tab bar (T2).

### D6. Decorative borders become a token (T1)
- `border-decorative` (#E3E3E3 light, #2E4148 dark) replaces the literal that design-system.md allowed in prose.
- `line` stays the role for meaningful control boundaries.
- Token parity (`node docs/design/prototype/check.mjs --tokens`) covers the new entries.

### D7. Completion moment uses N3 stat tiles and motion M1
- Finish shows the check medallion, the line "One idea clearer.", N3 tiles (XP, streak), the daily goal and one green Continue.
- Motion M1 (UI-12) is the only delight animation. Reduced motion shows the end state.

## Risks / Trade-offs
- **Analytics regressions when controls move.**
  - Mitigation: each ticket lists its events at risk, and its e2e asserts that they still fire.
- **Dark-mode drift returns.**
  - Mitigation: an axe check on every audited route in dark is part of UI-11 acceptance.
- **Screenshot weight in Git (about 10MB, as 256-colour PNGs).**
  - Accepted for review evidence. Later epics should link renders rather than commit them.

## Migration Plan
Tickets ship independently behind no flag; each is presentation only. The order is:
1. UI-2 (foundations).
2. UI-1 (shell).
3. UI-3 to UI-11, in any order.
4. UI-12 (motion), last.

Rollback is a revert of the ticket's PR.

## Open Questions
None. The five owner decisions are recorded in `proposal.md` and `epic.md`.

# ADR 0026: Course builder funding and prebuild after approval

- Status: Proposed — E12 funding sign-off OPEN QUESTION
- Date: 2026-11-30
- Change: `openspec/changes/course-builder-chat` (CB01, PR #466)

## Context

S04 requires a complete first Lesson that the Learner can refine before approving a Course. Existing contracts charge for ephemeral previews and create outlines only; ADR 0006 generates each next Lesson after a test pass. ADR 0024 assumes scripted questions, small generic drafts and existing endpoints. These assumptions cannot express durable builder versions and approval of an explicit version.

## Decision

- Intended policy: questions, schedule-sized plans, Create course, complete Lesson 1 previews and bounded revisions are free to the Learner and funded by the platform. Create saves the Course/enrollment once and generates only Lesson 1. Every provider attempt still has bounded usage accounting.
- Approve binds an explicitly selected immutable current-plan preview (including an older version), plan revision, expected session revision and fresh quote. Concurrent stale approval fails before reservation. Charge through the existing configured creation reservation price and ledger, never a client literal or per-Lesson automatic top-up.
- Successful approval installs that version as Lesson 1 and prebuilds remaining Lessons durably from the approved snapshot. Access to Lesson N+1 still requires passing Lesson N. Generation never grants XP, completion or a test pass.
- Narrow ADR 0006's generation gate and ADR 0024's client-script/no-counter/small-draft/existing-endpoint assumptions for builder Courses only. Dedicated server sessions and versioned typed blocks are authoritative; legacy flows keep their contracts. The OpenSpec design lists the exact superseded requirements.
- Unapproved sessions, created Courses and previews expire after 30 days of Learner inactivity. Failed partial Lessons retry; there is no “Keep 3 slides”. Versions stay immutable and exportable, backed up with protected artifacts and erased with their owner.

## Consequences and unresolved approval

The platform bears free-preview abuse/cost risk and must enforce distributed attempt, revision, USD and concurrency limits before work. Prebuilding spends earlier but does not weaken learning gates. Versioned funding terms, reservation/release/recovery and immutable artifacts need joint restore coverage.

CB15 implements the charge: Approve quotes the existing creation action once per snapshot, holds that price through the existing reservation machinery, and records quote expiry, release and settlement rules (`design.md`). CB16 builds the remaining Lessons under that hold, leasing its deadline while a build runs, and settles once on full success. Settlement of a partial build is not implemented: the hold stays reserved (a failed or stopped build retries only unfinished work) or lapses to the reaper.

**OPEN QUESTION — E12 sign-off:** authorize free-until-Approve funding, numeric platform budgets and precise settlement/refund treatment when only part of the remaining build succeeds. The existing fixed creation price is intended. This proposed ADR records the requested direction; it does not supply that approval. Production funding remains gated until approved terms are recorded and tested.

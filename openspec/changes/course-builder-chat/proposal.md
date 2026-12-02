# Course builder chat

## Why

The S04 designs need a persisted Course builder, rather than a paid ephemeral sample followed by outline-only creation. Learners should review a complete first Lesson, refine immutable versions, and explicitly Approve one before spending Credits or building the rest.

## What Changes

- Four stages: Guided questions → Details → Plan & create → Preview & refine, with API-owned state, editable Checkpoints and cross-device resume.
- Thirteen versioned typed response payloads and allowlisted actions, rather than prose-driven UI.
- Brief schema v2 adds duration, days per week, explicit nullable Character selection and Lesson styles while preserving legacy canonical hashes.
- Platform-funded planning, Create course, complete Lesson 1 preview and bounded revisions. Approve binds an explicit plan/preview snapshot to the existing configured creation reservation price, then prebuilds remaining Lessons. Access remains Lesson-test-pass gated.
- Durable versions, recovery, 30-day unapproved expiry, erasure/export/backup coverage, content-free PostHog events, Golden set cases and evaluated fallbacks.
- Explicit builder-only supersession of conflicting creation, guided-chat and generation rules; see the `course-creation` delta and design precedence table.

## Capabilities

### New Capabilities
- `course-builder-chat`: lifecycle, blocks, preferences, preview versions, funding, recovery and reliability.

### Modified Capabilities
- `course-creation`: builder exception to paid previews, outline-only creation, ephemeral storage and generation gating.
- `analytics`: builder event catalogue and privacy contract.

## Impact

| Area | Subsequent implementation impact (CB02–CB20; no code in CB01) |
|---|---|
| Client | Responsive builder, block renderer, receipts, Checkpoints, inline Character creation, sandboxed version playback and approval |
| API | Authoritative sessions, immutable plan/preview revisions, ownership/concurrency, River jobs, limits, approval and ledger integration, export/erasure |
| Engine | Schedule-sized planning, complete first Lesson and revision processors, schema validation, usage and qualified fallbacks |
| Proto | Additive versioned brief/block/revision contracts with matching API and Engine changes |
| Infra | Existing Postgres/Redis/object storage, protected asset copies, restore drills and existing CI tiers; no new service or workflow |

## Decisions and evidence

Design references: [Desktop](../../../docs/design/canvas/S04-Builder-Desktop.dc.html), [Responses](../../../docs/design/canvas/S04-Builder-Responses.dc.html), [Mobile](../../../docs/design/canvas/S04-Builder-Mobile.dc.html). These are visual evidence; this change overrides conflicting price and partial-recovery examples.

Relies on ADRs [0003](../../../docs/adr/0003-data-stores.md), [0017](../../../docs/adr/0017-lesson-test-on-by-default.md), [0019](../../../docs/adr/0019-live-promotion-evidence-in-the-engine.md), [0022](../../../docs/adr/0022-security-headers-and-csp.md), [0025](../../../docs/adr/0025-prompt-skills-router-and-input-guard.md). Narrows [0006](../../../docs/adr/0006-llm-providers-and-evals.md) and [0024](../../../docs/adr/0024-scripted-guided-chat-and-mascot.md) for the builder through [ADR 0026](../../../docs/adr/0026-course-builder-funding-and-prebuild.md).

**OPEN QUESTION — E12 sign-off:** funding policy, platform budgets, and settlement/refund terms for partially successful remaining builds require sign-off. The fixed existing creation price is intended; this documentation does not approve production funding. No partial “Keep 3 slides”, synthesized audio refinement, ongoing expansion, or post-approval editing is introduced.

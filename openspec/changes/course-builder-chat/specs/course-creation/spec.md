## ADDED Requirements

### Requirement: Course builder contracts supersede conflicting legacy creation rules
For Courses explicitly created through a Builder session, the `course-builder-chat` capability and its `design.md` state machine SHALL supersede conflicting parts of these requirements: Course preview before generation; Outline-only generation; Gated lesson generation; Credits for generation; Re-plan credits; Cast input to Course and Lesson generation; Clarify and explicitly confirm a Course brief; Immutable authorized brief revisions; Confirmed brief preview consent; Ephemeral preview reliability and recovery; Confirm exact outline snapshot without generation; Quoted immutable sample-outline proposals; Fresh atomic proposal decisions; Private recoverable proposal lifecycle; Confirmed creation data and reliability; Creation flow and outline recovery. In particular, builder preview/plan work SHALL be free and persisted, Create SHALL save the Course and generate complete Lesson 1, v2 null Character SHALL mean plain narration, and Approve SHALL prebuild remaining Lessons while learner access remains test-pass gated. The same scoped exception SHALL supersede the generation eligibility/reservation clauses of `lesson-test` Gated generation and reservation and Preparation requires an unused eligible lesson, and the pre-Approve spending clauses of `credits` Reserve and settle and Insufficient balance. Existing safety, ownership, idempotency, ledger immutability, Lesson test grading and non-builder behavior SHALL remain enforced.

#### Scenario: Builder and legacy coexist
- **WHEN** a builder Course creates its first preview while a legacy paid-preview flow also exists
- **THEN** builder work uses platform funding and persists its Course/version while the legacy flow retains its stored consent and hash interpretation

#### Scenario: Builder background worker exception
- **WHEN** an approved builder worker prebuilds Lesson N+1 before the preceding test pass
- **THEN** generation is allowed by the approved snapshot, while learner access remains refused until that pass

### Requirement: Builder exception to scripted guided chat assumptions
For the Course builder only, server-owned typed turns and dedicated persisted Builder sessions SHALL supersede conflicting client-only script/existing-endpoint, no-counter, draft-cap and paid free-text assumptions in `conversational-flows-and-mascot` requirements Scripted guided chat replaces form filling, Script definition format, Implicit progress, resume and offline, Credits, quotes, rate limits and guardrails for free text, and Server validation and API contract unchanged. ADR 0024 SHALL be narrowed accordingly by ADR 0031. Guardrails, native accessibility and explicit confirmation for paid actions SHALL remain required.

#### Scenario: Resume large builder history
- **WHEN** a builder contains several immutable preview versions and a long transcript
- **THEN** it resumes from dedicated server records and references without trying to fit decks into the generic 16 KB/32-answer draft

### Requirement: Builder operational requirements replace obsolete ephemeral guarantees
Builder Courses SHALL use the builder backup/erasure/30-day unapproved expiry inventory, event catalogue in the analytics delta and builder Golden set/fallback/promotion requirements rather than conflicting ephemeral-preview or direct-Claude fallback wording. Existing non-builder data retention and the authored shared discovery example SHALL remain governed by their existing specifications.

#### Scenario: Unapproved expiry
- **WHEN** a persisted builder preview reaches its 30-day inactivity expiry
- **THEN** cleanup and tombstone-safe restore behavior follow the builder inventory rather than retaining no preview state from creation

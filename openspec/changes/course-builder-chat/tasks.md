# Course builder implementation DAG

CB01 is documentation only. CB02–CB20 are subsequent implementation tasks, not completed by this change. Each `depends_on` list is authoritative. Within every implementation task write the named e2e test first, then integration tests, then unit tests, then implement until they pass. Run checks through `mise run`. Privacy/export/anonymization/restore registration accompanies each new table or artifact. E12 funding sign-off remains an OPEN QUESTION and blocks production funding, not this specification.

## CB01 — Specify the course builder lifecycle

- [ ] CB01 Deliver and verify this task within its dependency boundary.

- **Scope:** One OpenSpec change covering the four stages, authoritative state transitions, structured blocks, free work before Approve, version selection, retention, analytics, and AI reliability. Explicitly supersede conflicting existing requirements.
- **depends_on:** `[]`
- **Files/areas:** **new** `openspec/changes/course-builder-chat/{proposal.md,design.md,tasks.md,specs/**/spec.md}`; `CONTEXT.md`; `docs/adr/0024-scripted-guided-chat-and-mascot.md`; **new** decision ADR. Reference all three `docs/design/canvas/S04-Builder-*.dc.html` boards.
- **Tests first:** Documentation-only: executable scenario inventory for subsequent tickets; no artificial unit tests.
- **Verify:** `mise run ci:openspec`.
- **DoD:** Contract, state diagram, migration policy, event catalogue, backup requirements, fallback rules, and unresolved decisions recorded; ticket boundaries match this DAG.
- **Level:** moderate.

## CB02 — Carry the new Course brief fields end to end

- [ ] CB02 Deliver and verify this task within its dependency boundary.

- **Scope:** Add `duration`, `days_per_week`, nullable `character_id`, and `lesson_styles[]`; represent lesson length as the supported 3/5/10-minute choices. Preserve old brief hashes and legacy interpretation.
- **depends_on:** `[CB01]`
- **Files/areas:** `proto/duolify/engine/v1/engine.proto`; generated `services/api/gen/`; `services/api/internal/courses/course_brief.go`; `services/api/queries/course_brief.sql`; generated `internal/store/db/`; **new** migration; `apps/client/src/features/courses/brief.ts`; engine `courses/mod.rs`, server `lib.rs`; backup `anonymize.go`, accounts `privacy.go`.
- **Tests first:** E2E `brief_preferences_round_trip`; integration `TestBuilderBriefRoundTripAndLegacyHash`; units `TestBriefPreferencesValidation`, `brief_preferences_proto_roundtrip`.
- **Verify:** `proto:lint`, `proto:breaking`, `api:test`, `api:test-integration`, `engine:test`, `client:test-web`, `ci:migration-versions`, each via `mise run`.
- **DoD:** Fields survive confirmation, storage, API/gRPC conversion, export, anonymization, and generation input. Existing immutable revisions remain readable.
- **Level:** complex.

## CB03 — Define structured builder turns and actions

- [ ] CB03 Deliver and verify this task within its dependency boundary.

- **Scope:** Versioned typed-block transport and allowlisted actions. Engine suggestions and API-owned lifecycle blocks use structured payloads; client presentation never infers block types from prose.
- **depends_on:** `[CB02]`
- **Files/areas:** `proto/duolify/engine/v1/engine.proto`; generated Go bindings; `engine/crates/engine-core/src/structured.rs`; engine-server `src/lib.rs`; `services/api/internal/engine/client.go`; **new** `services/api/internal/courses/builder_blocks.go`; **new** client `courses/builder/protocol.ts`.
- **Tests first:** E2E `builder_structured_turns`; integration `TestBuilderBlockTransport`; units `reject_unknown_block_or_action`, `one_interactive_block_per_turn`.
- **Verify:** `mise run proto:lint`, `proto:breaking`, `api:test`, `engine:test`, `client:test-web`.
- **DoD:** Discriminated payloads, stable turn/action IDs, schema versions, bounds, and unknown-type fallback implemented across both services.
- **Level:** complex.

## CB04 — Persist and resume builder sessions

- [ ] CB04 Deliver and verify this task within its dependency boundary.

- **Scope:** Server-authoritative builder state across all four stages: answers, ordered turns, checkpoint revisions, plan/job/course references, and selected preview version. Local storage remains a recovery cache.
- **depends_on:** `[CB03]`
- **Files/areas:** **new** `services/api/internal/courses/builder_sessions.go`, session queries and migration; `internal/httpapi/router.go`; accounts `privacy.go`, `object_purge.go`; backup `anonymize.go`, `drill.go`; retention `retention.go`; **new** client `builder/api.ts`, `useBuilderSession.ts`. Reuse `guided-chat/drafts.ts` behavior where suitable.
- **Tests first:** E2E `builder_resume_on_second_browser`; integration `TestBuilderSessionOwnershipConflictAndErasure`; units `builder_resume_schema_migration`, `stale_session_update_preserves_head`.
- **Verify:** `mise run api:test`, `api:test-integration`, `api:restore-drill-ci`, `client:test-web`.
- **DoD:** Reload/device resume works; stale writers cannot overwrite newer state; expiry, account export/erasure, object cleanup, and restore coverage exist.
- **Level:** complex.

## CB05 — Generate a schedule-sized course plan

- [ ] CB05 Deliver and verify this task within its dependency boundary.

- **Scope:** Produce the full proposed outline and concise “Why this plan” explanation from the brief and schedule. Share one authoritative estimate policy with the client.
- **depends_on:** `[CB04]`
- **Files/areas:** **new** engine `courses/builder_plan.rs`; existing `courses/{mod.rs,outline.rs,routed.rs}`; `engine/config/models.toml`, `config/skills/`; engine-server `lib.rs`; **new** API `courses/builder_plan.go`; client `builder/estimate.ts`.
- **Tests first:** E2E `builder_plan_matches_schedule`; integration `TestBuilderPlanUsesConfirmedPreferences`; units `schedule_estimate_boundaries`, `plan_preserves_focus_and_exclusions`, `ongoing_plan_is_bounded`.
- **Verify:** `mise run engine:lint`, `engine:test`, `engine:eval`, `api:test-integration`, `client:test-web`.
- **DoD:** Displayed estimate and generated outline agree under the documented policy; valid IDs/goals and bounded output are enforced; malformed primary output gets bounded repair/fallback.
- **Level:** complex.

## CB06 — Render typed response blocks

- [ ] CB06 Deliver and verify this task within its dependency boundary.

- **Scope:** Reusable block renderer, safe rich-text subset, native controls, receipts, progress/error presentation, and specialized-card slots.
- **depends_on:** `[CB03]`
- **Files/areas:** **new** `apps/client/src/features/courses/builder/blocks/{BlockRenderer.tsx,blocks.css,*.tsx}`; reuse `features/design/chat/{Feedback.tsx,ProposalDiff.tsx}` and `guided-chat/widgets/StepWidget.tsx`.
- **Tests first:** E2E `builder_response_blocks_keyboard`; integration `builder_block_dispatch.integration.test.tsx`; units `rich_text_rejects_html`, `unknown_block_fallback`, `answered_block_renders_receipt`.
- **Verify:** `mise run client:lint-web`, `client:test-web`, `client:e2e` with the focused `E2E_SPEC`.
- **DoD:** Every agreed block renders accessibly; unsafe markup/actions are rejected; single choice submits immediately; multi-select exposes count and selection independently of color.
- **Level:** moderate.

## CB07 — Build the responsive builder layout

- [ ] CB07 Deliver and verify this task within its dependency boundary.

- **Scope:** Desktop header stepper, centered chat, aligned rows, collapsible sidebar/panels and icon rail; mobile progress strip and tabbed bottom sheet.
- **depends_on:** `[CB03]`
- **Files/areas:** **new** `courses/builder/{BuilderLayout.tsx,BuilderSidebar.tsx,BuilderSheet.tsx,builder-layout.css}`; `shell/{AppShell.tsx,shell.css}`; reuse `design/sheet/Sheet.tsx`; reference `docs/design/{tokens.json,theme.css}`.
- **Tests first:** E2E `builder_desktop_alignment`, `builder_mobile_sheet_navigation`; integration `builder_layout_focus.integration.test.tsx`; units `builder_panel_state`.
- **Verify:** `mise run client:lint-web`, `client:test-web`, focused `client:e2e`.
- **DoD:** 760px maximum column; 36px avatar + 12px gap; shared bubble/block edge; 18px turn and 8px block spacing; 620px maximum blocks. Keyboard, RTL, dark theme, safe areas, and sheet focus restoration work.
- **Level:** complex.

## CB08 — Collect guided questions and details

- [ ] CB08 Deliver and verify this task within its dependency boundary.

- **Scope:** Topic handoff, purpose single choice, focus multi-select, duration, days/week, live estimate, lesson length, lesson styles, and receipt/Edit behavior.
- **depends_on:** `[CB04, CB06, CB07]`
- **Files/areas:** **new** `courses/builder/{CourseBuilder.tsx,BriefQuestions.tsx,BriefDetails.tsx,briefState.ts,messages.ts}`; `courses/CourseBrief.tsx`; `guided-chat/{brief.script.ts,briefMapping.ts}` as compatibility boundaries.
- **Tests first:** E2E `builder_guided_details_receipts`; integration `builder_answer_edit_resume.integration.test.tsx`; units `purpose_is_single`, `focus_is_multi`, `days_clamp_1_to_7`, `edit_invalidates_dependent_confirmation`.
- **Verify:** `mise run client:lint-web`, `client:test-web`, `client:test-guided`, focused `client:e2e`.
- **DoD:** Every requested input is persisted; edited answers reopen correctly; valid later answers remain available and stale outputs require rechecking.
- **Level:** complex.

## CB09 — Select or create a guide inline

- [ ] CB09 Deliver and verify this task within its dependency boundary.

- **Scope:** Existing Character selection, inline free Character creation, and explicit plain narration.
- **depends_on:** `[CB08]`
- **Files/areas:** **new** `courses/builder/GuidePicker.tsx`; `characters/{GuidedCharacterCreate.tsx,ownCharacters.ts,library.ts}`; API `internal/characters/library.go` and cast snapshot handling.
- **Tests first:** E2E `builder_inline_character_create`; integration `TestBuilderGuideOwnershipAndExplicitNone`; units `inline_character_returns_saved_selection`, `explicit_none_uses_plain_narration`.
- **Verify:** `mise run client:test-characters`, `api:test-characters`, `api:test-characters-integration`, `client:test-web`.
- **DoD:** Save selects the new Character without leaving the builder; cancel preserves the brief; owned versions are pinned; explicit none is distinguished from legacy default-cast behavior.
- **Level:** moderate.

## CB10 — Show editable checkpoints

- [ ] CB10 Deliver and verify this task within its dependency boundary.

- **Scope:** Grouped Checkpoints panel with Done/Now/Next states, completion counts, navigation to answered inputs, and downstream “re-check” markers.
- **depends_on:** `[CB08]`
- **Files/areas:** **new** `courses/builder/{CheckpointsPanel.tsx,checkpoints.ts,checkpoints.css}`.
- **Tests first:** E2E `builder_checkpoint_edit`; integration `checkpoint_receipt_state_consistency.integration.test.tsx`; units `checkpoint_completion`, `upstream_edit_marks_dependants_stale`.
- **Verify:** `mise run client:lint-web`, `client:test-web`, focused `client:e2e`.
- **DoD:** Sidebar, mobile sheet, receipts, and authoritative session state agree; incomplete checkpoints cannot masquerade as completed.
- **Level:** moderate.

## CB11 — Present the plan and Create course action

- [ ] CB11 Deliver and verify this task within its dependency boundary.

- **Scope:** Plan card, Done/Now/Next steps, outline summary, expandable rationale, Change details, and free Create course confirmation.
- **depends_on:** `[CB05, CB08]`
- **Files/areas:** **new** `courses/builder/{PlanCard.tsx,plan-card.css}`; integration boundary with `courses/CourseOutline.tsx`.
- **Tests first:** E2E `builder_review_plan_before_create`; integration `plan_card_session_binding.integration.test.tsx`; units `plan_step_status`, `stale_plan_disables_create`.
- **Verify:** `mise run client:lint-web`, `client:test-web`, focused `client:e2e`.
- **DoD:** Card shows the exact saved plan; rationale is a concise explanation; edits invalidate consent; Create clearly costs zero.
- **Level:** moderate.

## CB12 — Create the course and lesson-1 preview

- [x] CB12 Deliver and verify this task within its dependency boundary.

- **Scope:** Idempotently save the course, then generate and persist its first complete Motion HTML lesson as preview v1, using platform-funded work.
- **depends_on:** `[CB05, CB09, CB17]`
- **Files/areas:** **new** API `courses/builder_creation.go`, migration and worker tests; `courses/creation.go`; `lessontest/{service.go,prepare.go}` extraction boundaries; `player/generated.go`; `internal/worker/`, `cmd/api/main.go`.
- **Tests first:** E2E `builder_create_free_first_preview`; integration `TestBuilderCreateOnceAndResumePreview`; units `builder_creation_transitions`, `preview_requires_valid_lesson_and_retry_pool`.
- **Verify:** `mise run api:test`, scoped `api:test-integration`, `engine:test`, `engine:eval`, `api:restore-drill-ci`.
- **DoD:** One course per creation request; no learner reservation; no remaining-lesson jobs; restart/retry preserves validated work; real progress and errors are structured and recoverable.
- **Level:** complex.

## CB13 — Revise lesson previews into immutable versions

- [x] CB13 Deliver and verify this task within its dependency boundary.

- **Scope:** Generate v2…vN from an explicit base version and feedback; persist structured diffs and immutable artifact references.
- **depends_on:** `[CB12]`
- **Files/areas:** **new** API `courses/builder_revisions.go`, version migration/queries; **new** engine `courses/lesson_revision.rs`; matching proto/API/server adapters; player manifest publication; backup anonymization and accounts privacy/purge inventory.
- **Tests first:** E2E `builder_revision_preserves_previous_versions`; integration `TestBuilderRevisionIdempotencyAndBaseConflict`; units `revision_preserves_required_test`, `revision_diff_matches_artifacts`, `failed_revision_keeps_head`.
- **Verify:** `mise run proto:lint`, `proto:breaking`, `api:test-integration`, `engine:test`, `engine:eval`, `api:restore-drill-ci`.
- **DoD:** Earlier decks never change; duplicate requests create one version; stale bases are rejected safely; failed revisions retain usable versions; every artifact has owner checks and deletion coverage.
- **Level:** complex.

## CB14 — Preview, compare, and refine lesson versions

- [ ] CB14 Deliver and verify this task within its dependency boundary.

- **Scope:** Preview panel, sandboxed playback, arbitrary version switcher, diff cards, refinement chips/free text, and approval of an explicit version.
- **depends_on:** `[CB06, CB07, CB13]`
- **Files/areas:** **new** `courses/builder/{PreviewPanel.tsx,VersionSwitcher.tsx,RevisionComposer.tsx,PreviewDiff.tsx}`; reuse `lesson-player/{SandboxFrame.tsx,LessionPlayer.tsx}`—the existing player file is `LessonPlayer.tsx`—and `player/playback.ts`.
- **Tests first:** E2E `builder_refine_switch_v1_v3`; integration `builder_preview_version_binding.integration.test.tsx`; units `switch_version_resets_playback`, `feedback_combines_chips_and_text`, `approve_names_selected_version`.
- **Verify:** `mise run client:lint-web`, `client:test-web`, focused `client:e2e`.
- **DoD:** Versions remain switchable after reload; playback uses the selected manifest; chips and text reach revision requests; preview playback produces no lesson completion or XP.
- **Level:** complex.

## CB15 — Charge only on Approve

- [x] CB15 Deliver and verify this task within its dependency boundary.

- **Scope:** Bind approval to the saved plan/version and charge through the existing creation reservation price and ledger machinery.
- **depends_on:** `[CB13]`
- **Files/areas:** **new** API `courses/builder_approval.go`; `internal/pricing/{quotes.go,pricing.go,schema.json}`; `internal/credits/`; creation state migration and approval snapshot.
- **Tests first:** E2E `builder_zero_spend_until_approve`; integration `TestBuilderApprovalReservesOnce`, `TestBuilderInsufficientCreditsStartsNoBuild`; units `approval_quote_binds_plan_and_version`, `free_builder_actions_never_reserve`.
- **Verify:** `mise run api:test`, scoped `api:test-integration`, `ci:migration-versions`.
- **DoD:** Create, preview, revisions, and version playback cost zero; Approve uses the configured existing price without a client literal; duplicate approval cannot double-charge; expiry, insufficient funds, release, and settlement behavior are explicit.
- **Level:** complex.

## CB16 — Build remaining lessons after approval

- [x] CB16 Deliver and verify this task within its dependency boundary.

- **Scope:** Durable background generation of remaining lessons from the approved snapshot, separate from learner progression.
- **depends_on:** `[CB15]`
- **Files/areas:** **new** `services/api/internal/courses/builder_build.go`, build-state migration; `internal/lessontest/{prepare.go,service.go}`; worker registration; course status responses.
- **Tests first:** E2E `builder_approve_builds_remaining_once`; integration `TestBuilderBuildResumesAfterWorkerRestart`, `TestBuilderPrebuiltLessonsRemainProgressionLocked`; units `approved_build_order`, `completed_lesson_is_not_regenerated`.
- **Verify:** `mise run api:test`, scoped `api:test-integration`, `engine:test`, `engine:eval`.
- **DoD:** No background build starts before successful approval; selected vN becomes lesson 1; remaining work is bounded and retryable; generation never awards completion or unlocks learning progression by itself.
- **Level:** complex.

## CB17 — Bound free builder usage

- [x] CB17 Deliver and verify this task within its dependency boundary.

- **Scope:** Configurable abuse limits and platform spend/concurrency limits for free planning, creation, and revision work.
- **depends_on:** `[CB05]`
- **Files/areas:** **new** `services/api/internal/courses/builder_limits.go`; pricing `schema.json` and limits validation; shared Postgres/Redis counters; configuration wiring; `.env.example` if environment settings are introduced.
- **Tests first:** E2E `builder_revision_limit_preserves_preview`; integration `TestBuilderLimitsAcrossReplicas`; units `builder_limit_config_validation`, `duplicate_request_does_not_consume_attempt_twice`.
- **Verify:** `mise run api:lint`, `api:test`, scoped `api:test-integration`.
- **DoD:** Per-learner/session and platform limits survive restarts and concurrent requests; rejection starts no provider call; retry timing is actionable; stored previews remain usable.
- **Level:** moderate.

## CB18 — Instrument builder analytics

- [x] CB18 Deliver and verify this task within its dependency boundary.

- **Scope:** PostHog funnel, edit/refinement/version actions, approval/build outcomes, and platform-funded AI usage.
- **depends_on:** `[CB10, CB11, CB14, CB16]`
- **Files/areas:** `apps/client/src/lib/analytics.ts`; **new** `courses/builder/analytics.ts`; `services/api/internal/analytics/analytics.go`; builder event emitters; analytics spec delta.
- **Tests first:** E2E `builder_funnel_events`; integration `TestBuilderEventsHonorConsentAndContainNoText`; units `builder_event_allowlist`, `builder_terminal_event_deduplication`.
- **Verify:** `mise run client:test-web`, `api:test`, scoped `api:test-integration`.
- **DoD:** Named events cover stage changes, checkpoint edits, preview readiness, revision requests/results, version selection, approval, limits, and build results. Properties contain IDs/counts/reason codes; prompts, answers, rationale, and HTML are excluded.
- **Level:** moderate.

## CB19 — Qualify builder models and fallbacks

- [ ] CB19 Deliver and verify this task within its dependency boundary.

- **Scope:** Golden-set coverage and live promotion evidence for planning and lesson revision.
- **depends_on:** `[CB05, CB13, CB16]`
- **Files/areas:** `evals/fixtures/`; `evals/datasets/duolify-golden/golden.jsonl`; `evals/{pinned-datasets.toml,thresholds.toml,README.md}`; engine-eval `src/{live.rs,scoring.rs}`; engine-core `promotion/mod.rs`; `evals/promotion/live-report.json`.
- **Tests first:** E2E/model cases `builder_plan_schedule_matrix`, `builder_revision_adherence_matrix`; integration `builder_live_runner_uses_production_processors`; units `builder_critical_checks`, `builder_promotion_task_coverage`.
- **Verify:** `mise run engine:test`, `engine:eval`; with credentials, `engine:eval-golden`, `engine:promote`, `engine:evidence -- --require-launch`.
- **DoD:** Published HF cases cover schedule extremes, ongoing scope, languages, Characters/none, adversarial feedback, invalid blocks, timeout/fallback, and cost ceilings. Evidence matches the final engine fingerprint.
- **Level:** complex.

## CB20 — Verify the complete real and mock flows

- [ ] CB20 Deliver and verify this task within its dependency boundary.

- **Scope:** Full-stack Playwright acceptance in both provider modes, regression coverage, and existing CI integration.
- **depends_on:** `[CB18, CB19]`
- **Files/areas:** **new** `apps/client/e2e-stack/course-builder.flow.ts`; `e2e-stack/{course.ts,stack.ts}`; `apps/client/e2e/`; `playwright.stack.config.ts`; `infra/e2e/{stack.sh,compose.yml}`; `.mise/tasks/client-stack.toml`; `.github/workflows/_checks.yml`; engine mock fixtures/tests.
- **Tests first:** E2E `builder_complete_mock`, `builder_complete_live`, `builder_resume_conflict`, `builder_failure_recovery`, `builder_mobile_complete`; integration `builder_stack_provider_mode`; units `live_missing_credentials_skip_reason`.
- **Verify:** `mise run client:e2e-stack-up`, `client:e2e-stack`, `client:e2e-stack-down`; `ci:lint`, `infra:lint`. Live run uses `E2E_LIVE=1`.
- **DoD:** Both modes exercise the real client/API/DB/worker/engine. Mock mode runs deterministically in CI. Live mode loads keys through mise’s `.env` support and explicitly skips without keys; configured failures fail. Screenshots, version assertions, ledger assertions, logs, and guaranteed teardown exist.
- **Level:** complex.

## Shared-file ownership and final acceptance

After dependencies complete, safe parallel ownership groups are CB04/CB06/CB07, CB05/CB08, CB09/CB10/CB11, CB14/CB15 and CB18/CB19. Serialize changes to engine.proto, engine-server lib.rs, API registration, privacy.go, anonymize.go and shared pricing configuration. Allocate distinct Goose migration versions before parallel changes. Keep component CSS/tests/messages with their task; assign shared entry wiring one owner.

Each later task retains the plan's draft-PR/merge/worktree DoD. CB01 commits locally for PR #466 without pushing; its local verification is `mise run ci:openspec`. Do not report later tasks as delivered. CB20 verifies all named acceptance scenarios through the real client/API/DB/worker/Engine, including ledger, immutable versions, mobile screenshots, failure recovery and guaranteed teardown. Use existing CI tiers/path filters and do not add heavy labels or new workflows.

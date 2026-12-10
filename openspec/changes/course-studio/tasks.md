Epic #497. Each group is one ticket and one PR. M0 (spike #510, report `docs/spikes/course-studio-m0.md`) and M0b (spike #522) are done outside this change and have no group here. The owner chose authoring mode (c) tool loop on 2026-12-08. Addendum v0.2 is folded into groups 1, 2 and 8 (design.md section 5). TDD order inside each group: e2e, integration, unit, code. Group n is milestone Mn of the Course Studio spec.

## Dependency graph

```
KR-1 (#444, knowledge-retention group 1, other lane)
        |
        v
1 (M1 format + compiler) --> 2 (M2 tools + agent) --> 3 (M3 live build view) --> 5 (M5 steering) --> 6 (M6 quality + rollout)
                                      |                                              ^                    ^
                                      +----------> 4 (M4 exams) --------------------+--------------------+
                                      |
M0b spike (#522) ---------------------+--> 8 (M8 tool families + Style Packs)
```

- 1 depends on KR-1 landing (timeline runtime); tasks that do not need the runtime may start earlier.
- 2 depends on 1. Mode (c) tool loop is decided.
- 8 depends on 2 (tools, Course Memory, recipes, screenshot judge, golden set v1) and on M0b (#522) for the family-1 runtime and family-5 layout engine.
- 3 and 4 depend on 2 and can run in parallel.
- 5 depends on 3 (diff view) and 4 (exam ops are in scope of steering).
- 6 depends on 2 to 5 (judge needs lessons, checklists link scenes, A/B needs the full path).

## 1. Format, compiler and preset library (engine, client; M1; #498 format and compiler, #499 preset library; extends the KR-1 runtime from #444)

- [ ] 1.1 E2E: the fixture course compiles byte-stable twice and plays in the existing player (play, pause, seek, ends), including a `d2.word:<w>` cue and reduced motion. Gate: KR-1 timeline runtime merged.
- [ ] 1.2 Integration: registry check (minimum counts, fixture and screenshot per preset), compile of every layout fixture, publication keys match across runs.
- [ ] 1.3 Unit: schema v1 validator (markup, URL, unknown id, unpinned id, exam content rejected), cue resolution and fallback, compiler determinism.
- [ ] 1.4 Code: JSON Schema v1, preset registry v1 (Designer bot authors presets against `docs/design`), compiler, timeline lowering on the KR-1 runtime with cues `d2.start`, `d2.end`, `d2.word:<w>`.
- [ ] 1.5 Golden-set cases for `.duo` generation (20 briefs), eval thresholds, fallback and timeout tests.
- [ ] 1.6 Analytics events `studio_scene_compiled`, `studio_compile_failed`; data inventory and backup notes for scene documents.
- [ ] 1.7 E2E: render check on compiled Slides at 1280x720 and 360x640 blocks the three M0 gallery defects (clipped title, chart label over bar values, "Compound vs Simple" chart with one series) and passes their fixed versions.
- [ ] 1.8 Integration and unit: render check rules (overflow, clipping, overlapping text in the same time window, contrast below 4.5:1, empty required region), `chart.title_data_mismatch`, KaTeX strict mode and allowed-command list for `formula.add` and `formula.steps`, `table.add` and `table.compare` limits, Style Lock rule `style.off_lock`.
- [ ] 1.9 Code: render check stage, chart title and data rule, KaTeX formula presets (server-side render), table presets, Course Style Lock data model (tools land in M2 and M5).
- [ ] 1.10 Open-source notices page generated from the lockfile; licence allowlist check in CI per design.md section 6 (fails on GPL code or grammar).

## 1b. Fun kit: practice widgets, cast slots, dialogue (engine, client; M1b #499 and M2 #500; spec `studio-fun-kit`, ADR 0032)

M1b ships as small PRs: (a) themes, backgrounds, layouts, animations, transitions, camera moves, sound effects, storylines to the v1 minimums; (b) visual widgets; (c) practice widgets, cast slots and dialogue. Group 2 carries the authoring contract.

- [ ] 1b.1 E2E: a fixture Lesson with each practice widget plays in the player; the widget holds the timeline, Continue resumes, nothing is stored; reduced motion works; keyboard only works.
- [ ] 1b.2 Integration: cast roles bind to Learner Characters and fall back to the Default cast; `drag-match` order is stable per scene id; every widget fixture passes the render check at both sizes.
- [ ] 1b.3 Unit: widget schemas and caps, `exam.content_in_scene` outside widget slots, lint `pace.no_interaction`, `cast.no_dialogue`, `fun.no_callback`.
- [ ] 1b.4 Code: widget presets and trusted runtime, bridge `hold` and `widget_interacted`, cast role binding, dialogue bubbles.
- [ ] 1b.5 Analytics `studio_widget_interacted`; counts on `studio_lesson_built`; data note (no Learner-owned data).
- [ ] 1b.6 Authoring prompt (kit only, running joke and callbacks, banter, interaction pacing) and `studio_build` golden cases for the fun checks; cheap model at least 90% after self-correct; flag `studio_authoring` off keeps the HTML pipeline.

## 2. Tools, op log and agent (proto, engine, api; M2; #500; mode (c) tool loop)

- [ ] 2.1 E2E: brief to a validated, publishable Lesson through the agent loop on a stub model; cap reached fills layout defaults.
- [ ] 2.2 Integration: op log fold equals document, undo, idempotency key replay, authorization refusal, played-Lesson freeze, tool-error self-correct.
- [ ] 2.3 Unit: tool JSON Schemas (closed enums, caps), validator stages 1 to 3, budgets.
- [ ] 2.4 Code: proto Studio RPCs and matching API and engine, `studio_ops` migration, tool server, tool-loop agent (mode (c)), `validate` and `publish`.
- [ ] 2.5 Golden-set cases `studio_build` and `studio_selfcorrect`; metric gates (valid first pass at least 95%, after self-correct at least 99%, p95 tool calls at most 60, cost per Lesson at most USD 0.02 and time to first playable p50 at most 120 s, both provisional until M6).
- [ ] 2.6 Analytics events `studio_tool_called`, `studio_lesson_built`; backup, export and erasure for the op log.
- [ ] 2.7 E2E: a 4-Lesson Course keeps its Style Lock, glossary and notation; Lesson 4 judge score is not below Lesson 1; a notation conflict is refused with `memory.notation_conflict`.
- [ ] 2.8 Integration and unit: `memory.get`, `memory.add_term`, `memory.add_symbol`; `recipe.search`, `recipe.apply` (logged, content-free), `template.save`, `template.apply`; screenshot judge (one binary call per criterion, different model family, kappa at least 0.6 against human labels).
- [ ] 2.9 Code: Course Memory store, recipe and template store with the first-party seed library (E4, built offline with Claude and reviewed), screenshot judge stage, golden set v1 (about 100 cases) in the Hugging Face dataset.
- [ ] 2.10 Quality gap exit gate: on the same briefs, Studio judge score is at least today's HTML pipeline (M0: 0.77 vs 0.93), test items carry a per-choice rationale (M0 R6 was 0), and render check and screenshot judge pass. Recipes on must not raise cost per Lesson.

## 3. Live build view (api, client; M3; #501)

- [ ] 3.1 E2E: brief, watch the build, play Lesson 1 before Lesson 8 completes; stop keeps finished Lessons; model timeout shows "Rebuilding lesson n" and the fallback.
- [ ] 3.2 Integration: SSE resume by sequence number, authorization, no key or prompt in the stream.
- [ ] 3.3 Unit: op-to-message catalogue, client op folding, stage list.
- [ ] 3.4a Telemetry: time to first playable Lesson p50 at most 120 s (provisional until M6) reported from eval runs and telemetry.
- [ ] 3.4 Code: SSE endpoint, build view (stage list, canvas on the player runtime, activity panel), stop and Credits release, fallback path.
- [ ] 3.5 Analytics events for the build view; Redis cursor expiry note; reliability e2e cases (SSE drop, agent timeout).

## 4. Exams (api, engine; M4; #502)

- [ ] 4.1 E2E: every objective covered, Course mid and final exam present after build, a failed exam does not gate, keys absent from client and stream before submit.
- [ ] 4.2 Integration: exam tools write ADR 0029 documents, coverage blocker, publication rejects embedded assignment content.
- [ ] 4.3 Unit: item types and schemas, `item.variant`, redaction of streamed item ops.
- [ ] 4.4 Code: `quiz.add`, `test.set`, `exam.create`, `item.add`, `item.variant`, Course exam document, completion badge from the final exam.
- [ ] 4.4a Code: add objective coverage to `validate` stage 3 and gate exam-document publish on it; Lessons publish without waiting for the exam document, the exam stage shows pending and retries, and the build completes only when both exams exist.
- [ ] 4.5 Golden-set cases `studio_exam` (coverage, key correctness, leakage as critical); analytics events; backup and erasure for exam documents.

## 5. Steering (api, engine, client; M5; #503)

- [ ] 5.1 E2E: "more examples in Go" changes next Lessons only; decline changes nothing; insufficient Credits refused before reserve.
- [ ] 5.2 Integration: scope filter refuses ops on played Lessons, proposal store and expiry, accept appends to the op log and rebuilds, rebuilt Lesson passes the validator.
- [ ] 5.3 Unit: scope filter, diff computation from ops, proposal state machine.
- [ ] 5.3a Integration: steering during an active build uses an op-seq snapshot, touches only unstarted Lessons and queues accepted rebuilds behind the running build.
- [ ] 5.4 Code: Steering agent with scoped tools, proposal API, diff view in the client, rebuild with quote and reserve.
- [ ] 5.5 Golden-set cases `studio_steer` (adherence, scope, injection); analytics events; proposal retention and backup.

## 6. Quality and rollout (engine, api, client, infra; M6; #504 judge and checklist, #505 flag and A/B)

- [ ] 6.1 E2E: checklist page opens each flagged scene at its time; flag off falls back to the HTML pipeline; Learner cannot open a foreign checklist.
- [ ] 6.2 Integration: judge on a different model family, skipped-on-failure recording, A/B variant assignment on the same briefs, report computation.
- [ ] 6.3 Unit: criterion prompts, agreement with human labels, switch-criteria evaluator.
- [ ] 6.4 Code: judge stage and sampling, checklist page, flag `studio_authoring`, A/B assignment and report, rationale purge.
- [ ] 6.4a Switch-over: when D4 criteria are met, modify the lesson generation authoring contract and the `lesson-assignments` generation contract (entries as ops, not a generation message) in delta specs and flip the `studio_authoring` default; HTML pipeline stays as control until then.
- [ ] 6.5 Judge Golden-set cases (good and bad scenes, agreement at least 85%); analytics events; backup notes. Exit gate: D4 switch criteria met (judge at least control, schema-valid at least 98%); provisional cost (USD 0.02) and latency (120 s) gates revisited with the owner before the default switch.

## 8. Visual tool families and Style Packs (engine, client; M8; #523; after #500 and M0b #522)

- [ ] 8.1 E2E: one golden-set v1 Course per shipped Style Pack (Math motion, System design first, per E1) builds, plays and passes the render check at 1280x720 and 360x640.
- [ ] 8.2 Integration: each family's tool to renderer to screenshot fixture; `.drawio` export is valid XML and opens in draw.io; licence check fails on a GPL grammar fixture.
- [ ] 8.3 Unit: each family's schema and limits, stable element ids for cues, Style Pack lock rules.
- [ ] 8.4 Code: families in golden-set-gap order (math animation on the M0b runtime, system design on the M0b layout engine, flow, code walkthrough, whiteboard, explorable, kinetic text, map and timeline, chart and infographic extensions); Style Packs beyond Story cast; `.drawio` export (E3).
- [ ] 8.5 Golden-set v1 family and hard cases pass `mise run engine:eval`; analytics events `studio_family_used`, `studio_explore_interacted`, `studio_style_pack_chosen`; backup notes.

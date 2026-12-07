Epic #497. Each group is one ticket and one PR. M0 (spike, report `docs/spikes/course-studio-m0.md`) is done outside this change and has no group here. TDD order inside each group: e2e, integration, unit, code. Group n is milestone Mn of the Course Studio spec.

## Dependency graph

```
KR-1 (#444, knowledge-retention group 1, other lane)
        |
        v
1 (M1 format + compiler) --> 2 (M2 tools + agent) --> 3 (M3 live build view) --> 5 (M5 steering) --> 6 (M6 quality + rollout)
                                      |                                              ^                    ^
                                      +----------> 4 (M4 exams) --------------------+--------------------+
```

- 1 depends on KR-1 landing (timeline runtime); tasks that do not need the runtime may start earlier.
- 2 depends on 1 and is gated on the owner's (b) or (c) decision from the M0 report.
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

## 2. Tools, op log and agent (proto, engine, api; M2; #500; gated on the M0 (b) or (c) decision)

- [ ] 2.1 E2E: brief to a validated, publishable Lesson through the agent loop on a stub model; cap reached fills layout defaults.
- [ ] 2.2 Integration: op log fold equals document, undo, idempotency key replay, authorization refusal, played-Lesson freeze, tool-error self-correct.
- [ ] 2.3 Unit: tool JSON Schemas (closed enums, caps), validator stages 1 to 3, budgets.
- [ ] 2.4 Code: proto Studio RPCs and matching API and engine, `studio_ops` migration, tool server, agent loop in the mode chosen by M0, `validate` and `publish`.
- [ ] 2.5 Golden-set cases `studio_build` and `studio_selfcorrect`; metric gates (valid first pass at least 95%, after self-correct at least 99%, p95 tool calls at most 60, cost at most 1.2 times control).
- [ ] 2.6 Analytics events `studio_tool_called`, `studio_lesson_built`; backup, export and erasure for the op log.

## 3. Live build view (api, client; M3; #501)

- [ ] 3.1 E2E: brief, watch the build, play Lesson 1 before Lesson 8 completes; stop keeps finished Lessons; model timeout shows "Rebuilding lesson n" and the fallback.
- [ ] 3.2 Integration: SSE resume by sequence number, authorization, no key or prompt in the stream.
- [ ] 3.3 Unit: op-to-message catalogue, client op folding, stage list.
- [ ] 3.4a Telemetry: time to first playable Lesson p50 at most 60 s reported from eval runs and telemetry.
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
- [ ] 6.5 Judge Golden-set cases (good and bad scenes, agreement at least 85%); analytics events; backup notes. Exit gate: D4 switch criteria met (judge at least control, schema-valid at least 98%).

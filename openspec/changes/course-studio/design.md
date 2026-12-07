# Design: course-studio

Terms from `CONTEXT.md`: **Course**, **Lesson**, **Slide**, **Motion HTML**, **Slide manifest**, **Lesson plan**, **Cast**, **Character**, **Motion timeline**, **Lesson assignment**, **Course steering**, **Gated generation**, **Golden set**. Studio terms (scene document, op, op log, preset) are defined here and should be added to `CONTEXT.md` when ADR 0031 is accepted.

## 1. Pipeline

```
Brief -> Course planner (ADR 0027) -> Studio agent (GLM 5.3 flash) -> Studio tools -> op log (append-only)
op log --SSE--> build view         op log -> .duo scene documents (+ assignment documents, ADR 0029)
.duo -> validator (schema, lint, coverage, judge) -> trusted compiler -> Slide manifest + Motion HTML -> existing publication and player
```

The player, iframe sandbox, CSP, publication and assignment flow do not change. Only the author changes.

## 2. Decisions

**D1 Scene document.** `duolify.studio/course@1`, JSON in storage and on the wire. A Course version holds `cast`, `storyline`, `lessons[].scenes` and `exams` pointers. Scenes hold `layout`, `background`, `elements`, `cast`, `script`, `timeline`, `checkpoint`, `transition_out`. Values are registry ids at pinned versions, closed enums, typed data or capped text. Final field names belong to the schema in task 1.2; the spec fixes the rules, not the spelling.

**D2 Compiler.** Pure function `(scene, registry@pinned versions) -> (Slide HTML, manifest entry)`. No clock, no randomness, no map iteration order: ids and ordering come from the document. Runs in the Engine next to the validator (single Rust crate, also used by evals); the API calls it at publish. Alternative considered: compile in the API (Go). Rejected for v1 because validator and compiler share the registry and the layout report.

**D3 Registry v1.** Presets live in the repo under `engine/studio/registry/`, one directory per preset with `preset.json` (id, version, slots, limits, variants), a fixture scene and a screenshot baseline. The model sees a compact catalogue (id, purpose, slots, variants). Minimums are in the `studio-scene-format` spec.

**D4 Timeline.** The KR-1 runtime (WAAPI, closed effects, about 3 KB) is the base. This change adds cue resolution against narration alignment: `d2.start`, `d2.end`, `d2.word:<w>`; a cue that cannot resolve falls back to the line start with a lint warning. The compiler lowers `animate`, `camera` and `transition` into timeline steps. No second runtime.

**D5 Op log.** Table `studio_ops(course_id, seq, op_id, tool, args, result_paths, actor, idempotency_key, created_at)`, append-only, `seq` per Course. The scene document at any `seq` is a fold of the ops. Undo appends an inverse op; nothing is rewritten. Played lessons are frozen: ops touching a played Lesson are refused (course-steering rule).

**D6 Tools.** One JSON Schema per tool (closed enums, length caps), idempotency key per call, authorization by the API (a Learner may only touch their own Course or Course copy). Catalogue: read and discover (`catalog.search`, `catalog.get`, `course.get`, `plan.get`, `cast.list`, `preview.render`, `validate`); course and story; scene building; lifecycle (`build.stage`, `ops.undo`, `ops.diff`, `publish`); exams (own capability). Every result returns changed paths and lint warnings so the model corrects itself in the same loop.

**D7 Agent loop and budgets.** Mode (b) or (c) per the M0 spike. Hard cap per Lesson on tool calls (p95 target 60) and tokens. On cap the loop runs `validate`, then fills gaps from layout defaults. `LLM_MODEL` pinning from ADR 0030 applies; evals pin the same route.

**D8 Build view.** The API streams ops over SSE (`GET /v1/courses/{id}/studio/stream?after=<seq>`, resumable by `seq`). The client folds ops into a local scene copy and renders with the same runtime as the player. Plain-language lines are derived from ops by a message catalogue, never raw prompts.

**D9 Exams.** Exam tools write ADR 0029 assignment documents (`lesson_assignment_documents`) and a course-level exam document of the same shape. `.duo` holds only `checkpoint` anchors and `exams` pointers. Answer keys never enter a scene, an op result sent to the client, or the SSE stream (Lesson checkpoint item ops may show stems and options; Course mid and final exam item ops are reduced to counts and metadata).

**D10 Steering.** The Steering agent has the same tools with a scope filter: lessons not yet generated or unlocked, remaining outline on request. Output is an op batch held as a proposal; the client shows a before and after diff; accept appends the batch and rebuilds affected lessons priced like generation.

**D11 Validator.** Stage 1 schema and id resolution; stage 2 deterministic lint (words per region, dialog length, at least one visual or character, cues resolve, no overlap or overflow from `preview.render`, contrast, duration band, hook-explain-example-check-summary); stage 3 coverage (every key point in at least one scene, every objective has an item, misconceptions as distractors, no key in scene text); stage 4 judge (one binary call per criterion on a different model family); stage 5 human checklist.

**D12 Rollout.** Flag `studio_authoring` per Learner cohort. A/B on the same briefs against the HTML pipeline (control). Default switches when judge score is at least the control's and schema-valid rate is at least 98%.

## 3. Proto (proposed)

`StudioBuildLesson` (server stream of ops), `StudioSteer` (returns op batch), `StudioCompile`, `StudioValidate`. Matching `services/api` and `engine` changes must land in the same PR as the proto.

## 4. Risks

- GLM tool-call reliability: M0, typed shortcuts, self-correct loop, defaults on cap.
- Preset sameness: variants, theme x background x storyline combinations, judge criterion for variety.
- Scope creep into a video editor: phase 2 boundary in the proposal.
- KR-1 lands after M1 starts: M1 tasks that need the runtime wait on the KR-1 PR (task 1.1 gate).

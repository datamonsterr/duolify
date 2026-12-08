# ADR 0031: Course Studio: `.duo` scene document is the authored lesson source

- Status: Accepted (owner decision 2026-12-08: authoring mode (c) tool loop)
- Date: 2026-12-07
- Change: `openspec/changes/course-studio`
- Supersedes in part: ADR 0005, the **Slide authoring format** bullet only. The Tauri 2 client, the lesson player, the `<iframe sandbox="allow-scripts">`, the CSP, the `postMessage` protocol, offline caching and the object-storage publication stay as decided.
- Builds on: ADR 0009, 0010, 0018, 0027, 0028, 0029, 0030

## Context

GLM 5.3 flash (ADR 0030) writes each Slide as freehand HTML, CSS and JS (ADR 0005). Look, motion and layout vary, and the only check is "it parses". Claude-class models write better motion but cost too much per Lesson. Remotion was rejected in ADR 0028 (paid licence, model-written React). A cheap model is good at choosing from a menu and filling slots, and bad at writing CSS.

## Decision

- **Authored source is `.duo`.** A Course Scene Document: schema-versioned JSON (`duolify.studio/course@1`), closed vocabulary. Every value is a registry id at a pinned version (`bg:lab@1`), a closed enum, typed data, or length-capped text. No markup, no CSS, no URLs, no JS.
- **Motion HTML and the Slide manifest become trusted compiler output.** A deterministic compiler in the API or engine turns a scene into one Motion HTML Slide plus a manifest entry; the same input gives the same bytes, which fits content-addressed publication keys. The model never emits Motion HTML.
- **Authoring through typed Studio tools** (JSON Schema per tool, idempotency key, server-side authorization). Every write appends an op to a per-Course append-only op log. The log drives the live build view (SSE), steering diffs, undo and audit. Learner steering and the later creator editor call the same tools.
- **Validator order:** schema, then lint, then coverage, then judge (offline gate, sampled in production); human review last. Blockers stop publish.
- **Exams stay in the ADR 0029 assignment documents.** `.duo` holds checkpoint anchors only; keys never enter a scene or the client before submit. Course mid and final exams are assignment documents too.
- **Timeline** extends ADR 0028 and KR-1 (#444): the same WAAPI runtime gains narration-relative cues `d2.start`, `d2.end`, `d2.word:<w>`.
- **Authoring mode: (c) tool loop, chosen by the owner on 2026-12-08.** On 20 golden briefs with `glm-5.3-flash`, (c) reached 95% schema-valid after self-correct (vs 55% for (b) single-shot and 75% for today's HTML pipeline) and matched or beat today's HTML on judge criteria R2, R4, R5 and R7, at about 6x the cost per Lesson ($0.0165 vs $0.0026) and 2.4x the p50 latency, with 51.6 tool calls per Lesson. Its judge score was 0.77 against 0.93 for today's HTML. The owner accepted (c) and relaxed the cost and latency gates to cost per Lesson at most USD 0.02 and time to first playable Lesson p50 at most 120 s, both provisional until the M6 rollout; tool calls per Lesson p95 stays at most 60. Quality is not relaxed: the judge score must reach at least today's HTML pipeline on the same briefs and the screenshot judge and render check must pass. M1 and M2 own closing the 0.77 to 0.93 gap. Both `.duo` modes need a per-choice rationale on test items (R6). See `docs/spikes/course-studio-m0.md` (PR #510).

## Options considered

| Option | Verdict |
|---|---|
| Plain HTML/CSS/JS (today) | Kept only as the A/B control and as compiler output. |
| Remotion / Motion Canvas (TSX) | Rejected (ADR 0028): paid licence, model writes code. |
| Lottie JSON | Asset type only (prebuilt animations); verbose keyframes, no text layout. |
| Rive (`.riv`) | Asset type only, later; binary, not authorable by a model. |
| MDX / Markdown + directives | Too loose for timing and layout; weak validation. |
| Own JSON scene DSL | Chosen: slot-filling fits structured outputs (ADR 0018) and full validation. |

## Consequences

- Needs a designer-made preset library (themes, backgrounds, characters, layouts, widgets including library images, animations, transitions, camera moves, sound effects, storyline templates) with fixture scenes and screenshot tests; this is the largest cost.
- Player, sandbox, CSP, publication and assignment flow are unchanged; generated Motion HTML is still treated as untrusted at the player, but its source is now trusted code plus validated data.
- New data: scene documents and the op log join backup, export and erasure.
- Courses become immutable per version once lessons are played (course-steering rule).
- Risks: GLM tool-call reliability (mitigate: M0, typed shortcuts, self-correct loop, layout defaults on budget cap); preset sameness across courses (variants, theme x background x storyline); scope creep into a video editor (creator editor, MP4 export and Lottie/Rive are phase 2).
- Rollout behind a flag, A/B against the HTML pipeline; default switches only when the judge score is at least the control's and the schema-valid rate is at least 98%.

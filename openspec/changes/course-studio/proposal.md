## Why

A cheap model (GLM 5.3 flash, ADR 0030) writes each Slide as freehand Motion HTML, so look, motion and layout vary and the only check is "it parses". Claude-class models write better motion but cost too much per Lesson. Remotion is rejected (ADR 0028). A cheap model is good at choosing from a menu and filling slots, and bad at writing CSS. Course Studio gives it a closed library of designer-made presets and typed tools; trusted code renders. ADR 0031 (Accepted) makes the `.duo` scene document the authored source and Motion HTML a compiler output.

## What Changes

- New `.duo` scene document (schema v1), preset registry v1, deterministic compiler to Motion HTML and Slide manifest, narration-relative timeline cues (M1 extends the KR-1 runtime).
- Studio tool catalogue, per-Course op log, agent loop with budgets, validator stages schema, lint, coverage (M2).
- Live build view over SSE with play-while-building, stop and fallback (M3).
- Exam tools on ADR 0029 assignment documents, plus Course mid and final exams (M4).
- Scoped Steering agent with diff preview and rebuild (M5).
- Judge, human checklist page, feature flag and A/B rollout (M6).
- Render check on compiled Slides (overflow, clipping, overlapping text, contrast, empty region), chart title and data rule, KaTeX formulas, tables and the Course Style Lock model (M1, addendum v0.2).
- Course Memory (glossary, notation, running example), scene recipes and templates, a screenshot judge and golden set v1 (M2, addendum v0.2).
- Remaining visual tool families (math animation, system design and flow diagrams, code walkthrough, whiteboard, explorables, kinetic text, map and timeline, chart and infographic extensions) and Style Packs (M8, addendum v0.2).
- M1 extends the KR-1 runtime (delivered under #444, `knowledge-retention` tasks group 1, by another lane) with narration-relative cues `d2.start`, `d2.end`, `d2.word:<w>`; it does not re-implement it.

## Capabilities

### New Capabilities

- `studio-scene-format`: schema v1, preset registry v1, compiler, determinism, screenshot tests, timeline cues.
- `studio-tools`: tool catalogue, op log, budgets, authorization, idempotency, self-correct, validator stages 1 to 3.
- `studio-build-view`: SSE op stream, build view, play-while-building, stop, fallback.
- `studio-exams`: exam tools on ADR 0029 documents, Course mid and final exams, key secrecy.
- `studio-steering`: scoped Steering agent, future lessons only, diff preview, accept then rebuild.
- `studio-quality-rollout`: judge, human checklist, flag and A/B, switch criteria, screenshot judge, golden set v1.
- `studio-visual-toolkit`: data-only visual tool families, Style Packs, `.drawio` export, third-party licence check (M8).
- `studio-fun-kit`: ungraded practice widgets in Slides (ADR 0032), cast roles bound to the Learner's Characters, dialogue bubbles, and the fun and interactive authoring contract for the cheap model (M1b, M2).

### Modified Capabilities

None yet, on purpose. Studio authoring ships behind the flag `studio_authoring` and the HTML pipeline stays the default until M6 and the D4 switch criteria are met. Until then the lesson generation authoring contract (freehand HTML) and the `lesson-assignments` generation contract (entries returned as their own generation message) remain true for the default path, and Studio adds a parallel path beside `course-steering`, `lesson-assignments` and the `knowledge-retention` timeline. The switch-over modifies both capabilities in M6 (tasks group 6).

## Impact

- Client: build view, scene runtime shared with the player, checklist page link, steering diff view.
- API: op log and scene stores, SSE endpoint, compiler call, publication hook, steering proposals, flag and A/B assignment, authorization of tools.
- Engine: Studio agent and Steering agent loops, tool server, validator, judge, compiler (or API; see design), evals.
- Proto: new Studio RPCs proposed in `design.md`; they need matching API and Engine changes (AGENTS.md rule).
- Infra: tables in the nightly dump; asset origin carries the preset library; no new services.
- ADRs: [0031](../../../docs/adr/0031-course-studio-duo-scene-document.md) (Accepted 2026-12-08, supersedes 0005 authoring format only), builds on [0009](../../../docs/adr/0009-narration-elevenlabs.md), [0010](../../../docs/adr/0010-custom-characters.md), [0018](../../../docs/adr/0018-structured-outputs-and-screen-reasoning.md), [0027](../../../docs/adr/0027-course-planner-and-lesson-quality.md), [0028](../../../docs/adr/0028-active-learning-and-motion-timeline.md), [0029](../../../docs/adr/0029-lesson-assignments-outside-slide-bundle.md), [0030](../../../docs/adr/0030-llm-text-tasks-on-zai.md).

## Dependencies and scope

- M0 (spike) is done outside this change: spike PR #510, report `docs/spikes/course-studio-m0.md`, epic #497. The owner chose authoring mode (c) tool loop on 2026-12-08 (ADR 0031 Accepted) and relaxed the cost and latency gates (provisional until M6); quality gates are unchanged. This change has no M0 task group.
- M0b (spike #522) is done outside this change: math scene runtime (own SVG + KaTeX vs `manim-web`) and system diagram layout (D2 to animated SVG), judged on screenshots. It gates group 8.
- Addendum v0.2 (Product Owner, 2026-12-08) is folded in: M1 render check, chart title and data rule, KaTeX formulas, tables and the Style Lock model; M2 Course Memory, scene recipes, screenshot judge and golden set v1; M8 (#523) the remaining tool families and Style Packs. Owner decisions E1 to E4 use the addendum defaults until the owner answers (design.md §5).
- Depends on the `knowledge-retention` change (KR-1 timeline, interaction cards), `lesson-assignments` (ADR 0029), `course-steering` (instructions, scope rules) and `lesson-quality-pipeline` (Lesson plans, teaching core).
- Non-goals (phase 2, M7, separate spec): creator editor UI, MP4 export, Lottie and Rive asset types. Also out: free-form image generation for backgrounds and characters (ADR 0010 stays), model-written JS or CSS, learner preset uploads, changes to grading, Credits settlement, sandbox, CSP or publication storage.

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

**D7 Agent loop and budgets.** Mode (c) tool loop (owner decision 2026-12-08, ADR 0031). Cost per Lesson at most USD 0.02 and time to first playable Lesson p50 at most 120 s are provisional gates, revisited at M6; quality gates are not relaxed. Scene recipes (section 5) are the main lever on calls and cost. Hard cap per Lesson on tool calls (p95 target 60) and tokens. On cap the loop runs `validate`, then fills gaps from layout defaults. `LLM_MODEL` pinning from ADR 0030 applies; evals pin the same route.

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
- Relaxed cost and latency gates hide a regression: they are provisional, reported per eval run and revisited at the M6 rollout.
- `manim-web` maturity (created 2026-01-29, written with coding agents, large dependency tree): the E2 default is our own SVG + KaTeX runtime; M0b (#522) decides.
- Weak-copyleft renderers (D2 MPL-2.0, elkjs and elk-go EPL-2.0): server side and unmodified only; licence check in CI (section 6).
- KR-1 lands after M1 starts: M1 tasks that need the runtime wait on the KR-1 PR (task 1.1 gate).

## 5. Addendum v0.2: visual toolkit, Style Packs, Style Lock, Course Memory, golden set v1

Source: Product Owner, Course Studio spec addendum v0.2 (2026-12-08). The v0.1 rule stays: the agent fills typed data only and trusted code renders. The M0 gallery (`docs/spikes/course-studio-m0-gallery.md`, PR #510) shows why render checks are blockers. It has a clipped title, a chart label colliding with values, and a "Compound vs Simple" chart that plots only the simple series, and the M0 text-only judge passed all three.

- **Tool families** (12; spec `studio-visual-toolkit`). M1 gets formulas (KaTeX, server side, strict mode, allowed-command list), tables and the chart title and data rule. M8 (#523) gets the rest: math animation, system design and flow diagrams, code walkthrough, whiteboard, explorables, kinetic text, map and timeline, and the extended charts and infographics. Each family is typed tools, a JSON schema, a trusted renderer, render-time checks and stable element ids for narration-cued animation.
- **Style Packs** bundle theme, layouts, families, motion grammar, pacing, recurring segments, Character use and tone. Story cast ships with M1 and M2. Math motion and System design come first in M8 (E1), then the rest in the order the golden-set gaps show. All designs are original.
- **Quality across Lessons** comes from three layers per Course version:
  - **Style Lock**: `style.lock`. The data model lands in M1 and the validator rejects off-lock presets. `style.change` is forward only, through steering.
  - **Course Memory** (M2): glossary, notation, running example, Character facts.
  - **Scene recipes and templates** (M2): content-free tool-call sequences taken from high-scoring scenes. The first-party seed library is built once offline with Claude and reviewed (E4). Recipes are also the main lever on the M0 cost: 51.6 calls per Lesson, of which `element_add` is 16.6.
- **Golden set v1 and the screenshot judge** (M2): about 100 cases scored on rendered output. They replace the text-only judge for Studio evals. Render and rule checks are blockers that run before the judge.
- **Quality gap.** Mode (c) scored 0.77 on the M0 judge against 0.93 for today's HTML. M1 and M2 own closing it. M2 exits only when the judge score is at least today's HTML pipeline on the same briefs. That includes a per-choice rationale on test items (R6 scored zero in M0).
- **Decisions E1 to E4** use the addendum defaults until the owner answers:
  - E1: Story cast, Math motion and System design first.
  - E2: our own SVG + KaTeX math runtime, with `manim-web` spiked as the alternative.
  - E3: draw.io for `.drawio` export only.
  - E4: the template seed is built once offline with Claude and reviewed.
- **M0b spike** (#522): a math scene (own runtime vs `manim-web`) and a system diagram (D2 layout to animated SVG) on 10 cases, judged on screenshots. It picks the family-1 runtime and the family-5 layout engine before group 8 starts.

## 6. Third-party licences (verified 2026-12-08)

Each item was checked against two sources:
- the upstream repository licence file, read through the GitHub licence API, or as file text where the SPDX id was `NOASSERTION`;
- the published npm or Go package metadata.

"Safe" means usable in a closed-source commercial web app without disclosing Duolify source. Every MIT, ISC, BSD and Apache item needs its copyright and licence text in the shipped open-source notices page, which is generated from the lockfile (task 1.10). Apache-2.0 items also carry their NOTICE file.

| Item | Upstream licence | Published package | Safe? | Notice or duty | Flag |
|---|---|---|---|---|---|
| KaTeX | MIT (`KaTeX/KaTeX`; fonts under the same MIT) | npm `katex` 0.19.1 MIT | Yes | MIT notice | — |
| rquickjs + QuickJS-NG | MIT ([rquickjs](https://github.com/DelSkayn/rquickjs/blob/v0.15.0/LICENSE), [QuickJS-NG](https://github.com/quickjs-ng/quickjs/blob/master/LICENSE)) | `rquickjs` 0.15.0 MIT | Yes | MIT notices | Engine Studio only. Builds bundled C with the `cc` crate. Boa is pure Rust and dual MIT/Apache-2.0, but rquickjs has a smaller dependency set and runs the pinned KaTeX bundle. |
| Mermaid | MIT (`mermaid-js/mermaid`) | npm `mermaid` 12.4.1 MIT. Deps: d3 ISC, cytoscape MIT, DOMPurify `MPL-2.0 OR Apache-2.0` (take Apache-2.0) | Yes (core) | MIT and dependency notices | **The ELK add-on** (`@mermaid-js/layout-elk`) **pulls `elkjs` (`EPL-2.0 OR GPL-3.0-or-later`).** Keep it out of the client |
| Vega-Lite (+ Vega) | BSD-3-Clause (`vega/vega-lite`, `vega/vega`) | npm `vega-lite` 6.5.0, `vega` 6.4.0 BSD-3-Clause | Yes | Notice; no endorsement by the authors' names | — |
| Rough.js | MIT (`rough-stuff/rough`) | npm `roughjs` 4.6.6 MIT | Yes | MIT notice | — |
| Icons: Lucide | ISC, plus MIT for the Feather-derived icons (`lucide-icons/lucide`) | npm `lucide-static` ISC | Yes | ISC and Feather MIT notices | — |
| Icons: Tabler | MIT (`tabler/tabler-icons`) | npm `@tabler/icons` 3.55.0 MIT | Yes | MIT notice | — |
| Icons: Phosphor | MIT (`phosphor-icons/core`) | npm `@phosphor-icons/core` 2.1.1 MIT | Yes | MIT notice | — |
| Icons: Heroicons | MIT (`tailwindlabs/heroicons`) | npm `heroicons` 2.2.0 MIT | Yes | MIT notice | — |
| Icons: Material Symbols | Apache-2.0 (`google/material-design-icons`) | — | Yes | Licence and NOTICE | — |
| Map data: Natural Earth | Public domain (`nvkelso/natural-earth-vector`; no credit required) | npm `world-atlas` 2.0.2 ISC (TopoJSON of Natural Earth), `topojson-client` 3.1.0 ISC | Yes | ISC notice for the npm packages | Recommended. **OpenStreetMap data is not proposed** (ODbL share-alike) |
| Code highlighter: Shiki | MIT (`shikijs/shiki`) | npm `shiki` 4.6.1 MIT, `tm-grammars` MIT as a package | Yes, with a grammar allowlist | MIT plus each bundled grammar's and theme's own licence | **Per-grammar licences vary.** 5 are GPL-3.0 (ada, gnuplot, nginx, org, racket), 3 are MPL-2.0 and 12 are `NOASSERTION`. Bundle an MIT/BSD/Apache allowlist only, enforced in CI |
| Code highlighter: highlight.js | BSD-3-Clause (`highlightjs/highlight.js`) | npm `highlight.js` 11.12.0 BSD-3-Clause | Yes | Notice | — |
| Code highlighter: Prism | MIT (`PrismJS/prism`) | npm `prismjs` 1.30.0 MIT | Yes | MIT notice | — |
| manim-web | MIT (`maloyan/manim-web`) | npm `manim-web` 0.42.0 MIT. Deps: three MIT, KaTeX MIT, MathJax Apache-2.0, others permissive | Yes (licence) | MIT plus dependency notices (MathJax NOTICE) | Maturity risk, not a licence issue: created 2026-01-29, written with coding agents, large dependency tree. M0b decides |
| D2 | MPL-2.0 (`d2lang/d2`) | Go `oss.terrastruct.com/d2` v0.7.2. Layout deps: `d2lang/elk-go` EPL-2.0, `dagro` MIT, `rough-go` MIT, `mathjax-go` Apache-2.0 | Yes: server side, unmodified | MPL and EPL notices; publish any modified D2 or elk-go file we distribute | **Weak copyleft (MPL-2.0, EPL-2.0).** API only, unmodified. The MIT dagre-style layout avoids EPL when ELK is not needed |
| draw.io | Apache-2.0 (`jgraph/drawio`). "draw.io" is a registered EU trademark | — | Yes. Export only ships none of its code | None for export (we write `.drawio` XML ourselves) | **Trademark:** no draw.io name or logo implying endorsement; label the button "Download diagram file". The hosted embed would send diagrams to a third party, so E3 stays export only |
| mxGraph | Apache-2.0 (`jgraph/mxgraph`). Archived, end of life | npm `mxgraph` 4.2.2 Apache-2.0 | Yes (licence) | Licence and NOTICE | **Archived; do not adopt.** Embedding would be legal but unmaintained |
| elkjs (only if a layout needs it) | EPL-2.0 (`kieler/elkjs`) | npm `elkjs` 0.12.2 `EPL-2.0 OR GPL-3.0-or-later` | Server side only | EPL notice | **Weak copyleft**; keep it out of the client bundle |
| JSXGraph (named in sources) | Dual licence | npm `jsxgraph` 1.14.4 `MIT OR LGPL-3.0-or-later` | Yes under MIT | MIT notice | Choose MIT explicitly |
| GSAP (named in sources) | Standard "no charge" licence | npm `gsap` (own licence) | Not proposed | — | **Restrictive:** its licence limits use in tools that compete with Webflow. Not adopted |

Owner decisions (2026-12-08), enforced by `mise run licenses:check` and recorded in `licenses/policy.json`:
- **madmin-go (AGPL-3.0, `github.com/minio/madmin-go/v3` v3.0.110): accepted for `cmd/backup-init` only.** An internal ops tool, never distributed or served to Learners. The override is bound to module and version and to that one binary. The check fails if madmin-go reaches the API server or any other `cmd/*` or image binary (including the `go install`ed age tools), and it is not listed on the notices page.
- **MPL-2.0 in the Tauri app: allowed for four unmodified crates only**, `selectors` 0.41.0, `cssparser` 0.38.0, `dtoa-short` 0.3.5 and `option-ext` 0.2.0, as version-bound client exceptions. The notices page links each to its exact source on docs.rs. The check fails if any MPL crate is patched or replaced (`[patch]`, `[replace]`), comes from a path or git source, or is vendored as a tracked crate; the same holds for MPL Go modules (`replace` directives, `vendor/`).

None of the proposed stack requires disclosing Duolify source. Six items are flagged:
- D2 and elkjs: weak copyleft, server side and unmodified only.
- Shiki grammars: GPL-3.0 grammars excluded by an allowlist.
- draw.io: trademark, so export only, with no draw.io branding.
- OpenStreetMap: not used.
- GSAP: not adopted.
- mxGraph: archived.

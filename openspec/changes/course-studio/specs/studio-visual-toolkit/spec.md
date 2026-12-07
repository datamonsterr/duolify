## ADDED Requirements

### Requirement: Data-only visual tool families
Visual toolkit 2 (M8) SHALL add these tool families. The agent fills typed data only, and a trusted renderer draws: no model-written Manim, LaTeX macros, HTML, CSS or JS. Each family ships typed tools, a JSON data schema, a trusted renderer, render-time checks and stable element ids so every animation targets an id with a narration cue (`line.start`, `line.word:x`).
- Math animation: `math.scene(axes, objects[])` with function plot, point, vector, number line, grid, shape and labelled formula; `math.animate(kind, target, ...)` for create/draw, transform A to B, move along path, linear map on a grid, area under a curve, formula morph on named terms (`term:a`), term highlight and camera zoom. Runtime chosen by the M0b spike (default E2: our own SVG + Web Animations + KaTeX runtime; `manim-web` is the alternative).
- System design diagram: `diagram.system(nodes[], groups[], edges[])` with a closed node-kind list (client, browser, mobile, CDN, load balancer, API gateway, service, worker, queue, stream, cache, SQL DB, NoSQL DB, object storage, search, auth, external API), edges with protocol and sync or async; `diagram.flow(path[], label)` and `diagram.zoom(group)`. A compiler lays the graph out (engine chosen by M0b) and emits SVG with an id per node and edge.
- Flow and concept diagrams: `diagram.add(kind=flow|tree|cycle|sequence|state|mindmap, nodes, edges)` and `diagram.build(order[])` on the same layout pipeline.
- Code walkthrough: `code.show(lang, source, focus_lines)`, `code.diff(from, to)`, `code.run(output)`, `code.annotate(line, note)` with a trusted syntax highlighter.
- Whiteboard: `sketch: true` on math, infographic and diagram families with a `draw-on` animation.
- Explorable: `explore.add(model=slider|drag-point|toggle, bind_to, question)`, skippable and never gating (ADR 0028).
- Kinetic text: `text.kinetic(lines[], style=build|emphasis-word|stack)`.
- Map and timeline: `timeline.add(events[])`, `map.add(region, pins[])` on public-domain map data.
- Infographic and the chart extension (`chart.add` types grouped bar, line, area, scatter, pie, histogram; `chart.animate`).

#### Scenario: Model writes code instead of data
- **WHEN** a tool argument carries Manim code, a LaTeX macro definition, HTML or CSS
- **THEN** the schema rejects the call with the argument path

#### Scenario: Flow step on a missing edge
- **WHEN** `diagram.flow` names a step between two nodes with no edge
- **THEN** validation fails with `diagram.flow_missing_edge`

#### Scenario: Too many nodes
- **WHEN** a system diagram view has more than 12 nodes
- **THEN** validation fails and asks for zoom groups

#### Scenario: Math objects stay in the axes
- **WHEN** a plotted object leaves the axes range or two labels overlap
- **THEN** the render check fails with both element ids

### Requirement: Family limits
Each family SHALL enforce its limits in the validator: math expressions parse; at most 12 nodes per diagram view and no edge crossing a label; at most 18 visible code lines and code that parses where a parser exists for the language; item count per infographic kind with units on numbers and icon ids that resolve; dates in order on a timeline and a pin cap on a map; at most 4 chart series and the chart title and data rule.

#### Scenario: Code too long
- **WHEN** `code.show` has 30 visible lines
- **THEN** validation fails with `code.too_many_lines`

### Requirement: Style Packs
A Style Pack SHALL bundle theme tokens, allowed layouts, allowed tool families, motion grammar, pacing, recurring segments (intro, recap card, quiz bumper), Character use and narration tone. Designs are original and describe a genre, never a copy of an existing channel's look. v1 ships Story cast, and M8 adds Math motion and System design first (default E1), then Whiteboard, Code fast, Data story and Story animation in the order the golden-set gaps show. The Course planner picks a pack from topic and level, the Learner can switch it at preview, and a Lesson may borrow one family from another pack only when its plan needs it. The chosen pack is recorded in the Course Style Lock.

#### Scenario: Pack outside the plan
- **WHEN** a Story cast Lesson adds a math animation without a plan need
- **THEN** validation fails with `style.family_not_allowed`

#### Scenario: Switch at preview
- **WHEN** the Learner switches from Story cast to Whiteboard at Course preview
- **THEN** the Style Lock is set to Whiteboard before Lesson 1 builds

### Requirement: draw.io is export only
draw.io SHALL be used only to export a `.drawio` file of a system or flow diagram for creators (default E3). It MUST NOT be embedded in, or used to render in, the player or the build view.

#### Scenario: Export
- **WHEN** a creator exports a system diagram
- **THEN** they receive a `.drawio` file generated from the typed graph, and the player still renders the compiled SVG

### Requirement: Third-party renderers are licence-checked
Every renderer or data source adopted for a family SHALL be listed with its licence in `design.md` section 6 before use. Only licences that allow closed-source commercial use without disclosing Duolify source may ship in the client bundle. Notices required by those licences MUST appear on the app's open-source notices page. Weak-copyleft components (MPL-2.0, EPL-2.0) are allowed only server side and unmodified, or with their modified files published.

#### Scenario: Copyleft grammar
- **WHEN** the code highlighter bundle includes a GPL-3.0 grammar
- **THEN** the licence check in CI fails and names the grammar

### Requirement: Visual toolkit analytics events
The client SHALL send `studio_family_used` (family, Style Pack) when a compiled Slide uses a family, and `studio_explore_interacted` (model, skipped) for explorables. The engine SHALL report `studio_style_pack_chosen` (pack, source planner or learner) through the API. Events MUST NOT carry Lesson text.

#### Scenario: Explorable skipped
- **WHEN** a Learner skips an explorable
- **THEN** `studio_explore_interacted` is sent with `skipped: true`

### Requirement: Visual toolkit data backup and retention
Style Pack definitions, family presets and the first-party recipe library SHALL be versioned in the repository or the asset origin. Exported `.drawio` files are generated on demand and not stored. Course Style Locks are part of the Course version and covered by the nightly dump.

#### Scenario: Restore keeps style
- **WHEN** a Course is restored from backup
- **THEN** its Style Lock and pinned pack version restore with it and recompile to the same bytes

### Requirement: Visual toolkit model testing and reliability
Each family SHALL have golden-set v1 cases, including the hard cases (long LaTeX, 12-node system diagram, dense table, 4-series chart). Each family MUST meet the schema-valid and render-check thresholds of `studio-scene-format` on its cases before its tools are exposed to the agent. A family that fails validation after retries MUST fall back to a simpler family (for example, a static diagram instead of `diagram.flow`), never a blank Slide.

#### Scenario: Family below threshold
- **WHEN** the system diagram family passes the render check on fewer cases than the threshold
- **THEN** `mise run engine:eval` fails and the family stays hidden from the agent

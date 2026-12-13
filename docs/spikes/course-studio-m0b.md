# Course Studio M0b spike: math scene and system diagram renderers

> **SPIKE — throwaway, measurement only.** Issue #522, epic #497. Code: `evals/spikes/course-studio-m0b/`. Nothing here touches the player, sandbox, publication or `engine:eval`.

**Question.** Which renderer do tool families 1 (math animation) and 5 (system design diagram) use? See spec addendum v0.2 §5, decision E2 and `openspec/changes/course-studio/design.md` §5–§6.

**Answer.**
- **Family 1: our own SVG + KaTeX runtime (A).** This confirms default E2. `manim-web` is not adopted.
- **Family 5: D2 layout (dagre, server side, unmodified) to SVG, animated by our runtime (C).** Our own simple layered layout (D) is not adopted.

The owner confirms these before group 8 (M8, #523) uses them.

## Setup

- **Cases.** 10 briefs in `cases.json`:
  - math: derivative as slope, completing the square, Pythagoras, compound vs simple interest, matrix times vector;
  - system: URL shortener, cache-aside read path, queue with workers, CDN and origin, rate limiter.
- **Author.** `glm-5.3-flash` (Z.ai, `reasoning_effort: low`, JSON mode) fills typed scene data through `gen.py`: one call per case, plus one repair call when validation fails. The model writes no code, markup or LaTeX macros beyond formula strings; KaTeX strict mode with `throwOnError` parses them.
- **Renderers.** All four render the same data:
  - A: math, own runtime. Server-side KaTeX, SVG plot, Web Animations reveal driven by `data-at` cues.
  - B: math, `manim-web` 0.42.0. Canvas/WebGL, ManimCE-style API, runs in the browser.
  - C: system, D2 0.7.2 CLI with the dagre layout. Its SVG is mapped by id and revealed by our runtime.
  - D: system, own longest-path layered layout with straight edges, revealed by our runtime.
- **Capture.** Playwright Chromium at 1280×720 and 360×640, with frames at the start, middle and end of the step sequence.
- **Render check.** Runs in the page on every final frame. It flags text off-screen, clipped containers, overlapping text boxes, text under 9 px and an empty main region. For B it reads the mobject boxes instead.
- **Screenshot judge.** `google/gemini-3.8-flash` through OpenRouter, a different model family from the GLM author. It makes one binary call per criterion per page, 4 criteria × 20 pages = 80 calls. Inputs: three wide frames, the final phone frame and the typed scene data. Prompts and replies are saved in `evals/spikes/course-studio-m0b/results/judge/`. The judge is not calibrated against human labels; ADR 0027 requires kappa ≥ 0.6 before a judge gates anything.

A case **passes** only when the render check passes at both sizes and all four judge criteria pass.

## Results per case

| Case | Renderer | Render check (wide / phone) | Correct | Legible | Motion | On style | Overall |
|---|---|---|---|---|---|---|---|
| m1 derivative slope | A own | pass / fail (axis label < 9 px) | ✗ | ✓ | ✓ | ✗ | FAIL |
| m1 derivative slope | B manim-web | pass / pass | ✓ | ✗ | ✓ | ✗ | FAIL |
| m2 complete the square | A own | pass / fail (axis label < 9 px) | ✓ | ✓ | ✓ | ✗ | FAIL |
| m2 complete the square | B manim-web | pass / pass | ✓ | ✗ | ✓ | ✗ | FAIL |
| m3 Pythagoras | A own | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| m3 Pythagoras | B manim-web | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| m4 compound vs simple | A own | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| m4 compound vs simple | B manim-web | fail / fail (axes off-screen) | ✗ | ✗ | ✗ | ✗ | FAIL |
| m5 matrix × vector | A own | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| m5 matrix × vector | B manim-web | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| s1 URL shortener | C D2 | fail / fail (2 edge labels overlap) | ✓ | ✗ | ✓ | ✗ | FAIL |
| s1 URL shortener | D own | fail / fail (2 edge labels overlap) | ✗ | ✗ | ✓ | ✗ | FAIL |
| s2 cache-aside | C D2 | pass / pass | ✗ | ✓ | ✗ | ✗ | FAIL |
| s2 cache-aside | D own | fail / fail (3 edge labels overlap) | ✗ | ✗ | ✗ | ✗ | FAIL |
| s3 queue + workers | C D2 | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| s3 queue + workers | D own | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| s4 CDN + origin | C D2 | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| s4 CDN + origin | D own | fail / fail (2 label pairs overlap) | ✗ | ✗ | ✓ | ✗ | FAIL |
| s5 rate limiter | C D2 | pass / pass | ✓ | ✓ | ✓ | ✓ | PASS |
| s5 rate limiter | D own | fail / fail (2 edge labels overlap) | ✓ | ✗ | ✓ | ✗ | FAIL |

Full rows are in `results/shots.json` and `results/judge.json`, with the judge's reasons.

## Summary per renderer

| Renderer | Cases passing overall | Judge criteria passed (of 20) | Render check pages passing (of 10) | Page transfer, median | Load, median | Time to final frame, median | Same input gives the same final PNG (wide) |
|---|---|---|---|---|---|---|---|
| A own SVG + KaTeX | 3/5 | 17 | 8 | 65 KB (KaTeX CSS and fonts) | 161 ms | 0.39 s (seekable) | 5/5 |
| B manim-web | 2/5 | 12 | 8 | **15.6 MB** | 1.87 s | **16.3 s** (real-time playback only) | 5/5 |
| C D2 → SVG | 3/5 | 15 | 8 | 24 KB | 86 ms | 0.37 s (seekable) | 4/5 |
| D own layout | 1/5 | 8 | 2 | 5 KB | 79 ms | 0.34 s (seekable) | 4/5 |

D2 lays out one diagram in a median of 208 ms with the CLI. In production this runs at compile time on the server, not in the player.

## Findings

**Family 1: own runtime (A) over `manim-web` (B).**
- B misrendered the axes in m4: the y-axis tick numbers stack into a smudge and run off-screen. It also put tick and curve labels on top of tick numbers in m1 and m2. Those are upstream layout defects that our schema cannot prevent.
- B costs 15.6 MB per page against 65 KB. It needs WebGL (headless capture had to use SwiftShader) and only plays in real time. A cannot seek to a cue, so narration-cued seeking and screenshot capture are slow, and the 16 s to the final frame is a capture cost on every judged page.
- A's failures are in our own code and are cheap to fix:
  - Plot paths are clamped to the axes bounds, so a tangent line or a parabola "flatlines" at the edge. The fix is an SVG `clipPath`.
  - The y-axis label renders under 9 px on phones. The fix is a minimum font size per breakpoint.
- With those fixed, A would pass m1 and m2 on the judge's stated reasons. This was not re-run, so it is not claimed as a measured pass.

**Family 5: D2 (C) over our own layout (D).**
- D fails 8 of 10 render checks. Parallel edges and two-way edges between the same nodes put their labels at the same point ("request" + "429" reads as "re429st"). Handling that properly means routing, label placement and crossing reduction, which D2's dagre layout already does.
- C's two failures are both fixable in our compiler, not in D2:
  - **s1:** two edge labels collide where two edges cross ("warm cache" / "cache miss"). The render check catches it. The compiler should retry with another layout direction or move the label, and reject the scene if the overlap persists.
  - **s2:** an edge ("fill cache") is revealed in step 1, before its target node appears. This is a step-mapping rule our validator lacks: an edge may only be revealed at or after both of its endpoints. It belongs in M8's `diagram.flow` checks ("every flow step is an existing edge") together with "an edge's reveal step is at or after both endpoint reveals".
- Licence: D2 is MPL-2.0 and elk-go is EPL-2.0. Use the dagre layout (MIT), server side and unmodified, as in `design.md` §6.

**Render check vs screenshot judge.**
- The two catch different defects, so M1's render check and M2's screenshot judge are both needed.
- The judge caught three things the geometric check missed:
  - A's clamped curves;
  - B's tick-label collisions inside the canvas, where the check only sees mobject boxes;
  - C's reveal-order error in s2.
- The check caught the phone axis label size, which the judge called legible.

**Generation.**
- GLM produced valid typed data for all 10 cases: 7 on the first call and 3 after one repair call.
- Two repairs were for titles over 48 characters and one for a node revealed twice. No KaTeX parse errors and no expression rejections.

## Spend

| Item | Calls | USD |
|---|---|---|
| GLM `glm-5.3-flash` (author) | 13 | 0.0028 |
| Screenshot judge `google/gemini-3.8-flash` (OpenRouter eval key) | 80 | 0.3249 |
| **Total** | 93 | **0.33** (budget USD 1) |

The Anthropic key had no credit, so the M0 route with a Claude Haiku judge was not available. Gemini via OpenRouter keeps the judge in a different family from GLM.

## Caveats

- n = 5 per family. The judge is uncalibrated and one sample per criterion. Images carried no renderer name, but the renderers look different, so the judge was not blind to them.
- One spike bug was fixed before the judged run: unquoted `stroke-width=1.5/>` in D's SVG hid the node labels. Treat the D results as after that fix.
- B was driven through its ManimCE-style API with default styling. A tuned `manim-web` scene might do better, but the bundle size and the lack of seeking would remain.
- Animation smoothness was not judged. The judge saw three still frames per page.

## Screenshots

These are final frames (wide, then phone) in `docs/spikes/course-studio-m0b/`.

| Case | A own / C D2 | B manim-web / D own |
|---|---|---|
| m4 compound vs simple | ![](course-studio-m0b/m4-compound-vs-simple-A-wide-3.png) | ![](course-studio-m0b/m4-compound-vs-simple-B-wide-3.png) |
| m1 derivative slope | ![](course-studio-m0b/m1-derivative-slope-A-wide-3.png) | ![](course-studio-m0b/m1-derivative-slope-B-wide-3.png) |
| s2 cache-aside | ![](course-studio-m0b/s2-cache-aside-C-wide-3.png) | ![](course-studio-m0b/s2-cache-aside-D-wide-3.png) |
| s2 cache-aside, frame 1 (C reveals the edge early) | ![](course-studio-m0b/s2-cache-aside-C-wide-1.png) | |
| s5 rate limiter | ![](course-studio-m0b/s5-rate-limiter-C-wide-3.png) | ![](course-studio-m0b/s5-rate-limiter-D-wide-3.png) |
| s1 URL shortener | ![](course-studio-m0b/s1-url-shortener-C-wide-3.png) | ![](course-studio-m0b/s1-url-shortener-D-wide-3.png) |

All 20 wide and 20 phone final frames are in the folder.

## Reproduce

```sh
cd evals/spikes/course-studio-m0b
python3 -I gen.py                                            # ZAI_API_KEY; writes data/ and spend.json
npm i --prefix <deps> katex manim-web@0.42.0                 # disk-backed dir, not /tmp
go install oss.terrastruct.com/d2@v0.7.2                     # d2 on PATH
node build.mjs <deps> <out>                                  # 40 pages + manifest.json
node shoot.mjs <dir with @playwright/test> <out>             # shots/ + shots.json (render check, bytes, timing, determinism)
OPENROUTER_API_KEY=... python3 -I judge.py <out>             # judge/ + judge.json
```

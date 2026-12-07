# Course Studio M0 — gallery and tool trace

> **SPIKE — throwaway, not production code.** These are lessons from the M0 run (PR #510, report [`course-studio-m0.md`](course-studio-m0.md)). No new generation was done for this page.

## Screenshots

Two golden briefs, all three authoring modes, all valid in run 1: **compound-interest** (math, authored for M0) and **diagram-water-cycle** (science, golden `live-lesson-regions-diagram-water-cycle`). For each mode there are three shots at 1280×800:
1. the hook slide (slide 1);
2. the first slide with a bar chart, or else a figure or diagram;
3. Lesson test question 1.

How the shots were made (`evals/spikes/course-studio-m0/gallery.py`):
- Each slide plays in a sandboxed 1280×720 iframe (`allow-scripts`, no same-origin, as in `SandboxFrame.tsx`). The engine's slot stylesheet is prepended exactly as `engine_core::regions::layout` does, and animations are finished before capture. This is the player's slide surface without the app chrome around it.
- (a) is GLM's own HTML. (b) and (c) are the throwaway M0 compiler output, with plain presets: no backgrounds rendered and stick-figure characters.
- The Lesson test is not part of the slide HTML, so shot 3 is a plain harness card, not the app's quiz UI.

| brief · mode | 1 hook | 2 chart / figure | 3 Lesson test |
|---|---|---|---|
| compound-interest a_html | ![](course-studio-m0-gallery/compound-interest-a_html-1.png) | ![](course-studio-m0-gallery/compound-interest-a_html-2.png) | ![](course-studio-m0-gallery/compound-interest-a_html-3.png) |
| compound-interest b_duo | ![](course-studio-m0-gallery/compound-interest-b_duo-1.png) | ![](course-studio-m0-gallery/compound-interest-b_duo-2.png) | ![](course-studio-m0-gallery/compound-interest-b_duo-3.png) |
| compound-interest c_tools | ![](course-studio-m0-gallery/compound-interest-c_tools-1.png) | ![](course-studio-m0-gallery/compound-interest-c_tools-2.png) | ![](course-studio-m0-gallery/compound-interest-c_tools-3.png) |
| diagram-water-cycle a_html | ![](course-studio-m0-gallery/diagram-water-cycle-a_html-1.png) | ![](course-studio-m0-gallery/diagram-water-cycle-a_html-2.png) | ![](course-studio-m0-gallery/diagram-water-cycle-a_html-3.png) |
| diagram-water-cycle b_duo | ![](course-studio-m0-gallery/diagram-water-cycle-b_duo-1.png) | ![](course-studio-m0-gallery/diagram-water-cycle-b_duo-2.png) | ![](course-studio-m0-gallery/diagram-water-cycle-b_duo-3.png) |
| diagram-water-cycle c_tools | ![](course-studio-m0-gallery/diagram-water-cycle-c_tools-1.png) | ![](course-studio-m0-gallery/diagram-water-cycle-c_tools-2.png) | ![](course-studio-m0-gallery/diagram-water-cycle-c_tools-3.png) |

What the shots show:
- **(a)** has no shared look. Fonts, sizes and layouts vary from slide to slide (serif table, tiny text, a hand-drawn SVG scene).
- **(b) and (c)** share one type scale and layout grid, because the compiler draws from presets.
- **Defects the validator did not catch:**
  - **Title overflow:** the (c) compound-interest slide 4 title wraps and is clipped by its slot. There is no overflow check yet; this is the spec's `preview.render` layout report, M1 #498.
  - **Chart label collision:** the chart title collides with the bar values (throwaway compiler).
  - **Wrong chart data:** that chart is titled "Compound vs Simple" but plots simple-interest values (110/120/130). A content error the judge criteria do not check.

## Which tools built a lesson: compound-interest, mode (c)

Writes in the order GLM made them (45 accepted write ops). Read calls are counted, not ordered, because the spike logged only writes:
reads `catalog_search` ×1, `plan_get` ×1, `catalog_get` ×3, `validate` ×4; total tool calls 55, model turns 29.

**Scene s1**

1. `scene_add(layout=title_hook, background=classroom, transition_out=fade)`
2. `element_add(region=title, style=normal, text="Compound Interest: Money That Grows")`
3. `element_add(region=body, style=normal, text="If you save 100 and it earns 10% each year, how…")`
4. `narrate(text="Welcome! Today we see how money grows year by y…")`
5. `animate(target=e2, preset=pop, at=end)`

**Scene s2**

1. `scene_add(layout=dialog, background=classroom, transition_out=fade)`
2. `element_add(region=title, style=normal, text="Interest on Interest")`
3. `character_place(ref=glint, pos=left, pose=stand, expr=happy)`
4. `character_place(ref=echo, pos=right, pose=stand, expr=thinking)`
5. `dialog_say(who=glint, text="Simple interest pays the same 10 every year on …")`
6. `dialog_say(who=echo, text="So compound interest pays interest on the new t…")`
7. `dialog_say(who=glint, text="Exactly! Year one adds 10, making 110. Next yea…")`
8. `narrate(text="Compound interest means each year's interest is…")`
9. `transition_set(preset=fade)`

**Scene s3**

1. `scene_add(layout=explain_visual, background=classroom, transition_out=fade)`
2. `element_add(region=title, style=normal, text="The Growth Formula")`
3. `element_add(region=text, style=normal, text="Multiply your balance by 1 + rate each year. Do…")`
4. `element_add(region=visual, style=math, text="100 × 1.10 = 110, then 110 × 1.10 = 121")`
5. `narrate(text="Here is the trick: instead of adding interest, …")`
6. `checkpoint_add(kind=guess-first)`

**Scene s4**

1. `scene_add(layout=explain_visual, background=classroom, transition_out=fade)`
2. `element_add(region=title, style=normal, text="Compound vs Simple, Year by Year")`
3. `element_add(region=text, style=normal, text="Watch the gap widen: compounding pulls ahead af…")`
4. `chart_add(region=visual, label="100 at 10% for 3 years", x=['Year 1', 'Year 2', 'Year 3'], y=[110, 120, 130])`
5. `narrate(text="Simple interest adds a flat 10 each year: 110, …")`
6. `animate(target=c1, preset=chart-grow, at=start)`

**Scene s5**

1. `scene_add(layout=worked_example, background=classroom, transition_out=fade)`
2. `element_add(region=title, style=normal, text="Worked Example: 200 at 5%")`
3. `element_add(region=left, style=normal, text="You save 200 for 2 years at 5% compound interes…")`
4. `element_add(region=right, style=math, text="200 × 1.05 = 210, then 210 × 1.05 = 220.50")`
5. `narrate(text="Let's work it out together. Multiply 200 by 1.0…")`
6. `transition_set(preset=slide)`
7. `checkpoint_add(kind=explain-why)`

**Scene s6**

1. `scene_add(layout=explain_visual, background=classroom, transition_out=fade)`
2. `element_add(region=title, style=normal, text="Remember the Key Idea")`
3. `element_add(region=text, style=normal, text="Compound interest grows faster because each yea…")`
4. `element_add(region=visual, style=math, text="Final = Start × (1 + rate) × (1 + rate) × …")`
5. `narrate(text="Summary time. One multiplication per year by on…")`
6. `animate(target=e3, preset=highlight, at=end)`
7. `checkpoint_add(kind=free-recall)`

**Lesson-level**

1. `test_set(items=3, variants=3)`
2. `test_set(items=6, variants=6)`
3. `test_set(items=6, variants=6)`
4. `test_set(items=6, variants=6)`
5. `finish(title="Compound Interest: Watch Your Money Grow")`

Refused calls (the tool returned the error and GLM corrected itself in the same loop):

- `chart_add`: scenes[3].elements[3].region: region visual already used; scenes[3]: slide shows 44 visible words > 40

| tool | calls |
|---|---|
| `element_add` | 14 |
| `scene_add` | 6 |
| `narrate` | 6 |
| `test_set` | 4 |
| `validate` | 4 |
| `catalog_get` | 3 |
| `animate` | 3 |
| `dialog_say` | 3 |
| `checkpoint_add` | 3 |
| `character_place` | 2 |
| `transition_set` | 2 |
| `chart_add` | 2 |
| `catalog_search` | 1 |
| `plan_get` | 1 |
| `finish` | 1 |

The four `test_set` calls are the model retrying the test after `validate` errors: variants first, then a test item for every taught topic. That is where most self-correction happened in (c).

## Tool vocabulary and usage

All 15 tools the spike exposed, over 20 mode-(c) lessons (run 1, 1032 calls):

| tool | what it does | calls | per lesson | lessons using it |
|---|---|---|---|---|
| `catalog_search` | Find presets | 15 | 0.8 | 14/20 |
| `catalog_get` | Slots, limits and variants of one preset id (for a layout | 58 | 2.9 | 18/20 |
| `plan_get` | The lesson brief | 19 | 0.9 | 19/20 |
| `scene_add` | Add a scene (one slide) at the end | 110 | 5.5 | 20/20 |
| `element_add` | Add a text element to a layout region | 332 | 16.6 | 20/20 |
| `chart_add` | Add a bar chart to a visual region of a scene | 10 | 0.5 | 6/20 |
| `character_place` | Place a character in a dialog scene (two characters, left and right) | 44 | 2.2 | 20/20 |
| `dialog_say` | Add a spoken line by a placed character (dialog scenes) | 63 | 3.1 | 20/20 |
| `narrate` | Add a narrator line (not shown on screen, spoken) | 110 | 5.5 | 20/20 |
| `animate` | Run an animation preset on an element | 35 | 1.8 | 15/20 |
| `transition_set` | Transition out of the scene | 49 | 2.5 | 14/20 |
| `checkpoint_add` | Mark an interaction checkpoint at the scene end | 34 | 1.7 | 19/20 |
| `test_set` | Set the lesson test | 66 | 3.3 | 20/20 |
| `validate` | Run all checks on the lesson so far; returns blocking errors with paths | 67 | 3.4 | 20/20 |
| `finish` | Finish the lesson with a title | 20 | 1.0 | 20/20 |

`element_add` (16.6 per lesson) drives the call count. Typed multi-element shortcuts, such as one call that fills a layout's regions, are the main lever for the cost and latency gates in M2 (#500). `chart_add` was used in only 6 of 20 lessons; models fell back to math or text "visuals".

Reproduce: `python3 -I evals/spikes/course-studio-m0/gallery.py pages <dir> compound-interest,diagram-water-cycle`, then screenshot each page at 1280×800 with Playwright. `gallery.py trace <brief>` and `gallery.py vocab` print the two sections above.

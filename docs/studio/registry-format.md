# Studio preset registry

Add presets under `engine/studio/registry/<kind>/<name>@<version>/`. Use a lowercase slug and a positive integer version up to `4294967295` with no leading zeroes. Keep historical directories when adding revisions. Existing Courses resolve the exact version recorded in their document. Add known Style Pack ids to `registry.json` as `pack:<name>@<version>`. Each Course copies its chosen policies into its Style Lock.

Kinds and reference prefixes are `theme:`, `bg:` (background), `char:` (character), `layout:`, `widget:`, `anim:` (animation), `transition:`, `camera:`, `sfx:` and `story:` (storyline). For example, `background/lab@2/preset.json` declares `"id": "bg:lab@2"`, `"kind": "background"` and `"version": 2`.

## Preset data

Each `preset.json` declares `id`, `kind`, `version`, a concise `purpose`, `slots`, `limits` and `variants`. Use objects for slots and limits and an array for variants, with empty values where the preset has none.

- Each slot maps a field name to `{type, required}`. Types are `text`, `number`, `id`, `list`, `object`, `enum`, `latex` and `cue` (milliseconds or a dialog cue). `limits` maps named limits to unsigned integers. `variants` lists named alternatives. These fields describe the authoring catalogue. The [course schema](duo-v1.md) and rule checks enforce the data contract for supported element kinds.
- Layouts supply `regions` keyed by region id. Each region has `required`, `1280x720` and `360x640`. Both stage boxes supply integer pixel `x`, `y`, `width` and `height` from the top left. Boxes require positive size and must fit their stage. Required occupancy is enforced by the render check.
- Themes supply `palette` with `canvas` and `ink`. Use dotted paths to color leaves in [docs/design/tokens.json](../design/tokens.json), such as `color.light.canvas`. Style Lock fonts use `fontFamily` leaves, such as `font.family`. The checker resolves the actual token and type. Use the design system's documented foreground/background combinations.
- Widgets declare a `renderer` key, for example `chart.bar` or `formula.steps`. A new preset may reuse an existing data contract and renderer. A new widget family can be catalogued as data and needs a trusted renderer and a matching authoring contract before a Course uses it.
- Widget renderers live in `engine-studio/src/render.rs` and `widgets.rs`. Icons and the `image` illustrations (`src/art/`) are original inline SVG in theme color variables. A widget preset's `variants` lists its closed choices, such as icon names.
- Backgrounds are drawn by the compiler. Besides `bg:lab` and `bg:desk`, each one is an inline SVG in `engine-studio/src/scenery/` that uses only the theme color variables, shown faintly enough that text keeps 4.5:1 on every theme. Adding a background means adding its preset and its SVG.
- Layout `slots` mirror the regions and `limits` give `<region>_chars` guidance for authors. The course schema caps remain the enforced limits.
- Storylines declare `beats`, three to six ordered `{name, goal, layout}` entries. Each beat name is also a slot so the catalogue shows it.
- Sound effects declare a `renderer` key such as `sfx.pop`, which selects a procedural recipe in `engine-studio/src/sfx.rs`. No audio files are shipped. The player has no audio hook yet (TODO in that file), so compiled Slides are silent.
- `Registry::catalogue()` exports the model-facing list: `id`, `purpose`, `slots` and `variants` only.
- Animations, transitions and camera presets declare `motion` with a KR-1 `effect`, `dur` (100–4000 ms) and `speed` (`fast`, `normal`, `slow`). Animations also declare `family` (`enter`, `emphasis`, `exit`, `motion`). Reuse the existing effect names from KR-1.
- `formula-commands.json` lists case-sensitive LaTeX control words and symbols without the leading backslash. Keep it limited to math and text primitives. Macro definitions, links, file inclusion, HTML commands and other unsafe commands are hard-blocked even if added to the file.

## Fixture and screenshot checks

Include a one-Slide `fixture.duo.json` Course per preset version. Pin the new id where the Course uses it, with the appropriate Style Lock entries, so the fixture exercises the preset. Commit `baseline/1280x720.png` and `baseline/360x640.png` beside the fixture. Run the screenshot comparison after editing the fixture. Generate and review new PNGs for intentional changes using the [render check and screenshot tasks](render-check.md).

The Studio integration test runs as part of `mise run qa:run -- mise run engine:test` and reads the committed `enforce` object in `registry.json`. Every preset fixture is required and validated. Missing screenshots fail the registry check through `enforce.baselines`. Set `enforce.v1_minimums` to `true` when #499 fills out the library. The two gates run independently.

The v1 breadth check counts distinct preset **names** across versions: 4 themes, 16 backgrounds, the 3 built-in Default cast Characters, 12 layouts, 24 required widget families, 24 animations, 8 transitions, at least 1 camera move, 8 sound effects and 6 storylines. The widget checklist is bar/line/pie/scatter/area charts, flow/tree/cycle/Venn/sequence diagrams, formula, code with line focus, table, number counter, icon set, library image, callout, progress, the five practice widgets and dialogue. Learner Character instances belong to the ADR 0010 rig pipeline. The Default cast presets are `char:glint@1`, `char:moss@1` and `char:echo@1`. Scenes name cast roles. The compiler pairs the slots with screened Character art or the built-in artwork.

## Practice presets

The five practice renderers are `tap-reveal`, `flip-cards`, `drag-match`,
`quick-check` and `predict`. The registry describes their slots and limits.
The compiler supplies markup, state changes and accessibility controls from
its bundled templates. A compiled widget holds at its declared cue. The
player resumes when the Learner finishes or presses Continue. The
`dialogue` renderer uses timed bubbles and Default cast or Learner Character
art, with one bubble visible at a time.

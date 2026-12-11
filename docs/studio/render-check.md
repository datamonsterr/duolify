# Studio render check

Compile a Course into a private staging directory, then check the compiled Slides with the pinned client Chromium:

```sh
mise run qa:run -- mise run client:e2e-setup
mise run studio:compile -- path/to/course.duo.json --out path/to/staged-bundle
mise run qa:run -- mise run studio:render-check -- path/to/staged-bundle
```

The check emits JSON to stdout and exits 0 on success, 1 for rule failures, or 2 when the check cannot run. Use `--lesson <id>` to check only that Lesson in a Course bundle. The check reads the bundle without modifying it. M2 `publish` must compile into unpublished storage, run the check on those exact bytes, and proceed with publication only after exit 0. Keep the rule report with a failed preview so the authoring agent can locate a defect and retry.

The compiler estimates whether text, callouts, dialogue and practice can fit their regions at both stage sizes using the trusted stylesheet's font sizes, line heights and padding. It rejects predictable overflow under `layout.region_too_small` and returns the text path, stage and approximate character and word budget. The browser checks the actual font metrics, rendered layout and sampled timeline states.

Chromium renders the same sandbox document as the player at 1280×720 and 360×640 CSS pixels. It checks full and reduced motion with the timeline flag both on and off. With the flag on, it samples the KR-1 timeline at effect boundaries and within intervening windows. It checks slide-in and move-to near their greatest displacement and pulse at its greatest scale. The last sample precedes the outgoing transition, or reaches the Slide endpoint if there is no transition. With the flag off, authored elements share the initial layout. The compiler displays the final formula state as a static fallback. If the manifest carries a generated cast, the check includes its artwork and captions at dialogue boundaries in all four modes.

In all four modes, the render check samples Studio dialogue at each bubble cue. It plays each practice hold and checks the interactive state, then presses Continue and checks the continued state.

| Code | Blocks when |
|---|---|
| `render.overflow` | A text box’s scroll width or height exceeds its client size. |
| `render.clipped` | Text extends through its region boundary, the stage edge, a clipping ancestor or a line clamp. |
| `render.overlap` | Visible text runs intersect each other or Character artwork in the same window. This includes chart value labels. The report includes `relatedElementId`. |
| `render.contrast` | Text has less than 4.5:1 contrast against its painted background in a settled opacity state. The check uses cumulative opacity, including authored opacity and dimming. [WCAG 2.2 contrast minimum](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) |
| `render.text_too_small` | The rendered font size is below 12 CSS pixels at either stage, after SVG viewBox scaling and CSS transforms. KaTeX is measured at its principal type size. |
| `render.empty_region` | A required region lacks visible content in the final content state. A region may fill later in the scene. |
| `render.blank_slide` | The stage has no visible text or artwork in a content window or in the final content state. A background alone does not fill the stage. |

The compiler emits region markers and stable diagnostic ids. Every issue identifies `stage`, `scene`, `mode`, `elementId`, `region` and `code`. Text outside a named region is checked against the stage. A comparison chart with missing series fails compilation with `chart.title_data_mismatch` before Chromium opens.

Box comparisons allow 0.5 CSS pixels for subpixel rounding. The checker waits for fonts and declared background images to decode, then samples a 3×3 grid across each visible text run and compares sRGB relative luminance. It measures solid SVG fill or stroke paints and leaves paint-server contrast for visual review. Clipping coverage includes overflow, paint containment, inset clip paths and fully transparent linear masks. Complex masks and clip-path shapes, arbitrary authored animation, generated CSS counters other than KR-1 count-up, and nonliteral pseudo-element content need visual review. The check runs offline with materialized bundle assets and deterministic narration cue fallbacks.

## Screenshot baselines

```sh
mise run qa:run -- mise run studio:screenshots
mise run qa:run -- mise run studio:screenshots-update
```

Review the PNG changes after updating. Registry baselines live in each preset version’s `baseline/` directory. The fixture Course baselines live in `engine/studio/fixtures/course/screens/`. Captures use reduced motion with the timeline enabled, paused at the final content state. Screenshot comparison preserves the paused animation state.

Interactive preset fixtures also capture `<stage>-<widget-id>-hold.png` while the Slide clock is held. The final `<stage>.png` shows the state after Continue.

Playwright counts pixels that differ beyond a perceptual color threshold of 0.15. At most 0.1% of the image can contain differing pixels. PNG captures use the client’s pinned Chromium, grayscale text antialiasing and one physical pixel per CSS pixel. The compiler bundles the same pinned Nunito, KaTeX and [Roboto Mono](../../engine/studio/vendor/roboto-mono-5.0.18/README.md) font bytes for the check and player. [Playwright visual comparisons](https://playwright.dev/docs/test-snapshots)

The full CI tier runs a dedicated `studio-render` job when Studio render inputs change and on scheduled and manually dispatched runs. It uses the shared Playwright setup and runs the Studio tasks through `qa:run`. Every registry fixture must pass both stages before its screenshot comparison. If a comparison fails, download `studio-screenshot-failures` from the run to see the actual, expected and diff PNGs. The browser suite runs explicitly in `studio:render-test`.

## M1a fixtures

These cases are exercised by `mise run qa:run -- mise run studio:render-test`. The raw M0 fixtures come from PR #510’s compound-interest gallery. The original title slide uses the gallery’s desktop slot CSS and a phone title slot. The chart reproduction keeps the M0 SVG label positions.

| Fixture | 1280×720 | 360×640 |
|---|---|---|
| Original M0 title slide | `render.clipped` on `x-e1` | `render.clipped` on `x-e1` |
| M0 chart title over the bar values | `render.overlap` on `chart-title` and `value-120` | `render.overlap` on `chart-title` and `value-120` |
| Overlong title | Compiler rejects before render with `layout.region_too_small` | Compiler rejects before render with `layout.region_too_small` |
| Same scene with shorter copy | Pass | Pass |
| “Compound vs Simple” with only “Simple” | `chart.title_data_mismatch` before render | `chart.title_data_mismatch` before render |
| Compiled chart with both series | Pass | Pass |
| Low contrast | `render.contrast` | `render.contrast` |
| Required region with hidden content only | `render.empty_region` | `render.empty_region` |
| Slide fades to blank before its outgoing transition | `render.blank_slide` | `render.blank_slide` |
| SVG chart text rendered below 12 CSS px | `render.text_too_small` | `render.text_too_small` |
| Phone-only horizontal overflow | Pass | `render.overflow` |
| Overlap before fade-out ends | `render.overlap` | `render.overlap` |
| Text in disjoint visibility windows | Pass with timeline on, `render.overlap` with timeline off | Pass with timeline on, `render.overlap` with timeline off |
| Compiled fixture Course | Pass | Pass |

| Course Slide | 1280×720 PNG | 360×640 PNG |
|---|---|---|
| `basics/open` | [open-1280x720.png](../../engine/studio/fixtures/course/screens/open-1280x720.png) | [open-360x640.png](../../engine/studio/fixtures/course/screens/open-360x640.png) |
| `basics/define` | [define-1280x720.png](../../engine/studio/fixtures/course/screens/define-1280x720.png) | [define-360x640.png](../../engine/studio/fixtures/course/screens/define-360x640.png) |
| `basics/compare` | [compare-1280x720.png](../../engine/studio/fixtures/course/screens/compare-1280x720.png) | [compare-360x640.png](../../engine/studio/fixtures/course/screens/compare-360x640.png) |
| `basics/trend` | [trend-1280x720.png](../../engine/studio/fixtures/course/screens/trend-1280x720.png) | [trend-360x640.png](../../engine/studio/fixtures/course/screens/trend-360x640.png) |
| `practice/formula` | [formula-1280x720.png](../../engine/studio/fixtures/course/screens/formula-1280x720.png) | [formula-360x640.png](../../engine/studio/fixtures/course/screens/formula-360x640.png) |
| `practice/derive` | [derive-1280x720.png](../../engine/studio/fixtures/course/screens/derive-1280x720.png) | [derive-360x640.png](../../engine/studio/fixtures/course/screens/derive-360x640.png) |
| `practice/recap` | [recap-1280x720.png](../../engine/studio/fixtures/course/screens/recap-1280x720.png) | [recap-360x640.png](../../engine/studio/fixtures/course/screens/recap-360x640.png) |

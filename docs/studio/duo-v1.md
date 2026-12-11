# Course Scene Document v1

A `.duo` file is JSON with `"schema": "duolify.studio/course@1"`. See the [JSON Schema](../../engine/studio/schema/course-v1.schema.json) and [two-Lesson example](../../engine/studio/fixtures/course/fixture.duo.json). Use `engine_studio::validate` with the parsed JSON and its pinned registry before accepting a document. The validator checks schema first and then deterministic rules. It checks for structured exam content even when the schema fails. Use `course_schema_validator()` for schema-only checks. It registers `x-duo-integer-token` so integer fields require tokens such as `1`. Generic Draft 2020-12 validators may accept numerically equivalent forms such as `1.0` and `1e0`. Chart data points can be fractional.

## Course and Style Lock

- `id`, `version` and `registry` identify the Course, Course version and registry release. Versions are positive integers.
- `cast` is the Course roster of `{id, character}` pairs with pinned Character presets. `storyline` is a pinned storyline. `lessons` and each Lesson's `scenes` are ordered. Lessons and scenes carry ids.
- `style_locks` holds `{from_lesson, lock}` entries, starting at Lesson 1 and strictly ascending. The last entry at or before a Lesson selects its lock. `style_change(document, lock, played_through_lesson, registry)` validates the updated course and returns a copy or validation errors. It inserts or replaces the entry at the first unplayed Lesson and preserves every other entry, including later planned locks. Use zero before anyone plays Lesson 1. Scheduled entries can extend beyond currently authored Lessons. Passing `u32::MAX` returns `style.lesson_overflow`.
- Each lock holds `style_pack`, `theme`, a `palette` of `canvas` and `ink` color tokens, `fonts` for `title` and `body`, allowed `layouts`, `backgrounds` and `widgets`, and `cast` entries `{member, voice}`. A member is a role slot. The voice is a voice key such as `default`.
- `motion` groups pinned animation ids under `enter`, `emphasis`, optional `exit` and optional `motion`. It also holds pinned `transitions` and allowed `speeds` (`fast`, `normal`, `slow`). `pacing` sets `wpm` (1–400) and `seconds_per_scene` (1–60). `recurring_segments` selects `intro`, `recap` or `quiz_bumper`.
- Optional `running_joke` stores one running joke or running example for the Course (up to 120 characters). Set a scene's optional `running_joke_callback` to `true` when the scene visibly or audibly references that joke. Lessons after Lesson 1 should include a marked scene. Aim jokes at the example or cast situation and keep every line within the input guard rules.
- `exams` holds up to two assignment document ids. A scene's optional `checkpoint` holds one assignment anchor id. Store question stems, options and answer keys in the assignment documents.

## Scenes

Each scene holds a pinned `layout` and `background`, and arrays `elements`, `cast`, `script` and `timeline`. Optional `transition_out` names a pinned transition. Scene cast entries name `host`, `sidekick` or `guest` slots allowed by the effective lock. Script entries have `id` (`d1` onward in order), `speaker` (either `narrator` or one of those slots) and `text`.

Optional `camera` names a pinned camera preset whose speed the lock allows. It compiles to one timeline step on the stage at 0 ms. Optional `sfx` holds up to four `{at, sound}` entries, where `at` follows the timeline cue grammar and `sound` is a pinned sound effect. Playback is pending a player audio hook, so compilation warns `sfx.playback_pending`.

Each element has a closed `kind`, an `id` unique within the scene and a `region` from its layout. The id is the stable DOM and timeline target. IDs are lowercase ASCII slugs beginning with a letter. Widget elements also carry a pinned `preset` compatible with their renderer.

| Kind | Fields |
| --- | --- |
| `text` | `role` (`title`, `body`, `caption`, `callout`) and `text`. |
| `chart` | `chart_type` (`bar`, `line`, `area`, `scatter` or `pie`), `title`, `x_axis` and `y_axis` objects each with `label` and `unit`, and one to four `series` entries `{name, values}`. Positions are implicit and shared across series. `legend` and `title_series` declare exact series names, ignoring case and spacing. When `title_series` is present, even if empty, it supplies the title's claims. Otherwise titles such as “Growth: Compound vs Simple interest” infer claims from the compared items using case-insensitive whole-word matches in either direction. The prefix “Series:” alone makes no claim. Scatter series also carry `x`, one position per value, with at most 32 points. A pie chart has one series of non-negative values and one `categories` label (at most 20 characters) per value, up to six. |
| `diagram` | `diagram_type`, `title` and `nodes` entries `{id, label}`. `flow`: 2–6 nodes in order. `cycle`: 3–6 nodes in loop order. `tree`: up to 9 nodes with `parent` on all but the root, at most 4 children and 2 grandchildren per child. `venn`: 2–3 sets with labels up to 14 characters and an optional `shared` label (12). `sequence`: 2–4 actors with labels up to 12 characters and 1–8 `messages` `{id, from, to, label}` (22). Other labels are at most 24. |
| `code` | `language` (`plain`, `python`, `javascript`, `typescript`, `rust`, `go`, `sql`, `shell`), 1–18 `lines` of up to 44 characters and optional `focus`, up to 8 steps that each list one-based line numbers. Focus steps are spaced evenly across the scene. Lines are shown exactly as typed, including `<`, `&`, backslashes, generics and URLs, and are never read as markup. Indent with spaces: tabs, other control characters and invisible direction characters are rejected. |
| `number_counter` | Whole `value` (0–999999999) that counts up from zero, a `label`, and optional `prefix` (4) and `suffix` (8). |
| `icon_set` | 1–6 `items` `{id, icon, label}` (24). Icons: `bolt`, `book`, `bulb`, `chart`, `chat`, `check`, `clock`, `cross`, `flag`, `gear`, `globe`, `heart`, `key`, `leaf`, `lock`, `person`, `rocket`, `search`, `shield`, `star`. |
| `image` | A first-party `illustration` (`city-skyline`, `idea-lamp`, `mountain-summit`, `open-book`, `piggy-bank`, `plant-growth`, `rocket-launch`, `solar-system`), `alt` text (120) and optional `caption` (80). |
| `callout` | `tone` (`info`, `tip`, `warning`, `success`), `title` (40) and `body` (160). |
| `progress` | `label` (40), `total` segments (1–12) and `current` completed segments. |
| `formula` | `latex` and optional `terms`. |
| `formula_steps` | `latex` with one to eight successive formulas, optional `terms` and optional `highlight` targeting a term defined on this element. |
| `table` | `columns` (headers), rectangular `rows`, `highlight` entries `{row, column}` with zero-based body indices, and `reveal` (`all`, `row`, `column`). |
| `table_compare` | `a` and `b` headers, with `criteria` rows `{label, a, b}`. The first header is the built-in criterion label. |
| `character` | `member` and `expression` (`idle`, `happy`, `sad`, `thinking`, `celebrate`). |

### Practice and cast banter

Use `layout:practice@1` for a title, a widget in `main`, and an optional cast placement in `guide`. With `layout:character-dialogue@1`, place the widget in `dialogue` and the guide in `character`. Each row below has a matching `widget:<name>@1` preset pinned in the Style Lock.

| Element kind | Fields |
| --- | --- |
| `tap_reveal` | `cards` (1–4) with `front` and `back`. |
| `flip_cards` | `pairs` (2–6) with `term` and `meaning`. |
| `drag_match` | `pairs` (3–5) with `left` and `right`. The compiler shuffles the right column using the scene id. The Learner can also select one item in each column. |
| `quick_check` | `prompt`, plus 2–4 `choices` with `text`, `reason` and boolean `marked`. Mark exactly one choice. Reasons appear after the Learner answers. |
| `predict` | `prompt`, 2–4 string `options`, and a `reveal` shown on selection or Continue. |
| `dialogue` | 2–6 `bubbles` with `speaker` (a scene role), `pose` (`idle`, `talk`, `point`, `think`, `celebrate`, `wave` or `shrug`), `line` and `cue` (`d<n>` in script order). A bubble appears at its line's start cue. |

Practice widgets also require `hold`, an absolute millisecond time or a script cue such as `d2.end`. The scene clock holds there until Continue or completion. Buttons work with tap and keyboard. Choices and matches live in the Slide's memory and disappear when it closes. Practice labels (card fronts, terms, match labels and option text) cap at 60 characters. Prompts, backs, meanings, reasons and reveals cap at 120 characters. Bubble lines cap at 90 characters. These slots contain plain text. Lesson assignments carry graded questions and answer keys.

The compiler binds `host`, `sidekick` and `guest` to the pinned Course cast from ADR 0010. Without a usable Character it uses Glint, Moss and Echo, respectively, or the Default cast preset pinned to that slot in the Course roster. To pass screened Character art separately from the authored source, use `compile_with_cast` or the CLI's `--cast <pinned-cast.json>`. The API Character service projects the pinned snapshot into names, original-rig expressions and optional poses keyed by role. The compiler uses the matching expression for an original-v1 Character without separate pose art.

### Motion

Mark a formula term with `\term{name}{body}` and refer to it as `term:name` in a timeline or formula highlight. Term names are unique within a scene. A formula's first state uses `term-name` in the HTML. Later states use distinct targets such as `__term-name--s2`. Use milliseconds for authored term animations in multi-state formulas. The compiler selects the state active at that time and rejects an animation if its term is absent. Existing `{id: "term:<name>", latex: "<literal fragment>"}` entries still mark a fragment present in the formula. The registry allowlist covers common math, Greek letters and `\term`. `\begin` and `\end` accept only `matrix`, `pmatrix`, `bmatrix`, `cases`, `aligned` and `array`. LaTeX forbids `^^`, `%` and `@` anywhere. KaTeX renders formulas during compilation with strict parsing and a width estimate for both layout sizes. The compiler rejects raw `\htmlId` and other author-provided HTML commands.

Some widgets draw parts that a timeline can target: diagram node ids and message ids, icon item ids, `<element>-line-<n>` in code, `<element>-segment-<n>` in progress and `<element>-value` in a number counter. Part ids share the scene's id namespace.

A timeline step has `at`, `target` and `animation`. Set `at` to milliseconds (0–60000) or `d<n>.start`, `d<n>.end`, `d<n>.word:<word>`. The compiler joins the dialog with spaces and resolves cue indexes in that narration. `start` and `end` use the first and last word of the dialog line. Word matching is case-insensitive. If the word is missing, the compiler uses the line's first cue. If the line has no words, it uses the preceding narration cue or scene time zero. Both fallbacks report `cue.unresolved` with the reason and selected clamp. Set `target` to an element id, a widget part id or a term id. Set `animation` to a pinned allowed preset providing the KR-1 effect and duration. The 24-step budget includes authored steps, one camera move, one outgoing transition, one step per revealed body row or column, one reveal per formula state, one exit per replaced state, the optional term highlight, one reveal per code focus step and one exit per replaced focus step,, one count-up per number counter, one hold per practice widget and one timed step per dialogue bubble.

In M1, table row and column reveals are spaced proportionally across the scene
duration. Their timing uses the scene clock independently of word cues.

## Fit

Diagrams, code, pie charts, icon sets, images, callouts, counters and progress bars size their text from the region they are placed in. Tables and other charts keep their normal size and scale only when they would not fit, or in a region the layout styles for large text. Validation estimates the content on both stages and reports `layout.region_too_small` below about 12 px on the wide stage or 9 px on the phone stage (9 and 7 px inside drawings).

## Compile a Course

Run from the repository checkout. Supply an empty or new output directory.

Compiled Slides are checked with `engine_core::slide::validate_compiled`. It is the usual Slide safety check, except that code lines are written as decimal character references inside `data-literal` elements. Any service that checks a published Studio Slide must use the same rule. Model-written HTML stays on the strict `slide::validate`.

```sh
mise run studio:compile -- engine/studio/fixtures/course/fixture.duo.json --out ./compiled-course
```

`duolify-studio compile <course.duo.json> --out <dir> [--asset-origin <url>] [--cast <pinned-cast.json>]`
uses the pinned repository registry and design tokens. The default origin is
`https://assets.example.test`. Set `--asset-origin` to the canonical HTTPS
origin used for slide assets, or a loopback HTTP origin for local development.
Formula HTML includes inline KaTeX CSS and uses content-addressed WOFF2 assets
from that origin. Each formula slide links only the font families its rendered
formulas use. Compilation does not contact the origin.

| Bundle path | Contents |
| --- | --- |
| `lessons/<lesson-id>/manifest.json` | Player manifest for the Lesson. The first title element supplies the title, with the Lesson id as fallback. |
| `lessons/studio/manifests/<sha256>.json` | The same manifest by content key. |
| `lessons/studio/html/<sha256>.html` | One Motion HTML Slide per scene, with identical HTML deduplicated by hash. The manifest points to the existing authorized slide route and carries the hash. |
| `lessons/studio/fonts/<sha256>.woff2` | KaTeX font files shared by formula Slides. The manifest includes the asset origin URL and checksum for each file. |
| `compile-report.json` | Ordered warnings, publication keys and per-Lesson analytics metadata. Callers pass measured `duration_ms` to `CompiledLesson::analytics_payload`. The report also provides `widgets`, `dialogues` and `callbacks` counts for the build event. |

The [committed fixture bundle](../../engine/studio/fixtures/course/compiled/)
is the byte-for-byte reference. Invalid input yields JSON diagnostics on stderr
with JSON Pointers and creates no bundle. The compiler emits narration text and
cue indexes. Narration audio and alignment are supplied through the existing
player contract when available. The Default cast uses the checked-in original-v1 rig artwork.

## Text caps and issues

Caps count Unicode code points. Titles are at most 60, body 280, captions and callouts 120, table headers and cells 40, and dialog lines 200. Chart labels are at most 60, chart units and series names 40, and each LaTeX string or term fragment 400. Tables have up to 8 body rows and 6 columns. Plain text excludes angle brackets, ampersands, backslashes, braces, `//`, `www.`, explicit URL schemes such as `https:` and `mailto:`, known CSS properties followed by a colon, and `url(`. It also excludes Unicode format and line or paragraph separator characters, and control characters other than CR, LF and tab. Ordinary colons, semicolons and bare domains are allowed.

Issues carry `code`, `path` (RFC 6901 JSON Pointer for fields and array items, with `/` for a root-level issue), `severity` (`error` or `warning`), `message` and `detail` (JSON). Issues are sorted by path, code, severity and message. Errors block acceptance. Warnings identify content to improve or describe the compiler fallback.

| Code | Meaning |
| --- | --- |
| `schema.invalid`, `text.too_long` | Wrong shape, type, enum, field or length. |
| `text.markup` | Plain text needs escaping or carries prohibited syntax. |
| `exam.content_in_scene` | Structured question or answer fields, answer-key phrases, or two consecutive option markers. Dotted letter markers start a line or follow a colon or question mark. |
| `id.unpinned`, `id.version_invalid`, `id.unknown`, `id.duplicate` | Missing or malformed pin, version above `4294967295`, missing reference, or duplicate id in its scope. |
| `style.lock_order`, `style.off_lock`, `style.lesson_overflow` | Invalid lock schedule, an entry outside its lock, or an unrepresentable next Lesson number. Off-lock details include the offending id. |
| `script.line_id`, `cue.invalid`, `cue.word_missing`, `cue.unresolved` | Nonconsecutive line id, malformed cue or unknown line, or word absent from the script (warning). Compilation reports the fallback as `cue.unresolved`. |
| `formula.term_requires_time`, `formula.term_not_visible` | A state-specific term animation needs a time in milliseconds and a term present in the active state. |
| `timeline.too_many_steps` | Combined timeline would exceed the KR-1 limit. |
| `chart.title_data_mismatch` | A comparison, title declaration or legend names missing data. Details give the missing name. |
| `chart.too_many_series`, `chart.axis_unlabelled`, `chart.series_invalid` | More than four series, missing axis label/unit, or empty/duplicate names or mismatched series lengths. |
| `table.too_many_rows`, `table.too_many_columns`, `table.header_required` | Split a tall table, reduce its columns, or supply visible headers. |
| `chart.categories_invalid`, `chart.too_many_points` | Pie slices without matching labels, categories on another chart type, or too many scatter points. |
| `diagram.node_count`, `diagram.tree_invalid`, `diagram.message_invalid`, `diagram.field_not_allowed` | A node count the family cannot lay out, a tree outside its shape, a message without two known actors, or a field another family owns. |
| `code.too_many_lines`, `code.focus_unknown`, `code.unsupported_text` | More than 18 lines, a focus on a missing line, or a control or invisible character. |
| `layout.region_too_small` | The widget's content would need unreadably small text in that region. Use a larger region or less content. |
| `progress.out_of_range`, `id.reserved` | `current` above `total`, or a part named `root`. |
| `table.row_width`, `table.cell_unknown` | A row's width differs from the header or a cell highlight is outside the body. |
| `formula.command_not_allowed`, `formula.term_missing` | A command is outside the allowlist or forbidden, or a declared term fragment is absent. |
| `formula.parse`, `formula.too_wide` | KaTeX could not render the formula safely, or its estimated width exceeds the region. |
| `sfx.playback_pending` | The scene names sound effects that the player cannot play yet (warning). |
| `manifest.too_many_slides`, `manifest.narration_too_long` | Publication allows up to 100 Slides per Lesson and 20,000 UTF-8 bytes of narration per Slide. |
| `text.input_guard` | Practice or dialogue text needs revision under the input guard. |
| `widget.marked_choice` | Mark exactly one quick-check choice. |
| `pace.no_interaction` | More than three consecutive scenes have no practice widget or checkpoint. Details include `scene_paths`. |
| `cast.no_dialogue` | The Lesson has no dialogue widget. |
| `fun.no_callback` | A Lesson after the first lacks a marked scene that calls back to the Course running joke. |

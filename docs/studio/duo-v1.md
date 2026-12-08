# Course Scene Document v1

A `.duo` file is JSON with `"schema": "duolify.studio/course@1"`. See the [JSON Schema](../../engine/studio/schema/course-v1.schema.json) and [two-Lesson example](../../engine/studio/fixtures/course/fixture.duo.json). Use `engine_studio::validate` with the parsed JSON and its pinned registry before accepting a document. The validator checks schema first and then deterministic rules. It checks for structured exam content even when the schema fails.

## Course and Style Lock

- `id`, `version` and `registry` identify the Course, Course version and registry release. Versions are positive integers.
- `cast` is the Course roster of `{id, character}` pairs with pinned Character presets. `storyline` is a pinned storyline. `lessons` and each Lesson's `scenes` are ordered. Lessons and scenes carry ids.
- `style_locks` holds `{from_lesson, lock}` entries, starting at Lesson 1 and strictly ascending. The last entry at or before a Lesson selects its lock. `style_change(document, lock, played_through_lesson)` returns a copy with that lock scheduled from the next Lesson, replacing any scheduled entries from there. Use zero before anyone plays Lesson 1. Scheduled entries can extend beyond currently authored Lessons.
- Each lock holds `style_pack`, `theme`, a `palette` of `canvas` and `ink` color tokens, `fonts` for `title` and `body`, allowed `layouts`, `backgrounds` and `widgets`, and `cast` entries `{member, voice}`. A member is a Course cast id. The voice is a voice key such as `default`.
- `motion` groups pinned animation ids under `enter`, `emphasis`, optional `exit` and optional `motion`. It also holds pinned `transitions` and allowed `speeds` (`fast`, `normal`, `slow`). `pacing` sets `wpm` (1–400) and `seconds_per_scene` (1–60). `recurring_segments` selects `intro`, `recap` or `quiz_bumper`.
- `exams` holds up to two assignment document ids. A scene's optional `checkpoint` holds one assignment anchor id. Store question stems, options and answer keys in the assignment documents.

## Scenes

Each scene holds a pinned `layout` and `background`, and arrays `elements`, `cast`, `script` and `timeline`. Optional `transition_out` names a pinned transition. Scene cast entries name Course cast ids allowed by the effective lock. Script entries have `id` (`d1` onward in order), `speaker` (either `narrator` or a scene cast id) and `text`.

Each element has a closed `kind`, an `id` unique within the scene and a `region` from its layout. The id is the stable DOM and timeline target. IDs are lowercase ASCII slugs beginning with a letter. Widget elements also carry a pinned `preset` compatible with their renderer.

| Kind | Fields |
| --- | --- |
| `text` | `role` (`title`, `body`, `caption`, `callout`) and `text`. |
| `chart` | `chart_type` (`bar` or `line`), `title`, `x_axis` and `y_axis` objects each with `label` and `unit`, and one to four `series` entries `{name, values}`. Positions are implicit and shared across series. Use `legend` and `title_series` to declare any series names cited in the legend or a prose title. A comparison title such as “Compound vs Simple” declares those names directly. “Series: Compound” names a single series. |
| `formula` | `latex` and optional `terms`. |
| `formula_steps` | `latex` with one to eight successive formulas, optional `terms` and optional `highlight` targeting a term defined on this element. |
| `table` | `columns` (headers), rectangular `rows`, `highlight` entries `{row, column}` with zero-based body indices, and `reveal` (`all`, `row`, `column`). |
| `table_compare` | `a` and `b` headers, with `criteria` rows `{label, a, b}`. The first header is the built-in criterion label. |
| `character` | `member` and `expression` (`idle`, `happy`, `sad`, `thinking`, `celebrate`). |

Declare a formula term as `{id: "term:<name>", latex: "<literal fragment>"}`. Term ids are unique within a scene and the fragment must occur in its formula. Formula commands are checked against the registry's static allowlist. KaTeX strict parsing and render checks land with the compiler and renderer.

A timeline step has `at`, `target` and `animation`. Set `at` to milliseconds (0–60000) or `d<n>.start`, `d<n>.end`, `d<n>.word:<word>`. Word matching is case-insensitive. A word missing from the script produces a warning and uses the line start at compile time. Set `target` to an element id or a declared term id. Set `animation` to a pinned allowed preset providing the KR-1 effect and duration. The 24-step budget includes authored steps, one outgoing transition, one step per revealed body row or column, and one per formula state change after the first.

## Text caps and issues

Caps count Unicode code points. Titles are at most 60, body 280, captions and callouts 120, table headers and cells 40, and dialog lines 200. Chart labels are at most 60, chart units and series names 40, and each LaTeX string or term fragment 400. Tables have up to 8 body rows and 6 columns. Plain text excludes angle brackets, ampersands, backslashes, braces, URL/scheme syntax, CSS declarations and control characters other than line breaks and tabs.

Issues carry `code`, `path` (RFC 6901 JSON Pointer, with the empty string for the root), `severity` (`error` or `warning`), `message` and `detail` (JSON). Issues are sorted by pointer, code, severity and message. Errors block acceptance. Warnings carry a fallback.

| Code | Meaning |
| --- | --- |
| `schema.invalid`, `text.too_long` | Wrong shape, type, enum, field or length. |
| `text.markup` | Plain text needs escaping or carries prohibited syntax. |
| `exam.content_in_scene` | Structured question/answer fields or recognizable choice or answer-key text. |
| `id.unpinned`, `id.unknown`, `id.duplicate` | Missing or malformed version, missing reference, or duplicate id in its scope. |
| `style.lock_order`, `style.off_lock` | Invalid lock schedule or an entry outside its lock. Off-lock details include the offending id. |
| `script.line_id`, `cue.invalid`, `cue.word_missing` | Nonconsecutive line id, malformed cue or unknown line, or word absent from the script (warning). |
| `timeline.too_many_steps` | Combined timeline would exceed the KR-1 limit. |
| `chart.title_data_mismatch` | A comparison, title declaration or legend names missing data. Details give the missing name. |
| `chart.too_many_series`, `chart.axis_unlabelled`, `chart.series_invalid` | More than four series, missing axis label/unit, or empty/duplicate names or mismatched series lengths. |
| `table.too_many_rows`, `table.too_many_columns`, `table.header_required` | Split a tall table, reduce its columns, or supply visible headers. |
| `table.row_width`, `table.cell_unknown` | A row's width differs from the header or a cell highlight is outside the body. |
| `formula.command_not_allowed`, `formula.term_missing` | A command is outside the allowlist or forbidden, or a declared term fragment is absent. |

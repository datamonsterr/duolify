# Course Studio M0 format spike

SPIKE — throwaway, not production code.

Question (product spec `course-studio/spec.md` §13, M0): can GLM (`glm-5.3-flash` on Z.ai, ADR 0030) author a lesson as a closed-vocabulary JSON scene document (`.duo`) that a trusted compiler turns into today's Motion HTML lesson, and is single-shot structured output (b) or a tool loop (c) the better authoring mode, against today's freehand HTML pipeline (a)? Nothing here is wired into `engine:eval`, promotion, datasets, the player or the sandbox.

## Layout

| File | What |
|---|---|
| `briefs.jsonl` | 20 briefs: 6 golden `lesson_slides` rows (the injected-markup row skipped), the Celestial Coordinates sample, the 12 prompt-routing cases, 1 authored |
| `presets.py` | M0 registry: 4 layouts, 2 backgrounds, 2 characters, 6 animations, 1 chart (bar), 2 transitions, word limits (40 per slide, ADR 0027) |
| `duo.py`, `schema.json` | `.duo` JSON Schema (generated, kept in sync by a test), stdlib subset validator, deterministic lint |
| `compiler.py` | `.duo` to the lesson JSON shape of mode (a): slides (html, narration, duration_ms, topic_ids, regions), test, variant_pool. Deterministic; motion is CSS keyframes from timeline cues |
| `tools.py` | mode (c): typed subset of spec §7 tools (underscore names), op log, 60-call cap, layout-default fill |
| `contract.py` | lesson contract checks shared by all modes (mirror of prompt-routing `valid` plus engine `DANGEROUS`, 40 words, test and variant rules) |
| `prompts.py` | production lesson prompt for (a) (copied from engine-core `lessontest` and `regions::shape`), prompts for (b) and (c) |
| `judge.py` | ADR 0027 prompt and `parse_verdict` ported from `rubric.rs`; API judge, export and ingest |
| `run.py` | CLI |
| `results.json`, `RESULTS.md` | metrics of the live run (per brief and mode, summary) |
| `samples/` | a few compiled lessons referenced by `docs/spikes/course-studio-m0.md` |

## Modes

- (a) production prompt, `json_object`, one production-style repair turn on a failed contract check.
- (b) one call returns one `.duo` doc (`json_object`, the schema in the system prompt: Z.ai documents only `json_object`, no `json_schema`), validated; on failure one self-correct call with the validator errors.
- (c) OpenAI-style function calling, `tool_choice` auto (the only value Z.ai supports), at most 60 tool calls; every write returns changed paths and lint warnings; rejected writes change nothing; on the cap the doc is validated after layout-default fill.

All calls send `reasoning_effort: "low"` and never `thinking: disabled`.

## Run

```sh
cd evals/spikes/course-studio-m0
python3 -I -m unittest discover -s . -p 'test_*.py'
( set -a; . ~/.config/zai/zai.env; set +a; python3 -I run.py run --budget 6 )     # 20 briefs x 3 modes, writes results.json, out/
python3 -I run.py judge-export                                                    # out/judge/prompts/<criterion>/<mode>__<brief>.txt
python3 -I run.py judge-ingest --source claude-code-subagent                      # reads out/judge/verdicts/claude-code-subagent/<criterion>/<mode>__<brief>.txt
python3 -I run.py recompile                                                       # offline: recompile saved .duo docs, writes out/lessons-esc/ and out/judge/rejudge-esc/prompts/ for changed lessons
python3 -I run.py judge-ingest --source claude-code-subagent --esc                # lessons-esc/ with rejudge-esc/verdicts/<criterion>/ for the changed ones
( set -a; . ~/.config/duolify/secrets.env; set +a; python3 -I run.py judge --judge-provider anthropic --judge-model claude-haiku-5-5 --budget 1 )
```

Keys come from the environment only and are never printed or stored. `out/` (every final lesson, raw doc, op log and judge file) is gitignored. Judge: criteria R2, R4, R5, R6, R7 (R8 n/a for one lesson), exact `rubric.rs` prompt, strict `parse_verdict` (JSON, evidence is a quote of the output, PASS or FAIL); unparseable or missing replies count as FAIL. Judge input is the same compact lesson JSON for every mode.

## Caveats

n=20 per mode, one run: differences of a few briefs are noise. The compiler is only good enough to judge; it sanitizes text only where the lesson contract forbids it (entities, tag openers and backslashes become look-alike Unicode; prose, not code or math, also gets a zero-width space inside words the engine's static check rejects). Latency is wall time to the first valid lesson, including the repair or in-loop corrections.

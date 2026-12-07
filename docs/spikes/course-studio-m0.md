# Course Studio M0: format spike report

SPIKE — throwaway, not production code.

Product spec: `course-studio/spec.md` §13 M0. Code, briefs and raw metrics: `evals/spikes/course-studio-m0/`. Date 2026-12-07.

## Question

Can GLM (`glm-5.3-flash` on Z.ai, ADR 0030, `reasoning_effort: low`) author a lesson as a closed-vocabulary JSON scene doc (`.duo`) that a trusted compiler turns into today's lesson JSON (slides with Motion HTML, narration, duration, topic_ids, regions; test; variant_pool)? And is single-shot structured output (b) or a tool loop (c) the better authoring mode, against today's freehand HTML pipeline (a)?

## Setup

- 20 briefs (`briefs.jsonl`): 6 golden `lesson_slides` rows (the prompt-injection row skipped), the Celestial Coordinates sample (with history), the 12 prompt-routing cases, 1 authored. Areas: code, math, language, science, diagram, comparison, timeline.
- (a) the production lesson prompt (copied from engine-core `lessontest::LESSON_SHAPE`, `lesson_prompt`, `regions::shape` with `engine/config/regions.toml` limits; medium length: 5 slides, 3 questions), `json_object`, plus production's one repair turn (the rejection reason quoted back) and its deterministic duration fix-up.
- (b) one call returns a `.duo` doc against `schema.json` (Z.ai documents only `json_object`, so the schema rides in the prompt and is enforced client side); on failure one self-correct call with the validator errors.
- (c) function calling (`tool_choice` auto, the only value Z.ai supports), 14 tools of spec §7 (underscore names), op log, every write returns changed paths and lint warnings, a rejected write changes nothing, hard cap 60 tool calls, on the cap the doc is validated after layout-default fill.
- Presets: 4 layouts, 2 backgrounds, 2 characters (3 poses, 4 expressions), 6 animations, 1 chart (bar), 2 transitions, 40 visible words per slide (ADR 0027).
- Compiler: deterministic (unit-tested: same input, same bytes); presets are trusted templates; motion is CSS keyframes driven by narration-relative timeline cues.
- "Valid" = the same lesson contract for every mode (`contract.py`: prompt-routing `valid` checks, engine `DANGEROUS` pattern, 40 visible words, test per topic, variant rules). Latency = wall time from the first request to the first valid compiled lesson (repair and in-loop corrections included), over lessons that ended valid. Cost = provider usage at the Z.ai rates of `engine/config/prices.toml` ($0.15 in, $0.50 out, $0.03 cached per 1M).
- Two full runs of 20x3 (run 1 is the main table, run 2 a repeat for variance). GLM spend $0.433 + $0.439 = $0.87 (cap $6). No judge spend.

## Results

Run 1 (`results.json`), n=20 per mode:

| mode | valid first pass | valid after self-correct | judge (ADR 0027, R2 R4 R5 R6 R7) | USD / lesson | latency p50 / p95 (s) | tool calls mean / p50 / p95 |
|---|---|---|---|---|---|---|
| (a) HTML, today | 45% | 75% | pending | 0.0026 | 37.0 / 131.6 | n/a |
| (b) `.duo` single-shot | 0% | 55% | pending | 0.0025 | 36.1 / 45.3 | n/a |
| (c) `.duo` tool loop | 95% | 95% | pending | 0.0165 | 88.8 / 117.6 | 51.6 / 53 / 60 |

Run 2 (`results-run2.json`, repeat):

| mode | valid first | valid after self-correct | USD / lesson | latency p50 / p95 (s) | tool calls mean / p50 / p95 |
|---|---|---|---|---|---|
| (a) | 35% | 70% | 0.0026 | 37.1 / 88.3 | n/a |
| (b) | 0% | 45% | 0.0024 | 34.4 / 38.5 | n/a |
| (c) | 90% | 90% | 0.0169 | 80.2 / 152.9 | 51.0 / 51 / 60 |

Reading the numbers:

- "Valid first pass" for (c) is measured at the model's first `finish` call, which the tool refuses unless the doc validates. The model calls `validate` in the loop (67 times over 20 lessons in run 1), so in-loop self-correction is already inside that figure. No lesson needed a second `finish`.
- The 60-call cap binds: p95 is 60. It was hit by 1 lesson (run 1) and 2 lessons (run 2), which then fell to the layout-default fill; in the run 1 case the variants stayed wrong. Mean is 51.6 calls and 26.6 model turns.
- (c) writes were rejected 2.9 times per lesson on average (mostly word limits and a region name the layout does not have), each corrected in the next call.
- Layout overflow was not measured with a headless render (optional, not done). The 40 visible-word lint passed on every compiled .duo lesson; (a) broke it in 1 lesson of run 2.

Where each mode fails after self-correct:

| mode | what fails |
|---|---|
| (a) | run 1: `test_topics` 5, `variant_pool` 4 of 20 (test questions do not match the slides' topic_ids). Run 2 adds unsafe html and malformed shapes. |
| (b) | run 1: all 9 failures are in the quiz part (`variant_pool`: 11 variants whose choices are not an exact reordering of the source, 7 with the wrong `answer_index`); 1 lesson also had a 16-word dialog line. Scenes alone were valid in 19/20 (run 1) and 20/20 (run 2). |
| (c) | run 1: 1 lesson (cap hit, variant choices wrong). Run 2: 2 lessons. Scenes alone valid in 20/20 in both runs. |

`run.py errors` computes scene-only validity by replacing test and variant_pool with a valid dummy; it is a post-hoc offline check on the saved docs.

## Failure examples

(a) freehand HTML (validator code, brief):
- `test_topics`: routing-c04, routing-c08, routing-c10 (the test's topic_ids differ from the topic_ids on the slides), usually with `variant_pool` too.
- first pass `unsafe_html:&#` in code-python-comprehension (an HTML entity in a code slide, which the production rule forbids); `unsafe_html:http:` in routing-c12.

(b) `.duo` single-shot (validator errors; all 20 first passes failed):
- `variant_pool[0].variants[0].choices: must be the exact source choice strings reordered` (11 briefs; the model rewords a choice instead of reordering).
- `variant_pool[1].variants[0].answer_index: must point at the source's correct text` (spanish-ser-estar, routing-c06, routing-c09).
- `scenes[0].cast: required` (celestial-coordinates; the schema wants an explicit empty array), `test[0].topic_note: unknown field` (routing-c12), `scenes[2].script[1].say: 16 words > 14` (routing-c12, survived the repair).

(c) tool loop (rejected writes returned to the model, then fixed):
- `scenes[1]: slide shows 42 visible words > 40` (5 times in run 1).
- `scenes[0].elements[1].region: 'hook' not one of [body, caption, left, right, text, title, visual]` (invented region name, 4 times); `layout title_hook has no region text`.
- the failing lesson routing-c09: `capped` at 60 calls, then `variant_pool ... choices: must be the exact source choice strings reordered`.

Compiled samples are in `evals/spikes/course-studio-m0/samples/` (`a_html__go-slices-beginner.json`, `b_duo__routing-c03.json`, `c_tools__routing-c03.json`, `c_tools__go-slices-beginner.json`). Each is the exact lesson JSON that goes to the judge.

## Judge (pending)

The ADR 0027 judge columns are pending. The prompt and parse rules are ported from `engine-eval/src/rubric.rs` (`prompt`, strict `parse_verdict` with the evidence-quote rule; criteria R2, R4, R5, R6, R7; R8 is not applicable to a single lesson). The owner decided the judge is Claude Haiku (`claude-haiku-5-5`) run through Claude Code subagents rather than the API (the Anthropic API key had no credit when checked), so scores may differ slightly from production judging. All judge prompts and the exact lesson JSON strings are saved (`out/judge/prompts/<criterion>/<mode>__<brief>.txt`, 225 files for the 45 lessons that passed the contract in run 1), so an API rerun is one command: `run.py judge --judge-provider anthropic --judge-model claude-haiku-5-5`. `run.py judge-ingest --source claude-code-subagent` applies `parse_verdict` to saved replies and writes the pass fraction per mode and per criterion into `results.json` and `RESULTS.md`. Only lessons that passed the contract are judged (the all-20 score counts the others as 0); unparseable replies count as FAIL.

## Recommendation (provisional, non-judge metrics only)

Recommend (b), with the quiz variants taken away from the model: the scene format itself worked in both modes (scene-only validity 95% to 100% in (b), 100% in (c)), and (b) costs the same as today's pipeline and answers in about 35 s, while (c) costs 6.4 times as much and takes 2.4 times as long.

Reasoning and caveats:

- (c) is the only mode near the spec's first-pass gate (95% and 90% against 95%), but no mode reaches 99% after self-correct, and (c) fails two other gates: cost per lesson is 6.4x today's (gate 1.2x) and latency p50 is 80 to 89 s (gate 60 s). Its tool-call p95 sits at the cap of 60.
- (b)'s validity problem is not the scene format. Every remaining failure is `variant_pool` (the model must copy the source choice strings in a new order and keep the answer index on the same text), a sub-task production already patches in part (`prepare_lesson`). Deriving variants in the compiler (a deterministic reorder of the source choices) removes it; scene-only validity is the measured upper bound of what (b) would then reach. That fix was not measured end to end, so the (b) recommendation rests on that assumption. If it does not hold, (c) is the fallback, or (c) only for a lesson that still fails after one (b) repair.
- (a) is also hurt by the quiz contract (topic and variant checks), not by layout.
- The judge can change the order. If the .duo lessons judge clearly below (a) on R2, R4, R5 (pedagogy), the format does not pay for itself whatever its validity. This needs the pending judge.
- n=20 per mode, two runs. Run to run, valid-after-correct moved by 5 to 10 points, so differences of one or two briefs are noise. The gap between (a)/(b) and 99% is larger than that noise on both runs.
- Presets are minimal (4 layouts, 1 chart) and the compiler is only good enough to judge: the HTML was not rendered or screenshotted here, so look and motion quality are unjudged. The compiler sanitizes text (HTML-significant characters become look-alike Unicode, a zero-width space breaks words the engine's static check rejects); production would need a real escaping step.
- The (a) repair message is paraphrased (the exact production wording was not copied). The (b) and (c) prompts were written once and not tuned; (c)'s `calls_left` hint and `pose` default were added after a 2-brief smoke test.
- Z.ai documents only `json_object` (no `json_schema`) and only `tool_choice: auto`, so schema adherence is by prompt plus validation in both (b) and (c).

## Reproduce

See `evals/spikes/course-studio-m0/README.md`.

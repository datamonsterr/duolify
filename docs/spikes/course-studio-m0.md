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
- Compiler: deterministic (unit-tested: same input, same bytes; text is sanitized only where the contract forbids it); presets are trusted templates; motion is CSS keyframes driven by narration-relative timeline cues.
- "Valid" = the same lesson contract for every mode (`contract.py`: prompt-routing `valid` checks, engine `DANGEROUS` pattern, 40 visible words, test per topic, variant rules). Latency = wall time from the first request to the first valid compiled lesson (repair and in-loop corrections included), over lessons that ended valid. Cost = provider usage at the Z.ai rates of `engine/config/prices.toml` ($0.15 in, $0.50 out, $0.03 cached per 1M).
- Two full runs of 20x3 (run 1 is the main table, run 2 a repeat for variance). GLM spend $0.433 + $0.439 = $0.87 (cap $6). No judge spend.

## Results

Run 1 (`results.json`), n=20 per mode. The judge score is the mean pass fraction over R2, R4, R5, R6, R7 and covers only lessons that passed the contract, so it is conditional on validity (counting an invalid lesson as 0 gives a 0.70, b 0.35, c 0.73). The judge column is the headline pass on the escaping-fixed lessons (see Judge); the earlier pass is disclosed there.

| mode | valid first pass | valid after self-correct | judge (ADR 0027, R2 R4 R5 R6 R7) | USD / lesson | latency p50 / p95 (s) | tool calls mean / p50 / p95 |
|---|---|---|---|---|---|---|
| (a) HTML, today | 45% | 75% | 0.93 (n=15) | 0.0026 | 37.0 / 131.6 | n/a |
| (b) `.duo` single-shot | 0% | 55% | 0.64 (n=11; 0.66 before the escaping fix, 0.47 before the blind R4 rejudge) | 0.0025 | 36.1 / 45.3 | n/a |
| (c) `.duo` tool loop | 95% | 95% | 0.77 (n=19; 0.78 before the escaping fix) | 0.0165 | 88.8 / 117.6 | 51.6 / 53 / 60 |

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
| (b) | run 1: all 9 failed briefs have a `variant_pool` error (5 briefs with choices that are not an exact reordering of the source, 5 with a wrong `answer_index`, 1 with both); 1 of the 9 also has a 16-word dialog line, so it would still fail if variants were derived. Scenes alone were valid in 19/20 (run 1) and 20/20 (run 2). |
| (c) | run 1: 1 lesson (cap hit, variant choices wrong). Run 2: 2 lessons. Scenes alone valid in 20/20 in both runs. |

`run.py errors` computes scene-only validity by replacing test and variant_pool with a valid dummy; it is a post-hoc offline check on the saved docs.

## Failure examples

(a) freehand HTML (validator code, brief):
- `test_topics`: routing-c04, routing-c08, routing-c10 (the test's topic_ids differ from the topic_ids on the slides), usually with `variant_pool` too.
- first pass `unsafe_html:&#` in code-python-comprehension (an HTML entity in a code slide, which the production rule forbids); `unsafe_html:http:` in routing-c12.

(b) `.duo` single-shot (validator errors; all 20 first passes failed):
- `variant_pool[0].variants[0].choices: must be the exact source choice strings reordered` (5 briefs in run 1, 11 variants; the model rewords a choice instead of reordering).
- `variant_pool[1].variants[0].answer_index: must point at the source's correct text` (spanish-ser-estar, routing-c06, routing-c09).
- `scenes[0].cast: required` (celestial-coordinates; the schema wants an explicit empty array), `test[0].topic_note: unknown field` (routing-c12), `scenes[2].script[1].say: 16 words > 14` (routing-c12, survived the repair).

(c) tool loop (rejected writes returned to the model, then fixed):
- `scenes[1]: slide shows 42 visible words > 40` (5 times in run 1).
- `scenes[0].elements[1].region: 'hook' not one of [body, caption, left, right, text, title, visual]` (invented region name, 4 times); `layout title_hook has no region text`.
- the failing lesson routing-c09: `capped` at 60 calls, then `variant_pool ... choices: must be the exact source choice strings reordered`.

Compiled samples are in `evals/spikes/course-studio-m0/samples/` (`a_html__go-slices-beginner.json`, `b_duo__routing-c03.json`, `c_tools__routing-c03.json`, `c_tools__go-slices-beginner.json`). Each is the exact lesson JSON that goes to the judge.

## Judge

ADR 0027 criteria R2, R4, R5, R6, R7 (R8 is not applicable to one lesson), exact `rubric.rs` prompt and strict `parse_verdict` (JSON, evidence is a quote of the output, PASS or FAIL). The judge ran as Claude Haiku (`claude-haiku-5-5`) inside Claude Code subagents, not through the API, so scores may differ slightly from production judging. One subagent judged each criterion x mode, and the filenames exposed the mode to the judge (a possible bias; none of the prompt text names it). It judged only the 45 run-1 lessons that passed the contract (a 15, b 11, c 19), 225 verdicts, 0 unparseable. This was the **earlier pass**, on lessons compiled before the escaping fix (below). After that fix, 19 of the 30 (b) and (c) lessons had a different judge input; those 19 were rejudged (95 prompts, blind: renamed item01 to item19 per criterion, exact rubric prompt, no extra instruction), the other 26 keep their earlier verdicts. That is the **headline pass** used in the tables and the recommendation (`results.json` `judge`; the earlier pass is `judge_pre_esc_fix`). Scores moved by at most 0.02 per mode. The prompts and lesson strings are saved (`out/judge/prompts/`) for an API rerun: `run.py judge --judge-provider anthropic --judge-model claude-haiku-5-5`.

Pass rate per criterion (headline pass, judged lessons only; (a) is the same in both passes):

| mode | n | R2 prerequisites | R4 hook first | R5 worked example | R6 wrong-answer feedback | R7 distractors | mean |
|---|---|---|---|---|---|---|---|
| (a) | 15 | 0.93 | 1.00 | 0.87 | 0.93 | 0.93 | 0.93 |
| (b) | 11 | 0.82 | 1.00 (original verdicts 0.09) | 0.64 | 0.00 | 0.73 (earlier pass 0.82) | 0.64 (earlier pass 0.66; 0.47 before the blind R4 rejudge) |
| (c) | 19 | 0.95 | 1.00 | 0.90 (earlier pass 1.00) | 0.00 | 1.00 (earlier pass 0.95) | 0.77 (earlier pass 0.78) |

Observations, each checked against the saved outputs:

- **R6 is 0 for both `.duo` modes (0/11 and 0/19) against 14/15 for (a).** It is the same in (b) and (c), so it is not a mode effect. The `.duo` test item has one `explanation` string (as does the (a) test item), and the model wrote it about the right answer only: 15.0 words on average in (b), 16.3 in (c), against 25.9 in (a), whose explanations also say why each wrong choice is wrong. So the schema does not ask for per-choice feedback and the prompt alone did not get it. Recommendation: the v1 schema gets a per-choice `rationale` on every test item (and variant), required, instead of one free `explanation`.
- **R4 for (b): 1/11 originally, 11/11 after a blind rejudge.** It was not a compiler or ordering bug: the first slide of all 11 judged (b) lessons is the `title_hook` hook scene (10 of 11 contain a question), same as in (c) (19/19). But 10 of 11 original (b) R4 verdicts quoted the last slide ("Summary") as evidence, while every (a) and (c) verdict quoted slide 0. The 11 (b) R4 prompts were rejudged with the mode hidden (renamed item01 to item11): 11 PASS, 0 FAIL. Both numbers are in `results.json`; the original verdicts are kept in `out/judge/verdicts-superseded/R4/`, and the table above uses the rejudge. Procedure difference to disclose: the rejudge instruction added "base your verdict and evidence on the first slide of the slides array", which the original prompt did not say (the R4 anchor itself is about the first slide). The (a) and (c) R4 verdicts (15/15 and 19/19 PASS) were not rejudged blind, so (b) R4 was judged under a slightly different and blinded procedure than the other two.
- **Wrong keys in variants are a model problem, not a compiler bug.** Variants are written by the model in both modes (`test_set` arguments in (c), the doc in (b)); the compiler only copies them (the production-style fix-up that points `answer_index` at the source's correct text changed 0 of 33 variants in (b) and 0 of 60 in (c)). I checked the 7 variants the R7 judge flagged in (c): code-python-comprehension `q-syntax-v` and `q-pitfalls-v` (different input list, same answer text), compound-interest `q6v` (asks about simple interest, keeps the compound formula as the key), routing-c06 `q2v` (a 3 pm greeting keeps "Buenos días") and `q3v`, routing-c07 `q1v` ("why leaves look green" keeps "Red and blue light") and `q2v` (asks for inputs, keeps the products). In each, the model changed what is asked while the production rule (same choice strings, key on the same correct text) forces the old key; the validator cannot see it. This hits the quiz contract, which is shared with (a), so (a) can have it too (the judge flagged 1 of 15 on R7). Key correctness matters more than format validity here: variants should be reworded questions only (same data, same key), or carry their own `rationale` and key and go through a check, not be fixed by a text-equality rule.
- **Conditional on validity:** (b) is judged on its 11 valid lessons and (c) on 19 of 20, so (c)'s score covers a wider set.

## Recommendation

**Recommend (c), the tool loop: it is the only `.duo` mode that is valid (95% and 90% on the two runs against 55% and 45%) and it judges best of the `.duo` modes and at or above today's HTML on R2, R4, R5 and R7 (0.95, 1.00, 0.90, 1.00 against 0.93, 1.00, 0.87, 0.93), for about 6 times today's cost and 2.4 times its latency.**

The blind R4 rejudge lifted (b) from 0.47 to 0.66 and removes the hook problem; the escaping-fix pass moves it to 0.64 and (c) from 0.78 to 0.77, which changes nothing in the ranking:

- Quality (conditional on validity): (c) 0.77 mean, (b) 0.64, (a) 0.93. Without R6 (a schema gap shared by both `.duo` modes, see above) the means are (a) 0.93, (c) 0.96, (b) 0.80. What is left against (b) is R5 (worked example before the check: 0.64 against 0.90 for (c)), R7 (0.73 against 1.00) and R2 (0.82 against 0.95), measured on only the 11 (b) lessons that were valid.
- Validity: (b)'s 9 failed briefs all have a `variant_pool` error, and 8 of them have nothing else; deriving variants in the compiler would fix those 8 but not the one with a 16-word dialog line, and does not close the R5 and R2 gap.
- Gates (spec section 12): (c) misses cost (about $0.0165 per lesson against $0.0026 today, gate 1.2 times) and p50 latency (80 to 89 s against 60 s), and its tool calls reach the 60 cap (p95 60; 1 to 2 lessons in 20 capped). (b) meets cost and latency but not validity. No mode reaches 99% after self-correct. The cost and calls are an M2 design problem: typed shortcuts that add a whole scene in one call would cut the mean of 51.6 calls and the cap hits a lot, but this was not tested.
- If the owner weighs cost and latency above quality, (b) is the cheap path: with the R4 question closed, it needs the variants moved into the compiler and a better worked-example prompt, and it should then be re-measured.

Caveats:

- n=20 per mode and two generation runs. Run to run, valid-after-correct moved by 5 to 10 points. The judge covered run 1 only, one verdict per criterion and lesson, on 11 to 19 lessons per mode, so differences of 0.1 are within noise.
- The judge was Claude Haiku through Claude Code subagents (not the production API route), with the mode visible in the filenames. Only (b) R4 (with an added instruction) and the 19 escaping-changed lessons (exact prompt, mode hidden) were rejudged blind; every other verdict, including all of (a), is from the original non-blind pass.
- The prompts for (b) and (c) are untuned (one pass each). The (a) repair message is paraphrased. The compiler is only good enough to judge (the headline judge pass is on lessons recompiled with the escaping fix described below), and its HTML was not rendered, so look and motion are unjudged (the judge read the HTML and the text, not a screenshot).
- Z.ai documents only `json_object` and `tool_choice: auto`, so schema adherence is by prompt plus validation in both (b) and (c).
- The (c) "valid first" figure is taken at the first `finish`, after the model's own `validate` calls.

## Review fixes after the cross-model review (PR #510)

A GLM review of the spike code found 12 issues; all were checked against the code and fixed (tests first, no new GLM calls). Effects on reported numbers:

- **Text escaping in the compiler (the one that touches judged lessons).** The judged (b) and (c) lessons were compiled with an `esc()` that rewrote straight quotes to curly quotes in all text (code and math included) and inserted zero-width spaces into words such as `fetch`, and it also rewrote the narration. Now `esc()` changes only what the lesson contract forbids (entities, tag openers, backslashes), prose still gets the zero-width and scheme workarounds, code and math text is never rewritten that way (a code sample containing `fetch` now fails the contract, as freehand HTML (a) does), and narration and region descriptions are no longer touched. I recompiled all saved run-1 (b) and (c) docs offline: **19 of the 30 judged lessons have a different judge input** (b: 6, c: 13; 26 slides differ in narration, 11 in html, almost all straight against curly quotes). Contract validity is unchanged on recompile (b 11/20, c 19/20 valid, as before), and also unchanged for the run-2 docs. The 19 changed lessons (95 prompts) were rejudged blind and the result is the headline judge pass (see Judge). The earlier-pass lessons stay in `out/lessons/` and the recompiled ones are in `out/lessons-esc/`. The committed samples are the lessons as first judged.
- **Quiz text lint.** `test` and `variant_pool` prompt, choices and explanation are now linted like element text (no URL, entity, backslash or tag opener; a bare `<` or `>` stays allowed because math needs it). No saved lesson in either run fails (a first, stricter rule flagged one valid math prompt, `b2 - 4ac < 0`, and was loosened).
- **Failure counts** in `RESULTS.md` are now failed briefs by category, deduped per brief from the full validator output. Before, the .duo count was validator error entries truncated at 3 per lesson, and not comparable with (a) and (c). The failure tables and the (b) claim above were checked and qualified against these counts (8 of the 9 failed (b) briefs fail only on `variant_pool`).
- **Fix-up counts.** The deterministic fix-ups of `prepare` (duration raise, variant `answer_index`) are now counted and malformed payloads are flagged instead of silently skipped: 0 duration raises, 0 index fixes, 0 malformed on the saved (b) and (c) docs, which confirms the earlier "0 of 33 and 0 of 60" statement.
- **Judge bookkeeping.** Verdicts and judge blocks are namespaced per source (`out/judge/verdicts/<source>/<criterion>/`, `results.json` `judges.<source>`), so an API judge run cannot overwrite the subagent results. `results.json` `judge.superseded` now holds the pre-rejudge (b) R4 verdicts and summary, so both numbers are in the file.
- **Tool loop (c).** `fill_defaults` is recorded as an op and merges with characters the model already placed (it used to replace them), op-log replay bypasses the call cap, and writes after `finish` are rejected. In run 1 and run 2, 1 and 2 lessons used the fill and no op follows `finish` in any saved op log (run 2 had one refused first `finish`, then an accepted one), so no reported number changes.
- **Other.** The subset validator uses `fullmatch` (a cue like `"start\n"` used to pass and crash the compiler), and the budget check runs under the lock; error records now keep the billed usage. No run in either file had a provider error, so no number changes.

## Reproduce

See `evals/spikes/course-studio-m0/README.md`.

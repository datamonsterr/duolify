# Z.ai paired prompt-routing compare (#493 follow-up to #491)

Live paired comparison of `PROMPT_ARM=monolithic` (`monolithic.json`) vs `PROMPT_ARM=routed` (`routed.json`) on Z.ai `glm-5.3-flash` (`https://api.z.ai/api/paas/v4`) over the 14 output-quality cases extracted from `evals/datasets/duolify-golden/pending-prompt-skills.jsonl` (`lesson_slides` 5 + `course_preview` 4 + `outline_replan` 1 + `tutor_chat` 4).

## Reproduce comparison

```sh
mise run engine:compare -- ../evals/spikes/prompt-routing/zai-compare/monolithic.json ../evals/spikes/prompt-routing/zai-compare/routed.json
```

## Measured output

```text
baseline   n=14 pass=0.786 cost=$0.016908 in_tok=800 out_tok=1606 p50=9485ms p95=142210ms
candidate  n=14 pass=0.786 cost=$0.024265 in_tok=752 out_tok=1367 p50=7862ms p95=147699ms
paired=14 cost diff/case=+0.00052548 USD (stderr 0.00036284) cost increase=+43.51%
gate (pass rate not lower, cost increase <= 3%): HOLD
```

Notes:
- Both arms passed `course_preview` (4/4), `outline_replan` (1/1), and `tutor_chat` (4/4), and scored 2/5 on `lesson_slides` in this single 14-case run (`diagram_layout` and `math_notation` passed on routed; `math_notation` and `timeline` passed on monolithic).
- Cost variance in this run came from extra retries on `lesson_slides` (`attempt_count` up to 4 on routed vs 2–4 on monolithic); per-case input and output token averages were lower on routed (`752` in / `1367` out vs `800` in / `1606` out) and median latency was lower (`7862ms` vs `9485ms`).

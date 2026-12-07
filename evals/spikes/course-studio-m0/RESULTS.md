# Course Studio M0: results

SPIKE — throwaway, not production code.

Model `glm-5.3-flash` (Z.ai, reasoning_effort low), 20 briefs, run `2026-12-07T12:31Z`, GLM spend $0.433.

| mode | valid first | valid after self-correct | judge R2/R4/R5/R6/R7 score | USD/lesson | latency p50 / p95 s | tool calls mean / p50 / p95 | >40 words |
|---|---|---|---|---|---|---|---|
| a_html | 45% | 75% | 0.93 (n=15); all-20 0.70 | 0.0026 | 36.96 / 131.59 | n/a | 0% |
| b_duo | 0% | 55% | 0.64 (n=11); all-20 0.35 | 0.0025 | 36.07 / 45.31 | n/a | 0% |
| c_tools | 95% | 95% | 0.77 (n=19); all-20 0.73 | 0.0165 | 88.83 / 117.59 | 51.6 / 53 / 60 | 0% |

Judge: claude-code-subagent, model `claude-haiku-5-5`. Unparseable replies counted FAIL: 0; missing: 0.

| mode | R2 | R4 | R5 | R6 | R7 |
|---|---|---|---|---|---|
| a_html | 0.93 | 1.00 | 0.87 | 0.93 | 0.93 |
| b_duo | 0.82 | 1.00 | 0.64 | 0.00 | 0.73 |
| c_tools | 0.95 | 1.00 | 0.90 | 0.00 | 1.00 |

Scene-only validity of final .duo docs (test and variant_pool excluded): {"b_duo": 0.95, "c_tools": 1.0}

Earlier pass (lessons compiled before the escaping fix; the headline numbers above rejudge the 19 changed lessons): a_html 0.93 (R2 0.93, R4 1.00, R5 0.87, R6 0.93, R7 0.93); b_duo 0.66 (R2 0.82, R4 1.00, R5 0.64, R6 0.00, R7 0.82); c_tools 0.78 (R2 0.95, R4 1.00, R5 1.00, R6 0.00, R7 0.95)

Failed briefs after self-correct, by category (a brief counts once per category, from the full validator output; a brief with several categories appears under each): {"a_html": {"test_topics": 5, "variant_pool": 4}, "b_duo": {"variant_pool[].variants[].choices": 5, "variant_pool[].variants[].answer_index": 5, "scenes[].script[].say": 1}, "c_tools": {"variant_pool[].variants[].choices": 1}}

# Course Studio M0: results

SPIKE — throwaway, not production code.

Model `glm-5.3-flash` (Z.ai, reasoning_effort low), 20 briefs, run `2026-12-07T12:48Z`, GLM spend $0.439.

| mode | valid first | valid after self-correct | judge R2/R4/R5/R6/R7 score | USD/lesson | latency p50 / p95 s | tool calls mean / p50 / p95 | >40 words |
|---|---|---|---|---|---|---|---|
| a_html | 35% | 70% | pending | 0.0026 | 37.06 / 88.26 | n/a | 5% |
| b_duo | 0% | 45% | pending | 0.0024 | 34.37 / 38.5 | n/a | 0% |
| c_tools | 90% | 90% | pending | 0.0169 | 80.22 / 152.85 | 51.0 / 51 / 60 | 0% |

Scene-only validity of final .duo docs (test and variant_pool excluded): {"b_duo": 1.0, "c_tools": 1.0}

Failed briefs after self-correct, by category (a brief counts once per category, from the full validator output; a brief with several categories appears under each): {"a_html": {"variant_choices": 2, "shape": 2, "test_topics": 1, "variant_pool": 1, "words>40": 1}, "b_duo": {"variant_pool[].variants[].choices": 6, "variant_pool[].variants[].answer_index": 7, "variant_pool": 1}, "c_tools": {"variant_pool[].variants[].answer_index": 2}}

# Course Studio M0: results

SPIKE — throwaway, not production code.

Model `glm-5.3-flash` (Z.ai, reasoning_effort low), 20 briefs, run `2026-12-07T12:31Z`, GLM spend $0.433.

| mode | valid first | valid after self-correct | judge R2/R4/R5/R6/R7 score | USD/lesson | latency p50 / p95 s | tool calls mean / p50 / p95 | >40 words |
|---|---|---|---|---|---|---|---|
| a_html | 45% | 75% | pending | 0.0026 | 36.96 / 131.59 | n/a | 0% |
| b_duo | 0% | 55% | pending | 0.0025 | 36.07 / 45.31 | n/a | 0% |
| c_tools | 95% | 95% | pending | 0.0165 | 88.83 / 117.59 | 51.6 / 53 / 60 | 0% |

Scene-only validity of final .duo docs (test and variant_pool excluded): {"b_duo": 0.95, "c_tools": 1.0}

Failure codes after self-correct (count of briefs): {"a_html": {"test_topics": 5, "variant_pool": 4}, "b_duo": {"duo": 18}, "c_tools": {"duo": 1}}

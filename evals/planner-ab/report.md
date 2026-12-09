# Planner A/B (design D2)

Dataset `datamonsterr/duolify-golden` at `feaa2173b5e4f735dd3cf9256ff2cbf38bb52d48` (sha256 `b95632d9d179442bd6dd312b6502c4b742a3341bf4932c44b9f7295f74450991`), 11 live `course_outline` cases. **No judge ran** (Anthropic API refused the judge model claude-haiku-5-5: HTTP 400 Bad Request: Your credit balance is too low to access the Anthropic API. Please go to Plans & B). Scores are the deterministic plan checks S1 to S4 only, so this selection is provisional and does not satisfy design D2. A candidate within 0.05 of the best mean score may win on cost.

| Candidate | Rubric | Score | Criteria | Delivered | Eligible / cases | Mean cost (USD) | Status |
|---|---|---|---|---|---|---|---|
| zai/glm-5.3-flash@low | static | 0.977 | S1 0.91, S2 1.00, S3 1.00, S4 1.00 | 11 | 11/11 | 0.000509 | selected |
| zai/glm-5.3-flash@high | static | 1.000 | S1 1.00, S2 1.00, S3 1.00, S4 1.00 | 11 | 11/11 | 0.003801 |  1 attempts without measured usage (timeout 1) |
| zai/glm-5.3-flash@max | static | 0.091 | S1 0.09, S2 0.09, S3 0.09, S4 0.09 | 1 | 11/11 | 0.066926 |  21 attempts without measured usage (timeout 21) |
| openrouter/anthropic/claude-sonnet-5.5@medium |  | 0.000 |  | 0 | 0/0 | 0.000000 | untested: OPENROUTER_API_KEY missing or empty |
| openrouter/anthropic/claude-haiku-5.5@medium |  | 0.000 |  | 0 | 0/0 | 0.000000 | untested: OPENROUTER_API_KEY missing or empty |
| openrouter/tencent/hy4-flash@medium |  | 0.000 |  | 0 | 0/0 | 0.000000 | untested: OPENROUTER_API_KEY missing or empty |

Selected: zai/glm-5.3-flash@low (provisional)

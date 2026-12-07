# Planner A/B (design D2)

Dataset `datamonsterr/duolify-golden` at `dde6abc728ccea9173c4275536126df0d3e3c047` (sha256 `c4f0e528ea0c18ce614bca5fe02ffeb952f51a0257643fa85a660ebdb2609e19`), 11 live `course_outline` cases. **No judge ran** (Anthropic API refused the judge model claude-haiku-5-5: HTTP 400 Bad Request: Your credit balance is too low to access the Anthropic API. Please go to Plans & B). Scores are the deterministic plan checks S1 to S4 only, so this selection is provisional and does not satisfy design D2. A candidate within 0.05 of the best mean score may win on cost.

| Candidate | Rubric | Score | Criteria | Delivered | Mean cost (USD) | Status |
|---|---|---|---|---|---|---|
| zai/glm-5.3-flash@low | static | 0.909 | S1 0.91, S2 0.91, S3 0.91, S4 0.91 | 10/11 | 0.000581 | selected |
| zai/glm-5.3-flash@high | static | 0.909 | S1 0.91, S2 0.91, S3 0.91, S4 0.91 | 10/11 | 0.000766 |  |
| zai/glm-5.3-flash@max | static | 0.000 | S1 0.00, S2 0.00, S3 0.00, S4 0.00 | 0/11 | 0.000000 |  22 attempts without measured usage (timeouts), not priced |
| openrouter/anthropic/claude-sonnet-5.5@medium |  | 0.000 |  | 0/0 | 0.000000 | untested: OPENROUTER_API_KEY missing or empty |
| openrouter/anthropic/claude-haiku-5.5@medium |  | 0.000 |  | 0/0 | 0.000000 | untested: OPENROUTER_API_KEY missing or empty |
| openrouter/tencent/hy4-flash@medium |  | 0.000 |  | 0/0 | 0.000000 | untested: OPENROUTER_API_KEY missing or empty |

Selected: zai/glm-5.3-flash@low (provisional)

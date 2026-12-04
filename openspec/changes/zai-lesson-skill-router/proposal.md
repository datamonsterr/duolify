## Why

Z.ai lesson generation uses default teaching skills because startup installs a skill router only for OpenRouter. Use the configured Z.ai provider to choose optional skills for the routed lesson prompt.

## What Changes

- Install a Z.ai skill router in live engine and eval processes. Make one bounded `glm-5.3-flash` chat completion and validate its choices against the candidate IDs.
- Keep the same routing order, default set, and `router_source` analytics on failure. Keep the OpenRouter implementation and provider selection.
- Reuse the pending router golden cases and refresh the launch promotion report on the merge candidate.

## Impact

- Engine provider setup, decision cache, and promotion fingerprint.
- Analytics keeps the existing `$ai_generation.router_source` values. Logs contain no learner input.
- Data and backup requirements are unchanged. Redis decisions expire and can be rebuilt.

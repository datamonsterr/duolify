## Decisions

- Use Z.ai's JSON object response mode with `reasoning_effort: low`. Ask for a list of candidate IDs and map each valid choice to a yes score in the existing `SkillRouter` contract, plus `resolve` for exclusive skill groups (`diagram_layout` vs `timeline`).
- Bound Z.ai router calls with a 4s provider timeout (`SkillRouter::timeout`, leaving OpenRouter Decisions at 800ms; live Z.ai `glm-5.3-flash` router completions take ~1.0–1.8s). Transport errors, malformed JSON, duplicate or unknown IDs, and truncated responses take the existing default path (or first-listed member on `resolve` failure).
- Scope cached Z.ai decisions to Z.ai so changing providers cannot reuse an earlier provider's choices. Leave OpenRouter cache keys intact.
- Exercise the provider with a mock HTTP server. At the merge slot, run the pinned launch eval, the pending router golden cases, and the paired `engine:compare` prompt-arm runs on the final engine sources with the shared Z.ai lock.

# ADR 0030: LLM text tasks on Z.ai, selectable by environment

- Status: Accepted (Z.ai cost above the approved quote rates pending owner review, see Consequences)
- Date: 2026-12-03
- Amends: ADR 0015 (OpenRouter routing), ADR 0019 (live promotion evidence), ADR 0025 (skill router and fast guard)

## Context

Owner decision (2026-12-03): OpenRouter and ElevenLabs credits are exhausted, and the owner holds a 100M-token Z.ai bundle. Every LLM text task (preview, outline, lesson, tutor chat, notes, setup and brief chats, screens, input guard, character creation) moves to Z.ai `glm-5.3-flash` on every environment. OpenRouter must stay selectable without a code change.

## Decision

- **Provider by environment.** `LLM_PROVIDER=zai|openrouter` (default `zai`), `LLM_BASE_URL` (default `https://api.z.ai/api/paas/v4` or `https://openrouter.ai/api/v1`), `LLM_MODEL` (default `glm-5.3-flash` on Z.ai), `LLM_REASONING_EFFORT` (optional). Keys: `ZAI_API_KEY` or `OPENROUTER_API_KEY`. The engine reads them in `engine_core::LlmConfig`; the API reads `LLM_PROVIDER` to quote the matching route.
- **`LLM_MODEL` pins every text task.** The per-task primaries and fallbacks in `models.toml` are ignored and the second slot retries the same model. Unset `LLM_MODEL` with `LLM_PROVIDER=openrouter` restores the `models.toml` routing exactly.
- **Z.ai request shape.** OpenAI-compatible `POST /chat/completions` with `reasoning_effort` (`low|high|max`). GLM always reasons: `none` maps to `low`, and `thinking: disabled` is never sent (Z.ai error 1210). OpenRouter-only fields (`reasoning`, `provider`, referer headers) are not sent.
- **Honest identity.** Usage and quotes carry provider `zai`, model `glm-5.3-flash`. A new approved pricing version adds the Z.ai route at the already-approved GLM rates, so learner credit prices do not change, and keeps the OpenRouter route for a flip back.
- **Audio and input guard.** `transcribe` stays on OpenRouter ASR (`OPENROUTER_API_KEY`, qwen3-asr then whisper), and `lesson_narration` stays on ElevenLabs. The Decisions fast guard (ADR 0025) uses OpenRouter. The Z.ai route uses the chat-model input guard.
- **Skill routing.** Live Z.ai engine and eval processes use `glm-5.3-flash` at `https://api.z.ai/api/paas/v4` to choose skills. Failed, invalid, or late choices use the shared default skill selection and `router_source` telemetry. The OpenRouter route uses its Decisions API router.
- **Evidence exemption.** `promotion::EVIDENCE_EXEMPT_TASKS = [lesson_narration, transcribe]`. Every live eval skips their cases unconditionally, whatever credentials are set, and declares them in `exempt_skipped`: an eval run makes no OpenRouter ASR or ElevenLabs call. They count toward the full set and stay open on the LLM evidence alone.
- **Eval runs are pinned to the configured route.** Every live eval (`engine:eval-golden`, `engine:eval-live`) runs on `engine_providers::eval_router`: the `LlmConfig` provider and model (`LLM_PROVIDER`, `LLM_MODEL`; default `zai`/`glm-5.3-flash`), each text task retrying its own model, no OpenRouter key on a Z.ai route, redirects refused. Each case records the provider, endpoint (`base_url`) and served model of every attempt (`provenance`, judge included, as many as its `attempt_count`) and the report records the route and endpoint (`llm_route`); an attempt served by anything else fails its case critically (`route drift`). `engine:promote`, `engine:gate`, `engine:evidence` and the deployed engine's gate reject a report whose route differs from their own `LlmConfig`, with any drifting attempt, a case without provenance, an attempt count that disagrees with it, or zero LLM cases. The OpenRouter Decisions guard comparison (`EVAL_GUARD_MODEL`, `GUARD_CLASSIFIER=fast`) is refused at startup unless `LLM_PROVIDER=openrouter`. Comparison runs with model overrides stay unpinned and unpromotable. The app's runtime routing is unchanged.

## Consequences

- Z.ai's list price for GLM-5.3-Flash ($0.15 in / $0.50 out / $0.03 cached per 1M) is above the approved quote rates (OpenRouter's $0.04 / $0.08). Settlement charges the approved rates, so the margin shrinks until the owner reviews the prices. Eval cost uses the real Z.ai rate (`prices.toml`).
- Z.ai has no `data_collection: deny` or ZDR request flag. Learner text now goes to Z.ai under its API terms.
- The committed evidence covers the configured provider and model, and the gate enforces it: after flipping `LLM_PROVIDER` or `LLM_MODEL`, live AI features stay closed until the evidence is refreshed on the new route. Evaluating `transcribe` and `lesson_narration` live again needs a change that gives them their own pinned route once OpenRouter and ElevenLabs credits return (docs/ci.md).
- The API and the engine must get the same `LLM_PROVIDER`. A mismatch fails closed: quotes are refused as "quote route differs from evaluated route".

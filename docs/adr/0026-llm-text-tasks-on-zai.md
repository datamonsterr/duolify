# ADR 0026: LLM text tasks on Z.ai, selectable by environment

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
- **Not text tasks, unchanged.** `transcribe` stays on OpenRouter ASR (`OPENROUTER_API_KEY`, qwen3-asr then whisper), and `lesson_narration` stays on ElevenLabs. The OpenRouter Decisions skill router and fast guard (ADR 0025) run only when `LLM_PROVIDER=openrouter`. On Z.ai the default skill sets and the chat-model input guard serve.
- **Evidence exemption.** `promotion::EVIDENCE_EXEMPT_TASKS = [lesson_narration, transcribe]`. A live run without their vendor credentials (or with `EVAL_SKIP_EXEMPT_TASKS=1`) skips their cases and declares them in `exempt_skipped`. They count toward the full set and stay open on the LLM evidence alone. A run that evaluates one still needs it to pass.

## Consequences

- Z.ai's list price for GLM-5.3-Flash ($0.15 in / $0.50 out / $0.03 cached per 1M) is above the approved quote rates (OpenRouter's $0.04 / $0.08). Settlement charges the approved rates, so the margin shrinks until the owner reviews the prices. Eval cost uses the real Z.ai rate (`prices.toml`).
- Z.ai has no `data_collection: deny` or ZDR request flag. Learner text now goes to Z.ai under its API terms.
- The committed evidence covers the configured provider. After flipping `LLM_PROVIDER`, refresh evidence. Refresh `transcribe` and `lesson_narration` evidence once OpenRouter and ElevenLabs credits return (docs/ci.md).
- The API and the engine must get the same `LLM_PROVIDER`. A mismatch fails closed: quotes are refused as "quote route differs from evaluated route".

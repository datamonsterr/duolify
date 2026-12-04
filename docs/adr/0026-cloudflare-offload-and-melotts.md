# ADR 0026: Cloudflare offload and OpenRouter narration

- Status: Accepted for implementation (owner decision, 2026-11-24). Learner rollout requires pricing approval and live promotion evidence.
- Date: 2026-11-24
- Change: [`cloudflare-offload`](../../openspec/changes/cloudflare-offload/proposal.md)

## Context

Cloudflare retired the originally selected Workers AI MeloTTS model on 2026-11-20. The owner selected OpenRouter TTS on 2026-11-24. Aura's $15–30 per million input characters is approximately 15–30 times Kokoro's $0.99 DeepInfra rate. MAI expands coverage where the lower-cost primary cannot serve the Course language. [MeloTTS retirement](https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/), [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Kokoro pricing](https://openrouter.ai/hexgrad/kokoro-82m), [MAI pricing](https://openrouter.ai/microsoft/mai-voice-2.1-flash).

## Decision

- **Narration.** Default to OpenRouter Kokoro, followed by eligible MAI, budgeted ElevenLabs and captions. Use language-gated allowlisted voices and estimated caption alignment from decoded audio. Gate each live attempt on model evidence and the applicable monthly provider budget. Use ElevenLabs for entitled Plus/Pro voice choices and pinned Character dialogue. This supersedes the single-vendor assumption in ADR 0009. The Pricing approval changes provider costs only.
- **LLM egress.** Put authenticated AI Gateway in front of the configured LLM provider where configured (`LLM_GATEWAY_URL`; Z.ai through a Custom Provider or OpenRouter, ADR 0030). The gateway is transport only: provenance and promotion evidence stay on `LLM_BASE_URL` and eval runs bypass it. Disable logs and caching on every request; caching waits for per-request verification that an input is public. Each upstream request is one bounded attempt: after a gateway failure the next attempt, if the quote has one, goes directly to the provider, and a rate limit ends the call. Maintain STT ZDR and the handling policy in ADR 0021, and use direct transcription until the Gateway path is verified.
- **Public reads.** Default to Hyperdrive for eligible anonymous Marketplace browse and Course pages after local workerd conformance with the migrated PostgreSQL projections and `duolify_edge_ro`. Use `PUBLIC_READ_MODE=go_cache` for rollback and fall back to trusted Go reads on database failures. The edge serves fresh cache hits with no Go call and gates them with the Worker release flag and rate limiter. Go owns viewer authorization, moderation, the authored demo fallback and share proof and revocation. Hosted Tunnel, TLS, Access and Free-account validation are separate owner release gates. [W3 design](../../openspec/changes/cloudflare-offload/design.md#w3-public-reads-and-bot-protection) · [Role runbook](../infra/edge-public-read.md).
- **Chat.** Use an authenticated per-session Durable Object for Tutor and network-backed Guided chat, with hibernating WebSocket, SSE and the Engine path as successive fallbacks. Default `CHAT_EDGE_ENABLED` to `false`. Keep Go as the only authority for quote, reserve, settle and release. Store authoritative history and drafts in Postgres with existing backup and erasure.
- **Origin.** Postgres, Redis, River, the credits ledger, Go API core and lesson generation stay on Hetzner. This keeps data and generation jobs within the existing transaction, recovery and privacy boundaries and keeps the private Engine and core progress/auth routes near their dependencies.

## Consequences

Each edge path has a bounded origin/provider fallback. Validate parity and fallback locally, and require separate authorization for enablement and resource provisioning. Use Cloudflare Free allocations only. A paid plan, overage or other new spend requires explicit owner approval. The [design](../../openspec/changes/cloudflare-offload/design.md) records vendor limits, the W3 conformance gate and the open spend questions.

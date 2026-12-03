## ADDED Requirements

### Requirement: LLM transport through AI Gateway
The Engine SHALL accept an optional AI Gateway root for the configured LLM provider (Z.ai through an AI Gateway Custom Provider, or OpenRouter), with the direct `LLM_BASE_URL` route as the default, and authenticate AI Gateway requests with an account-scoped gateway token separate from the provider credential. The gateway is transport only: attempt provenance and promotion evidence MUST record the configured route (`LLM_BASE_URL`), and eval runs MUST NOT use the gateway. It MUST preserve provider policy, validation, budgets and timeout behavior on both routes. AI Gateway logging and cache MUST be disabled on every request; caching waits for per-request verification that an input is public. The environment MUST only accept a `gateway.ai.cloudflare.com` root, so the gateway token, provider key and prompt cannot reach another host; a token without a URL disables the gateway with a warning. The gateway MUST use existing provider credentials and opt out of Cloudflare Unified Billing fallback.

#### Scenario: Personal request
- **WHEN** the Engine routes a Tutor chat, private generation or transcription request through the Gateway
- **THEN** the request has log collection disabled and skips cache, and contains neither Gateway billing fallback nor caller-controlled cache eligibility

#### Scenario: Non-Cloudflare gateway host
- **WHEN** `LLM_GATEWAY_URL` names any host other than `gateway.ai.cloudflare.com`
- **THEN** the Engine refuses to start and sends nothing to that host

### Requirement: Bounded direct provider fallback
Every upstream request, through the Gateway or direct, SHALL count as one attempt of the quote's bounded attempts when it starts, and its possible cost SHALL be recorded through errors, empty answers and outer timeouts. After a transient Gateway/transport failure before valid delivery, the Engine SHALL send the next attempt, only if the quote has one left, to the configured provider directly (`LLM_BASE_URL`). The direct attempt MUST retain provider privacy flags and exclude Cloudflare auth and cache headers. A rate limit (HTTP 429) on either leg SHALL end the call with no further attempt; other policy, quota or validation denials SHALL retain their original meaning. Errors from either leg MUST carry only a numeric status and a sanitized category, never a URL or upstream reason phrase. Behind a Gateway, a call MUST NOT chain models or follow redirects on either leg; opening a stream and its first event share the first-token budget; a Gateway stream attempt that fails before any delta is reported with unknown usage and settled ahead of the reply; and a rate limit on any RPC surfaces as `ResourceExhausted`. On cancellation or after a delivered stream delta the Engine MUST stop without replay. Existing model fallback and its Golden set gates SHALL apply independently within the same bounded attempt envelope.

#### Scenario: Gateway unavailable before first delta
- **WHEN** the Gateway times out before any valid output and the quote has another attempt
- **THEN** that next attempt goes to the configured provider directly and records the fallback without content or credentials

#### Scenario: One-attempt quote
- **WHEN** the Gateway fails on a quote with `max_attempts` 1
- **THEN** no second upstream request is sent and the one attempt is settled at its worst-case cost

#### Scenario: Gateway rate limit
- **WHEN** the Gateway answers HTTP 429
- **THEN** the call ends without a direct request or model fallback

#### Scenario: Gateway fails mid-stream
- **WHEN** the Gateway disconnects after the first delivered delta
- **THEN** the existing partial-output settlement and recovery contract applies and no direct call starts

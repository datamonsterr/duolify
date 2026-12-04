## ADDED Requirements

### Requirement: Z.ai skill routing

When the live LLM provider is Z.ai, the engine and live eval SHALL install a skill router that makes one chat completion to `https://api.z.ai/api/paas/v4` with `glm-5.3-flash` and `reasoning_effort`, and SHALL accept only candidate skill IDs. The request SHALL leave thinking enabled. The configured OpenRouter provider SHALL continue using its Decisions API router.

#### Scenario: The model chooses an allowed skill

- **WHEN** a routed lesson needs a model decision and Z.ai returns a valid candidate choice within the router timeout
- **THEN** the selection includes the chosen skill and records `router_source=model`

#### Scenario: Z.ai cannot supply a valid choice

- **WHEN** Z.ai errors, times out, or returns malformed output or an unknown skill
- **THEN** the lesson proceeds with rules and the default skills and records `router_source=default`

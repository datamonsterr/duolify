// Provider mode of the full-stack suite (openspec/changes/course-builder-chat, CB20).
// Mock is the deterministic default; E2E_LIVE=1 runs the engine against OpenRouter.

export type ProviderEnv = Readonly<Record<string, string | undefined>>;

/** True when the caller asked for live provider mode (same rule as infra/e2e/stack.sh). */
export function liveRequested(env: ProviderEnv): boolean {
  return env.E2E_LIVE === "1" || env.E2E_LIVE === "true";
}

/**
 * Why a live-mode test must be skipped, or null when it must run. Live mode that is asked for but
 * has no OpenRouter key is an explicit skip with this reason; once a key is configured, every
 * failure is a real failure and is never converted into a skip.
 */
export function liveSkipReason(env: ProviderEnv): string | null {
  if (!liveRequested(env))
    return "live mode is off: set E2E_LIVE=1 (and OPENROUTER_API_KEY) to run it";
  if (!env.OPENROUTER_API_KEY?.trim())
    return "E2E_LIVE=1 but OPENROUTER_API_KEY is not set: live provider tests need an OpenRouter key";
  return null;
}

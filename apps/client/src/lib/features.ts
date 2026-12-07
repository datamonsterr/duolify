import { useEffect, useState } from "react";

let overrideFlag: boolean | null = null;

export function setLessonTestTracerEnabledForTest(
  enabled: boolean | null,
): void {
  overrideFlag = enabled;
}

export function isLessonTestTracerEnabled(): boolean {
  if (overrideFlag !== null) {
    return overrideFlag;
  }
  const envVal = import.meta.env.VITE_LESSON_TEST_TRACER_ENABLED;
  if (envVal === "true") return true;
  if (envVal === "false") return false;
  if (
    typeof window !== "undefined" &&
    (window as unknown as { __LESSON_TEST_TRACER_ENABLED__?: boolean })
      .__LESSON_TEST_TRACER_ENABLED__ !== undefined
  ) {
    return Boolean(
      (window as unknown as { __LESSON_TEST_TRACER_ENABLED__?: boolean })
        .__LESSON_TEST_TRACER_ENABLED__,
    );
  }
  // ADR 0017: on by default; only an explicit "false" disables it.
  return true;
}

export async function fetchLessonTestTracerEnabled(): Promise<boolean> {
  if (overrideFlag !== null) return overrideFlag;
  try {
    const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
    const res = await fetch(`${base}/v1/features`);
    if (res.ok) {
      const data = (await res.json()) as {
        lesson_test_tracer_enabled?: boolean;
      };
      if (typeof data.lesson_test_tracer_enabled === "boolean") {
        if (typeof window !== "undefined") {
          (
            window as unknown as { __LESSON_TEST_TRACER_ENABLED__?: boolean }
          ).__LESSON_TEST_TRACER_ENABLED__ = data.lesson_test_tracer_enabled;
        }
        return data.lesson_test_tracer_enabled;
      }
    }
  } catch {
    // network fallback
  }
  return isLessonTestTracerEnabled();
}

export function useLessonTestTracerEnabled(): boolean {
  const [enabled, setEnabled] = useState(isLessonTestTracerEnabled());

  useEffect(() => {
    let active = true;
    fetchLessonTestTracerEnabled().then((val) => {
      if (active) setEnabled(val);
    });
    return () => {
      active = false;
    };
  }, []);

  return enabled;
}

let marketplaceFlag: Promise<boolean> | null = null;

/** The Marketplace release flag (E15-07). Off unless the API says otherwise; failures stay off. */
export function fetchMarketplaceEnabled(): Promise<boolean> {
  marketplaceFlag ??= (async () => {
    try {
      const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
      const res = await fetch(`${base}/v1/features`);
      if (!res.ok) return false;
      const data = (await res.json()) as { marketplace_enabled?: unknown };
      return data.marketplace_enabled === true;
    } catch {
      marketplaceFlag = null; // retry on the next mount
      return false;
    }
  })();
  return marketplaceFlag;
}

export function useMarketplaceEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    fetchMarketplaceEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

let chatEdgeFlag: Promise<boolean> | null = null;

export function isChatEdgeEnabled(): boolean {
  if (
    typeof window !== "undefined" &&
    (window as unknown as { __CHAT_EDGE_ENABLED__?: boolean })
      .__CHAT_EDGE_ENABLED__ !== undefined
  ) {
    return Boolean(
      (window as unknown as { __CHAT_EDGE_ENABLED__?: boolean })
        .__CHAT_EDGE_ENABLED__,
    );
  }
  const envVal = import.meta.env.VITE_CHAT_EDGE_ENABLED;
  if (envVal === "true") return true;
  // Default is false (off)
  return false;
}

export function fetchChatEdgeEnabled(): Promise<boolean> {
  chatEdgeFlag ??= (async () => {
    try {
      const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
      const res = await fetch(`${base}/v1/features`);
      if (!res.ok) return false;
      const data = (await res.json()) as { chat_edge_enabled?: unknown };
      const enabled = data.chat_edge_enabled === true;
      if (typeof window !== "undefined") {
        (
          window as unknown as { __CHAT_EDGE_ENABLED__?: boolean }
        ).__CHAT_EDGE_ENABLED__ = enabled;
      }
      return enabled;
    } catch {
      chatEdgeFlag = null;
      return false;
    }
  })();
  return chatEdgeFlag;
}

export function useChatEdgeEnabled(): boolean {
  const [enabled, setEnabled] = useState(isChatEdgeEnabled());
  useEffect(() => {
    let active = true;
    fetchChatEdgeEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

let retentionReviewOverride: boolean | null = null;
let confidenceTapOverride: boolean | null = null;

export function setRetentionReviewEnabledForTest(
  enabled: boolean | null,
): void {
  retentionReviewOverride = enabled;
}

export function setConfidenceTapEnabledForTest(enabled: boolean | null): void {
  confidenceTapOverride = enabled;
}

function readBooleanFlag(
  overrideVal: boolean | null,
  envVal: string | undefined,
  windowKey: "__RETENTION_REVIEW__" | "__CONFIDENCE_TAP__",
): boolean {
  if (overrideVal !== null) return overrideVal;
  if (envVal === "true") return true;
  if (envVal === "false") return false;
  if (typeof window !== "undefined") {
    const winVal = (window as unknown as Record<string, unknown>)[windowKey];
    if (typeof winVal === "boolean") return winVal;
  }
  // Release flags fail closed: off until the API says otherwise.
  return false;
}

async function fetchRetentionFlags(): Promise<{
  retentionReview: boolean;
  confidenceTap: boolean;
}> {
  try {
    const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
    const res = await fetch(`${base}/v1/features`);
    if (res.ok) {
      const data = (await res.json()) as {
        retention_review?: unknown;
        confidence_tap?: unknown;
      };
      if (typeof window !== "undefined") {
        const w = window as unknown as Record<string, unknown>;
        if (typeof data.retention_review === "boolean") {
          w.__RETENTION_REVIEW__ = data.retention_review;
        }
        if (typeof data.confidence_tap === "boolean") {
          w.__CONFIDENCE_TAP__ = data.confidence_tap;
        }
      }
    }
  } catch {
    // Fetch failed: fall through to env or cached values, which default to off.
  }
  return {
    retentionReview: readBooleanFlag(
      retentionReviewOverride,
      import.meta.env.VITE_FEATURE_RETENTION_REVIEW,
      "__RETENTION_REVIEW__",
    ),
    confidenceTap: readBooleanFlag(
      confidenceTapOverride,
      import.meta.env.VITE_FEATURE_CONFIDENCE_TAP,
      "__CONFIDENCE_TAP__",
    ),
  };
}

function cachedFlag(
  overrideVal: boolean | null,
  windowKey: "__RETENTION_REVIEW__" | "__CONFIDENCE_TAP__",
): boolean | null {
  if (overrideVal !== null) return overrideVal;
  if (typeof window === "undefined") return null;
  const winVal = (window as unknown as Record<string, unknown>)[windowKey];
  return typeof winVal === "boolean" ? winVal : null;
}

/** Flag value plus whether the API (or an override) has answered yet; off until then. */
function useReleaseFlag(
  pick: (flags: {
    retentionReview: boolean;
    confidenceTap: boolean;
  }) => boolean,
  overrideVal: boolean | null,
  windowKey: "__RETENTION_REVIEW__" | "__CONFIDENCE_TAP__",
  envVal: string | undefined,
): { enabled: boolean; resolved: boolean } {
  const [state, setState] = useState<{ enabled: boolean; resolved: boolean }>(
    () => {
      const known = cachedFlag(overrideVal, windowKey);
      if (known !== null) return { enabled: known, resolved: true };
      if (envVal === "true") return { enabled: true, resolved: true };
      if (envVal === "false") return { enabled: false, resolved: true };
      return { enabled: false, resolved: false };
    },
  );
  useEffect(() => {
    if (overrideVal !== null) return;
    let active = true;
    void fetchRetentionFlags().then((flags) => {
      if (active) setState({ enabled: pick(flags), resolved: true });
    });
    return () => {
      active = false;
    };
  }, [overrideVal, pick]);
  return overrideVal !== null
    ? { enabled: overrideVal, resolved: true }
    : state;
}

const pickRetentionReview = (f: { retentionReview: boolean }) =>
  f.retentionReview;
const pickConfidenceTap = (f: { confidenceTap: boolean }) => f.confidenceTap;

/** Review flag with a `resolved` marker so callers can wait instead of flashing "unavailable". */
export function useRetentionReviewFlag(): {
  enabled: boolean;
  resolved: boolean;
} {
  return useReleaseFlag(
    pickRetentionReview,
    retentionReviewOverride,
    "__RETENTION_REVIEW__",
    import.meta.env.VITE_FEATURE_RETENTION_REVIEW,
  );
}

export function useRetentionReviewEnabled(): boolean {
  return useRetentionReviewFlag().enabled;
}

export function useConfidenceTapEnabled(): boolean {
  return useReleaseFlag(
    pickConfidenceTap,
    confidenceTapOverride,
    "__CONFIDENCE_TAP__",
    import.meta.env.VITE_FEATURE_CONFIDENCE_TAP,
  ).enabled;
}

let interactionCardsFlag: Promise<boolean | null> | null = null;

/**
 * KR-2 interaction cards flag. `null` when the API cannot be reached: the player then trusts the
 * manifest, which the API only fills while the flag is on (so cached Lessons keep working offline).
 */
export function fetchInteractionCardsEnabled(): Promise<boolean | null> {
  interactionCardsFlag ??= (async () => {
    try {
      const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
      const res = await fetch(`${base}/v1/features`);
      if (!res.ok) throw new Error("features unavailable");
      const data = (await res.json()) as {
        interaction_cards_enabled?: unknown;
      };
      return data.interaction_cards_enabled === true;
    } catch {
      interactionCardsFlag = null;
      return null;
    }
  })();
  return interactionCardsFlag;
}

export function resetInteractionCardsFlagForTest() {
  interactionCardsFlag = null;
}

export function useInteractionCardsEnabled(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    fetchInteractionCardsEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}
let lessonLengthFlag: Promise<boolean> | null = null;

/** The lesson length rollout flag. On unless the API says `false`; failures stay on. */
export function fetchLessonLengthEnabled(): Promise<boolean> {
  lessonLengthFlag ??= (async () => {
    try {
      const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
      const res = await fetch(`${base}/v1/features`);
      if (!res.ok) return true;
      const data = (await res.json()) as { lesson_length_enabled?: unknown };
      return data.lesson_length_enabled !== false;
    } catch {
      lessonLengthFlag = null;
      return true;
    }
  })();
  return lessonLengthFlag;
}

export function useLessonLengthEnabled(): boolean {
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    let active = true;
    fetchLessonLengthEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

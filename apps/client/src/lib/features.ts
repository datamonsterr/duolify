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
  return true;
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
    // network fallback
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

export function useRetentionReviewEnabled(): boolean {
  const [enabled, setEnabled] = useState(() =>
    readBooleanFlag(
      retentionReviewOverride,
      import.meta.env.VITE_FEATURE_RETENTION_REVIEW,
      "__RETENTION_REVIEW__",
    ),
  );
  useEffect(() => {
    if (retentionReviewOverride !== null) {
      return;
    }
    let active = true;
    void fetchRetentionFlags().then((flags) => {
      if (active) setEnabled(flags.retentionReview);
    });
    return () => {
      active = false;
    };
  }, []);
  return retentionReviewOverride ?? enabled;
}

export function useConfidenceTapEnabled(): boolean {
  const [enabled, setEnabled] = useState(() =>
    readBooleanFlag(
      confidenceTapOverride,
      import.meta.env.VITE_FEATURE_CONFIDENCE_TAP,
      "__CONFIDENCE_TAP__",
    ),
  );
  useEffect(() => {
    if (confidenceTapOverride !== null) {
      return;
    }
    let active = true;
    void fetchRetentionFlags().then((flags) => {
      if (active) setEnabled(flags.confidenceTap);
    });
    return () => {
      active = false;
    };
  }, []);
  return confidenceTapOverride ?? enabled;
}

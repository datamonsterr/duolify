import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchLessonTestTracerEnabled,
  isLessonTestTracerEnabled,
  setLessonTestTracerEnabledForTest,
} from "./features";
import { http, HttpResponse } from "msw";
import { server } from "../test/setup";

describe("isLessonTestTracerEnabled (ADR 0017)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    setLessonTestTracerEnabledForTest(null);
    delete (window as unknown as Record<string, unknown>)
      .__LESSON_TEST_TRACER_ENABLED__;
  });

  it("is enabled when nothing is configured", () => {
    vi.stubEnv("VITE_LESSON_TEST_TRACER_ENABLED", "");
    expect(isLessonTestTracerEnabled()).toBe(true);
  });

  it("is disabled by explicit VITE flag false", () => {
    vi.stubEnv("VITE_LESSON_TEST_TRACER_ENABLED", "false");
    expect(isLessonTestTracerEnabled()).toBe(false);
  });

  it("stays enabled for VITE flag true", () => {
    vi.stubEnv("VITE_LESSON_TEST_TRACER_ENABLED", "true");
    expect(isLessonTestTracerEnabled()).toBe(true);
  });

  it("honours the server-provided window flag set to false", () => {
    vi.stubEnv("VITE_LESSON_TEST_TRACER_ENABLED", "");
    (
      window as unknown as Record<string, unknown>
    ).__LESSON_TEST_TRACER_ENABLED__ = false;
    expect(isLessonTestTracerEnabled()).toBe(false);
  });

  it("resolves enabled from /v1/features with the VITE flag unset (web image)", async () => {
    vi.stubEnv("VITE_LESSON_TEST_TRACER_ENABLED", "");
    await expect(fetchLessonTestTracerEnabled()).resolves.toBe(true);
  });

  it("follows /v1/features when the server kill switch is off", async () => {
    vi.stubEnv("VITE_LESSON_TEST_TRACER_ENABLED", "");
    server.use(
      http.get("*/v1/features", () =>
        HttpResponse.json({ lesson_test_tracer_enabled: false }),
      ),
    );
    await expect(fetchLessonTestTracerEnabled()).resolves.toBe(false);
  });
});

describe("KR-3 release flags fail closed", () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__RETENTION_REVIEW__;
    delete (window as unknown as Record<string, unknown>).__CONFIDENCE_TAP__;
  });

  it("starts false before the API answers, with no override", async () => {
    const { renderHook, waitFor } = await import("@testing-library/react");
    const { useRetentionReviewEnabled, useConfidenceTapEnabled } =
      await import("./features");
    const review = renderHook(() => useRetentionReviewEnabled());
    const tap = renderHook(() => useConfidenceTapEnabled());
    expect(review.result.current).toBe(false);
    expect(tap.result.current).toBe(false);
    await waitFor(() => expect(review.result.current).toBe(true));
    await waitFor(() => expect(tap.result.current).toBe(true));
  });

  it("stays false when the features fetch fails", async () => {
    server.use(
      http.get("*/v1/features", () => new HttpResponse(null, { status: 500 })),
    );
    const { renderHook, act } = await import("@testing-library/react");
    const { useRetentionReviewEnabled, useConfidenceTapEnabled } =
      await import("./features");
    const review = renderHook(() => useRetentionReviewEnabled());
    const tap = renderHook(() => useConfidenceTapEnabled());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(review.result.current).toBe(false);
    expect(tap.result.current).toBe(false);
  });
});

import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureUiAnalytics } from "../../lib/analytics";
import { CourseLessonLength } from "./CourseLessonLength";
import { LessonEstimateChip } from "./LessonEstimateChip";
import {
  lengthFromBrief,
  narrationChangedEvent,
  notifyNarrationChanged,
} from "./lessonLength";

const posthog = vi.hoisted(() => ({
  capture: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
  init: vi.fn(),
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: posthog }));
const request = vi.hoisted(() => vi.fn());
vi.mock("../accounts/session", async (original) => ({
  ...(await original<typeof import("../accounts/session")>()),
  session: { request, current: () => null },
}));

const flag = vi.hoisted(() => ({ lengthEnabled: true }));
vi.mock("../../lib/features", () => ({
  useLessonLengthEnabled: () => flag.lengthEnabled,
}));

const learner = "11111111-1111-4111-8111-111111111111";
const prices: Record<string, number> = { short: 90, medium: 140, long: 200 };
const estimate = (length: string, narration = true) => ({
  lesson_length: length,
  narration,
  credits: prices[length] + (narration ? 50 : 0),
  content_credits: prices[length],
  narration_credits: narration ? 50 : 0,
  pricing_version: "usd-test",
});

beforeEach(() => {
  request.mockImplementation(async (path: string, method?: string) => {
    if (method === "PUT") return { lesson_length: "long" };
    const length = new URL(path, "http://x").searchParams.get("lesson_length");
    const course = /lesson-estimate/.test(path) && path.includes("/courses/");
    return { ...estimate(length ?? (course ? "short" : "medium")) };
  });
  configureUiAnalytics({
    learnerId: learner,
    platform: "web",
    appVersion: "0.1.0",
    enabled: true,
  });
});
afterEach(() => {
  flag.lengthEnabled = true;
  configureUiAnalytics(null);
  vi.clearAllMocks();
});

describe("lengthFromBrief", () => {
  it("maps the brief's lesson length text like the API does", () => {
    expect(lengthFromBrief("5 minutes")).toBe("short");
    expect(lengthFromBrief("10 minutes")).toBe("medium");
    expect(lengthFromBrief("15 minutes")).toBe("long");
    expect(lengthFromBrief("")).toBe("medium");
    expect(lengthFromBrief("Long")).toBe("long");
  });

  it.each([
    ["about 5 minutes", "short"],
    ["~5 min", "short"],
    ["around 10 minutes", "medium"],
    ["1 hour", "long"],
    ["1.5 hours", "long"],
    ["30 seconds", "short"],
    ["6 minutes", "short"],
    ["6,5 minutes", "medium"],
    ["7 minutes", "medium"],
    ["12 min", "medium"],
    ["12.01 minutes", "long"],
    ["13 minutes", "long"],
    ["20", "long"],
    ["whatever", "medium"],
    ["٥ دقائق", "short"],
    ["١٠ دقائق", "medium"],
    ["١٥ دقيقة", "long"],
    ["١ ساعة", "long"],
    ["٣٠ ثانية", "short"],
  ])("reads units and leading text: %s", (text, want) => {
    expect(lengthFromBrief(text)).toBe(want);
  });

  it("stays safe when no browser window exists", () => {
    vi.stubGlobal("window", undefined);
    expect(() => notifyNarrationChanged()).not.toThrow();
    vi.unstubAllGlobals();
  });
});

describe("LessonEstimateChip", () => {
  it("shows the Course estimate and reports it once without private text", async () => {
    const { rerender } = render(
      <LessonEstimateChip courseId="c1" surface="course_settings" />,
    );
    expect(
      await screen.findByText("About 140 credits per Lesson"),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledWith("/v1/courses/c1/lesson-estimate");
    rerender(<LessonEstimateChip courseId="c1" surface="course_settings" />);
    const shown = posthog.capture.mock.calls.filter(
      ([event]) => event === "lesson_estimate_shown",
    );
    expect(shown).toHaveLength(1);
    expect(shown[0][1]).toEqual({
      distinct_id: learner,
      platform: "web",
      app_version: "0.1.0",
      source: "client",
      course_id: "c1",
      lesson_length: "short",
      credits: 140,
      surface: "course_settings",
    });
  });

  it("asks for the brief's length before a Course exists and updates with it", async () => {
    const { rerender } = render(
      <LessonEstimateChip lessonLength="short" surface="preview" />,
    );
    expect(
      await screen.findByText("About 140 credits per Lesson"),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledWith(
      "/v1/lesson-estimate?lesson_length=short",
    );
    rerender(<LessonEstimateChip lessonLength="long" surface="preview" />);
    expect(
      await screen.findByText("About 250 credits per Lesson"),
    ).toBeTruthy();
    const surfaces = posthog.capture.mock.calls.map(([, p]) => p.surface);
    expect(surfaces).toEqual(["preview", "preview"]);
  });

  it("refetches when the narration setting changes", async () => {
    render(<LessonEstimateChip courseId="c1" surface="course_settings" />);
    await screen.findByText(/credits per Lesson/);
    expect(request).toHaveBeenCalledTimes(1);
    request.mockImplementation(async () => estimate("short", false));
    notifyNarrationChanged();
    expect(await screen.findByText("About 90 credits per Lesson")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("refetches after a narration change event is dispatched", async () => {
    const changed = vi.fn();
    window.addEventListener(narrationChangedEvent, changed);
    render(<LessonEstimateChip courseId="c1" surface="course_settings" />);
    await screen.findByText("About 140 credits per Lesson");

    request.mockImplementation(async () => estimate("short", false));
    notifyNarrationChanged();

    expect(changed).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("About 90 credits per Lesson")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
    window.removeEventListener(narrationChangedEvent, changed);
  });

  it("is a credit badge that does not announce every refetch", async () => {
    render(<LessonEstimateChip courseId="c1" surface="course_settings" />);
    const chip = await screen.findByText(/credits per Lesson/);
    expect(chip.className).toContain("badge-credit");
    expect(chip.getAttribute("role")).toBeNull();
  });

  it("renders nothing when the estimate is unavailable", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    render(<LessonEstimateChip courseId="c1" surface="outline_confirm" />);
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(screen.queryByText(/credits per Lesson/)).toBeNull();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it("does not emit when the learner opted out", async () => {
    configureUiAnalytics({
      learnerId: learner,
      platform: "web",
      appVersion: "0.1.0",
      enabled: false,
    });
    render(<LessonEstimateChip courseId="c1" surface="course_settings" />);
    expect(await screen.findByText(/credits per Lesson/)).toBeTruthy();
    expect(posthog.capture).not.toHaveBeenCalled();
  });
});

describe("CourseLessonLength", () => {
  it("changes the length in Course settings and the estimate follows", async () => {
    const onChanged = vi.fn();
    render(
      <CourseLessonLength
        courseId="c1"
        lessonLength="short"
        onChanged={onChanged}
      />,
    );
    const group = screen.getByRole("group", { name: "Lesson length" });
    expect(group.getAttribute("role")).toBeNull();
    expect(group.getAttribute("aria-label")).toBeNull();
    const short = screen.getByRole("radio", {
      name: /Short/,
    }) as HTMLInputElement;
    expect(short.checked).toBe(true);
    expect(
      await screen.findByText("About 140 credits per Lesson"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Long/ }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "/v1/courses/c1/lesson-length",
        "PUT",
        { lesson_length: "long" },
      ),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith("long"));
    expect(
      (screen.getByRole("radio", { name: /Long/ }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("moves the radio at once and shows the old one again with an error when saving fails", async () => {
    let fail!: (e: Error) => void;
    request.mockImplementation((_path: string, method?: string) =>
      method === "PUT"
        ? new Promise((_, reject) => (fail = reject))
        : Promise.resolve(estimate("short")),
    );
    render(<CourseLessonLength courseId="c1" lessonLength="short" />);
    fireEvent.click(screen.getByRole("radio", { name: /Long/ }));
    expect(
      (screen.getByRole("radio", { name: /Long/ }) as HTMLInputElement).checked,
    ).toBe(true);
    fail(new Error("nope"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(
      (screen.getByRole("radio", { name: /Short/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it("hides the length control but keeps the estimate when the rollout flag is off", async () => {
    flag.lengthEnabled = false;
    render(<CourseLessonLength courseId="c1" lessonLength="short" />);
    expect(screen.queryByRole("radio")).toBeNull();
    expect(await screen.findByText(/credits per Lesson/)).toBeTruthy();
  });

  it("keeps the previous length and says so when saving fails", async () => {
    request.mockImplementation(async (_path: string, method?: string) => {
      if (method === "PUT") throw new Error("nope");
      return estimate("short");
    });
    render(<CourseLessonLength courseId="c1" lessonLength="short" />);
    fireEvent.click(screen.getByRole("radio", { name: /Long/ }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(
      (screen.getByRole("radio", { name: /Short/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
  });
});

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PreviewPanel } from "./PreviewPanel";
import type { PreviewListItem, PreviewState, PreviewVersion } from "./preview";
import { slideIndexAt, slideStartAt } from "./preview";
import { builderCopy } from "./messages";
import { planCardCopy } from "./plan-card-messages";

const version = (id: string, n: number, word: string): PreviewVersion => ({
  version_id: id,
  version_number: n,
  course_id: "c",
  plan_revision: 1,
  slide_count: 3,
  duration_ms: 9000,
  manifest_ref: `previews/${id}`,
  slides: [1, 2, 3].map((i) => ({
    slide_id: `s${i}`,
    html: `<p>${word}${i}</p>`,
    duration_ms: 3000,
    narration: `${word} narration ${i}`,
  })),
});
const list: PreviewListItem[] = [1, 2].map((n) => ({
  version_id: `v-${n}`,
  version_number: n,
  base_version_id: n === 1 ? null : "v-1",
  plan_revision: 1,
  stale: false,
  slide_count: 3,
  duration_ms: 9000,
}));
const ready = (v: PreviewVersion): PreviewState => ({
  status: "ready",
  version: v,
});

afterEach(cleanup);

it("switch_version_resets_playback", () => {
  const onSelect = vi.fn();
  const panel = (state: PreviewState, selected: string) => (
    <PreviewPanel
      state={state}
      versions={list}
      selectedId={selected}
      onSelect={onSelect}
    />
  );
  const { rerender } = render(panel(ready(version("v-1", 1, "One")), "v-1"));
  fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  fireEvent.click(screen.getByRole("button", { name: "Next slide" }));
  expect(screen.getByText("Slide 3 of 3")).toBeInTheDocument();
  expect(screen.getByText("One narration 3")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "v2" }));
  expect(onSelect).toHaveBeenCalledWith("v-2");
  rerender(panel({ status: "loading" }, "v-2"));
  rerender(panel(ready(version("v-2", 2, "Two")), "v-2"));
  // The new manifest starts from its first slide, paused.
  expect(screen.getByText("Slide 1 of 3")).toBeInTheDocument();
  expect(screen.getByText("Two narration 1")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Play preview" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  // Back to v1 also restarts, even though it was at slide 3 before.
  rerender(panel(ready(version("v-1", 1, "One")), "v-1"));
  expect(screen.getByText("Slide 1 of 3")).toBeInTheDocument();
});

it("plays slide by slide on the clock", () => {
  vi.useFakeTimers();
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    render(
      <PreviewPanel
        state={ready(version("v-1", 1, "One"))}
        versions={[list[0]]}
        selectedId="v-1"
        onSelect={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
    now = 4500;
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByText("Slide 2 of 3")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});

it("shows See v1 on a later version and hides the switch for a single version", () => {
  const onSelect = vi.fn();
  render(
    <PreviewPanel
      state={ready(version("v-2", 2, "Two"))}
      versions={list}
      selectedId="v-2"
      onSelect={onSelect}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "See v1" }));
  expect(onSelect).toHaveBeenCalledWith("v-1");
  cleanup();
  render(
    <PreviewPanel
      state={ready(version("v-1", 1, "One"))}
      versions={[list[0]]}
      selectedId="v-1"
      onSelect={onSelect}
    />,
  );
  expect(screen.queryByRole("group", { name: "Version" })).toBeNull();
  expect(screen.queryByRole("button", { name: "See v1" })).toBeNull();
});

it("titles the panel with lesson 1 of the plan outline, else Lesson 1 preview", () => {
  const props = {
    state: ready(version("v-1", 1, "One")),
    versions: [list[0]],
    selectedId: "v-1",
    onSelect: vi.fn(),
  };
  const { rerender } = render(<PreviewPanel {...props} lessonTitle="Stars" />);
  expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(
    "Lesson 1 · Stars",
  );
  rerender(<PreviewPanel {...props} />);
  expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(
    "Lesson 1 preview",
  );
});

it("maps time to a slide and back", () => {
  const slides = [{ duration_ms: 100 }, { duration_ms: 200 }];
  expect(slideIndexAt(slides, 0)).toBe(0);
  expect(slideIndexAt(slides, 100)).toBe(1);
  expect(slideIndexAt(slides, 300)).toBe(1);
  expect(slideStartAt(slides, 1)).toBe(100);
});

it("renders the guide line as a bubble on the dark stage, inside the sandbox frame", () => {
  const v = version("v-1", 1, "One");
  v.slides[0].segments = [
    {
      speaker_key: "g",
      speaker_label: "Biscuit",
      text: "Hello there",
      start_ms: 0,
    },
  ] as never;
  const { container } = render(
    <PreviewPanel
      state={ready(v)}
      versions={[list[0]]}
      selectedId="v-1"
      onSelect={() => {}}
    />,
  );
  const stage = container.querySelector(".preview-stage");
  expect(stage).not.toBeNull();
  expect(stage?.querySelector("iframe")?.getAttribute("sandbox")).toBe(
    "allow-scripts",
  );
  const bubble = stage?.querySelector(".preview-slide-narration p");
  expect(bubble).toHaveTextContent("Biscuit Hello there");
  expect(bubble?.querySelector(".preview-face")).toHaveTextContent("B");
});

it("uses singular counts for one day, unit and lesson", () => {
  expect(builderCopy.daysPerWeek(1)).toBe("1 day/week");
  expect(builderCopy.daysPerWeek(3)).toBe("3 days/week");
  expect(planCardCopy.unitsCount(1)).toBe("1 unit");
  expect(planCardCopy.unitsCount(2)).toBe("2 units");
  expect(planCardCopy.lessonsCount(1)).toBe("1 lesson");
});

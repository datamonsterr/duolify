import {
  cleanup,
  render,
  screen,
  fireEvent,
  act,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BlockRenderer } from "./BlockRenderer";
import { turns } from "./fixtures";
afterEach(cleanup);
it("rich_text_rejects_html", () => {
  for (const markdown of [
    "<img src=x onerror=alert(1)>",
    "[run](javascript:alert(1))",
    "<script>alert(1)</script>",
  ]) {
    const turn = structuredClone(turns[0]);
    turn.blocks[0].payload = { markdown };
    const view = render(<BlockRenderer turn={turn} />);
    expect(view.container.querySelector("img, script, a")).toBeNull();
    expect(screen.getByText("This response needs an update.")).toBeVisible();
    view.unmount();
  }
});
it("unknown_block_fallback", () => {
  const onAction = vi.fn();
  const turn = structuredClone(turns[1]);
  const unknown = { ...turn, blocks: [{ ...turn.blocks[0], type: "unknown" }] };
  render(<BlockRenderer turn={unknown} onAction={onAction} />);
  expect(screen.queryByRole("button")).toBeNull();
  expect(onAction).not.toHaveBeenCalled();
});
it("answered_block_renders_receipt", () => {
  const onAction = vi.fn();
  render(<BlockRenderer turn={turns[5]} onAction={onAction} />);
  expect(screen.getByText("Answered")).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(onAction).toHaveBeenCalledWith(
    turns[5].blocks[0].actions[0],
    undefined,
  );
});
it("renders the safe markdown subset without HTML parsing", () => {
  const turn = structuredClone(turns[0]);
  turn.blocks[0].payload = {
    markdown: "# Heading\nA **bold** `code`.\n- First\n- Second",
  };
  const { container } = render(<BlockRenderer turn={turn} />);
  expect(screen.getByRole("heading")).toHaveTextContent("Heading");
  expect(container.querySelector("strong")).toHaveTextContent("bold");
  expect(container.querySelector("code")).toHaveTextContent("code");
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

it("rejects unknown actions without exposing a control", () => {
  const turn = structuredClone(turns[1]);
  const unsafe = {
    ...turn,
    blocks: [
      {
        ...turn.blocks[0],
        actions: [{ ...turn.blocks[0].actions[0], kind: "spend" }],
      },
    ],
  };
  render(<BlockRenderer turn={unsafe} onAction={vi.fn()} />);
  expect(screen.queryByRole("button")).toBeNull();
});
it.each([null, 0])(
  "unknown or empty progress stays indeterminate (%s)",
  (total) => {
    const turn = structuredClone(turns[7]);
    if (turn.blocks[0].type === "progress.live") {
      turn.blocks[0].payload.total_count = total;
      turn.blocks[0].payload.completed_count = 0;
    }
    render(<BlockRenderer turn={turn} />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute(
      "aria-valuenow",
    );
  },
);
it("retry becomes available after the server wait", () => {
  vi.useFakeTimers();
  try {
    const turn = structuredClone(turns[11]);
    const block = turn.blocks[0];
    if (block.type !== "status.error") throw new Error("fixture");
    block.payload.retry_after_seconds = 1;
    block.payload.retry_action_id = "retry";
    block.actions = [
      {
        action_id: "retry",
        kind: "retry_plan",
        expected_session_revision: 7,
        target_ids: [],
      },
    ];
    render(<BlockRenderer turn={turn} onAction={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  } finally {
    vi.useRealTimers();
  }
});

it("retry uses its referenced action even when another action has the same kind", () => {
  const turn = structuredClone(turns[11]);
  const block = turn.blocks[0];
  if (block.type !== "status.error") throw new Error("fixture");
  block.payload.retry_action_id = "correct";
  block.actions = ["other", "correct"].map((action_id) => ({
    action_id,
    kind: "retry_plan",
    expected_session_revision: 7,
    target_ids: [],
  }));
  const onAction = vi.fn();
  render(<BlockRenderer turn={turn} onAction={onAction} />);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onAction).toHaveBeenCalledWith(block.actions[1], undefined);
});

it("the approved build reads Building lessons N of M with Stop, then the finished receipt", () => {
  const turn = structuredClone(turns[7]);
  const block = turn.blocks[0];
  if (block.type !== "progress.live") throw new Error("fixture");
  block.payload.step_id = "build_lessons";
  block.payload.completed_count = 2;
  block.payload.total_count = 5;
  block.payload.can_stop = true;
  const onAction = vi.fn();
  const view = render(<BlockRenderer turn={turn} onAction={onAction} />);
  expect(screen.getByText("Building lessons 2 of 5")).toBeVisible();
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(onAction).toHaveBeenCalled();
  view.unmount();
  block.payload.completed_count = 5;
  block.payload.can_stop = false;
  block.actions = [];
  render(<BlockRenderer turn={turn} />);
  expect(screen.getByText("All lessons are built")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
});
it("insufficient credits links to the existing credits route", () => {
  const turn = structuredClone(turns[11]);
  const block = turn.blocks[0];
  if (block.type !== "status.error") throw new Error("fixture");
  block.payload.reason_code = "insufficient_credits";
  block.payload.retry_action_id = null;
  block.actions = [];
  render(<BlockRenderer turn={turn} onAction={vi.fn()} />);
  expect(screen.getByText("You need more credits to approve.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Add credits" })).toHaveAttribute(
    "href",
    "/credits",
  );
});

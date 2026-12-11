import {
  render,
  screen,
  fireEvent,
  cleanup,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BlockRenderer } from "./BlockRenderer";
import { turns } from "./fixtures";
afterEach(cleanup);
it("dispatches all thirteen validated blocks", () => {
  for (const turn of turns) {
    const { container, unmount } = render(
      <BlockRenderer turn={turn} onAction={vi.fn()} />,
    );
    expect(
      container.querySelector(`[data-block-type="${turn.blocks[0].type}"]`),
    ).not.toBeNull();
    unmount();
  }
});
it("submits single immediately and Other only after text confirmation", () => {
  const onAction = vi.fn();
  render(<BlockRenderer turn={turns[1]} onAction={onAction} />);
  const block = turns[1].blocks[0];
  if (block.type !== "ask.single") throw new Error("fixture");
  fireEvent.click(
    screen.getByRole("button", { name: block.payload.options[0].label }),
  );
  expect(onAction).toHaveBeenCalledWith(
    block.actions[0],
    block.payload.options[0].id,
  );
  onAction.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Other" }));
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "My own reason" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onAction).toHaveBeenCalledWith(block.actions[0], {
    other: "My own reason",
  });
});
it("multi selection has checks and count, and respects bounds", () => {
  const onAction = vi.fn();
  render(<BlockRenderer turn={turns[2]} onAction={onAction} />);
  const block = turns[2].blocks[0];
  if (block.type !== "ask.multi") throw new Error("fixture");
  const option = block.payload.options.find(
    (o) => !block.payload.selected_ids.includes(o.id),
  )!;
  const chip = screen.getByRole("button", { name: option.label });
  fireEvent.click(chip);
  expect(chip).toHaveAttribute("aria-pressed", "true");
  expect(chip.querySelector("svg")).not.toBeNull();
  expect(onAction).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Continue ·/ }));
  expect(onAction).toHaveBeenCalledWith(
    block.actions[0],
    expect.arrayContaining([option.id]),
  );
});
it("plan expands and progress sends only the authorized Stop action", () => {
  const onAction = vi.fn();
  const measured = structuredClone(turns[7]);
  if (measured.blocks[0].type === "progress.live")
    measured.blocks[0].payload.total_count = 3;
  render(
    <>
      <BlockRenderer turn={turns[6]} />
      <BlockRenderer turn={measured} onAction={onAction} />
    </>,
  );
  const why = screen.getByRole("button", { name: "Why this plan" });
  fireEvent.click(why);
  expect(why).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(onAction).toHaveBeenCalledWith(
    turns[7].blocks[0].actions[0],
    undefined,
  );
});
it("receipt Edit, preview and retry preserve exact action identities", () => {
  for (const [index, label] of [
    [5, "Edit"],
    [9, "Open preview"],
    [11, "Try again"],
  ] as const) {
    const onAction = vi.fn();
    const turn = structuredClone(turns[index]);
    if (turn.blocks[0].type === "status.error") {
      turn.blocks[0].payload.retry_action_id = "retry";
      turn.blocks[0].actions = [
        {
          action_id: "retry",
          kind: "retry_plan",
          expected_session_revision: 7,
          target_ids: [],
        },
      ];
    }
    const view = render(<BlockRenderer turn={turn} onAction={onAction} />);
    fireEvent.click(
      within(view.container).getByRole("button", { name: label }),
    );
    expect(onAction).toHaveBeenCalledWith(turn.blocks[0].actions[0], undefined);
    view.unmount();
  }
});

it("scale bounds and segmented values use authorized answer actions", () => {
  const onAction = vi.fn();
  const turn = structuredClone(turns[3]);
  const block = turn.blocks[0];
  if (block.type !== "ask.scale") throw new Error("fixture");
  block.payload.value = 1;
  const view = render(<BlockRenderer turn={turn} onAction={onAction} />);
  expect(screen.getByRole("button", { name: "Fewer days" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "More days" }));
  expect(onAction).toHaveBeenCalledWith(block.actions[0], 2);
  block.payload = {
    checkpoint_id: "cp-schedule",
    field: "lesson_length",
    value: "5",
    choices: ["3", "5", "10"],
    estimate_count: 14,
    estimate_policy_version: "schedule-v1",
  };
  view.rerender(<BlockRenderer turn={turn} onAction={onAction} />);
  expect(screen.getByRole("button", { name: "5 min" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "10 min" }));
  expect(onAction).toHaveBeenLastCalledWith(block.actions[0], "10");
});
it("character Create one opens the inline slot on demand and None selects null", () => {
  const turn = structuredClone(turns[4]);
  const block = turn.blocks[0];
  if (block.type !== "ask.character") throw new Error("fixture");
  const create = {
    action_id: "create-guide",
    kind: "create_character" as const,
    expected_session_revision: 7,
    target_ids: [block.payload.checkpoint_id],
  };
  block.actions.push(create);
  const onAction = vi.fn();
  render(
    <BlockRenderer
      turn={turn}
      onAction={onAction}
      renderCreateCharacter={(close) => (
        <button onClick={close}>Cancel creation</button>
      )}
    />,
  );
  expect(screen.queryByRole("button", { name: "Cancel creation" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Create one/ }));
  expect(onAction).toHaveBeenCalledWith(create, undefined);
  fireEvent.click(screen.getByRole("button", { name: "Cancel creation" }));
  expect(screen.queryByRole("button", { name: "Cancel creation" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /No character/ }));
  expect(onAction).toHaveBeenLastCalledWith(block.actions[0], null);
});
it("approval requires a click and uses the quote amount", () => {
  const onAction = vi.fn();
  render(<BlockRenderer turn={turns[8]} onAction={onAction} />);
  expect(onAction).not.toHaveBeenCalled();
  expect(screen.getByText(/Up to 55 credits/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(onAction).toHaveBeenCalledWith(
    turns[8].blocks[0].actions[0],
    undefined,
  );
});
it("removes controls when an answered turn becomes a receipt", () => {
  const onAction = vi.fn();
  const view = render(<BlockRenderer turn={turns[1]} onAction={onAction} />);
  expect(screen.getByRole("button", { name: "Other" })).toBeVisible();
  view.rerender(<BlockRenderer turn={turns[5]} onAction={onAction} />);
  expect(screen.queryByRole("button", { name: "Other" })).toBeNull();
  expect(screen.getByText("Answered")).toBeVisible();
});

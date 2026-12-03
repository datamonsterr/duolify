import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlanCard } from "./PlanCard";
import { planBlock } from "./plan_card_fixtures";

afterEach(cleanup);
const show = (props: Partial<Parameters<typeof PlanCard>[0]> = {}) => {
  const onAction = vi.fn();
  render(
    <PlanCard
      block={planBlock()}
      stale={false}
      created={false}
      onAction={onAction}
      {...props}
    />,
  );
  return onAction;
};

it("fresh plan: Create is enabled, costs nothing and dispatches create_course", () => {
  const onAction = show();
  expect(
    screen.getByText(/Free\. You are charged only when you approve/),
  ).toBeInTheDocument();
  expect(screen.queryByText(/55/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create course" }));
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "create_course", target_ids: ["plan-1"] }),
  );
});
it("stale plan: Create is disabled and Change details still works", () => {
  const onAction = show({ stale: true });
  expect(screen.getByRole("button", { name: "Create course" })).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent(/details changed/);
  fireEvent.click(screen.getByRole("button", { name: "Change details" }));
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "change_details" }),
  );
});
it("a busy Create is disabled while the course is being saved", () => {
  show({ busy: true });
  expect(
    screen.getByRole("button", { name: "Creating your course" }),
  ).toBeDisabled();
});
it("Why this plan toggles at most three bullets", () => {
  show();
  const why = screen.getByRole("button", { name: "Why this plan" });
  expect(why).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(why);
  expect(why).toHaveAttribute("aria-expanded", "true");
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
});
it("shows the design's five steps with the 1 of 5 done chip", () => {
  show();
  expect(screen.getByText("1 of 5 done")).toBeInTheDocument();
  expect(screen.getByText("3 units · 14 lessons")).toBeInTheDocument();
  for (const label of [
    "Draft outline",
    "Create course",
    "Write lesson 1 preview",
    "Review with you",
    "Build remaining lessons",
  ])
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  expect(screen.getAllByText("Done")).toHaveLength(1);
});

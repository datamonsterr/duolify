import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CourseCard } from "./CourseCard";

it("puts current progress before the description and offers a secondary removal control", () => {
  render(
    <CourseCard
      current
      course={{
        id: "sky",
        title: "Night sky",
        description: "Find the moon",
        progress: { lessons_total: 4, lessons_done: 1, current: null },
      }}
      onRemove={vi.fn()}
    />,
  );
  const progress = screen.getByRole("progressbar", { name: /Night sky/ });
  expect(progress).toHaveAttribute("value", "1");
  expect(
    progress.compareDocumentPosition(screen.getByText("Find the moon")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Remove course Night sky" }),
  ).toHaveClass("duo-button", "secondary");
  expect(screen.getByText("Current")).toBeVisible();
});

it("renders an unavailable tile without a course link or progress bar", () => {
  render(
    <CourseCard
      course={{
        id: "sky",
        title: "Night sky",
        description: "Find the moon",
        availability: "unavailable",
        progress: { lessons_total: 4, lessons_done: 1, current: null },
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Night sky" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Night sky" })).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

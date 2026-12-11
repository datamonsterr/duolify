import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { parse } from "postcss";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { Button } from "../Button";
import { atMostOnePrimary } from "../humanFactors";
import {
  ActionBar,
  Cluster,
  PageHeader,
  Stack,
  type ActionBarProps,
  type LayoutGap,
} from ".";

const css = () => readFileSync(join(__dirname, "layout.css"), "utf8");

function phoneRule(selector: string) {
  const phone = parse(css()).nodes.find(
    (node) =>
      node.type === "atrule" &&
      node.name === "media" &&
      node.params === "(width < 48rem)",
  );
  if (phone?.type !== "atrule") return undefined;
  return phone.nodes
    ?.find((node) => node.type === "rule" && node.selector === selector)
    ?.toString();
}

describe("Stack", () => {
  it("renders the chosen semantic element and forwards its attributes", () => {
    render(
      <Stack as="ul" gap={16} aria-label="Lessons">
        <li>Introduction</li>
      </Stack>,
    );
    const list = screen.getByRole("list", { name: "Lessons" });
    expect(list).toHaveClass("layout-stack", "layout-gap-16");
    expect(within(list).getByRole("listitem")).toHaveTextContent(
      "Introduction",
    );
    expect(css()).toMatch(/\.layout-stack\s*\{[^}]*flex-direction:\s*column/);
  });

  it("maps every supported gap to its matching design token", () => {
    const gaps = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16] as const;
    expectTypeOf<LayoutGap>().toEqualTypeOf<(typeof gaps)[number]>();
    for (const gap of gaps) {
      expect(css()).toMatch(
        new RegExp(
          `\\.layout-gap-${gap}\\s*\\{[^}]*gap:\\s*var\\(--space-${gap}\\)`,
        ),
      );
    }
  });
});

describe("Cluster", () => {
  it("wraps a labelled horizontal group with token spacing and defined alignment", () => {
    render(
      <Cluster
        role="group"
        aria-label="Filters"
        gap={4}
        justify="between"
        align="baseline"
      >
        <Button variant="secondary">Active</Button>
      </Cluster>,
    );
    expect(screen.getByRole("group", { name: "Filters" })).toHaveClass(
      "layout-cluster",
      "layout-gap-4",
      "layout-justify-between",
      "layout-align-baseline",
    );
    expect(css()).toMatch(/\.layout-cluster\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css()).toMatch(
      /\.layout-justify-between\s*\{[^}]*justify-content:\s*space-between/,
    );
    expect(css()).toMatch(
      /\.layout-align-baseline\s*\{[^}]*align-items:\s*baseline/,
    );
  });
});

describe("ActionBar", () => {
  it("keeps visual and keyboard order with the primary right-most on desktop and last on phones", () => {
    render(
      <ActionBar
        aria-label="Course actions"
        primary={<Button>Save</Button>}
        secondary={[
          <Button key="cancel" variant="secondary">
            Cancel
          </Button>,
          <Button key="preview" variant="quiet">
            Preview
          </Button>,
        ]}
      />,
    );
    const bar = screen.getByRole("group", { name: "Course actions" });
    expect(bar).toHaveClass("layout-action-bar");
    expect(bar.querySelector("details")).toBeNull();
    expect(
      within(bar)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Cancel", "Preview", "Save"]);
    expect(bar.lastElementChild).toBe(
      screen.getByRole("button", { name: "Save" }),
    );
    expect(css()).toMatch(
      /\.layout-action-bar\s*\{[^}]*justify-content:\s*flex-end/,
    );
    const phone = phoneRule(".layout-action-bar");
    expect(phone).toMatch(/flex-direction:\s*column/);
    expect(phone).toMatch(/align-items:\s*stretch/);
    expect(css()).not.toMatch(/\border\s*:/);
    expect(atMostOnePrimary(bar)).toBe(true);
  });

  it("renders secondaries and overflow without a primary and without warning", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(
      <ActionBar
        aria-label="Note actions"
        secondary={[
          <Button key="export" variant="secondary">
            Export
          </Button>,
        ]}
        overflow={[
          <button key="delete" type="button">
            Delete
          </button>,
        ]}
      />,
    );
    const bar = screen.getByRole("group", { name: "Note actions" });
    expect(bar.querySelector(".duo-button.primary")).toBeNull();
    expect(
      within(bar)
        .getAllByRole("button")
        .map((button) => button.textContent || button.ariaLabel),
    ).toEqual(["Export", "More"]);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("discloses excess secondaries and explicit overflow in order", () => {
    const archive = vi.fn();
    render(
      <ActionBar
        aria-label="Course actions"
        overflowLabel="More course actions"
        primary={<Button>Save</Button>}
        secondary={[
          <Button key="cancel" variant="secondary">
            Cancel
          </Button>,
          <Button key="preview" variant="secondary">
            Preview
          </Button>,
          <Button key="archive" variant="secondary" onClick={archive}>
            Archive
          </Button>,
        ]}
        overflow={[
          <a key="help" href="#help">
            Help
          </a>,
        ]}
      />,
    );
    const bar = screen.getByRole("group", { name: "Course actions" });
    const trigger = within(bar).getByRole("button", {
      name: "More course actions",
    });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(
      within(bar).getByRole("button", { name: "Cancel" }).closest("details"),
    ).toBeNull();
    expect(
      within(bar).getByRole("button", { name: "Preview" }).closest("details"),
    ).toBeNull();
    expect(bar.lastElementChild).toBe(
      screen.getByRole("button", { name: "Save" }),
    );

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const menu = within(bar).getByRole("menu", {
      name: "More course actions",
    });
    expect(trigger).toHaveAttribute("aria-controls", menu.id);
    expect([...menu.children].map((control) => control.textContent)).toEqual([
      "Archive",
      "Help",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Archive" }));
    expect(archive).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it.each([false, true])(
    "supports arrow keys, Home, End and Escape with mobile=%s",
    (mobile) => {
      vi.stubGlobal("matchMedia", () => ({
        matches: mobile,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      try {
        render(
          <ActionBar
            primary={<Button>Save</Button>}
            overflowLabel="More actions"
            overflow={[
              <Button key="archive" variant="quiet">
                Archive
              </Button>,
              <a key="help" href="#help">
                Help
              </a>,
            ]}
          />,
        );
        const trigger = screen.getByRole("button", { name: "More actions" });
        trigger.focus();
        fireEvent.keyDown(trigger, { key: "ArrowDown" });
        expect(!!screen.queryByRole("dialog")).toBe(mobile);
        const [first, last] = screen.getAllByRole("menuitem");
        expect(first).toHaveFocus();
        fireEvent.keyDown(first, { key: "ArrowUp" });
        expect(last).toHaveFocus();
        fireEvent.keyDown(last, { key: "ArrowDown" });
        expect(first).toHaveFocus();
        fireEvent.keyDown(first, { key: "End" });
        expect(last).toHaveFocus();
        fireEvent.keyDown(last, { key: "Home" });
        expect(first).toHaveFocus();
        fireEvent.keyDown(first, { key: "Escape" });
        expect(screen.queryByRole("menu")).toBeNull();
        expect(trigger).toHaveFocus();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("types the primary as a single element and warns for multiple primary controls", () => {
    expectTypeOf<React.JSX.Element[]>().not.toExtend<
      ActionBarProps["primary"]
    >();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const { container } = render(
        <ActionBar
          primary={<Button>Save</Button>}
          secondary={[<Button key="publish">Publish</Button>]}
        />,
      );
      expect(atMostOnePrimary(container)).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/ActionBar.*at most one primary/),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("warns if JSX passes something other than a primary Button into the primary slot", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      render(<ActionBar primary={<button>Save</button>} />);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/ActionBar.*primary Button/),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("PageHeader", () => {
  it("renders a page heading by default and omits absent slots", () => {
    const { container } = render(<PageHeader title="Courses" />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Courses" }),
    ).toBeInTheDocument();
    expect(container.querySelector(".layout-page-header__controls")).toBeNull();
  });

  it("supports an alternate heading level, eyebrow, description and two control slots", () => {
    const { container } = render(
      <PageHeader
        eyebrow="Library"
        title="Courses"
        level={2}
        description="Pick up where you left off."
        action={<Button>New course</Button>}
        overflow={<Button variant="quiet">More</Button>}
      />,
    );
    const banner = screen.getByRole("banner");
    expect(
      within(banner).getByRole("heading", { level: 2, name: "Courses" }),
    ).toBeInTheDocument();
    expect(within(banner).getByText("Library")).toBeInTheDocument();
    expect(
      within(banner).getByText("Pick up where you left off."),
    ).toBeInTheDocument();
    expect(
      within(banner)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["New course", "More"]);
    expect(atMostOnePrimary(container)).toBe(true);
  });

  it("top-aligns the desktop row and lets content shrink in a single phone column", () => {
    expect(css()).toMatch(
      /\.layout-page-header__row\s*\{[^}]*align-items:\s*start/,
    );
    expect(css()).toMatch(
      /\.layout-page-header__row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) fit-content\(50%\)/,
    );
    expect(phoneRule(".layout-page-header__row")).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/,
    );
  });
});

it("keeps action labels such as Preferences at their natural word width", () => {
  const wrapRules: string[] = [];
  parse(css()).walkDecls("overflow-wrap", (declaration) => {
    const rule = declaration.parent;
    if (rule?.type !== "rule") return;
    if (/(?:button|summary|\ba\b)/.test(rule.selector)) {
      expect(declaration.value, rule.selector).toBe("break-word");
      wrapRules.push(rule.selector);
    }
  });
  const selectors = wrapRules.join(", ");
  expect(selectors).toContain("button");
  expect(selectors).toMatch(/\ba\b/);
  expect(css()).toMatch(/> span\s*\{\s*min-inline-size:\s*0/);
});

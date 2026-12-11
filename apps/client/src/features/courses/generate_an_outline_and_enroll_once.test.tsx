import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CourseCreate } from "./CourseCreate";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { loadArabic } from "../design/localization/messages";
import { configureAnalytics } from "../../lib/analytics";

const { capture } = vi.hoisted(() => ({ capture: vi.fn() }));
vi.mock("../../lib/posthog", () => ({
  posthog: {
    capture,
    opt_in_capturing: vi.fn(),
    has_opted_out_capturing: () => false,
  },
}));

it("uses learner-safe terms, records quote availability once, and accepts check-in funding with final quote consent and keeps edits after failure", async () => {
  configureAnalytics({
    learnerId: "56d4e614-7665-4f14-b83e-8b5e9bed384a",
    platform: "web",
    optedOut: false,
  });
  const snapshot = {
    draft_id: "draft",
    revision: 7,
    content_hash: "hash",
    outline: [
      {
        id: "u",
        title: "Manual",
        lessons: [{ id: "l", title: "Added", goal: "Learn" }],
      },
    ],
  };
  const service = {
    quote: vi.fn().mockResolvedValue({
      id: "56d4e614-7665-4f14-b83e-8b5e9bed3855",
      effective_from: "2026-11-20T00:00:00Z",
      content_ceiling: 55,
      audio_ceiling: 0,
      pricing_version: "approved-fixture-001",
      expires_at: new Date(Date.now() + 60000).toISOString(),
    }),
    wallet: vi
      .fn()
      .mockResolvedValue({ purchased: 0, subscription: 0, check_in: 400 }),
    accept: vi.fn().mockResolvedValue({}),
    create: vi.fn().mockRejectedValue(new Error("Offline")),
    get: vi.fn(),
    watch: vi.fn(),
  };
  const { container } = render(
    <CourseCreate snapshot={snapshot} onBack={() => {}} service={service} />,
  );
  expect(service.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review creation cost" }));
  await screen.findByText(/Up to 55 credits/i, { selector: "h3" });
  const copy = container.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("details").forEach((details) => details.remove());
  expect(copy).not.toHaveTextContent(/\brevision\s+\d|→|approved-fixture-001/i);
  const details = container.querySelector("details")!;
  const summary = within(details).getByText("Pricing details");
  expect(details).not.toHaveAttribute("open");
  await waitFor(() => {
    expect(capture).toHaveBeenCalledWith(
      "action_quote_shown",
      expect.objectContaining({
        feature: "outline",
        pricing_version: "approved-fixture-001",
      }),
    );
    expect(capture).toHaveBeenCalledWith(
      "pricing_version_exposed",
      expect.objectContaining({
        surface: "quote",
        pricing_version: "approved-fixture-001",
      }),
    );
  });
  fireEvent.click(summary);
  expect(
    capture.mock.calls.filter(([event]) => event === "action_quote_shown"),
  ).toHaveLength(1);
  expect(
    capture.mock.calls.filter(([event]) => event === "pricing_version_exposed"),
  ).toHaveLength(1);
  expect(service.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Create outline.*55/ }));
  await waitFor(() =>
    expect(service.create).toHaveBeenCalledWith(
      snapshot,
      "56d4e614-7665-4f14-b83e-8b5e9bed3855",
    ),
  );
  expect(service.accept).toHaveBeenCalledWith(
    "56d4e614-7665-4f14-b83e-8b5e9bed3855",
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /edits stay saved/,
  );
});

it("localizes the Arabic outline creation review and controls", async () => {
  await loadArabic();
  render(
    <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
      <CourseCreate
        snapshot={{
          draft_id: "draft",
          revision: 1,
          content_hash: "hash",
          outline: [],
        }}
        onBack={() => {}}
        service={{
          quote: vi.fn(),
          wallet: vi.fn(),
          accept: vi.fn(),
          create: vi.fn(),
          get: vi.fn(),
          watch: vi.fn(),
        }}
      />
    </UiPreferencesProvider>,
  );
  expect(
    screen.getByRole("heading", { name: "أنشئ مخطط الدورة" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "راجع تكلفة الإنشاء" }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: "العودة إلى المخطط" }),
  ).toBeVisible();
});

it("selects the Arabic many plural for a 1,011 credit ceiling", async () => {
  await loadArabic();
  render(
    <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
      <CourseCreate
        snapshot={{
          draft_id: "draft",
          revision: 1,
          content_hash: "hash",
          outline: [],
        }}
        onBack={() => {}}
        service={{
          quote: vi.fn().mockResolvedValue({
            id: "q",
            content_ceiling: 1011,
            audio_ceiling: 0,
            pricing_version: "fixture",
            expires_at: new Date(Date.now() + 60000).toISOString(),
          }),
          wallet: vi
            .fn()
            .mockResolvedValue({ purchased: 2000, subscription: 0 }),
          accept: vi.fn(),
          create: vi.fn(),
          get: vi.fn(),
          watch: vi.fn(),
        }}
      />
    </UiPreferencesProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "راجع تكلفة الإنشاء" }));
  expect(
    await screen.findByRole("button", { name: /أنشئ المخطط · حتى .*رصيدًا/ }),
  ).toHaveTextContent("1,011");
});

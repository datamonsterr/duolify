import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CourseCreate } from "./CourseCreate";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { loadArabic } from "../design/localization/messages";

it("accepts check-in funding with final quote consent and keeps edits after failure", async () => {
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
      id: "quote",
      content_ceiling: 55,
      audio_ceiling: 0,
      pricing_version: "fixture",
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
  render(
    <CourseCreate snapshot={snapshot} onBack={() => {}} service={service} />,
  );
  expect(service.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review creation cost" }));
  await screen.findByText(/Reserve up to 55 credits/);
  expect(service.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Create outline.*55/ }));
  await waitFor(() =>
    expect(service.create).toHaveBeenCalledWith(snapshot, "quote"),
  );
  expect(service.accept).toHaveBeenCalledWith("quote");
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

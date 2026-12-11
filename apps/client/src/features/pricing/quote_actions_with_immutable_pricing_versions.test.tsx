import { appVersion } from "../../lib/client-build";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, it, expect, vi } from "vitest";
import { secureStore } from "../accounts/secure-store";
import { QuotePanel } from "./QuotePanel";
import { quoteAPI, type ActionQuote } from "./quotes";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("quote requests", () => {
  const base = import.meta.env.VITE_API_URL ?? "http://localhost:8080";
  const quote = {
    id: "quote/with?reserved",
    action: "lesson_content",
    pricing_version: "pinned-price",
    effective_from: "2026-11-20T00:00:00Z",
    currency: "USD",
    content_ceiling: 140,
    audio_ceiling: 50,
    daily_free_eligible: false,
    expires_at: "2026-12-11T03:00:00Z",
    accepted: false,
  } satisfies ActionQuote;

  it("creates a lesson quote, reads its pinned terms, and accepts it by encoded ID", async () => {
    vi.spyOn(secureStore, "read").mockResolvedValue({
      access_token: "quote-access-token",
      refresh_token: "quote-refresh-token",
      expires_in: 900,
    });
    const fetchQuote = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(quote))
      .mockResolvedValueOnce(Response.json(quote))
      .mockResolvedValueOnce(Response.json({ accepted: true }));
    const authorization = { Authorization: "Bearer quote-access-token" };
    const jsonHeaders = {
      ...authorization,
      "Content-Type": "application/json",
    };

    await expect(
      quoteAPI.create("lesson_content", 420, "draft/2", "course/a"),
    ).resolves.toEqual(quote);
    await expect(quoteAPI.get(quote.id)).resolves.toEqual(quote);
    await expect(quoteAPI.accept(quote.id)).resolves.toEqual({
      accepted: true,
    });

    expect(fetchQuote).toHaveBeenCalledTimes(3);
    expect(fetchQuote).toHaveBeenNthCalledWith(1, `${base}/v1/quotes`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({
        action: "lesson_content",
        brief_revision: "draft/2",
        course_id: "course/a",
        narration_characters: 420,
      }),
    });
    expect(fetchQuote).toHaveBeenNthCalledWith(
      2,
      `${base}/v1/quotes/quote%2Fwith%3Freserved`,
      { headers: authorization },
    );
    expect(fetchQuote).toHaveBeenNthCalledWith(
      3,
      `${base}/v1/quotes/quote%2Fwith%3Freserved/accept`,
      { method: "POST", headers: jsonHeaders, body: "{}" },
    );
  });

  it("omits lesson-only pricing input on preview and uses an empty bearer value without credentials", async () => {
    vi.spyOn(secureStore, "read").mockResolvedValue(null);
    const preview = { ...quote, action: "preview" };
    const fetchQuote = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(preview))
      .mockResolvedValueOnce(Response.json(preview));

    await expect(
      quoteAPI.create("preview", undefined, "draft/2", "course/a"),
    ).resolves.toEqual(preview);
    await expect(quoteAPI.get(quote.id)).resolves.toEqual(preview);

    expect(fetchQuote).toHaveBeenNthCalledWith(1, `${base}/v1/quotes`, {
      method: "POST",
      headers: {
        Authorization: "Bearer ",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "preview", brief_revision: "draft/2" }),
    });
    expect(fetchQuote).toHaveBeenNthCalledWith(
      2,
      `${base}/v1/quotes/quote%2Fwith%3Freserved`,
      { headers: { Authorization: "Bearer " } },
    );
  });

  it.each([
    ["create", () => quoteAPI.create("preview"), 503],
    ["read", () => quoteAPI.get(quote.id), 503],
    ["accept", () => quoteAPI.accept(quote.id), 409],
  ] as const)(
    "returns the renewal error when %s fails",
    async (_, request, status) => {
      vi.spyOn(secureStore, "read").mockResolvedValue(null);
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ error: "internal diagnostic" }, { status }),
      );

      await expect(request()).rejects.toMatchObject({
        name: "Error",
        message: "Quote unavailable; renew quote and review terms.",
      });
    },
  );
});

it("discloses server ceilings, accepts terms and renews expired consent", async () => {
  vi.spyOn(quoteAPI, "create").mockResolvedValue({
    id: "quote",
    pricing_version: "original",
    action: "lesson_content",
    currency: "USD",
    content_ceiling: 140,
    audio_ceiling: 50,
    daily_free_eligible: false,
    expires_at: new Date(Date.now() + 600000).toISOString(),
    accepted: false,
  });
  vi.spyOn(quoteAPI, "accept").mockRejectedValue(new Error("expired"));
  render(<QuotePanel />);
  fireEvent.click(screen.getByRole("button", { name: "Get action quote" }));
  expect(await screen.findByText("Content ceiling: 140 credits")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Accept quote terms" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("renew");
  expect(screen.getByRole("button", { name: "Renew quote" })).toBeEnabled();
});

import posthog from "posthog-js/dist/module.no-external";
import { configureAnalytics } from "../../lib/analytics";
vi.mock("posthog-js/dist/module.no-external", () => ({
  default: {
    init: vi.fn(),
    capture: vi.fn(),
    has_opted_out_capturing: () => false,
  },
}));
it("delivers quoted version through PostHog with UUID common fields and opt-out, without private data", async () => {
  const id = "8c940797-a555-421e-8dad-b4df96b02214";
  configureAnalytics({ learnerId: id, optedOut: false, platform: "web" });
  vi.mocked(posthog.capture).mockClear();
  vi.spyOn(quoteAPI, "create").mockResolvedValue({
    id: "8c940797-a555-421e-8dad-b4df96b02250",
    pricing_version: "quoted-original",
    action: "lesson_content",
    currency: "USD",
    content_ceiling: 140,
    audio_ceiling: 50,
    daily_free_eligible: false,
    expires_at: new Date(Date.now() + 600000).toISOString(),
    accepted: false,
  });
  render(<QuotePanel />);
  fireEvent.click(screen.getByRole("button", { name: "Get action quote" }));
  await screen.findByText("Content ceiling: 140 credits");
  await waitFor(() =>
    expect(posthog.capture).toHaveBeenCalledWith("pricing_version_exposed", {
      distinct_id: id,
      platform: "web",
      app_version: appVersion,
      source: "client",
      pricing_version: "quoted-original",
      surface: "quote",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Renew quote" }));
  await screen.findByText("Content ceiling: 140 credits");
  expect(
    vi
      .mocked(posthog.capture)
      .mock.calls.filter(([event]) => event === "pricing_version_exposed"),
  ).toHaveLength(1);
  expect(
    vi
      .mocked(posthog.capture)
      .mock.calls.filter(([event]) => event === "action_quote_shown"),
  ).toHaveLength(1);
  configureAnalytics({ learnerId: id, optedOut: true, platform: "web" });
  vi.spyOn(quoteAPI, "create").mockResolvedValue({
    id: "8c940797-a555-421e-8dad-b4df96b02251",
    pricing_version: "opted-out",
    action: "lesson_content",
    currency: "USD",
    content_ceiling: 141,
    audio_ceiling: 0,
    daily_free_eligible: false,
    expires_at: new Date(Date.now() + 600000).toISOString(),
    accepted: false,
  });
  fireEvent.click(screen.getByRole("button", { name: "Renew quote" }));
  await screen.findByText("Content ceiling: 141 credits");
  expect(
    vi
      .mocked(posthog.capture)
      .mock.calls.filter(([event]) => event === "pricing_version_exposed"),
  ).toHaveLength(1);
  expect(
    vi
      .mocked(posthog.capture)
      .mock.calls.filter(([event]) => event === "action_quote_shown"),
  ).toHaveLength(1);
});

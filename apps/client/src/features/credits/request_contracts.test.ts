import { beforeEach, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../test/setup";
import { credentialStore, session } from "../accounts/session";
import { quoteAPI } from "../pricing/quotes";
import { checkoutAPI, recoveryID } from "./checkout";
import { reservationAPI } from "./reservations";

const tokens = {
  access_token: "contract-access-token",
  refresh_token: "contract-refresh-token",
  expires_in: 900,
};
const learner = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  display_name: "Learner",
  locale: "en",
  time_zone: "UTC",
  background: "",
  analytics_opt_out: false,
};
const quote = {
  id: "quote/with?reserved",
  pricing_version: "usd-test",
  action: "lesson_content",
  currency: "USD",
  content_ceiling: 140,
  audio_ceiling: 50,
  daily_free_eligible: false,
  expires_at: "2026-12-10T00:00:00Z",
  accepted: false,
};
const reservation = {
  id: "reservation/one",
  pricing_version: "usd-test",
  state: "reserved",
  content_spent: 0,
  audio_spent: 0,
};
const order = {
  id: "order/one",
  state: "pending",
  illustrative: true,
  sku: "pack_try",
  pricing_version: "usd-test",
  amount_minor: 500,
  currency: "USD",
  credits: 400,
  billing_period: "one_time",
  return_to: "/credits",
  quote_id: "",
};

beforeEach(async () => {
  session.clear();
  sessionStorage.clear();
  await credentialStore.write(tokens);
});

it("sends quote create, read, and accept requests with encoded IDs, auth, and payloads", async () => {
  const calls: {
    method: string;
    url: string;
    auth: string | null;
    body: string;
  }[] = [];
  server.use(
    http.post("*/v1/quotes", async ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
        body: await request.text(),
      });
      return HttpResponse.json(quote);
    }),
    http.get("*/v1/quotes/*", ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
        body: "",
      });
      return HttpResponse.json(quote);
    }),
    http.post("*/v1/quotes/*/accept", async ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
        body: await request.text(),
      });
      return HttpResponse.json({ accepted: true });
    }),
  );

  await expect(
    quoteAPI.create("lesson_content", 2800, "revision/2", "course/a"),
  ).resolves.toEqual(quote);
  await expect(quoteAPI.get(quote.id)).resolves.toEqual(quote);
  await expect(quoteAPI.accept(quote.id)).resolves.toEqual({ accepted: true });

  expect(calls).toEqual([
    {
      method: "POST",
      url: "/v1/quotes",
      auth: "Bearer contract-access-token",
      body: JSON.stringify({
        action: "lesson_content",
        brief_revision: "revision/2",
        course_id: "course/a",
        narration_characters: 2800,
      }),
    },
    {
      method: "GET",
      url: "/v1/quotes/quote%2Fwith%3Freserved",
      auth: "Bearer contract-access-token",
      body: "",
    },
    {
      method: "POST",
      url: "/v1/quotes/quote%2Fwith%3Freserved/accept",
      auth: "Bearer contract-access-token",
      body: "{}",
    },
  ]);
});

it("sends reservation and release requests with encoded IDs and the session token", async () => {
  const calls: { method: string; url: string; auth: string | null }[] = [];
  server.use(
    http.post("*/v1/quotes/*/reserve", ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
      });
      return HttpResponse.json(reservation);
    }),
    http.post("*/v1/credits/reservations/*/release", ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
      });
      return HttpResponse.json(reservation);
    }),
  );

  await expect(reservationAPI.reserve(quote.id)).resolves.toEqual(reservation);
  await expect(reservationAPI.release(reservation.id)).resolves.toEqual(
    reservation,
  );
  expect(calls).toEqual([
    {
      method: "POST",
      url: "/v1/quotes/quote%2Fwith%3Freserved/reserve",
      auth: "Bearer contract-access-token",
    },
    {
      method: "POST",
      url: "/v1/credits/reservations/reservation%2Fone/release",
      auth: "Bearer contract-access-token",
    },
  ]);
});

it("creates and reads checkouts through the authenticated session request", async () => {
  const calls: {
    method: string;
    url: string;
    auth: string | null;
    body: string;
  }[] = [];
  server.use(
    http.post("*/v1/credits/checkouts", async ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
        body: await request.text(),
      });
      return HttpResponse.json(order);
    }),
    http.get("*/v1/credits/checkouts/*", ({ request }) => {
      calls.push({
        method: request.method,
        url: new URL(request.url).pathname,
        auth: request.headers.get("Authorization"),
        body: "",
      });
      return HttpResponse.json(order);
    }),
  );
  const input = {
    request_id: "request-1",
    sku: "pack_try",
    pricing_version: "usd-test",
    platform: "web" as const,
    return_to: "/credits" as const,
    quote_id: "quote-1",
  };

  await expect(checkoutAPI.create(input)).resolves.toEqual(order);
  await expect(checkoutAPI.get(order.id)).resolves.toEqual(order);
  expect(calls).toEqual([
    {
      method: "POST",
      url: "/v1/credits/checkouts",
      auth: "Bearer contract-access-token",
      body: JSON.stringify(input),
    },
    {
      method: "GET",
      url: "/v1/credits/checkouts/order%2Fone",
      auth: "Bearer contract-access-token",
      body: "",
    },
  ]);
});

it("scopes and clears checkout recovery IDs per authenticated account", async () => {
  server.use(http.get("*/v1/me", () => HttpResponse.json(learner)));
  await session.accept(tokens);
  recoveryID("order", "order-for-learner");
  recoveryID("quote", "quote-for-learner");

  expect(recoveryID("order")).toBe("order-for-learner");
  expect(recoveryID("quote")).toBe("quote-for-learner");
  recoveryID("order", null);
  expect(recoveryID("order")).toBeUndefined();
  expect(sessionStorage.getItem(`credits:recovery:${learner.id}:quote`)).toBe(
    "quote-for-learner",
  );
  expect(sessionStorage.getItem("credits:recovery:anonymous:order")).toBeNull();
});

it("maps non-OK quote, reservation, and checkout responses to client errors", async () => {
  server.use(
    http.get("*/v1/quotes/*", () => HttpResponse.json({}, { status: 503 })),
    http.post("*/v1/quotes/*/reserve", () =>
      HttpResponse.json({ error: "insufficient_credits" }, { status: 409 }),
    ),
    http.post("*/v1/credits/checkouts", () =>
      HttpResponse.json({ error: "checkout_unavailable" }, { status: 503 }),
    ),
  );

  await expect(quoteAPI.get("quote-id")).rejects.toThrow(
    "Quote unavailable; renew quote and review terms.",
  );
  await expect(reservationAPI.reserve("quote-id")).rejects.toThrow(
    "Not enough eligible credits.",
  );
  await expect(
    checkoutAPI.create({
      request_id: "request-1",
      sku: "pack_try",
      pricing_version: "usd-test",
      platform: "web",
      return_to: "/credits",
    }),
  ).rejects.toMatchObject({ message: "checkout_unavailable", status: 503 });
});

it.each([
  { configuredOrigin: undefined, expectedOrigin: "http://localhost:8080" },
  {
    configuredOrigin: "https://quotes.example.test",
    expectedOrigin: "https://quotes.example.test",
  },
])(
  "posts quote creation and acceptance to $expectedOrigin",
  async ({ configuredOrigin, expectedOrigin }) => {
    vi.stubEnv("VITE_API_URL", configuredOrigin);
    const fetchQuote = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(quote))
      .mockResolvedValueOnce(Response.json({ accepted: true }));
    try {
      // The quote client reads the API origin when its module initializes.
      vi.resetModules();
      const { quoteAPI: configuredQuotes } = await import("../pricing/quotes");

      await expect(configuredQuotes.create("lesson_content")).resolves.toEqual(
        quote,
      );
      await expect(configuredQuotes.accept(quote.id)).resolves.toEqual({
        accepted: true,
      });
      const headers = {
        "Content-Type": "application/json",
        Authorization: "Bearer ",
      };
      expect(fetchQuote).toHaveBeenCalledTimes(2);
      expect(fetchQuote).toHaveBeenNthCalledWith(
        1,
        `${expectedOrigin}/v1/quotes`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ action: "lesson_content" }),
        },
      );
      expect(fetchQuote).toHaveBeenNthCalledWith(
        2,
        `${expectedOrigin}/v1/quotes/quote%2Fwith%3Freserved/accept`,
        {
          method: "POST",
          headers,
          body: "{}",
        },
      );
    } finally {
      fetchQuote.mockRestore();
      vi.unstubAllEnvs();
    }
  },
);

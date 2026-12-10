import { beforeEach, expect, it, vi } from "vitest";
import approved from "./fixtures/approved.json";
import { api, readPricingCache } from "../../lib/api";
import { isValidPricing } from "./types";

beforeEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

it("accepts the approved catalogue, including actions that cost zero credits", () => {
  expect(isValidPricing(approved)).toBe(true);
});

it("accepts and caches a valid API catalogue with zero-credit actions", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(approved), {
      status: 200,
      headers: { ETag: '"approved"' },
    }),
  );

  await expect(api.pricing()).resolves.toEqual(approved);
  expect(readPricingCache()).toEqual({ pricing: approved, etag: '"approved"' });
});

it.each([
  ["version", (catalogue: typeof approved) => (catalogue.version = "")],
  [
    "effective date",
    (catalogue: typeof approved) => (catalogue.effective_from = "not-a-date"),
  ],
  [
    "action price",
    (catalogue: typeof approved) => (catalogue.actions.preview.credits = -1),
  ],
  [
    "pack price",
    (catalogue: typeof approved) => (catalogue.packs[0].amount_minor = -1),
  ],
  [
    "plan price",
    (catalogue: typeof approved) =>
      (catalogue.plans[0].monthly.amount_minor = -1),
  ],
])("rejects a catalogue with an invalid %s", (_field, change) => {
  const catalogue = structuredClone(approved);
  change(catalogue);
  expect(isValidPricing(catalogue)).toBe(false);
});

it("rejects a malformed API catalogue and leaves the previous cache intact", async () => {
  const cached = { ...structuredClone(approved), version: "cached-version" };
  sessionStorage.setItem(
    "pricing:last-known",
    JSON.stringify({ pricing: cached, etag: '"cached"' }),
  );
  const malformed = structuredClone(approved);
  malformed.plans[0].monthly.amount_minor = -1;
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(malformed), { status: 200 }),
  );

  await expect(api.pricing()).rejects.toThrow("Invalid pricing response");
  expect(readPricingCache()?.pricing.version).toBe("cached-version");
});

it("discards a malformed catalogue restored from cache", () => {
  const malformed = structuredClone(approved);
  malformed.actions.tutor_short.credits = -1;
  sessionStorage.setItem(
    "pricing:last-known",
    JSON.stringify({ pricing: malformed, etag: '"invalid"' }),
  );

  expect(readPricingCache()).toBeUndefined();
});

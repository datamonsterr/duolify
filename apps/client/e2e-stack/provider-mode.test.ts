import { describe, expect, it } from "vitest";
import { liveRequested, liveSkipReason } from "./provider-mode";

describe("live_missing_credentials_skip_reason", () => {
  it("skips with an explicit reason when live is off", () => {
    expect(liveSkipReason({})).toMatch(/E2E_LIVE=1/);
    expect(liveRequested({ E2E_LIVE: "0" })).toBe(false);
  });
  it("skips with a credentials reason when live is on and the key is missing or blank", () => {
    for (const key of [undefined, "", "  "])
      expect(
        liveSkipReason({ E2E_LIVE: "1", OPENROUTER_API_KEY: key }),
      ).toMatch(/OPENROUTER_API_KEY is not set/);
  });
  it("runs when live is on and a key is configured, without echoing the key", () => {
    expect(
      liveSkipReason({ E2E_LIVE: "true", OPENROUTER_API_KEY: "sk-secret" }),
    ).toBeNull();
    expect(liveSkipReason({ E2E_LIVE: "1" })).not.toContain("sk-secret");
  });
});

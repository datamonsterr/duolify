import { describe, expect, it, vi } from "vitest";
import { accountPreferences } from "./preference-storage";

describe("accountPreferences", () => {
  it("stores appearance and motion per learner without storing locale", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => values.set(key, value)),
      removeItem: vi.fn((key: string) => values.delete(key)),
    };
    const first = accountPreferences("learner-1", storage);

    first.save({ locale: "ar", appearance: "dark", reduceMotion: true });

    expect(values.get("duolify.preferences:learner-1")).toBe(
      JSON.stringify({ appearance: "dark", reduceMotion: true }),
    );
    expect(first.load()).toEqual({ appearance: "dark", reduceMotion: true });
    expect(accountPreferences("learner-2", storage).load()).toBeNull();
    first.clear();
    expect(values.has("duolify.preferences:learner-1")).toBe(false);
  });
});

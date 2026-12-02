import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { CharacterLibrary } from "./CharacterLibrary";
import { characterLibrary } from "./library";
import { characterCreation } from "./creation";
import {
  charactersV2Ar,
  charactersV2En,
  DRAFT_FAILURE_REASON_CODES,
  draftFailureMessageKey,
} from "./messages";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { defaultDraft } from "./draft";

vi.mock("./library", () => ({
  characterLibrary: {
    list: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
    cast: vi.fn(),
    select: vi.fn(),
    createV2: vi.fn(),
    editV2: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe("draft failure reason-code mapping", () => {
  it("maps every API reason code to a catalogue key with English and Arabic copy", () => {
    for (const code of DRAFT_FAILURE_REASON_CODES) {
      const key = draftFailureMessageKey(code);
      expect(key).toBe(`characters.draft_failed.${code}`);
      expect(charactersV2En[key]).toBeTruthy();
      if (code.includes("_")) {
        expect(charactersV2En[key]).not.toContain(code);
      }
      expect(charactersV2Ar[key]).toBeTruthy();
      expect(charactersV2Ar[key]).toMatch(/[\u0600-\u06FF]/);
    }
  });

  it("falls back to the generic key for unknown or empty reason codes", () => {
    for (const code of ["something_unexpected", "", undefined]) {
      const key = draftFailureMessageKey(code);
      expect(key).toBe("characters.draft_failed.generic");
      expect(charactersV2En[key]).toBeTruthy();
      expect(charactersV2Ar[key]).toBeTruthy();
      expect(charactersV2Ar[key]).toMatch(/[\u0600-\u06FF]/);
    }
  });
});

describe("CharacterLibrary draft failure Feedback rendering", () => {
  async function runFailedDraft(reasonCode: string, locale: "en" | "ar") {
    vi.mocked(characterLibrary.list).mockResolvedValue([]);
    vi.spyOn(characterCreation, "availability").mockResolvedValue({
      enabled: true,
      proposal: false,
      reason_code: "",
    });
    vi.spyOn(characterCreation, "quote").mockResolvedValue({
      id: "job-1",
      state: "quoted",
      quote: {
        id: "q-1",
        pricing_version: "v1",
        content_ceiling: 5,
      },
    });
    vi.spyOn(characterCreation, "confirm").mockResolvedValue({
      id: "job-1",
      state: "failed",
      reason_code: reasonCode,
      draft: defaultDraft("robot"),
    });

    render(
      <UiPreferencesProvider initialPreferences={{ locale }}>
        <CharacterLibrary />
      </UiPreferencesProvider>,
    );

    await waitFor(() =>
      expect(
        screen.getByLabelText("Describe your original character"),
      ).toBeEnabled(),
    );
    fireEvent.change(
      screen.getByLabelText("Describe your original character"),
      {
        target: { value: "A curious robot" },
      },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Review character quote" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Confirm character credits" }),
      ).toBeEnabled(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm character credits" }),
    );
  }

  it("renders a known reason code via Feedback with error tone and no raw code", async () => {
    await runFailedDraft("invalid_spec", "en");
    await screen.findByRole("region", { name: "Create a character" });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("guided-feedback", "danger");
    expect(alert.querySelector('[data-icon="danger"]')).not.toBeNull();
    expect(alert).toHaveTextContent(
      charactersV2En["characters.draft_failed.invalid_spec"],
    );
    expect(alert.textContent).not.toContain("invalid_spec");
  });

  it("returns to the original description when the learner tries again", async () => {
    await runFailedDraft("invalid_spec", "en");
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByRole("textbox", {
        name: "Describe your original character",
      }),
    ).toHaveValue("A curious robot");
  });

  it("renders an unknown reason code via generic Feedback in Arabic", async () => {
    await runFailedDraft("mystery_reason", "ar");
    await screen.findByRole("region", {
      name: charactersV2Ar["characters.v2.title"],
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveClass("guided-feedback", "danger");
    expect(alert.querySelector('[data-icon="danger"]')).not.toBeNull();
    expect(alert).toHaveTextContent(
      charactersV2Ar["characters.draft_failed.generic"],
    );
    expect(alert.textContent).not.toContain("mystery_reason");
  });
});

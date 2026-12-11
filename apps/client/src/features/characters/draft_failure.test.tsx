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
import { AuthError } from "../accounts/session";
import { defaultGuideFixture } from "./fixtures";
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

  it("returns to the original description and restores focus when the learner tries again", async () => {
    await runFailedDraft("invalid_spec", "en");
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));

    const promptBox = await screen.findByRole("textbox", {
      name: "Describe your original character",
    });
    expect(promptBox).toHaveValue("A curious robot");
    await waitFor(() => expect(promptBox).toBeEnabled());
    expect(document.activeElement).toBe(promptBox);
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

describe("CharacterLibrary localized error Feedback", () => {
  function setupAvailability() {
    vi.spyOn(characterCreation, "availability").mockResolvedValue({
      enabled: true,
      proposal: false,
      reason_code: "",
    });
  }

  it.each(["en", "ar"] as const)(
    "localizes invalid_spec validation, edit screening, and generic fallback in %s",
    async (locale) => {
      setupAvailability();
      const record = {
        id: "c1",
        version: 1,
        spec: structuredClone(defaultGuideFixture),
      };
      vi.mocked(characterLibrary.list).mockResolvedValue([record]);
      vi.mocked(characterLibrary.edit)
        .mockRejectedValueOnce(new AuthError("prompt_injection", 422))
        .mockRejectedValueOnce(new AuthError("unexpected_server_code", 500));

      render(
        <UiPreferencesProvider initialPreferences={{ locale }}>
          <CharacterLibrary />
        </UiPreferencesProvider>,
      );

      fireEvent.click(
        await screen.findByRole("button", {
          name: `${locale === "ar" ? charactersV2Ar["characters.library.edit"] : charactersV2En["characters.library.edit"]} ${record.spec.info.name}`,
        }),
      );

      const nameField = screen.getByLabelText("Name", { exact: true });
      fireEvent.change(nameField, { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Save free edit" }));
      const invalidAlert = await screen.findByRole("alert");
      expect(invalidAlert).toHaveClass("guided-feedback", "danger");
      expect(invalidAlert).not.toHaveTextContent("invalid_spec");
      if (locale === "ar") {
        expect(invalidAlert.textContent).toMatch(/[\u0600-\u06FF]/);
      } else {
        expect(invalidAlert).toHaveTextContent(/field lengths/i);
      }

      fireEvent.change(nameField, { target: { value: "Seed guide" } });
      fireEvent.click(screen.getByRole("button", { name: "Save free edit" }));
      const expectedPromptInjection =
        locale === "ar"
          ? charactersV2Ar["characters.draft_failed.prompt_injection"]
          : charactersV2En["characters.draft_failed.prompt_injection"];
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(
          expectedPromptInjection,
        ),
      );
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        "prompt_injection",
      );

      fireEvent.click(screen.getByRole("button", { name: "Save free edit" }));
      const expectedGeneric =
        locale === "ar"
          ? charactersV2Ar["characters.request_failed.generic"]
          : charactersV2En["characters.request_failed.generic"];
      await waitFor(() =>
        expect(screen.getByRole("alert")).toHaveTextContent(expectedGeneric),
      );
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        "unexpected_server_code",
      );
    },
  );

  it("renders localized Feedback inside the delete dialog without leaking raw codes", async () => {
    setupAvailability();
    const record = {
      id: "c1",
      version: 1,
      spec: structuredClone(defaultGuideFixture),
    };
    vi.mocked(characterLibrary.list).mockResolvedValue([record]);
    vi.mocked(characterLibrary.delete).mockRejectedValue(
      new AuthError("unexpected_delete_error", 500),
    );

    render(
      <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
        <CharacterLibrary />
      </UiPreferencesProvider>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: `${charactersV2Ar["characters.library.delete"]} ${record.spec.info.name}`,
      }),
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: charactersV2Ar["characters.library.confirm_delete"],
      }),
    );
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveClass("guided-feedback", "danger");
    expect(alert).toHaveTextContent(
      charactersV2Ar["characters.request_failed.generic"],
    );
    expect(alert).not.toHaveTextContent("unexpected_delete_error");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("shows Retry on CharacterLibrary network failures and Load latest version on version_conflict", async () => {
    setupAvailability();
    const record = {
      id: "c1",
      version: 1,
      spec: structuredClone(defaultGuideFixture),
    };
    vi.mocked(characterLibrary.list)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce([record]);
    vi.mocked(characterLibrary.edit).mockRejectedValueOnce(
      new AuthError("version_conflict", 409),
    );

    render(
      <UiPreferencesProvider initialPreferences={{ locale: "en" }}>
        <CharacterLibrary />
      </UiPreferencesProvider>,
    );

    const listAlert = await screen.findByRole("alert");
    expect(listAlert).toHaveClass("guided-feedback", "danger");
    expect(listAlert).toHaveTextContent(
      charactersV2En["characters.request_failed.connection"],
    );
    fireEvent.click(within(listAlert).getByRole("button", { name: "Retry" }));

    fireEvent.click(
      await screen.findByRole("button", {
        name: `Edit ${record.spec.info.name}`,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save free edit" }));
    const conflictAlert = await screen.findByRole("alert");
    expect(conflictAlert).toHaveTextContent(
      charactersV2En["characters.draft_failed.version_conflict"],
    );
    expect(conflictAlert).not.toHaveTextContent("version_conflict");
    expect(
      within(conflictAlert).queryByRole("button", {
        name: "Retry connection",
      }),
    ).toBeNull();
    expect(
      within(conflictAlert).getByRole("button", {
        name: "Load latest version",
      }),
    ).toBeInTheDocument();
  });
});

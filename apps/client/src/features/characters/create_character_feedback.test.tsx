import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerNavigator } from "../../lib/navigation";
import { AuthError } from "../accounts/session";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { CreateCharacter } from "./CreateCharacter";
import { characterCreation, type CreateJob } from "./creation";
import { defaultGuideFixture } from "./fixtures";
import { charactersV2Ar, charactersV2En } from "./messages";

const prompt = "A curious robot";

beforeEach(() => {
  vi.spyOn(characterCreation, "availability").mockResolvedValue({
    enabled: true,
    proposal: false,
    reason_code: "",
  });
});

afterEach(() => {
  cleanup();
  registerNavigator(null);
  vi.restoreAllMocks();
  sessionStorage.clear();
});

async function review({ regeneration = false } = {}) {
  const record = regeneration
    ? { id: "original", version: 1, spec: defaultGuideFixture }
    : undefined;
  render(
    <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
      <CreateCharacter
        record={record}
        initialPrompt={prompt}
        onCreated={vi.fn()}
      />
    </UiPreferencesProvider>,
  );
  const field = await screen.findByLabelText(
    "Describe your original character",
  );
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.change(field, { target: { value: prompt } });
  const button = screen.getByRole("button", { name: "Review character quote" });
  fireEvent.click(button);
  return screen.findByRole("alert");
}

describe("character request Feedback", () => {
  it.each([
    {
      state: "rejected",
      reason_code: "prompt_injection",
      copy: "يبدو هذا النص كتعليمات وليس كوصف شخصية.",
    },
    {
      state: "failed",
      reason_code: "unrecognized_reason",
      copy: "تعذّر إعداد مسودة شخصيتك. عدّل المسودة وحاول مجددًا.",
    },
  ])(
    "localizes a $state job in Arabic",
    async ({ state, reason_code, copy }) => {
      vi.spyOn(characterCreation, "quote").mockResolvedValue({
        id: "job",
        state,
        reason_code,
      });
      const alert = await review();
      expect(alert).toHaveClass("guided-feedback", "danger");
      expect(alert).toHaveTextContent(copy);
      expect(alert).not.toHaveTextContent(reason_code);
      expect(alert).not.toHaveTextContent("لم تتغيّر شخصيتك السابقة.");
    },
  );

  it("localizes cancellation without a reason code and preserves the previous character", async () => {
    vi.spyOn(characterCreation, "quote").mockResolvedValue({
      id: "job",
      state: "cancelled",
    });
    const alert = await review({ regeneration: true });
    expect(alert).toHaveClass("guided-feedback", "danger");
    expect(alert).toHaveTextContent("أُلغي طلب الشخصية.");
    expect(alert).toHaveTextContent("لم تتغيّر شخصيتك السابقة.");
    expect(alert).not.toHaveTextContent("cancelled");
  });

  it.each([
    ["insufficient_credits", 402, "رصيدك غير كافٍ لهذا الطلب."],
    ["limit_exceeded", 429, "بلغت الحد الأقصى للشخصيات الخاصة أو للطلبات."],
    ["quote_expired", 409, "انتهت صلاحية عرض التكلفة."],
    ["quote_mismatch", 409, "انتهت صلاحية عرض التكلفة."],
    ["not_found", 404, "لم نعثر على طلب الشخصية."],
    ["unknown_error", 503, "تعذّر إكمال طلب الشخصية. حاول مرة أخرى."],
  ])("localizes the HTTP %s code in Arabic", async (code, status, copy) => {
    vi.spyOn(characterCreation, "quote").mockRejectedValue(
      new AuthError(code, status, { error: code }),
    );
    const alert = await review();
    expect(alert).toHaveClass("guided-feedback", "danger");
    expect(alert).toHaveTextContent(copy);
    expect(alert).not.toHaveTextContent(code);
    expect(
      within(alert).queryByRole("button", { name: "أعد محاولة الاتصال" }),
    ).toBeNull();
    if (code === "insufficient_credits") {
      const navigate = vi.fn();
      registerNavigator(navigate);
      const link = screen.getByRole("link", { name: "راجع رصيدك" });
      expect(link).toHaveAttribute("href", "/credits");
      expect(link).toHaveClass("duo-button", "quiet");
      fireEvent.click(link);
      expect(navigate).toHaveBeenCalledWith("/credits");
    } else {
      expect(screen.queryByRole("link", { name: "راجع رصيدك" })).toBeNull();
    }
  });

  it("offers Retry connection only for fetch TypeError and offline failures", async () => {
    const availability = vi.spyOn(characterCreation, "availability");
    vi.spyOn(characterCreation, "quote").mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    const alert = await review();
    expect(alert).toHaveTextContent("تحقّق من اتصالك وحاول مرة أخرى.");
    expect(alert).not.toHaveTextContent("Failed to fetch");
    const retry = within(alert).getByRole("button", {
      name: "أعد محاولة الاتصال",
    });
    fireEvent.click(retry);
    await waitFor(() => expect(availability).toHaveBeenCalledTimes(2));
  });

  it("offers Retry connection when the browser is offline", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.spyOn(characterCreation, "quote").mockRejectedValue(
      new Error("offline"),
    );
    const alert = await review();
    expect(alert).toHaveTextContent("تحقّق من اتصالك وحاول مرة أخرى.");
    expect(
      within(alert).getByRole("button", { name: "أعد محاولة الاتصال" }),
    ).toBeInTheDocument();
    online.mockRestore();
  });

  it("initializes and hands off the description of a failed draft", async () => {
    const failed: CreateJob = { id: "job", state: "failed" };
    const quote = vi
      .spyOn(characterCreation, "quote")
      .mockResolvedValue(failed);
    const onDraft = vi.fn();
    render(
      <UiPreferencesProvider>
        <CreateCharacter
          initialPrompt={prompt}
          onCreated={vi.fn()}
          onDraft={onDraft}
        />
      </UiPreferencesProvider>,
    );
    const button = await screen.findByRole("button", {
      name: "Review character quote",
    });
    expect(
      screen.getByLabelText("Describe your original character"),
    ).toHaveValue(prompt);
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(onDraft).toHaveBeenCalledWith(failed, prompt));
    expect(quote).toHaveBeenCalledWith(expect.objectContaining({ prompt }));
  });
});

it("uses position-independent instructions and shares the retry labels", () => {
  for (const key of [
    "characters.draft_failed.invalid_spec",
    "characters.draft_failed.generic",
  ] as const) {
    expect(charactersV2En[key]).toContain("Adjust the draft and try again.");
    expect(charactersV2Ar[key]).toContain("عدّل المسودة وحاول مجددًا.");
  }
  expect(charactersV2En["characters.draft_failed.title"]).toBe(
    "Draft not created",
  );
  expect(charactersV2En["characters.draft_failed.retry"]).toBe("Try again");
  expect(charactersV2Ar["characters.draft_failed.title"]).toBe(
    "لم تُنشأ المسودة",
  );
  expect(charactersV2Ar["characters.draft_failed.retry"]).toBe("حاول مرة أخرى");
});

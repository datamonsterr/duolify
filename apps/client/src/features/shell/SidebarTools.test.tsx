import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { webcrypto } from "node:crypto";
import { http, HttpResponse } from "msw";
import { server } from "../../test/setup";
import { credentialStore, session } from "../accounts/session";
import { emptySettings } from "../accounts/learner-context";
import { readOfflineIdentity } from "../accounts/offline-identity";
import { SidebarTools } from "./SidebarTools";

const learner = {
  id: "56d4e614-7665-4f14-b83e-8b5e9bed384a",
  locale: "en",
  analytics_opt_out: true,
};
const tokens = {
  access_token: "access",
  refresh_token: "refresh",
  expires_in: 900,
};
const settingsEndpoint = "*/v1/me/settings";
const settings = (locale: string) => ({
  ...emptySettings(),
  learner_id: learner.id,
  locale,
});

async function signIn() {
  server.use(http.get("*/v1/me", () => HttpResponse.json(learner)));
  await session.accept(tokens);
}

function holdResponse() {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { pending, release };
}

function chooseLanguage(triggerName: string, language: string) {
  fireEvent.click(screen.getByRole("button", { name: triggerName }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: language }));
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (session.current()) session.clear();
  await credentialStore.write(null);
});

function setup(onShowHelp = vi.fn()) {
  render(
    <UiPreferencesProvider>
      <SidebarTools surface="courses" onShowHelp={onShowHelp} />
    </UiPreferencesProvider>,
  );
  return onShowHelp;
}

it("has three icon-only buttons with names and no visible text", () => {
  setup();
  const buttons = screen.getAllByRole("button");
  expect(buttons).toHaveLength(3);
  for (const b of buttons) expect(b.textContent).toBe("");
  expect(screen.getByRole("button", { name: "Language" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Dark theme" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Shortcuts" })).toBeVisible();
});

it("links to Settings with an icon-only button", () => {
  setup();
  const settings = screen.getByRole("link", { name: "Settings" });
  expect(settings).toHaveAttribute("href", "/settings");
  expect(settings.textContent).toBe("");
});

it("toggles the theme", () => {
  setup();
  const theme = screen.getByRole("button", { name: "Dark theme" });
  fireEvent.click(theme);
  expect(theme).toHaveAttribute("aria-pressed", "true");
  expect(document.documentElement.dataset.theme).toBe("dark");
  fireEvent.click(theme);
  expect(theme).toHaveAttribute("aria-pressed", "false");
});

it("switches language from the menu, Escape closes it and focus returns", () => {
  setup();
  const trigger = screen.getByRole("button", { name: "Language" });
  fireEvent.click(trigger);
  expect(
    screen.getByRole("menuitemradio", { name: "English" }),
  ).toHaveAttribute("aria-checked", "true");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "العربية" }));
  expect(document.documentElement.lang).toBe("ar");
  expect(screen.queryByRole("menu")).toBeNull();
});

it("opens the shortcuts overlay", () => {
  const show = setup();
  fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
  expect(show).toHaveBeenCalled();
});

it("saves the language to the account and restores it from the offline identity", async () => {
  vi.stubGlobal("crypto", webcrypto);
  await signIn();
  const staleRead = holdResponse();
  const readStarted = vi.fn();
  const save = vi.fn();
  server.use(
    http.post(settingsEndpoint, async ({ request }) => {
      save(await request.json());
      return HttpResponse.json(settings("ar"));
    }),
    http.get("*/v1/me", async () => {
      readStarted();
      await staleRead.pending;
      return HttpResponse.json(learner);
    }),
  );

  const navigationLoad = session.load();
  await waitFor(() => expect(readStarted).toHaveBeenCalledOnce());
  setup();
  chooseLanguage("Language", "العربية");
  expect(document.documentElement.lang).toBe("ar");
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      confirmed: true,
      fields: { locale: "ar" },
    }),
  );
  await waitFor(() => expect(session.current()?.locale).toBe("ar"));
  await waitFor(async () =>
    expect(await readOfflineIdentity(tokens)).toMatchObject({ locale: "ar" }),
  );

  staleRead.release();
  await expect(navigationLoad).resolves.toMatchObject({ locale: "ar" });

  server.use(http.get("*/v1/me", () => HttpResponse.error()));
  await expect(session.load()).resolves.toMatchObject({ locale: "ar" });
});

it("queues the language offline and shows a retry after the account rejects it", async () => {
  await signIn();
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  let saves = 0;
  server.use(
    http.post(settingsEndpoint, () => {
      saves++;
      return saves === 1
        ? HttpResponse.json({ error: "rejected" }, { status: 503 })
        : HttpResponse.json(settings("ar"));
    }),
  );

  setup();
  chooseLanguage("Language", "العربية");
  expect(document.documentElement.lang).toBe("ar");
  expect(saves).toBe(0);
  expect(screen.getByRole("alert")).toBeVisible();

  online.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "أعد المحاولة" }));
  await waitFor(() => expect(saves).toBe(1));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "تعذّر حفظ الإعدادات",
  );
  expect(document.documentElement.lang).toBe("ar");
  fireEvent.click(screen.getByRole("button", { name: "أعد المحاولة" }));
  await waitFor(() => expect(session.current()?.locale).toBe("ar"));
  expect(saves).toBe(2);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("ignores the first result when the learner switches back during the save", async () => {
  await signIn();
  const first = holdResponse();
  const second = holdResponse();
  const saves: string[] = [];
  server.use(
    http.post(settingsEndpoint, async ({ request }) => {
      const { fields } = (await request.json()) as {
        fields: { locale: string };
      };
      saves.push(fields.locale);
      await (fields.locale === "ar" ? first.pending : second.pending);
      return HttpResponse.json(settings(fields.locale));
    }),
  );

  setup();
  chooseLanguage("Language", "العربية");
  await waitFor(() => expect(saves).toEqual(["ar"]));
  chooseLanguage("اللغة", "English");
  expect(document.documentElement.lang).toBe("en");
  expect(saves).toEqual(["ar"]);

  first.release();
  await waitFor(() => expect(saves).toEqual(["ar", "en"]));
  expect(session.current()?.locale).toBe("en");
  expect(document.documentElement.lang).toBe("en");
  second.release();
});

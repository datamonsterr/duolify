import { AuthError, authRequest, session } from "./session";
import type { Locale } from "../design/localization/messages";
import { setFeedbackSettings } from "../design/feedback/feedbackBridge";
import { applyServerMascot } from "./mascot-settings";
import { withChatTransport } from "../chat/load-chat-transport";
import { accessToken, readLearnerSettings } from "./learner-settings";

export const contextFields = [
  { id: "goal", label: "Goal", kind: "text" },
  { id: "topic", label: "Topic", kind: "text" },
  { id: "background", label: "Background", kind: "text" },
  { id: "level", label: "Level", kind: "level" },
  { id: "daily_minutes", label: "Daily minutes", kind: "number", max: 1440 },
  { id: "daily_xp", label: "Daily XP", kind: "number", max: 10000 },
  { id: "reminder_enabled", label: "Reminder", kind: "reminder" },
  { id: "reminder_time", label: "Reminder time", kind: "time" },
  { id: "locale", label: "Locale", kind: "locale" },
  { id: "time_zone", label: "Time zone", kind: "zone" },
] as const;
export type ContextFields = {
  goal: string;
  topic: string;
  background: string;
  level: string;
  daily_minutes: number | null;
  daily_xp: number | null;
  reminder_enabled: boolean | null;
  reminder_time: string;
  locale: string;
  time_zone: string;
};
export type SettingsFields = {
  analytics_opt_out: boolean;
  appearance: "system" | "light" | "dark";
  motion: "system" | "reduce";
  narration: boolean;
  narration_speed: number;
  captions: boolean;
  text_size: number;
  ui_sounds: boolean;
  haptics: "system" | "on" | "off";
  locale: string;
  time_zone: string;
  daily_minutes: number | null;
  daily_xp: number | null;
  reminder_enabled: boolean | null;
  reminder_time: string;
  /** Immersive lesson mode (immersive-mobile-lesson-player). */
  fullscreen_on_rotate: boolean;
  autoplay: boolean;
  auto_send_after_dictation: boolean;
  single_key_shortcuts: boolean;
  /** Guide preference (RigPartSpec v1); read-only here, patched through `saveSettings({ mascot })`. */
  mascot?: Record<string, unknown>;
};
export type LearnerContext = ContextFields & {
  learner_id: string;
  setup_completed: boolean;
  text_limit: number;
};
export type LearnerSettings = SettingsFields & { learner_id: string };
export const emptyContext = (): LearnerContext => ({
  learner_id: "",
  goal: "",
  topic: "",
  background: "",
  level: "",
  daily_minutes: null,
  daily_xp: null,
  reminder_enabled: null,
  reminder_time: "",
  locale: navigator.language || "en",
  time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  setup_completed: false,
  text_limit: 2000,
});
export const emptySettings = (): LearnerSettings => {
  return {
    learner_id: "",
    analytics_opt_out: false,
    appearance: "system",
    motion: "system",
    narration: true,
    narration_speed: 1,
    captions: true,
    text_size: 1,
    ui_sounds: false,
    haptics: "system",
    locale: navigator.language || "en",
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    daily_minutes: null,
    daily_xp: null,
    reminder_enabled: null,
    reminder_time: "",
    fullscreen_on_rotate: true,
    autoplay: true,
    auto_send_after_dictation: true,
    single_key_shortcuts: true,
  };
};
export function contextValues(profile: ContextFields): ContextFields {
  return Object.fromEntries(
    contextFields.map(({ id }) => [id, profile[id]]),
  ) as ContextFields;
}
export function validateContext(
  draft: ContextFields,
  limit: number,
): Partial<Record<keyof ContextFields, string>> {
  const errors: Partial<Record<keyof ContextFields, string>> = {};
  for (const key of ["goal", "topic", "background"] as const)
    if (Array.from(draft[key]).length > limit)
      errors[key] = `Use at most ${limit} characters.`;
  if (
    !["", "beginner", "intermediate", "advanced", "expert"].includes(
      draft.level,
    )
  )
    errors.level = "Choose a listed level.";
  for (const [key, max] of [
    ["daily_minutes", 1440],
    ["daily_xp", 10000],
  ] as const) {
    const value = draft[key];
    if (
      value !== null &&
      (!Number.isInteger(value) || value < 1 || value > max)
    )
      errors[key] = `Enter a whole number from 1 to ${max}, or leave blank.`;
  }
  if (
    draft.reminder_time &&
    !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(draft.reminder_time)
  )
    errors.reminder_time = "Enter time as HH:MM.";
  if (
    draft.locale &&
    (!/^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(draft.locale) ||
      draft.locale.length > 64)
  )
    errors.locale = "Enter a language tag such as en-US.";
  if (draft.time_zone) {
    try {
      if (draft.time_zone === "Local" || draft.time_zone.length > 64)
        throw Error();
      new Intl.DateTimeFormat("en", { timeZone: draft.time_zone });
    } catch {
      errors.time_zone = "Enter an IANA time zone such as Asia/Ho_Chi_Minh.";
    }
  }
  return errors;
}
type SidebarLocaleChange = {
  scope: number;
  locale: Locale;
  failed: boolean;
};
let pendingSidebarLocale: SidebarLocaleChange | null = null;
const localeListeners = new Set<() => void>();

function currentSidebarLocale() {
  return pendingSidebarLocale?.scope === session.accountScope()
    ? pendingSidebarLocale
    : null;
}
function setSidebarLocale(change: SidebarLocaleChange | null) {
  pendingSidebarLocale = change;
  localeListeners.forEach((listener) => listener());
}

function applySavedSettings(settings: LearnerSettings) {
  setFeedbackSettings({
    ui_sounds: settings.ui_sounds,
    haptics: settings.haptics,
  });
  applyServerMascot(settings.mascot);
  return settings;
}

let localeSave: { scope: number; result: Promise<LearnerSettings> } | undefined;

async function saveSettings(
  fields: Partial<SettingsFields>,
  sidebarChange?: SidebarLocaleChange,
) {
  const body = { confirmed: true, fields };
  if (fields.locale === undefined)
    return applySavedSettings(
      await authRequest<LearnerSettings>(
        "/v1/me/settings",
        body,
        await accessToken(),
      ),
    );

  if (!sidebarChange && currentSidebarLocale()) setSidebarLocale(null);
  const scope = session.accountScope();
  const previousSave =
    localeSave?.scope === scope ? localeSave.result : undefined;
  // Send writes in selection order so a slow request cannot revert the account.
  const result: Promise<LearnerSettings> = Promise.resolve(previousSave)
    .catch(() => {})
    .then(async () => {
      if (scope !== session.accountScope())
        throw new AuthError("Session changed.", 401);
      const settings = await session.request<LearnerSettings>(
        "/v1/me/settings",
        "POST",
        body,
      );
      if (
        localeSave?.result !== result ||
        (sidebarChange && currentSidebarLocale() !== sidebarChange)
      )
        return settings;
      await session.rememberLocale(settings.learner_id, settings.locale, scope);
      return applySavedSettings(settings);
    });
  localeSave = { scope, result };
  try {
    return await result;
  } finally {
    if (localeSave?.result === result) localeSave = undefined;
  }
}

async function persistSidebarLocale(change: SidebarLocaleChange) {
  try {
    await saveSettings({ locale: change.locale }, change);
    if (currentSidebarLocale() === change) setSidebarLocale(null);
  } catch {
    if (currentSidebarLocale() === change)
      setSidebarLocale({ ...change, failed: true });
  }
}

export const sidebarLocale = {
  current: currentSidebarLocale,
  subscribe(listener: () => void) {
    localeListeners.add(listener);
    return () => {
      localeListeners.delete(listener);
    };
  },
  choose(locale: Locale) {
    if (!session.current()) return;
    const change = {
      scope: session.accountScope(),
      locale,
      failed: !navigator.onLine,
    };
    setSidebarLocale(change);
    if (!change.failed) void persistSidebarLocale(change);
  },
  retry() {
    const change = currentSidebarLocale();
    if (!change?.failed || !navigator.onLine) return;
    sidebarLocale.choose(change.locale);
  },
};

export const profileApi = {
  async read() {
    return authRequest<LearnerContext>(
      "/v1/me/profile",
      undefined,
      await accessToken(),
    );
  },
  async commit(action: "save" | "skip", fields: Partial<ContextFields>) {
    return authRequest<LearnerContext>(
      "/v1/me/profile",
      { confirmed: true, action, fields },
      await accessToken(),
    );
  },
  async setupChat(turn: {
    current_step: string;
    answer?: string;
    skipped?: boolean;
    is_follow_up?: boolean;
    draft?: Partial<ContextFields>;
  }) {
    const legacyChat = async () =>
      authRequest<{
        message: string;
        quick_replies: { id: string; label: string }[];
        updated_profile: Partial<ContextFields>;
        next_step: string;
        is_follow_up: boolean;
        is_complete: boolean;
      }>("/v1/me/setup-chat", turn, await accessToken());
    return withChatTransport(
      ({ sendGuidedTurn }) => sendGuidedTurn("setup", turn, legacyChat),
      legacyChat,
    );
  },
  readSettings: readLearnerSettings,
  saveSettings,
  async export() {
    return authRequest<LearnerContext>(
      "/v1/me/profile/export",
      undefined,
      await accessToken(),
    );
  },
  async exportData() {
    return authRequest<{
      schema_version: number;
      exported_at: string;
      expires_at: string;
      tables: Record<string, unknown>;
    }>("/v1/me/data-export", undefined, await accessToken());
  },
  async deleteAccount(confirmation: string) {
    return authRequest<{ deleted: boolean }>(
      "/v1/me/deletion-request",
      { confirmation },
      await accessToken(),
    );
  },
};

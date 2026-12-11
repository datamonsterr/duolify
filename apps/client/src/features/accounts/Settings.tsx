import { PageHeader } from "../design/layout";
import { notifyNarrationChanged } from "../courses/lessonLength";
import { setAutoSend } from "../voice/autosend";
import { requestReplay } from "../onboarding/handoff";
import { AppLink, navigateTo } from "../../lib/navigation";
import { appVersion } from "../../lib/client-build";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { guidedEnabled } from "../guided-chat/flags";
import {
  setAnalyticsConsent,
  trackAppearanceChanged,
  trackPreference,
  trackSettingChanged,
  trackSettingSaveFailed,
  trackSettingsSectionViewed,
} from "../../lib/analytics";
import { Button } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { openShortcutHelp } from "../hotkeys/escape";
import { shortcutMessage } from "../hotkeys/messages";
import { useMobileLayout } from "../shell/useAdaptiveLayout";
import { Feedback } from "../design/chat/Feedback";
import { YourGuide } from "./YourGuide";
import { resolveLocale, type MessageId } from "../design/localization/messages";
import { useUiPreferences } from "../design/localization/Preferences";
import { Segmented } from "../design/localization/Segmented";
import { PrivacySettings } from "../social/PrivacySettings";
import { SocialIdentity } from "../social/SocialIdentity";
import { AccountPrivacy } from "./AccountPrivacy";
import {
  emptySettings,
  profileApi,
  type LearnerSettings,
} from "./learner-context";
import {
  markSectionEntry,
  sectionIds,
  sectionOf,
  settingNames,
  takeSectionEntry,
  type SectionId,
  type SettingName,
} from "./settings-sections";
import { sidebarLocale } from "./sidebar-locale";
import { setFeedbackSettings } from "../design/feedback/feedbackBridge";
import { analyticsOptOut, session, setAnalyticsOptOut } from "./session";
import { applyPlaybackSettings } from "../lesson-player/immersive/settings";
import "./settings.css";

const GuidedDailyGoalRow = lazy(() =>
  import("./GuidedDailyGoal").then((m) => ({ default: m.GuidedDailyGoalRow })),
);

/** Text and number fields save this long after the last keystroke, or on blur. */
const typingDelay = 600;

const sectionMeta: Record<SectionId, { label: MessageId; icon: IconName }> = {
  account: { label: "settings.sec_account", icon: "profile" },
  learning: { label: "settings.sec_learning", icon: "goal" },
  appearance: { label: "settings.sec_appearance", icon: "look" },
  notifications: { label: "settings.sec_notifications", icon: "flag" },
  privacy: { label: "settings.sec_privacy", icon: "lock" },
  billing: { label: "settings.sec_billing", icon: "gem" },
  about: { label: "settings.sec_about", icon: "info" },
};

const themes = [
  { value: "system", icon: "theme" },
  { value: "light", icon: "sun" },
  { value: "dark", icon: "moon" },
] as const;
const languages = ["en", "ar"] as const;

function applyVisualPreferences(settings: LearnerSettings) {
  const root = document.documentElement;
  if (settings.appearance === "system") root.removeAttribute("data-theme");
  else root.dataset.theme = settings.appearance;
  root.style.fontSize = `${settings.text_size * 100}%`;
}

/**
 * Loads the account settings and saves each change by itself. The draft keeps what the Learner
 * chose, also when its write fails, so Retry can send it again.
 */
function useAutosavedSettings() {
  const { t, preferences, update: updateUi } = useUiPreferences();
  // Saves finish later, so they read the newest preferences, not the ones of their render.
  const ui = useRef({ preferences, updateUi });
  useEffect(() => {
    ui.current = { preferences, updateUi };
  });
  const [saved, setSaved] = useState<LearnerSettings | null>(null);
  const [draft, setDraft] = useState<LearnerSettings>(emptySettings);
  const savedRef = useRef<LearnerSettings>(emptySettings());
  const draftRef = useRef<LearnerSettings>(emptySettings());
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [done, setDone] = useState<Partial<Record<SectionId, boolean>>>({});
  const [failed, setFailed] = useState<SettingName[]>([]);
  const [writing, setWriting] = useState(0);
  /** Fields whose newest choice the server has not confirmed, with the edit number. */
  const unconfirmed = useRef(new Map<SettingName, number>());
  const edits = useRef(0);
  const timers = useRef(new Map<SettingName, number>());
  // Writes go in the order the Learner made them.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    void profileApi
      .readSettings()
      .then((value) => {
        if (!active) return;
        const optedOut = value.analytics_opt_out || analyticsOptOut();
        const current = { ...value, analytics_opt_out: optedOut };
        savedRef.current = value;
        draftRef.current = current;
        setSaved(value);
        setDraft(current);
        setAnalyticsOptOut(optedOut);
        setAnalyticsConsent(!optedOut);
        setFeedbackSettings({
          ui_sounds: value.ui_sounds,
          haptics: value.haptics,
        });
        applyVisualPreferences(value);
        applyPlaybackSettings(value);
      })
      .catch(() => {
        if (active) setLoadError(t("settings.read_error"));
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only on retry, not on language change
  }, [attempt]);

  // Saving the account's language and appearance applies them to the app, not only this screen.
  function applyToApp(settings: LearnerSettings) {
    const current = ui.current.preferences;
    const next = {
      locale:
        sidebarLocale.current()?.locale ??
        resolveLocale(session.current()?.locale ?? settings.locale),
      appearance: settings.appearance,
      reduceMotion: settings.motion === "reduce",
    };
    if (
      next.locale !== current.locale ||
      next.appearance !== current.appearance ||
      next.reduceMotion !== current.reduceMotion
    )
      ui.current.updateUi(next);
  }

  /** The server's answer is in: apply it, keeping choices that are still on their way. */
  function applySaved(result: LearnerSettings) {
    const previous = savedRef.current;
    savedRef.current = result;
    setSaved(result);
    const effective: LearnerSettings = { ...result };
    for (const field of unconfirmed.current.keys())
      Object.assign(effective, { [field]: draftRef.current[field] });
    if (previous.narration !== result.narration) notifyNarrationChanged();
    setFeedbackSettings({
      ui_sounds: effective.ui_sounds,
      haptics: effective.haptics,
    });
    if (!draftRef.current.analytics_opt_out) {
      if (previous.appearance !== result.appearance)
        trackAppearanceChanged(result.appearance);
      if (previous.ui_sounds !== result.ui_sounds) trackPreference("ui_sounds");
      if (previous.haptics !== result.haptics) trackPreference("haptics");
    }
    applyVisualPreferences(effective);
    applyPlaybackSettings(effective);
    applyToApp(effective);
  }

  function write(field: SettingName): Promise<LearnerSettings | undefined> {
    const value = draftRef.current[field];
    if (field === "locale") {
      // The same path as the sidebar menu, so the account locale sync does not revert it.
      const locale = resolveLocale(String(value));
      const chosen = sidebarLocale.choose(locale);
      if (chosen)
        return chosen.then((result) => {
          if (result === null) throw new Error("locale not saved");
          return result;
        });
      return profileApi.saveSettings({ locale });
    }
    const result = queue.current
      .catch(() => {})
      .then(() => profileApi.saveSettings({ [field]: value }));
    queue.current = result;
    return result;
  }

  function send(field: SettingName) {
    window.clearTimeout(timers.current.get(field));
    timers.current.delete(field);
    const edit = unconfirmed.current.get(field);
    const value = draftRef.current[field];
    const section = sectionOf(field);
    const isNewest = () => unconfirmed.current.get(field) === edit;
    setWriting((count) => count + 1);
    const settle = () => setWriting((count) => count - 1);
    void write(field).then(
      (result) => {
        settle();
        // Undefined: a newer language choice replaced this one.
        if (!result) return;
        const newest = isNewest();
        if (newest) {
          unconfirmed.current.delete(field);
          draftRef.current = { ...draftRef.current, [field]: result[field] };
          setDraft(draftRef.current);
          if (field === "analytics_opt_out") {
            setAnalyticsOptOut(value === true);
            if (value === false) setAnalyticsConsent(true);
          }
        }
        applySaved(result);
        if (!newest) return;
        setDone((current) => ({ ...current, [section]: true }));
        // Turning analytics off sends nothing about itself.
        if (!draftRef.current.analytics_opt_out)
          trackSettingChanged(field, section);
      },
      () => {
        settle();
        if (!isNewest()) return;
        setFailed((current) => [...current.filter((f) => f !== field), field]);
        if (field === "analytics_opt_out" && value === false)
          setAnalyticsConsent(false);
        else if (!draftRef.current.analytics_opt_out)
          trackSettingSaveFailed(field, section);
      },
    );
  }

  function change<K extends SettingName>(
    field: K,
    value: LearnerSettings[K],
    { typed = false } = {},
  ) {
    draftRef.current = { ...draftRef.current, [field]: value };
    setDraft(draftRef.current);
    unconfirmed.current.set(field, ++edits.current);
    setDone((current) => ({ ...current, [sectionOf(field)]: false }));
    setFailed((current) => current.filter((f) => f !== field));
    // Opting out applies before any request leaves.
    if (field === "analytics_opt_out" && value === true) {
      setAnalyticsOptOut(true);
      setAnalyticsConsent(false);
    }
    if (field === "auto_send_after_dictation") setAutoSend(value === true);
    if (field === "appearance")
      updateUi({ appearance: value as LearnerSettings["appearance"] });
    if (field === "locale") updateUi({ locale: resolveLocale(String(value)) });
    window.clearTimeout(timers.current.get(field));
    if (typed)
      timers.current.set(
        field,
        window.setTimeout(() => latestSend.current(field), typingDelay),
      );
    else send(field);
  }

  /** Blur: send a typed change now instead of waiting for the delay. */
  function flush(field: SettingName) {
    if (timers.current.has(field)) latestSend.current(field);
  }

  const latestSend = useRef(send);
  useEffect(() => {
    latestSend.current = send;
  });
  useEffect(() => {
    const waiting = timers.current;
    // Leaving Settings sends what is still waiting.
    return () => {
      for (const field of [...waiting.keys()]) latestSend.current(field);
    };
  }, []);

  /** The guided daily goal chat saved these fields itself. */
  function adopt(fields: Partial<LearnerSettings>) {
    const changed = settingNames.filter(
      (name) => name in fields && fields[name] !== savedRef.current[name],
    );
    savedRef.current = { ...savedRef.current, ...fields };
    draftRef.current = { ...draftRef.current, ...fields };
    setSaved(savedRef.current);
    setDraft(draftRef.current);
    if (!draftRef.current.analytics_opt_out)
      for (const name of changed) trackSettingChanged(name, sectionOf(name));
  }

  return {
    saved,
    draft,
    loadError,
    busy: (saved === null && loadError === "") || writing > 0,
    reload() {
      setLoadError("");
      setAttempt((value) => value + 1);
    },
    change,
    flush,
    adopt,
    isDone: (section: SectionId) => done[section] === true,
    failedIn: (section: SectionId) =>
      failed.filter((field) => sectionOf(field) === section),
    retry(section: SectionId) {
      for (const field of failed.filter((f) => sectionOf(f) === section)) {
        setFailed((current) => current.filter((f) => f !== field));
        send(field);
      }
    },
  };
}

type Autosave = ReturnType<typeof useAutosavedSettings>;

function Toggle({
  settings,
  field,
  label,
  checked,
  onToggle,
  testId,
}: {
  settings: Autosave;
  field: SettingName;
  label: string;
  checked: boolean;
  /** For fields whose stored value is not the checkbox state. */
  onToggle?: (checked: boolean) => void;
  testId?: string;
}) {
  return (
    <label data-setting={field}>
      <input
        type="checkbox"
        data-testid={testId}
        checked={checked}
        onChange={(event) =>
          onToggle
            ? onToggle(event.target.checked)
            : settings.change(field, event.target.checked)
        }
      />
      {label}
    </label>
  );
}

function LearningFields({ settings }: { settings: Autosave }) {
  const { t, preferences } = useUiPreferences();
  const { draft, change, flush } = settings;
  const guidedGoal = guidedEnabled("rest");
  const number =
    (field: "daily_xp" | "daily_minutes") =>
    (event: ChangeEvent<HTMLInputElement>) =>
      change(
        field,
        event.target.value === "" ? null : Number(event.target.value),
        { typed: true },
      );
  return (
    <>
      <div className="settings-segmented" data-setting="locale">
        <Segmented
          label={t("settings.language")}
          options={languages.map((value) => ({
            value,
            label: t(`lang.${value}`),
            lang: value,
          }))}
          value={preferences.locale === "ar" ? "ar" : "en"}
          onChange={(value) => change("locale", value)}
        />
      </div>
      <label data-setting="time_zone">
        {t("settings.time_zone")}
        <input
          aria-label={t("settings.time_zone")}
          value={draft.time_zone}
          onChange={(event) =>
            change("time_zone", event.target.value, { typed: true })
          }
          onBlur={() => flush("time_zone")}
        />
      </label>
      {guidedGoal ? (
        <Suspense fallback={null}>
          <GuidedDailyGoalRow
            settings={draft}
            onMinutes={(minutes) => change("daily_minutes", minutes)}
            onSaved={settings.adopt}
          />
        </Suspense>
      ) : (
        <>
          <label data-setting="daily_xp">
            {t("settings.daily_xp")}
            <input
              aria-label={t("settings.daily_xp")}
              type="number"
              min="1"
              max="10000"
              value={draft.daily_xp ?? ""}
              onChange={number("daily_xp")}
              onBlur={() => flush("daily_xp")}
            />
          </label>
          <label data-setting="daily_minutes">
            {t("settings.daily_minutes")}
            <input
              aria-label={t("settings.daily_minutes")}
              type="number"
              min="1"
              max="1440"
              value={draft.daily_minutes ?? ""}
              onChange={number("daily_minutes")}
              onBlur={() => flush("daily_minutes")}
            />
          </label>
        </>
      )}
      <Toggle
        settings={settings}
        field="narration"
        label={t("settings.narration")}
        checked={draft.narration}
      />
      <label data-setting="narration_speed">
        {t("settings.speed")}
        <select
          value={draft.narration_speed}
          onChange={(event) =>
            change("narration_speed", Number(event.target.value))
          }
        >
          {[0.75, 1, 1.25, 1.5, 1.75].map((speed) => (
            <option key={speed} value={speed}>
              {speed}×
            </option>
          ))}
        </select>
      </label>
      <Toggle
        settings={settings}
        field="captions"
        label={t("settings.captions")}
        checked={draft.captions}
      />
      <Toggle
        settings={settings}
        field="autoplay"
        label={t("settings.autoplay")}
        checked={draft.autoplay}
      />
      <Toggle
        settings={settings}
        field="auto_send_after_dictation"
        label={t("voice.auto_send")}
        checked={draft.auto_send_after_dictation}
        testId="setting-auto-send"
      />
      <Toggle
        settings={settings}
        field="fullscreen_on_rotate"
        label={t("settings.rotate_full")}
        checked={draft.fullscreen_on_rotate}
      />
    </>
  );
}

function AppearanceFields({ settings }: { settings: Autosave }) {
  const { t } = useUiPreferences();
  const { draft, change } = settings;
  return (
    <>
      <div className="settings-segmented" data-setting="appearance">
        <Segmented
          label={t("settings.appearance")}
          options={themes.map(({ value, icon }) => ({
            value,
            icon,
            label: t(`settings.${value}`),
          }))}
          value={draft.appearance}
          onChange={(value) => change("appearance", value)}
        />
      </div>
      <label className="preference-motion" data-setting="motion">
        <input
          type="checkbox"
          aria-labelledby="settings-motion"
          aria-describedby="settings-motion-hint"
          checked={draft.motion === "reduce"}
          onChange={(event) =>
            change("motion", event.target.checked ? "reduce" : "system")
          }
        />
        <span className="preference-motion-label">
          <span id="settings-motion">{t("settings.motion")}</span>
          <span className="preference-motion-hint" id="settings-motion-hint">
            {t("settings.motion_hint")}
          </span>
        </span>
      </label>
      <label data-setting="text_size">
        {t("settings.text_size")}
        <select
          value={draft.text_size}
          onChange={(event) => change("text_size", Number(event.target.value))}
        >
          {[0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5].map((size) => (
            <option key={size} value={size}>
              {Math.round(size * 100)}%
            </option>
          ))}
        </select>
      </label>
      <Toggle
        settings={settings}
        field="ui_sounds"
        label={t("settings.ui_sounds")}
        checked={draft.ui_sounds}
      />
      <label data-setting="haptics">
        {t("settings.haptics")}
        <select
          aria-label={t("settings.haptics")}
          value={draft.haptics}
          onChange={(event) =>
            change("haptics", event.target.value as LearnerSettings["haptics"])
          }
        >
          <option value="system">{t("settings.system")}</option>
          <option value="on">{t("settings.on")}</option>
          <option value="off">{t("settings.off")}</option>
        </select>
      </label>
      <Button
        data-control="reset"
        variant="quiet"
        onClick={() => {
          trackPreference("reset");
          change("appearance", "system");
          change("motion", "system");
        }}
      >
        {t("settings.reset")}
      </Button>
    </>
  );
}

function NotificationFields({ settings }: { settings: Autosave }) {
  const { t } = useUiPreferences();
  const { draft, change, flush } = settings;
  return (
    <>
      <Toggle
        settings={settings}
        field="reminder_enabled"
        label={t("settings.reminders")}
        checked={draft.reminder_enabled ?? false}
      />
      <label data-setting="reminder_time">
        {t("settings.reminder_time")}
        <input
          aria-label={t("settings.reminder_time")}
          type="time"
          value={draft.reminder_time}
          onChange={(event) =>
            change("reminder_time", event.target.value, { typed: true })
          }
          onBlur={() => flush("reminder_time")}
        />
      </label>
    </>
  );
}

/** The saved status and the recoverable error of one section. */
function SectionStatus({
  settings,
  section,
}: {
  settings: Autosave;
  section: SectionId;
}) {
  const { t } = useUiPreferences();
  return (
    <>
      <p role="status" className="settings-status">
        {settings.isDone(section) ? t("settings.saved") : ""}
      </p>
      {settings.failedIn(section).length > 0 && (
        <div className="settings-error">
          <Feedback tone="danger" title={t("settings.save_error")} blocking />
          <Button variant="secondary" onClick={() => settings.retry(section)}>
            {t("settings.retry_load")}
          </Button>
        </div>
      )}
    </>
  );
}

function PageLink({ href, label }: { href: string; label: string }) {
  return (
    <AppLink className="settings-row" href={href}>
      <span>{label}</span>
      <Icon name="chevron" className="settings-chevron" />
    </AppLink>
  );
}

function SectionBody({ id, settings }: { id: SectionId; settings: Autosave }) {
  const { t, preferences } = useUiPreferences();
  const fields = (children: React.ReactNode) =>
    settings.saved && (
      <fieldset data-section={id}>
        <legend>{t(sectionMeta[id].label)}</legend>
        {children}
      </fieldset>
    );
  switch (id) {
    case "account":
      return (
        <>
          <SocialIdentity compact />
          <PageLink href="/settings/sessions" label={t("settings.sessions")} />
        </>
      );
    case "learning":
      return (
        <>
          {fields(<LearningFields settings={settings} />)}
          <PageLink
            href="/settings/characters"
            label={t("settings.characters")}
          />
          <details>
            <summary>{t("mascot.guide")}</summary>
            <YourGuide />
          </details>
        </>
      );
    case "appearance":
      return fields(<AppearanceFields settings={settings} />);
    case "notifications":
      return fields(<NotificationFields settings={settings} />);
    case "privacy":
      return (
        <>
          {fields(
            <Toggle
              settings={settings}
              field="analytics_opt_out"
              label={t("settings.analytics")}
              checked={!settings.draft.analytics_opt_out}
              onToggle={(on) => settings.change("analytics_opt_out", !on)}
            />,
          )}
          <PrivacySettings />
          <AccountPrivacy />
        </>
      );
    case "billing":
      return (
        <>
          <PageLink href="/credits" label={t("settings.wallet")} />
          <PageLink href="/credits/billing" label={t("settings.billing")} />
        </>
      );
    case "about":
      return (
        <>
          <p>{t("settings.version", { version: appVersion })}</p>
          <Button
            data-control="shortcuts"
            variant="quiet"
            onClick={openShortcutHelp}
          >
            {shortcutMessage(preferences.locale, "show_help")}
          </Button>
          <Button
            variant="quiet"
            onClick={() => {
              requestReplay(session.current()?.id ?? "");
              navigateTo("/");
            }}
          >
            {t("onboarding.replay")}
          </Button>
          <a className="shell-link" href="/open-source-notices.html">
            {t("settings.notices")}
          </a>
        </>
      );
  }
}

/** `section` comes from `/settings/$section`; without it phones show the list of sections. */
export function Settings({ section }: { section?: SectionId }) {
  const { t } = useUiPreferences();
  const settings = useAutosavedSettings();
  const mobile = useMobileLayout();
  const current = mobile ? section : (section ?? "account");
  // Back goes through history only when the list is what the Learner came from.
  const fromList = useRef(false);
  const viewed = useRef<SectionId | undefined>(undefined);
  // Wait for the account's consent before reporting a view.
  const known = settings.saved !== null || settings.loadError !== "";
  useEffect(() => {
    if (!known || viewed.current === current) return;
    viewed.current = current;
    const entry = takeSectionEntry();
    if (current)
      // Desktop `/settings` opens the first tab.
      trackSettingsSectionViewed(
        current,
        entry ?? (section ? "deep_link" : "tab"),
      );
  }, [current, section, known]);

  const link = (id: SectionId, entry: "list" | "tab") => ({
    href: `/settings/${id}`,
    onClick: () => {
      markSectionEntry(entry);
      fromList.current = entry === "list";
    },
  });

  return (
    <section className="settings-page" aria-busy={settings.busy}>
      <PageHeader
        title={t("settings.title")}
        description={
          mobile && section ? t(sectionMeta[section].label) : undefined
        }
        leading={
          mobile && section ? (
            <button
              type="button"
              className="settings-back"
              aria-label={t("settings.back")}
              onClick={() =>
                fromList.current ? history.back() : navigateTo("/settings")
              }
            >
              <Icon name="back" />
            </button>
          ) : undefined
        }
      />
      {!mobile && (
        <nav className="settings-tabs" aria-label={t("settings.title")}>
          {sectionIds.map((id) => (
            <AppLink
              key={id}
              {...link(id, "tab")}
              aria-current={current === id ? "page" : undefined}
            >
              {t(sectionMeta[id].label)}
            </AppLink>
          ))}
        </nav>
      )}
      {mobile && !section && (
        <nav className="settings-hub" aria-label={t("settings.title")}>
          <ul>
            {sectionIds.map((id) => (
              <li key={id}>
                <AppLink {...link(id, "list")} className="settings-row">
                  <Icon name={sectionMeta[id].icon} accent="secondary" />
                  <span>{t(sectionMeta[id].label)}</span>
                  <Icon name="chevron" className="settings-chevron" />
                </AppLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {current && (
        <div className="settings-section" key={current}>
          {!settings.saved && !settings.loadError && (
            <p role="status">{t("settings.loading")}</p>
          )}
          {settings.loadError && (
            <>
              <Feedback tone="danger" title={settings.loadError} blocking />
              <Button onClick={settings.reload}>
                {t("settings.retry_load")}
              </Button>
            </>
          )}
          <SectionBody id={current} settings={settings} />
          <SectionStatus settings={settings} section={current} />
        </div>
      )}
    </section>
  );
}

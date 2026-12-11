// The Settings information architecture: seven sections and the fields each one holds.
// No runtime imports: the router and analytics load this in the first chunk.
import type { SettingsFields } from "./learner-context";

export const sectionIds = [
  "account",
  "learning",
  "appearance",
  "notifications",
  "privacy",
  "billing",
  "about",
] as const;
export type SectionId = (typeof sectionIds)[number];
export const isSectionId = (value: unknown): value is SectionId =>
  sectionIds.includes(value as SectionId);

/** Every settings field the Learner edits here (closed list, also `setting_id` in analytics). */
export const settingNames = [
  "analytics_opt_out",
  "appearance",
  "motion",
  "narration",
  "narration_speed",
  "captions",
  "text_size",
  "ui_sounds",
  "haptics",
  "locale",
  "time_zone",
  "daily_minutes",
  "daily_xp",
  "reminder_enabled",
  "reminder_time",
  "fullscreen_on_rotate",
  "autoplay",
  "auto_send_after_dictation",
] as const satisfies readonly (keyof SettingsFields)[];
export type SettingName = (typeof settingNames)[number];

export const sectionFields: Record<SectionId, readonly SettingName[]> = {
  account: [],
  learning: [
    "locale",
    "time_zone",
    "daily_minutes",
    "daily_xp",
    "narration",
    "narration_speed",
    "captions",
    "autoplay",
    "auto_send_after_dictation",
    "fullscreen_on_rotate",
  ],
  appearance: ["appearance", "motion", "text_size", "ui_sounds", "haptics"],
  notifications: ["reminder_enabled", "reminder_time"],
  privacy: ["analytics_opt_out"],
  billing: [],
  about: [],
};
export const sectionOf = (field: SettingName): SectionId =>
  sectionIds.find((id) => sectionFields[id].includes(field))!;

/** `/settings#<hash>` links from before the sections had their own paths. */
export const legacySections: Record<string, SectionId> = {
  look: "appearance",
  audio: "learning",
  goals: "learning",
  privacy: "privacy",
  account: "account",
};

/** How the Learner reached a section (closed enum). */
export const sectionEntries = [
  "list",
  "tab",
  "deep_link",
  "legacy_hash",
] as const;
export type SectionEntry = (typeof sectionEntries)[number];

let nextEntry: SectionEntry | undefined;
/** The link or redirect that opens a section says how; the screen reads it once. */
export const markSectionEntry = (entry: SectionEntry) => {
  nextEntry = entry;
};
export function takeSectionEntry(): SectionEntry | undefined {
  const entry = nextEntry;
  nextEntry = undefined;
  return entry;
}

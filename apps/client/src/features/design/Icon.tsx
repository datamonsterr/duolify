// One icon set for the whole app (human-factors rule: same function, same icon, same place).
// Icon-only controls are limited to `iconOnlyAllowlist`; every other icon needs a visible label.
const paths = {
  sun: "M12 3v2 M12 19v2 M3 12h2 M19 12h2 M5.6 5.6 7 7 M17 17l1.4 1.4 M18.4 5.6 17 7 M7 17l-1.4 1.4 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  moon: "M20 15.5A8 8 0 0 1 8.5 4 8 8 0 1 0 20 15.5z",
  home: "M3 11 12 4l9 7v9h-6v-6H9v6H3z",
  courses: "m2 8 10-5 10 5-10 5z M2 13l10 5 10-5 M2 18l10 5 10-5",
  friends:
    "M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21c0-8 12-8 12 0 M17 4a4 4 0 0 1 0 8 M17 15c4 0 5 3 5 6",
  flag: "M5 21V3h13l-3 5 3 5H5",
  note: "M6 3h9l4 4v14H6z M14 3v5h5 M9 13h7 M9 17h5",
  bookmark: "M6 3h12v18l-6-4-6 4z",
  gem: "M7 4h10l4 5-9 11L3 9z M3 9h18 M10 4 8 9l4 11 4-11-2-5",
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M4 21c0-9 16-9 16 0",
  settings: "M4 7h16 M4 17h16 M8 4v6 M16 14v6",
  more: "M5 12h.01 M12 12h.01 M19 12h.01",
  menu: "M4 6h16 M4 12h16 M4 18h16",
  look: "M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2-.6-1.2 0-2.5 1.5-2.500H17a4 4 0 0 0 4-4 9 9 0 0 0-9-9z",
  audio: "M4 9v6h4l5 4V5L8 9z M16 9a4 4 0 0 1 0 6 M18.5 6.5a8 8 0 0 1 0 11",
  goal: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 12h.01",
  lock: "M6 11h12v10H6z M8 11V7a4 4 0 0 1 8 0v4",
  chevron: "m9 6 6 6-6 6",
  close: "M6 6l12 12 M18 6 6 18",
  back: "m15 6-6 6 6 6",
  check: "m5 12 5 5 9-10",
  sparkle: "M12 2c0 6-4 10-10 10 6 0 10 4 10 10 0-6 4-10 10-10-6 0-10-4-10-10z",
  hourglass:
    "M6 3h12 M6 21h12 M7 3v3c0 2 2 4 5 6 3 2 5 4 5 6v3 M17 3v3c0 2-2 4-5 6-3 2-5 4-5 6v3",
  star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z",
  warning: "M12 3 2 20h20z M12 10v5 M12 18h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11v6 M12 8h.01",
  error: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M9 9l6 6 M15 9l-6 6",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4",
  add: "M12 5v14 M5 12h14",
  share: "M12 3v13 M7 8l5-5 5 5 M5 14v7h14v-7",
  play: "M7 4v16l13-8z",
  pause: "M7 4v16 M17 4v16",
  previous: "M6 5v14 M20 5v14L8 12z",
  next: "M18 5v14 M4 5v14l12-7z",
  send: "M3 11 21 3l-8 18-2-8z",
  microphone:
    "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z M5 11a7 7 0 0 0 14 0 M12 18v3",
  volume: "M4 9v6h4l5 4V5L8 9z M16 9a4 4 0 0 1 0 6",
  mute: "M4 9v6h4l5 4V5L8 9z M16 9l5 6 M21 9l-5 6",
  fullscreen: "M4 9V4h5 M20 9V4h-5 M4 15v5h5 M20 15v5h-5",
  captions: "M3 6h18v12H3z M8 10h2 M14 10h2 M7 14h4 M13 14h4",
  stop: "M6 6h12v12H6z",
  replay: "M3 12a9 9 0 1 0 3-6.7 M3 4v5h5",
  transcript: "M4 6h16 M4 10h16 M4 14h10 M4 18h12",
  select: "M4 8V4h4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4",
  theme: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 3v18 M12 3a9 9 0 0 1 0 18z",
  ask: "M4 5h16v11H9l-5 4z M9 10h.01 M12 10h.01 M15 10h.01",
  autoplay: "m5 6 6 6-6 6 M12 6l6 6-6 6",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  keyboard: "M3 6h18v12H3z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10",
  download: "M12 3v13 M7 11l5 5 5-5 M5 21h14",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  steer: "M4 7h16 M4 17h16 M9 4v6 M15 14v6",
  outline: "M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01",
  offline:
    "M1 1l22 22 M16.7 11.1A11 11 0 0 1 19 12.6 M5 12.6a11 11 0 0 1 5.2-2.4 M10.7 5.1A16 16 0 0 1 22.6 9 M1.4 9a16 16 0 0 1 4.7-2.9 M8.5 16.1a6 6 0 0 1 7 0 M12 20h.01",
  voicenote:
    "M6 3h9l4 4v14H6z M14 3v5h5 M12 10a1.5 1.5 0 0 0-1.5 1.5v2a1.5 1.5 0 0 0 3 0v-2A1.5 1.5 0 0 0 12 10z M9.5 14a2.5 2.5 0 0 0 5 0 M12 16.5v2",
} as const;
export type IconName = keyof typeof paths;

/** Icon-only controls may use only these (spec: universal set). */
export const iconOnlyAllowlist: readonly IconName[] = [
  "sun",
  "moon",
  "play",
  "pause",
  "previous",
  "next",
  "check",
  "flag",
  "close",
  "back",
  "more",
  "menu",
  "search",
  "add",
  "send",
  "microphone",
  "voicenote",
  "volume",
  "mute",
  "replay",
  "fullscreen",
  "captions",
  "settings",
  "share",
  "bookmark",
  "home",
  "theme",
  "globe",
  "keyboard",
];

export function Icon({
  name,
  className = "",
  accent,
}: {
  name: IconName;
  className?: string;
  accent?: string;
}) {
  return (
    <svg
      className={`nav-icon ${accent ? `nav-icon-${accent}` : ""} ${className}`}
      data-icon={name}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

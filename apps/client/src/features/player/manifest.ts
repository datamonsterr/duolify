import { session } from "../accounts/session";
import { bridgeScript } from "../lesson-player/bridge";
import {
  fallbackTimeline,
  motionTimelineEnabled,
  validTimeline,
  type MotionStep,
} from "../lesson-player/timeline";
import { openLesson, preparedDocument } from "./cache";
import type { LessonCastSnapshot, SlideSegment } from "../characters/types";
import {
  EXPRESSIONS_V2,
  POSES,
  type ExpressionV2,
  type Pose,
} from "../characters/types-v2";
export type Checkpoint = { id: string; at_ms: number };
export type ManifestSlide = {
  html_sha256: string;
  asset_sha256: Record<string, string>;
  slide_id: string;
  duration_ms: number;
  html_url: string;
  assets: string[];
  checkpoints: Checkpoint[];
  narration_status: "disabled" | "pending" | "ready" | "failed";
  /** Fixed code for a disabled slide, for example insufficient_credits. */
  narration_reason?: string;
  /** Present only when narration_status is ready; routes are owner-only. */
  narration?: {
    audio_url: string;
    alignment_url: string;
    duration_ms: number;
    characters: number;
  };
  narration_text: string;
  explanation?: string;
  /** Pinned, validated character dialogue; absent for non-cast lessons. */
  segments?: SlideSegment[];
  timeline?: MotionStep[];
};
export type Manifest = {
  lesson_id: string;
  course_id: string;
  title: string;
  version: number;
  asset_origin: string;
  slides: ManifestSlide[];
  /** Immutable Cast pinned when the generation job started. */
  cast?: LessonCastSnapshot;
  /** KR-2 checkpoint cards; served only while the interaction_cards flag is on. */
  interactions?: Interaction[];
};
export type KeyIdea = { id: string; text: string };
export type Interaction =
  | {
      kind: "guess_first";
      slide_id: string;
      checkpoint_id: string;
      prompt: string;
      choices: string[];
      answer_index: number;
    }
  | {
      kind: "explain_why" | "free_recall";
      slide_id: string;
      checkpoint_id: string;
      prompt: string;
      key_ideas: KeyIdea[];
      model_answer: string;
    };
const id = /^[A-Za-z0-9_-]{1,100}$/;
const plain = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= max * 4 &&
  !value.includes("<") &&
  !value.includes(">") &&
  ![...value].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
function validInteractions(value: unknown, slides: unknown[]) {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 3) return false;
  const kinds = new Set<string>();
  const slideIds = new Set(
    slides.map((s) => (record(s) ? String(s.slide_id) : "")),
  );
  return value.every((card) => {
    if (
      !record(card) ||
      typeof card.kind !== "string" ||
      kinds.has(card.kind) ||
      card.checkpoint_id !== `interaction-${card.kind}` ||
      typeof card.slide_id !== "string" ||
      !slideIds.has(card.slide_id) ||
      !plain(card.prompt, 300)
    )
      return false;
    kinds.add(card.kind);
    if (card.kind === "guess_first")
      return (
        keys(card, [
          "kind",
          "slide_id",
          "checkpoint_id",
          "prompt",
          "choices",
          "answer_index",
        ]) &&
        Array.isArray(card.choices) &&
        card.choices.length >= 3 &&
        card.choices.length <= 4 &&
        card.choices.every((c) => plain(c, 200)) &&
        Number.isSafeInteger(card.answer_index) &&
        Number(card.answer_index) >= 0 &&
        Number(card.answer_index) < card.choices.length
      );
    if (card.kind !== "explain_why" && card.kind !== "free_recall")
      return false;
    const ideas = new Set<string>();
    return (
      keys(card, [
        "kind",
        "slide_id",
        "checkpoint_id",
        "prompt",
        "key_ideas",
        "model_answer",
      ]) &&
      plain(card.model_answer, 800) &&
      Array.isArray(card.key_ideas) &&
      card.key_ideas.length >= 2 &&
      card.key_ideas.length <= (card.kind === "explain_why" ? 3 : 4) &&
      card.key_ideas.every((idea) => {
        if (
          !record(idea) ||
          !keys(idea, ["id", "text"]) ||
          typeof idea.id !== "string" ||
          !id.test(idea.id) ||
          ideas.has(idea.id) ||
          !plain(idea.text, 200)
        )
          return false;
        ideas.add(idea.id);
        return true;
      })
    );
  });
}
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function omit(value: Record<string, unknown>, name: string) {
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== name));
}
function validCast(value: unknown) {
  if (value === undefined) return true;
  if (!record(value) || !record(value.speakers)) return false;
  const speakers = Object.entries(value.speakers);
  return (
    speakers.length >= 1 &&
    speakers.length <= 3 &&
    speakers.every(
      ([key, speaker]) =>
        id.test(key) &&
        record(speaker) &&
        speaker.speaker_key === key &&
        record(speaker.spec) &&
        Number.isSafeInteger(speaker.character_version),
    )
  );
}
const narrationStatuses = ["pending", "ready", "failed", "disabled"];
/** A segment's narration is closed-schema and its routes name only its own segment row. */
function validSegmentNarration(
  lesson: string,
  slide: string,
  index: number,
  n: unknown,
) {
  if (n === undefined) return true;
  if (!record(n) || !narrationStatuses.includes(String(n.status))) return false;
  const base = `/v1/lessons/${lesson}/slides/${slide}__s${index}/narration/`;
  const allowed = [
    "status",
    "reason",
    "audio_url",
    "alignment_url",
    "duration_ms",
    "characters",
    "voice_key",
    "voice_fallback",
  ];
  if (!Object.keys(n).every((k) => allowed.includes(k))) return false;
  for (const k of ["reason", "voice_key", "voice_fallback"])
    if (
      n[k] !== undefined &&
      (typeof n[k] !== "string" || !/^[a-z0-9_-]{1,64}$/.test(String(n[k])))
    )
      return false;
  if (n.status !== "ready")
    return (
      n.audio_url === undefined &&
      n.alignment_url === undefined &&
      n.duration_ms === undefined
    );
  return (
    n.audio_url === `${base}audio` &&
    n.alignment_url === `${base}alignment` &&
    Number.isSafeInteger(n.duration_ms) &&
    Number(n.duration_ms) > 0 &&
    Number.isSafeInteger(n.characters) &&
    Number(n.characters) > 0
  );
}
function validSegments(
  value: unknown,
  duration: number,
  lesson = "",
  slide = "",
) {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 12) return false;
  return value.every(
    (s, index) =>
      record(s) &&
      keys(omit(omit(s, "narration"), "pose"), [
        "speaker_key",
        "speaker_label",
        "text",
        "expression",
        "start_ms",
        "duration_ms",
      ]) &&
      validSegmentNarration(lesson, slide, index, s.narration) &&
      typeof s.speaker_key === "string" &&
      id.test(s.speaker_key) &&
      typeof s.speaker_label === "string" &&
      s.speaker_label.length <= 100 &&
      typeof s.text === "string" &&
      s.text.length > 0 &&
      s.text.length <= 280 &&
      EXPRESSIONS_V2.includes(s.expression as ExpressionV2) &&
      (s.pose === undefined || POSES.includes(s.pose as Pose)) &&
      Number.isSafeInteger(s.start_ms) &&
      Number.isSafeInteger(s.duration_ms) &&
      Number(s.start_ms) >= 0 &&
      Number(s.duration_ms) > 0 &&
      Number(s.start_ms) + Number(s.duration_ms) <= duration,
  );
}
function validNarration(lesson: string, slide: Record<string, unknown>) {
  const ready = slide.narration_status === "ready";
  const n = slide.narration;
  if (!ready) return n === undefined;
  // Pinned speakers narrate this slide segment by segment: the segments carry the audio.
  if (
    n === undefined &&
    Array.isArray(slide.segments) &&
    slide.segments.length > 0 &&
    slide.segments.some(
      (s) => record(s) && record(s.narration) && s.narration.status === "ready",
    ) &&
    slide.segments.every(
      (s) =>
        record(s) &&
        (s.narration === undefined ||
          (record(s.narration) && s.narration.status === "ready")),
    )
  )
    return true;
  const base = `/v1/lessons/${lesson}/slides/${String(slide.slide_id)}/narration/`;
  return (
    record(n) &&
    keys(n, ["audio_url", "alignment_url", "duration_ms", "characters"]) &&
    n.audio_url === `${base}audio` &&
    n.alignment_url === `${base}alignment` &&
    Number.isSafeInteger(n.duration_ms) &&
    Number(n.duration_ms) > 0 &&
    Number.isSafeInteger(n.characters) &&
    Number(n.characters) > 0
  );
}
function keys(value: Record<string, unknown>, names: string[]) {
  return (
    Object.keys(value).length === names.length &&
    names.every((name) => Object.prototype.hasOwnProperty.call(value, name))
  );
}
export function validAssetOrigin(origin: unknown): origin is string {
  if (typeof origin !== "string") return false;
  try {
    const url = new URL(origin);
    return (
      url.origin === origin &&
      !url.username &&
      !url.password &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(url.hostname))) &&
      !/[\s*'";<>\\]/.test(origin)
    );
  } catch {
    return false;
  }
}
export function isManifest(value: unknown): value is Manifest {
  if (
    !record(value) ||
    !keys(omit(omit(value, "cast"), "interactions"), [
      "lesson_id",
      "course_id",
      "title",
      "version",
      "asset_origin",
      "slides",
    ]) ||
    typeof value.lesson_id !== "string" ||
    !id.test(value.lesson_id) ||
    typeof value.course_id !== "string" ||
    !id.test(value.course_id) ||
    typeof value.title !== "string" ||
    value.title.length > 2000 ||
    !Number.isSafeInteger(value.version) ||
    Number(value.version) < 1 ||
    !validAssetOrigin(value.asset_origin) ||
    !validCast(value.cast) ||
    !Array.isArray(value.slides) ||
    value.slides.length < 1 ||
    value.slides.length > 100 ||
    !validInteractions(value.interactions, value.slides)
  )
    return false;
  const seen = new Set<string>();
  return value.slides.every((slide) => {
    if (!record(slide)) return false;
    const fields = omit(
      omit(omit(omit(slide, "segments"), "narration"), "narration_reason"),
      "timeline",
    );
    if (
      !(
        keys(fields, [
          "slide_id",
          "html_sha256",
          "asset_sha256",
          "duration_ms",
          "html_url",
          "assets",
          "checkpoints",
          "narration_status",
          "narration_text",
          "explanation",
        ]) ||
        keys(fields, [
          "slide_id",
          "duration_ms",
          "html_url",
          "assets",
          "checkpoints",
          "narration_status",
          "narration_text",
          "explanation",
        ]) ||
        keys(fields, [
          "slide_id",
          "html_sha256",
          "asset_sha256",
          "duration_ms",
          "html_url",
          "assets",
          "checkpoints",
          "narration_status",
          "narration_text",
        ]) ||
        keys(fields, [
          "slide_id",
          "duration_ms",
          "html_url",
          "assets",
          "checkpoints",
          "narration_status",
          "narration_text",
        ])
      ) ||
      typeof slide.slide_id !== "string" ||
      (slide.html_sha256 !== undefined &&
        (typeof slide.html_sha256 !== "string" ||
          !/^[a-f0-9]{64}$/.test(slide.html_sha256))) ||
      (slide.asset_sha256 !== undefined && !record(slide.asset_sha256)) ||
      !id.test(slide.slide_id) ||
      seen.has(slide.slide_id) ||
      !Number.isSafeInteger(slide.duration_ms) ||
      Number(slide.duration_ms) < 1 ||
      Number(slide.duration_ms) > 120000 ||
      !validSegments(
        slide.segments,
        Number(slide.duration_ms),
        String(value.lesson_id),
        slide.slide_id,
      ) ||
      slide.html_url !==
        `/v1/lessons/${value.lesson_id}/slides/${slide.slide_id}` ||
      !["disabled", "pending", "ready", "failed"].includes(
        String(slide.narration_status),
      ) ||
      (slide.narration_reason !== undefined &&
        (typeof slide.narration_reason !== "string" ||
          !/^[a-z_]{1,64}$/.test(slide.narration_reason))) ||
      !validNarration(String(value.lesson_id), slide) ||
      typeof slide.narration_text !== "string" ||
      slide.narration_text.length > 20000 ||
      !validTimeline(
        slide.timeline,
        Number(slide.duration_ms),
        slide.narration_text,
      ) ||
      (slide.explanation !== undefined &&
        (typeof slide.explanation !== "string" ||
          slide.explanation.length > 20000)) ||
      !Array.isArray(slide.assets) ||
      slide.assets.length > 100 ||
      (slide.asset_sha256 !== undefined &&
        (Object.keys(slide.asset_sha256).length !== slide.assets.length ||
          !slide.assets.every(
            (a) =>
              typeof a === "string" &&
              /^[a-f0-9]{64}$/.test(
                String((slide.asset_sha256 as Record<string, unknown>)[a]),
              ),
          ))) ||
      !slide.assets.every((a) => {
        try {
          const u = new URL(a);
          return (
            typeof a === "string" &&
            a.length <= 2000 &&
            u.origin === value.asset_origin &&
            !u.username &&
            !u.password &&
            !u.hash
          );
        } catch {
          return false;
        }
      }) ||
      !Array.isArray(slide.checkpoints) ||
      slide.checkpoints.length > 100
    )
      return false;
    seen.add(slide.slide_id);
    const checkpoints = new Set<string>();
    let last = -1;
    return slide.checkpoints.every((c) => {
      if (
        !record(c) ||
        !keys(c, ["id", "at_ms"]) ||
        typeof c.id !== "string" ||
        !id.test(c.id) ||
        checkpoints.has(c.id) ||
        !Number.isSafeInteger(c.at_ms) ||
        Number(c.at_ms) < 0 ||
        Number(c.at_ms) < last ||
        Number(c.at_ms) > Number(slide.duration_ms)
      )
        return false;
      checkpoints.add(c.id);
      last = Number(c.at_ms);
      return true;
    });
  });
}
export async function loadManifest(lessonId: string): Promise<Manifest> {
  return openLesson(lessonId);
}
export async function loadDocument(slide: ManifestSlide): Promise<string> {
  const prepared = preparedDocument(slide);
  if (prepared !== undefined) return prepared;
  const value = await session.request<unknown>(slide.html_url);
  if (
    !record(value) ||
    typeof value.html !== "string" ||
    value.html.length === 0 ||
    value.html.length > 1048576
  )
    throw new Error("document_unavailable");
  return value.html;
}
// The first parsed bytes install policy before any untrusted markup. Nested
// document tags are parsed inside this opaque-origin document, never the host.
export function sandboxDocument(
  html: string,
  origin: string,
  reduced: boolean,
  slide?: ManifestSlide,
  cached = false,
  timelineEnabled = motionTimelineEnabled(),
  slideIndex?: number,
) {
  if (origin !== "" && !validAssetOrigin(origin))
    throw new Error("invalid_manifest");
  const resource = cached || origin === "" ? "data:" : origin;
  const csp = `default-src 'none'; script-src 'unsafe-inline' ${resource}; style-src 'unsafe-inline' ${resource}; img-src ${resource}; media-src ${resource}; font-src ${resource}${resource === "data:" ? "" : " data:"}; connect-src ${cached || origin === "" ? "'none'" : origin}; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none';`;
  const bridge = slide
    ? bridgeScript(
        {
          duration: slide.duration_ms,
          checkpoints: slide.checkpoints,
          slideIndex,
        },
        fallbackTimeline(slide),
        timelineEnabled,
      )
    : "";
  return `<!doctype html><html data-motion="${reduced ? "reduce" : "full"}" data-motion-timeline="${timelineEnabled ? "on" : "off"}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><style>:root[data-motion="reduce"] *, :root[data-motion="reduce"] *::before, :root[data-motion="reduce"] *::after {animation:none!important;transition:none!important;scroll-behavior:auto!important} body {overflow-wrap:anywhere}</style>${bridge}</head><body>${html}</body></html>`;
}

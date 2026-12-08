import { playableSegments } from "../characters/narration";
import { parseAlignment } from "../narration/alignment";
import { fetchNarrationAlignment } from "../narration/cache";
import type { ManifestSlide } from "../player/manifest";

const effects = [
  "reveal",
  "fade_out",
  "slide_in",
  "highlight",
  "underline",
  "draw",
  "pulse",
  "count_up",
  "typewriter",
  "move_to",
  "dim_others",
] as const;

export type MotionStep = {
  at: number | { cue: number };
  target: string;
  effect: (typeof effects)[number];
  dur: number;
};

export const motionTimelineEnabled = () =>
  import.meta.env.VITE_FEATURE_MOTION_TIMELINE === "true";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function bounded(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

const words = (text: string) => [...text.matchAll(/[^\p{White_Space}]+/gu)];

export function validTimeline(
  value: unknown,
  duration: number,
  narration: string,
): value is MotionStep[] | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 24) return false;
  const count = words(narration).length;
  return value.every((step: unknown) => {
    if (!object(step) || Object.keys(step).length !== 4) return false;
    const { at, target, effect, dur } = step;
    return (
      typeof target === "string" &&
      target.length > 0 &&
      effects.includes(effect as MotionStep["effect"]) &&
      bounded(dur, 100, 4000) &&
      (bounded(at, 0, duration) ||
        (object(at) &&
          Object.keys(at).length === 1 &&
          bounded(at.cue, 0, count - 1)))
    );
  });
}

type TimedStep = Omit<MotionStep, "at"> & { at: number };

export function fallbackTimeline(slide: ManifestSlide): TimedStep[] {
  const count = Math.max(1, words(slide.narration_text).length);
  return (slide.timeline ?? []).map((step) => ({
    ...step,
    at:
      typeof step.at === "number"
        ? step.at
        : Math.round((slide.duration_ms * step.at.cue) / count),
  }));
}

export async function alignedTimelineTimes(slide: ManifestSlide) {
  const segments = playableSegments(slide);
  const sources = slide.narration
    ? [
        {
          text: slide.narration_text,
          url: slide.narration.alignment_url,
          offset: 0,
        },
      ]
    : segments.map((play) => ({
        text: play.segment.text,
        url: play.alignment_url,
        offset: play.offset_ms,
      }));
  // Character dialogue has its own audio. Its word indexes match only when it reads
  // the slide narration verbatim.
  const normalize = (text: string) =>
    words(text.normalize("NFC"))
      .map((word) => word[0])
      .join(" ");
  if (
    !sources.length ||
    normalize(sources.map((s) => s.text).join(" ")) !==
      normalize(slide.narration_text)
  )
    return null;
  const starts = (
    await Promise.all(
      sources.map(async ({ text, url, offset }) => {
        const alignment = parseAlignment(
          await fetchNarrationAlignment(url).catch(() => null),
          text,
        );
        let previous = 0;
        let codePoints = 0;
        return words(text).map(({ index = 0 }) => {
          codePoints += [...text.slice(previous, index)].length;
          previous = index;
          const ms = alignment?.start_ms[codePoints];
          return ms === undefined
            ? undefined
            : Math.min(slide.duration_ms, offset + ms);
        });
      }),
    )
  ).flat();
  return fallbackTimeline(slide).map((step, index) => {
    const at = slide.timeline?.[index].at;
    return typeof at === "object" ? (starts[at.cue] ?? step.at) : step.at;
  });
}

// Serialized into the opaque sandbox. Keep all frame-side logic self-contained.
export function motionTimeline(steps: TimedStep[]) {
  if (typeof Element.prototype.animate !== "function") return;
  type Tween = { index: number; values: (string | number)[]; easing?: string };
  const tracks = new Map<Element, Map<string, Tween[]>>();
  function add(
    el: Element,
    property: string,
    index: number,
    values: Tween["values"],
    easing?: string,
  ) {
    const properties = tracks.get(el) ?? new Map<string, Tween[]>();
    const tweens = properties.get(property) ?? [];
    tweens.push({ index, values, easing });
    properties.set(property, tweens);
    tracks.set(el, properties);
  }
  const countProperty = "--duolify-timeline-count";
  const canCount =
    typeof CSS !== "undefined" && typeof CSS.registerProperty === "function";
  if (canCount && steps.some(({ effect }) => effect === "count_up")) {
    CSS.registerProperty({
      name: countProperty,
      syntax: "<integer>",
      initialValue: "0",
      inherits: false,
    });
    const style = document.createElement("style");
    style.textContent = `.duo-timeline-count{display:inline-grid;counter-reset:duo-count var(${countProperty})}.duo-timeline-count>*{grid-area:1/1;opacity:0}.duo-timeline-count::after{grid-area:1/1;content:counter(duo-count) / ""}`;
    document.head.append(style);
  }
  const counters = new Map<Element, Element>();
  steps.forEach(({ target, effect }, index) => {
    const el = document.getElementById(target);
    if (!el) return;
    const css = getComputedStyle(el);
    switch (effect) {
      case "reveal":
        add(el, "opacity", index, [0, css.opacity]);
        break;
      case "fade_out":
        add(el, "opacity", index, [css.opacity, 0]);
        break;
      case "slide_in":
        add(el, "opacity", index, [0, css.opacity]);
        add(el, "translate", index, ["0 16px", css.translate]);
        break;
      case "highlight":
        add(el, "backgroundColor", index, [
          css.backgroundColor,
          "rgba(247, 180, 48, 0.4)",
        ]);
        break;
      case "underline":
        add(el, "textDecorationLine", index, ["underline", "underline"]);
        add(el, "textDecorationColor", index, ["transparent", css.color]);
        break;
      case "draw":
        if (el instanceof SVGGeometryElement) {
          const length = el.getTotalLength();
          if (length <= 0) break;
          add(el, "strokeDasharray", index, [`${length}px`, `${length}px`]);
          add(el, "strokeDashoffset", index, [`${length}px`, "0px"]);
        }
        break;
      case "pulse":
        add(el, "scale", index, [css.scale, "1.06", css.scale]);
        break;
      case "count_up": {
        const text = el.textContent?.trim() ?? "";
        const end = Number(text);
        if (
          !(el instanceof HTMLElement) ||
          !canCount ||
          !/^-?\d+$/.test(text) ||
          !Number.isSafeInteger(end)
        )
          break;
        let counter = counters.get(el);
        if (!counter) {
          if (el.childElementCount) break;
          counter = document.createElement("span");
          counter.className = "duo-timeline-count";
          const label = document.createElement("span");
          label.append(...Array.from(el.childNodes));
          counter.append(label);
          el.append(counter);
          counters.set(el, counter);
        }
        add(counter, countProperty, index, ["0", String(end)]);
        break;
      }
      case "typewriter": {
        const count = [...(el.textContent ?? "").trim()].length;
        if (count)
          add(
            el,
            "clipPath",
            index,
            ["inset(0 100% 0 0)", "inset(0 0 0 0)"],
            `steps(${count}, end)`,
          );
        break;
      }
      case "move_to":
        add(el, "translate", index, ["24px 0", css.translate]);
        break;
      case "dim_others":
        for (const sibling of Array.from(el.parentElement?.children ?? [])) {
          if (sibling === el) continue;
          const opacity = getComputedStyle(sibling).opacity;
          add(sibling, "opacity", index, [opacity, Number(opacity) * 0.35]);
        }
        break;
    }
  });

  // One animation per property keeps a later step's backward fill from hiding earlier steps.
  const animations = [...tracks].flatMap(([el, properties]) =>
    [...properties].map(([property, tweens]) => {
      const animation = el.animate([], { duration: 1, fill: "both" });
      animation.pause();
      return { effect: animation.effect as KeyframeEffect, property, tweens };
    }),
  );
  return (reduced: boolean, times: number[]) => {
    for (const { effect, property, tweens } of animations) {
      const ordered = tweens
        .slice()
        .sort((a, b) => times[a.index] - times[b.index]);
      const end = Math.max(
        1,
        ...ordered.map(
          ({ index }) => times[index] + (reduced ? 0 : steps[index].dur),
        ),
      );
      const frames: Keyframe[] = [];
      const hold = "steps(1, end)";
      ordered.forEach(({ index, values, easing }, order) => {
        const start = times[index];
        const finish = Math.min(
          start + steps[index].dur,
          times[ordered[order + 1]?.index] ?? end,
        );
        if (order === 0 && start > 0)
          frames.push({ [property]: values[0], offset: 0, easing: hold });
        if (reduced)
          frames.push({
            [property]: values[values.length - 1],
            offset: start / end,
            easing: hold,
          });
        else
          values.forEach((value, i) =>
            frames.push({
              [property]: value,
              offset:
                (start + ((finish - start) * i) / (values.length - 1)) / end,
              easing:
                i === values.length - 1 ? hold : (easing ?? "ease-in-out"),
            }),
          );
      });
      const last = frames[frames.length - 1];
      if (last.offset !== 1) frames.push({ ...last, offset: 1 });
      effect.setKeyframes(frames);
      effect.updateTiming({ duration: end });
    }
  };
}

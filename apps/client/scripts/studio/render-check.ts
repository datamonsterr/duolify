import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { chromium, type Frame, type Page } from "@playwright/test";
import { playerSlideDocument } from "../../src/features/lesson-player/slide-document";
import {
  fallbackTimeline,
  validTimeline,
  type MotionStep,
} from "../../src/features/lesson-player/timeline";
import {
  materialize,
  type LessonBundle,
} from "../../src/features/player/cache";
import {
  isManifest,
  type Manifest,
  type ManifestSlide,
} from "../../src/features/player/manifest";
import { measureSlide, lowContrast, type LayoutIssue } from "./render-rules";

export const STAGES = [
  { name: "1280x720", width: 1280, height: 720 },
  { name: "360x640", width: 360, height: 640 },
] as const;

type Stage = { name: string; width: number; height: number };
type TimedStep = ReturnType<typeof fallbackTimeline>[number];
export type CompiledSlide = {
  scene: string;
  html: string;
  assetOrigin?: string;
  durationMs?: number;
  timeline?: MotionStep[];
  narrationText?: string;
  checkpoints?: ManifestSlide["checkpoints"];
  cast?: Manifest["cast"];
  segments?: ManifestSlide["segments"];
};
export type RenderIssue = LayoutIssue & {
  stage: string;
  scene: string;
  mode: string;
};

const digestPattern = /^[0-9a-f]{64}$/;
const blockedPages = new WeakSet<Page>();

export async function loadCompiledSlides(
  root: string,
  lessonId?: string,
): Promise<CompiledSlide[]> {
  const directory = await realpath(root);
  async function read(...segments: string[]) {
    const path = await realpath(join(directory, ...segments));
    const within = relative(directory, path);
    if (
      within === ".." ||
      within.startsWith(".." + sep) ||
      isAbsolute(within) ||
      !(await stat(path)).isFile()
    ) {
      throw new Error(`Invalid compiled file: ${segments.join("/")}`);
    }
    return readFile(path);
  }
  async function content(kind: string, hash: string, extension: string) {
    const file = await read("lessons", "studio", kind, hash + extension);
    if (createHash("sha256").update(file).digest("hex") !== hash) {
      throw new Error(
        `Compiled checksum mismatch: ${kind}/${hash}${extension}`,
      );
    }
    return file;
  }

  const lessons = await readdir(join(directory, "lessons"), {
    withFileTypes: true,
  });
  const slides: CompiledSlide[] = [];
  const fonts = new Map<string, string>();
  for (const lesson of lessons
    .filter(
      (entry) => entry.isDirectory() && (!lessonId || entry.name === lessonId),
    )
    .map(({ name }) => name)
    .sort()) {
    const manifestFile = await read("lessons", lesson, "manifest.json").catch(
      (error: NodeJS.ErrnoException) => {
        if (lesson === "studio" && error.code === "ENOENT") return null;
        throw error;
      },
    );
    if (manifestFile === null) continue;
    const manifest: unknown = JSON.parse(manifestFile.toString("utf8"));
    if (!isManifest(manifest) || manifest.lesson_id !== lesson) {
      throw new Error(`Invalid compiled manifest: ${lesson}`);
    }
    for (const entry of manifest.slides) {
      if (!digestPattern.test(entry.html_sha256 ?? "")) {
        throw new Error(
          `Missing compiled HTML checksum: ${lesson}/${entry.slide_id}`,
        );
      }
      const html = await content("html", entry.html_sha256, ".html");
      const assets = [];
      for (const url of entry.assets) {
        const hash = entry.asset_sha256?.[url];
        if (
          !hash ||
          !digestPattern.test(hash) ||
          url !== `${manifest.asset_origin}/lessons/studio/fonts/${hash}.woff2`
        ) {
          throw new Error(
            `Invalid compiled Slide asset: ${lesson}/${entry.slide_id}`,
          );
        }
        let data = fonts.get(hash);
        if (data === undefined) {
          data = (await content("fonts", hash, ".woff2")).toString("base64");
          fonts.set(hash, data);
        }
        assets.push({ url, data, mime: "font/woff2" });
      }
      const bundle: LessonBundle = {
        manifest,
        documents: {
          [entry.slide_id]: { html: html.toString("utf8"), assets },
        },
      };
      slides.push({
        scene: entry.slide_id,
        html: materialize(bundle, entry),
        assetOrigin: manifest.asset_origin,
        durationMs: entry.duration_ms,
        timeline: entry.timeline,
        narrationText: entry.narration_text,
        checkpoints: entry.checkpoints,
        cast: manifest.cast,
        segments: entry.segments,
      });
    }
  }
  if (lessonId && !slides.length) {
    throw new Error("Requested Lesson has no compiled Slides");
  }
  if (slides.length === 0)
    throw new Error("Compiled course contains no Slides");
  return slides;
}

function timing(slide: CompiledSlide) {
  const duration = slide.durationMs ?? 1000;
  const narration = slide.narrationText ?? "";
  if (
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    duration > 120000 ||
    !validTimeline(slide.timeline, duration, narration)
  ) {
    throw new Error(`Invalid Slide timeline: ${slide.scene}`);
  }
  const steps = fallbackTimeline({
    duration_ms: duration,
    narration_text: narration,
    timeline: slide.timeline,
  } as ManifestSlide);
  return { duration, steps };
}

async function mountSlide(
  page: Page,
  slide: CompiledSlide,
  stage: Stage,
  duration: number,
  reduced: boolean,
  timelineEnabled: boolean,
): Promise<Frame> {
  await page.setViewportSize({ width: stage.width, height: stage.height });
  await page.emulateMedia({
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  if (!blockedPages.has(page)) {
    await page.route("**/*", (route) => route.abort());
    blockedPages.add(page);
  }
  await page.setContent(
    "<!doctype html><body style='margin:0;overflow:hidden'></body>",
  );
  const html = playerSlideDocument(
    slide.html,
    { asset_origin: slide.assetOrigin ?? "", cast: slide.cast },
    {
      slide_id: slide.scene,
      duration_ms: duration,
      narration_text: slide.narrationText ?? "",
      checkpoints: slide.checkpoints ?? [],
      timeline: slide.timeline,
      segments: slide.segments,
    } as ManifestSlide,
    reduced,
    true,
    true,
    timelineEnabled,
  );
  await page.evaluate(
    (srcdoc) =>
      new Promise<void>((resolve) => {
        const frame = document.createElement("iframe");
        frame.name = "studio-render";
        frame.referrerPolicy = "no-referrer";
        frame.sandbox.add("allow-scripts");
        frame.style.cssText = "display:block;width:100vw;height:100vh;border:0";
        frame.onload = () => resolve();
        frame.srcdoc = srcdoc;
        document.body.replaceChildren(frame);
      }),
    html,
  );
  const frame = page.frame({ name: "studio-render" });
  if (!frame || frame.url() !== "about:srcdoc")
    throw new Error(`Could not load Slide: ${slide.scene}`);
  await frame.evaluate(async () => {
    document.body.getBoundingClientRect();
    await document.fonts.ready;
    window.addEventListener("message", (event) => {
      if (
        event.source === parent &&
        (event.data?.type === "seek" || event.data?.type === "tick")
      )
        queueMicrotask(() => {
          document.documentElement.dataset.studioTime = String(event.data.time);
        });
    });
    const urls = new Set<string>();
    for (const element of document.querySelectorAll("*")) {
      for (const pseudo of [null, "::before", "::after"]) {
        for (const match of getComputedStyle(
          element,
          pseudo,
        ).backgroundImage.matchAll(/url\("([^"]+)"\)/g)) {
          urls.add(match[1]);
        }
      }
    }
    await Promise.all([
      ...Array.from(document.images, (image) => image.decode().catch(() => {})),
      ...Array.from(urls, (url) => {
        const image = new Image();
        image.src = url;
        return image.decode().catch(() => {});
      }),
    ]);
  });
  return frame;
}

async function clock(
  page: Page,
  frame: Frame,
  time: number,
  type: "seek" | "tick",
  play = false,
) {
  await frame.evaluate(
    () => delete document.documentElement.dataset.studioTime,
  );
  await page.evaluate(
    ({ time, type, play }) => {
      const player = document.querySelector("iframe")?.contentWindow;
      if (play) player?.postMessage({ type: "play" }, "*");
      player?.postMessage({ type, time }, "*");
    },
    { time, type, play },
  );
  await frame.waitForFunction(
    (time) => document.documentElement.dataset.studioTime === String(time),
    time,
    { timeout: 5000 },
  );
}

function practiceCues(steps: TimedStep[], duration: number) {
  return steps
    .filter(({ target }) => /^__.+-hold$/.test(target))
    .map(({ target, at }) => ({ target, at: Math.min(at, duration - 1) }))
    .sort((a, b) => a.at - b.at);
}

async function playPractice(
  page: Page,
  frame: Frame,
  { target, at }: ReturnType<typeof practiceCues>[number],
  capture?: (target: string) => Promise<void>,
) {
  await clock(page, frame, at, "tick", true);
  const next = frame.locator(
    `[data-studio-widget]:has(> [id="${target}"]) [data-action="continue"]`,
  );
  await next.waitFor({ state: "visible" });
  await capture?.(target);
  await next.click();
}

function contentEnd(duration: number, steps: TimedStep[]) {
  const outgoing = steps.find(
    ({ target, effect, at, dur }) =>
      at + dur >= duration &&
      ((target === "root" && effect === "fade_out") ||
        (target === "__transition" && effect === "reveal")),
  );
  return outgoing ? Math.max(0, outgoing.at - 1) : duration;
}

export async function prepareSlide(
  page: Page,
  slide: CompiledSlide,
  stage: Stage,
  captureHold?: (target: string) => Promise<void>,
): Promise<Frame> {
  const { duration, steps } = timing(slide);
  const frame = await mountSlide(page, slide, stage, duration, true, true);
  const end = contentEnd(duration, steps);
  const holds = practiceCues(steps, duration).filter(({ at }) => at <= end);
  for (const hold of holds) await playPractice(page, frame, hold, captureHold);
  await clock(page, frame, end, holds.length ? "tick" : "seek");
  return frame;
}

export async function checkSlide(
  page: Page,
  slide: CompiledSlide,
  stage: Stage,
): Promise<RenderIssue[]> {
  const { duration, steps } = timing(slide);
  const end = contentEnd(duration, steps);
  const holds = practiceCues(steps, duration).filter(({ at }) => at <= end);
  const studioTimes = [
    ...holds.map(({ at }) => at),
    ...steps
      .filter(({ target }) => /^__.+-bubble-\d+$/.test(target))
      .map(({ at }) => at),
  ];
  const issues: RenderIssue[] = [];
  for (const reduced of [true, false]) {
    for (const enabled of [true, false]) {
      const mode = `${reduced ? "reduced" : "full"}-timeline-${enabled ? "on" : "off"}`;
      const all = new Map<string, LayoutIssue>();
      const add = (issue: LayoutIssue) => all.set(JSON.stringify(issue), issue);
      const frame = await mountSlide(
        page,
        slide,
        stage,
        duration,
        reduced,
        enabled,
      );
      const castTimes =
        slide.segments?.flatMap(({ start_ms, duration_ms }) => [
          start_ms,
          start_ms + duration_ms,
        ]) ?? [];
      const effects = enabled
        ? steps.flatMap(({ at, dur, effect }) => {
            if (reduced) return [at];
            if (effect === "slide_in") return [at, at + 0.5, at + dur];
            if (effect === "pulse") return [at, at + dur / 2, at + dur];
            return [at, at + dur];
          })
        : [];
      const final = enabled || castTimes.length || studioTimes.length ? end : 0;
      const boundaries = [
        ...new Set([0, ...castTimes, ...studioTimes, ...effects, final]),
      ]
        .filter((time) => time <= final)
        .sort((a, b) => a - b);
      const midpoints =
        enabled && !reduced
          ? boundaries
              .slice(1)
              .map((time, index) => (boundaries[index] + time) / 2)
          : [];
      const times = [...boundaries, ...midpoints].sort((a, b) => a - b);
      async function sample(time: number, finalContent: boolean) {
        const layout = await frame.evaluate(measureSlide);
        layout.issues.forEach(add);
        if (finalContent) {
          layout.emptyRegions.forEach(add);
        }
        if (
          !layout.filled &&
          (finalContent || reduced || midpoints.includes(time))
        ) {
          add({
            elementId: "root",
            region: "stage",
            code: "render.blank_slide",
          });
        }
        if (layout.samples.length) {
          const background = await page.screenshot({
            scale: "css",
            style: `*, *::before, *::after { -webkit-text-fill-color: transparent !important; text-shadow: none !important; }
              svg text, svg text * { fill: transparent !important; stroke: transparent !important; }`,
          });
          const contrast = await frame.evaluate(lowContrast, {
            background: background.toString("base64"),
            samples: layout.samples,
          });
          contrast.forEach(add);
        }
      }
      for (const time of times) {
        for (const hold of holds.filter(({ at }) => at === time))
          await playPractice(page, frame, hold, () => sample(time, false));
        await clock(page, frame, time, holds.length ? "tick" : "seek");
        await sample(time, time === final);
      }
      for (const issue of all.values())
        issues.push({ stage: stage.name, scene: slide.scene, mode, ...issue });
    }
  }
  return issues;
}

export async function runRenderCheck(
  root: string,
  lessonId?: string,
): Promise<{ issues: RenderIssue[] }> {
  const slides = await loadCompiledSlides(root, lessonId);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      offline: true,
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    const issues: RenderIssue[] = [];
    for (const stage of STAGES) {
      for (const slide of slides)
        issues.push(...(await checkSlide(page, slide, stage)));
    }
    return { issues };
  } finally {
    await browser.close();
  }
}

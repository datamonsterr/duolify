import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

let vite;
let render;
let browser;

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  render = await vite.ssrLoadModule("/scripts/studio/render-check.ts");
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await vite?.close();
});

async function eachStage(slide, assertIssues) {
  for (const stage of render.STAGES) {
    const page = await browser.newPage();
    try {
      const issues = await render.checkSlide(page, slide, stage);
      for (const entry of issues) {
        assert.equal(entry.scene, slide.scene);
        assert.equal(entry.stage, stage.name);
      }
      assertIssues(issues, stage.name);
    } finally {
      await page.close();
    }
  }
}

test("real text geometry, line clamp, contrast and required regions diagnose both stages", async () => {
  const html = await readFile(
    new URL(
      "../../../engine/studio/fixtures/render/rules.html",
      import.meta.url,
    ),
    "utf8",
  );
  await eachStage({ scene: "render-rules", html }, (issues, stage) => {
    for (const [code, elementId, region] of [
      ["render.overflow", "wide", "body"],
      ["render.clipped", "clamp", "body"],
      ["render.contrast", "tone", "body"],
      ["render.empty_region", "callout-region", "callout"],
    ]) {
      assert.ok(
        issues.some(
          (entry) =>
            entry.code === code &&
            entry.elementId === elementId &&
            entry.region === region,
        ),
        `${stage}: missing ${code} on ${region}/${elementId} in ${JSON.stringify(issues)}`,
      );
    }
  });
});

test("an overlap during playback blocks even when the end state is clear", async () => {
  const html = `<style>
    html, body { margin: 0; }
    #root { width: 100vw; height: 100vh; color: #111; background: #fff; }
    section { position: relative; width: 100%; height: 100%; }
    p { position: absolute; top: 10px; left: 10px; margin: 0; }
  </style>
  <main id="root"><section data-duo-region="main">
    <p style="top:50px">Reference</p>
    <p id="first" data-duo-text>First result</p>
    <p id="second" data-duo-text>Second result</p>
  </section></main>`;
  const fade = { target: "first", effect: "fade_out", at: 900, dur: 200 };
  const reveal = { target: "second", effect: "reveal", at: 950, dur: 100 };
  await eachStage(
    { scene: "concurrent", html, durationMs: 1500, timeline: [fade, reveal] },
    (issues, stage) => {
      assert.ok(
        issues.some(
          (entry) =>
            entry.code === "render.overlap" &&
            entry.region === "main" &&
            entry.elementId === "first" &&
            entry.relatedElementId === "second",
        ),
        `${stage}: missed intermediate overlap in ${JSON.stringify(issues)}`,
      );
    },
  );
  await eachStage(
    {
      scene: "separate-windows",
      html,
      durationMs: 1500,
      timeline: [fade, { ...reveal, at: 1200 }],
    },
    (issues) => {
      assert.ok(issues.some(({ code }) => code === "render.overlap"));
      assert.ok(issues.every(({ mode }) => mode.endsWith("timeline-off")));
    },
  );
});

const markup = (
  content,
) => `<style>body { margin: 0; color: black; background: white; } p { margin: 0; }</style>
  <main id="root"><p data-duo-region="reference">Reference text</p>${content}</main>`;

test("detects chart text below 12 CSS px after SVG and CSS scaling, and overlapping values", async () => {
  const html = markup(`<section data-duo-region="chart">
    <svg width="300" height="100" viewBox="0 0 600 200">
      <text id="compound" x="25" y="50" font-size="18">121</text>
      <text id="simple" x="25" y="50" font-size="18">120</text>
      <text id="twelve" x="25" y="90" font-size="24">12 CSS px</text>
    </svg>
    <div style="transform:scale(.5);transform-origin:0 0"><p id="scaled">Scaled HTML</p></div>
    </section>`);
  await eachStage({ scene: "small-chart", html }, (issues) => {
    for (const id of ["compound", "simple", "scaled"])
      assert.ok(
        issues.some(
          ({ code, elementId }) =>
            code === "render.text_too_small" && elementId === id,
        ),
        JSON.stringify(issues),
      );
    assert.ok(
      !issues.some(
        ({ code, elementId }) =>
          code === "render.text_too_small" && elementId === "twelve",
      ),
    );
    assert.ok(
      issues.some(
        ({ code, elementId, relatedElementId }) =>
          code === "render.overlap" &&
          elementId === "compound" &&
          relatedElementId === "simple",
      ),
    );
  });
});

test("settled contrast includes animated opacity and dimmed siblings", async () => {
  const html = markup(`<section data-duo-region="main"><div style="opacity:.8">
    <p id="revealed" style="opacity:.3">Dim reveal</p></div>
    <div><p id="focus">Focus</p><p id="dimmed">Dimmed sibling</p></div></section>`);
  await eachStage(
    {
      scene: "opacity",
      html,
      timeline: [
        { at: 0, dur: 100, target: "revealed", effect: "reveal" },
        { at: 200, dur: 100, target: "focus", effect: "dim_others" },
      ],
    },
    (issues) => {
      for (const id of ["revealed", "dimmed"])
        assert.ok(
          issues.some(
            ({ mode, code, elementId }) =>
              mode?.endsWith("timeline-on") &&
              code === "render.contrast" &&
              elementId === id,
          ),
          JSON.stringify(issues),
        );
    },
  );
});

test("broken images, transparent SVG, and fully clipped content leave required regions empty", async () => {
  const html = markup(`
    <div id="broken" data-duo-region="broken" data-duo-required><img width="80" height="80" src="data:image/png;base64,bad"></div>
    <div id="unpainted" data-duo-region="svg" data-duo-required><svg width="60" height="60"><rect width="60" height="60" fill="none"/></svg></div>
    <div id="hidden" data-duo-region="hidden" data-duo-required><p style="clip-path:inset(100%)">Hidden</p></div>
    <div id="mask" data-duo-region="mask" data-duo-required><p style="mask-image:linear-gradient(transparent,transparent)">Hidden</p></div>
    <div data-duo-region="contain" style="contain:paint;height:12px"><p id="contained" style="padding-top:9px">Cut off</p></div>`);
  await eachStage({ scene: "invisible", html }, (issues) => {
    for (const id of ["broken", "unpainted", "hidden", "mask"])
      assert.ok(
        issues.some(
          ({ code, elementId }) =>
            code === "render.empty_region" && elementId === id,
        ),
        JSON.stringify(issues),
      );
    assert.ok(
      issues.some(
        ({ code, elementId }) =>
          code === "render.clipped" && elementId === "contained",
      ),
      JSON.stringify(issues),
    );
  });
});

test("checks text outside regions, generated text, and distinct overlapping runs in one group", async () => {
  const html = markup(`<style>#pseudo::after { content:"Faint"; color:#aaa; }
    #group span { position:absolute; left:10px; top:80px; }</style>
    <p id="unscoped" style="font-size:8px">Outside a region</p>
    <div id="pseudo" data-duo-region="pseudo"></div>
    <div id="group" data-duo-text data-duo-region="group"><span id="a">First</span><span id="b">Second</span></div>`);
  await eachStage({ scene: "text-runs", html }, (issues) => {
    for (const [id, code] of [
      ["unscoped", "render.text_too_small"],
      ["pseudo", "render.contrast"],
      ["a", "render.overlap"],
    ])
      assert.ok(
        issues.some(
          ({ code: found, elementId }) => found === code && elementId === id,
        ),
        JSON.stringify(issues),
      );
    assert.ok(
      issues.some(
        ({ elementId, relatedElementId }) =>
          elementId === "a" && relatedElementId === "b",
      ),
    );
  });
});

test("ink bounds respect uppercase glyphs and the trailing gap from letter spacing", async () => {
  const html =
    markup(`<section data-duo-region="main" style="position:relative;height:110px;font:20px monospace">
    <p id="spaced" style="position:absolute;letter-spacing:20px">XX</p>
    <p id="after" style="position:absolute;left:52px">X</p>
    <div style="position:absolute;top:50px;height:20px;overflow:hidden">
      <p id="uppercase" style="font:20px/20px Arial;text-transform:uppercase">gg</p>
    </div></section>`);
  await eachStage({ scene: "ink", html }, (issues) =>
    assert.deepEqual(issues, []),
  );
});

test("samples off-center painted backgrounds and handles SVG fills and strokes", async () => {
  const image =
    "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='36'%3E%3Crect width='100' height='10' fill='black'/%3E%3C/svg%3E";
  const html = markup(`<section data-duo-region="main">
    <p id="grid" style="font:32px/1 Arial;background:white url(&quot;${image}&quot;) no-repeat">One line</p>
    <svg width="220" height="85">
      <defs><linearGradient id="ink"><stop stop-color="black"/></linearGradient></defs>
      <text x="8" y="24" id="gradient" fill="url(#ink)">Gradient paint</text>
      <text x="8" y="62" id="stroke" fill="none" stroke="black">Outline paint</text>
    </svg></section>`);
  await eachStage({ scene: "paint", html }, (issues) => {
    assert.ok(
      issues.some(
        ({ code, elementId }) =>
          code === "render.contrast" && elementId === "grid",
      ),
      JSON.stringify(issues),
    );
    assert.ok(
      !issues.some(
        ({ code, elementId }) =>
          code === "render.contrast" &&
          ["gradient", "stroke"].includes(elementId),
      ),
      JSON.stringify(issues),
    );
  });
});

test("full motion checks excursion at slide-in, move-to and pulse extremes", async () => {
  const html =
    markup(`<section data-duo-region="main" style="position:absolute;inset:0">
    <p id="slide" style="position:absolute;bottom:1px;left:24px">Slide</p>
    <p id="move" style="position:absolute;right:1px;top:82px">Move</p>
    <p id="pulse" style="position:absolute;right:0;top:135px">Pulse near the edge</p>
    </section>`);
  await eachStage(
    {
      scene: "excursion",
      html,
      timeline: [
        { at: 100, dur: 200, target: "slide", effect: "slide_in" },
        { at: 300, dur: 200, target: "move", effect: "move_to" },
        { at: 500, dur: 200, target: "pulse", effect: "pulse" },
      ],
    },
    (issues) => {
      for (const id of ["slide", "move", "pulse"])
        assert.ok(
          issues.some(
            ({ mode, code, elementId }) =>
              mode === "full-timeline-on" &&
              code === "render.clipped" &&
              elementId === id,
          ),
          JSON.stringify(issues),
        );
    },
  );
});

test("time windows exclude the outgoing fade and typewriter pre-state", async () => {
  const html =
    markup(`<section data-duo-region="main" style="position:relative">
    <p id="before" style="position:absolute">Before</p>
    <p id="typed" style="position:absolute">Typewriter</p>
    <p style="padding-top:30px">Always visible</p>
    </section>`);
  await eachStage(
    {
      scene: "typewriter",
      html,
      timeline: [
        { at: 200, dur: 100, target: "before", effect: "fade_out" },
        { at: 400, dur: 100, target: "typed", effect: "typewriter" },
        { at: 800, dur: 200, target: "root", effect: "fade_out" },
      ],
    },
    (issues) => {
      assert.ok(
        issues.some(
          ({ mode, code }) =>
            mode?.endsWith("timeline-off") && code === "render.overlap",
        ),
      );
      assert.ok(
        !issues.some(({ mode }) => mode?.endsWith("timeline-on")),
        JSON.stringify(issues),
      );
    },
  );
});

test("player document measures a generated cast collision at a later dialogue segment", async () => {
  const html = `<main id="root" data-duo-region="main"><style>body { margin:0 }
    #root {position:fixed; inset:0;}
    #line, #dialogue-text, #avatar-copy {
      position:fixed; left:0; right:0; top:232px; margin:0; text-align:center; font:22px system-ui;
    }
    #avatar-copy {top:80px;}
    </style><div id="line">Lesson title</div><div id="avatar-copy">Crosses artwork</div></main>`;
  const segment = {
    speaker_key: "guide",
    speaker_label: "Moss",
    expression: "idle",
    duration_ms: 400,
  };
  await eachStage(
    {
      scene: "cast",
      html,
      cast: { speakers: {} },
      segments: [
        { ...segment, start_ms: 0, text: "" },
        { ...segment, start_ms: 400, text: "Dialogue here" },
      ],
    },
    (issues) => {
      assert.ok(
        issues.some(
          ({ code, elementId, relatedElementId }) =>
            code === "render.overlap" &&
            elementId === "dialogue-text" &&
            relatedElementId === "line",
        ),
        JSON.stringify(issues),
      );
      assert.ok(
        issues.some(
          ({ code, elementId, relatedElementId }) =>
            code === "render.overlap" &&
            elementId === "avatar-copy" &&
            relatedElementId === "guide",
        ),
        JSON.stringify(issues),
      );
    },
  );
});

test("text whose scroll width exceeds its client width only fails on the phone", async () => {
  const html = `<style>
    html, body, p { margin: 0; }
    #root { color: #111; background: #fff; }
    section { padding: 12px; width: 300px; }
    p { width: 250px; white-space: nowrap; }
    @media (max-width: 600px) { p { width: 45px; } }
  </style>
  <main id="root"><section data-duo-region="body" data-duo-required="true">
    <p id="phone-copy" data-duo-text>More than forty-five pixels</p>
  </section></main>`;
  await eachStage({ scene: "phone-overflow", html }, (issues, stage) => {
    assert.deepEqual(
      issues.map(({ code, elementId, region }) => [code, elementId, region]),
      stage === "360x640"
        ? Array(4).fill(["render.overflow", "phone-copy", "body"])
        : [],
    );
  });
});

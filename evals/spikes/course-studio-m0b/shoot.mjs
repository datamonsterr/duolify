// SPIKE (M0b, throwaway): screenshot every page at 3 frames, run the render check, measure bytes, time and determinism.
// Usage: node shoot.mjs <playwright_test_dir> <out_dir>
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const [, , PWDIR, OUT] = process.argv;
const { chromium } = createRequire(path.join(PWDIR, "package.json"))("@playwright/test");
const CHECK_SRC = fs.readFileSync(new URL("./build.mjs", import.meta.url), "utf8").match(/export const CHECK = `([\s\S]*?)`;/)[1];
const STEP_S = 2.5;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".json": "application/json", ".svg": "image/svg+xml" };
const srv = http.createServer((q, r) => { const f = path.join(OUT, decodeURIComponent(q.url.split("?")[0])); fs.readFile(f, (e, b) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); r.end(b); }); }).listen(0);
const base = `http://127.0.0.1:${srv.address().port}/`;
const SHOTS = path.join(OUT, "shots"); fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const man = JSON.parse(fs.readFileSync(path.join(OUT, "manifest.json"), "utf8"));
const sha = (b) => crypto.createHash("sha1").update(b).digest("hex");

const BOX_CHECK = `(() => { const out = []; const st = document.getElementById('stage').getBoundingClientRect(); const bs = window.__boxes();
 for (const b of bs) if (b.x0 < -2 || b.y0 < -2 || b.x1 > st.width + 2 || b.y1 > st.height + 2) out.push('offscreen: ' + b.t);
 const tx = bs.filter((b, i) => window.__mobs[i].text);
 for (let i = 0; i < tx.length; i++) for (let j = i + 1; j < tx.length; j++) { const a = tx[i], c = tx[j]; const w = Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0), h = Math.min(a.y1, c.y1) - Math.max(a.y0, c.y0); if (w > 2 && h > 2) out.push('overlap: ' + a.t + ' | ' + c.t); }
 return out; })()`;

async function run(m, frames) {
  const ctx = await browser.newContext({ viewport: { width: m.w, height: m.h }, deviceScaleFactor: 1 });
  const p = await ctx.newPage(); let bytes = 0; const errors = [];
  p.on("response", async (r) => { try { bytes += (await r.body()).length; } catch {} });
  p.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  const t0 = Date.now();
  await p.goto(base + m.file, { waitUntil: "load" });
  await p.evaluate(() => document.fonts.ready);
  const loadMs = Date.now() - t0; const shots = []; let check = [];
  const n = await p.evaluate(() => document.querySelectorAll(".cap").length);
  const idx = [0, Math.floor((n - 1) / 2), n - 1];
  if (m.renderer === "B") {
    for (const [k, i] of idx.entries()) {
      if (k < 2) await p.waitForFunction((s) => window.__error || (window.__step ?? -1) > s || window.__ready, i, { timeout: 60000 });
      else await p.waitForFunction(() => window.__ready || window.__error, null, { timeout: 90000 });
      if (frames || k === 2) { const b = await p.screenshot(); shots.push({ k: k + 1, b }); }
    }
    const err = await p.evaluate(() => window.__error || null); if (err) errors.push(err);
    check = err ? ["runtime error"] : [...(await p.evaluate(BOX_CHECK)), ...(await p.evaluate(CHECK_SRC)).filter((x) => !x.startsWith("empty"))];
  } else {
    for (const [k, i] of idx.entries()) {
      await p.evaluate((t) => window.__seek(t), k === 2 ? n * STEP_S : (i + 1) * STEP_S - 0.05);
      if (frames || k === 2) { const b = await p.screenshot(); shots.push({ k: k + 1, b }); }
    }
    check = await p.evaluate(CHECK_SRC);
  }
  const totalMs = Date.now() - t0;
  await ctx.close();
  return { shots, check, bytes, loadMs, totalMs, errors };
}

const results = [];
for (const m of man.filter((x) => x.file && (!process.env.ONLY || x.file.startsWith(process.env.ONLY)))) {
  const a = await run(m, true);
  for (const s of a.shots) fs.writeFileSync(path.join(SHOTS, `${m.case}-${m.renderer}-${m.size}-${s.k}.png`), s.b);
  const fin = a.shots.at(-1).b;
  const b = m.size === "wide" ? await run(m, false) : null;
  results.push({ ...m, check: a.check, pass: a.check.length === 0, transfer_bytes: a.bytes, load_ms: a.loadMs, play_ms: a.totalMs, errors: a.errors, final_sha: sha(fin), deterministic_png: b ? sha(b.shots.at(-1).b) === sha(fin) : null });
  console.log(m.case, m.renderer, m.size, a.check.length ? "FAIL " + a.check.slice(0, 3).join("; ") : "pass", a.errors.length ? "ERR " + a.errors[0] : "");
}
fs.writeFileSync(path.join(OUT, "shots.json"), JSON.stringify(results, null, 1));
await browser.close(); srv.close();

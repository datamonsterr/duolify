// SPIKE (M0b, throwaway): render the same GLM data with four candidate renderers.
//   A  math, own SVG + KaTeX runtime (server-side KaTeX, SVG plot, WAAPI reveal)
//   B  math, manim-web 0.42.0 (canvas, ManimCE-style API, runs in the browser)
//   C  system, D2 0.7.2 layout (dagre, server side) to SVG, revealed by our runtime
//   D  system, own layered layout to SVG, revealed by our runtime
// Usage: node build.mjs <deps_dir> <out_dir>   (deps_dir holds node_modules with katex and manim-web; d2 on PATH)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import crypto from "node:crypto";

const [, , DEPS, OUT] = process.argv;
const HERE = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(path.join(DEPS, "package.json"));
const katex = require("katex");
const STEP_S = 2.5;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const COLORS = ["#2563eb", "#dc2626", "#059669"];
const SIZES = { wide: [1280, 720], phone: [360, 640] };

// ---------- shared page shell, runtime and render check ----------
const SHELL_CSS = `*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fbfaf7;color:#1d1b16;font-family:system-ui,sans-serif}
#root{position:fixed;inset:0;display:grid;grid-template-rows:auto 1fr auto;padding:24px 32px;gap:12px}
h1{margin:0;font-size:30px;line-height:1.2}
#cap{font-size:20px;min-height:2.6em;color:#3b382f;border-top:1px solid #e4e0d6;padding-top:10px}
.cap{display:none}
@media (max-aspect-ratio:1/1){#root{padding:16px}h1{font-size:20px}#cap{font-size:15px}}`;

// Runtime: every timed element has data-at (seconds). Screenshots call __seek(t). Captions follow steps.
const RUNTIME = `<script>
(()=>{const S=${STEP_S};const els=[...document.querySelectorAll('[data-at]')];
const anims=els.map(e=>{const k=e.dataset.kind||'fade';const kf=k==='draw'?[{strokeDashoffset:e.dataset.len},{strokeDashoffset:0}]:[{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'none'}];
if(k==='draw'){e.style.strokeDasharray=e.dataset.len;}
return e.animate(kf,{duration:700,delay:+e.dataset.at*1000,fill:'both',easing:'ease-out'});});
const dims=[...document.querySelectorAll('[data-dim]')].map(e=>e.animate([{opacity:1},{opacity:.45}],{duration:300,delay:+e.dataset.dim*1000,fill:'forwards'}));
const caps=[...document.querySelectorAll('.cap')];const cap=document.getElementById('cap');
function setCap(t){const i=Math.min(caps.length-1,Math.floor(t/S));if(cap&&caps[i])cap.textContent=caps[i].textContent;}
window.__duration=caps.length*S;
window.__seek=t=>{for(const a of [...anims,...dims]){a.pause();a.currentTime=t*1000;}setCap(t);};
window.__seek(0);})();
</script>`;

// Render check run in the page: text boxes off-screen, clipped containers, overlapping text, empty main region.
export const CHECK = `(() => {
 const W = innerWidth, H = innerHeight, out = [];
 const vis = e => { let o = 1; for (let n = e; n && n.nodeType === 1; n = n.parentElement) o *= +getComputedStyle(n).opacity; return o > 0.05; };
 const texts = [...document.querySelectorAll('h1,#cap,.katex-display,svg text,.lbl')].filter(e => vis(e) && e.getBoundingClientRect().width > 0 && (e.textContent||'').trim());
 const boxes = texts.map(e => ({ e, r: e.getBoundingClientRect(), t: (e.textContent||'').trim().slice(0, 30) }));
 for (const b of boxes) if (b.r.left < -1 || b.r.top < -1 || b.r.right > W + 1 || b.r.bottom > H + 1) out.push('offscreen: ' + b.t);
 for (const e of document.querySelectorAll('#root *')) { if (e.closest('.katex-mathml')) continue; const cs = getComputedStyle(e); if ((cs.overflow === 'hidden' || cs.overflowX === 'hidden') && (e.scrollWidth > e.clientWidth + 2 || e.scrollHeight > e.clientHeight + 2)) out.push('clipped: ' + (e.id || e.className || e.tagName)); }
 for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
   const a = boxes[i], b = boxes[j]; if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
   const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
   if (w > 2 && h > 2) out.push('overlap: ' + a.t + ' | ' + b.t);
 }
 const main = document.getElementById('main');
 if (!main || ![...main.querySelectorAll('*')].some(e => vis(e) && e.getBoundingClientRect().width > 4)) out.push('empty: main');
 const small = boxes.filter(b => b.e.tagName.toLowerCase() === 'text' && b.r.height < 9).map(b => b.t);
 if (small.length) out.push('text under 9px: ' + small.slice(0, 3).join(', '));
 return out;
})()`;

const page = (title, head, body, caps) =>
  `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>${esc(title)}</title>${head}<style>${SHELL_CSS}</style>
<div id=root><h1>${esc(title)}</h1><div id=main>${body}</div><div id=cap></div></div>${caps.map((c) => `<span class=cap>${esc(c)}</span>`).join("")}`;

// ---------- A: own SVG + KaTeX math ----------
function fn(expr) {
  if (!/^(?:[0-9x+\-*/^(). ]|sin|cos|exp|sqrt|log)+$/.test(expr)) throw new Error("expr");
  const js = expr.replace(/\^/g, "**").replace(/\b(sin|cos|exp|sqrt|log)\b/g, "Math.$1").replace(/(\d)\s*x/g, "$1*x").replace(/(\d|\))\s*\(/g, "$1*(");
  return new Function("x", `return (${js});`); // spike only: regex-gated; production uses a parser
}
const nice = (lo, hi, n = 5) => { const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw)); const s = [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= raw); const out = []; for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-9; v += s) out.push(+v.toFixed(10)); return out; };

function plotSvg(p, d, steps, compact) {
  const W = 560, H = 380, L = 64, B = 46, T = 14, R = 16;
  const [x0, x1] = p.x, [y0, y1] = p.y;
  const X = (x) => L + ((x - x0) / (x1 - x0)) * (W - L - R), Y = (y) => H - B - ((y - y0) / (y1 - y0)) * (H - B - T);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" role=img aria-label="${esc(p.series.map((q) => q.label).join(", "))}">`;
  s += `<g stroke="#cfc9bb" stroke-width=1>`;
  for (const v of nice(x0, x1)) s += `<line x1=${X(v)} x2=${X(v)} y1=${T} y2=${H - B} />`;
  for (const v of nice(y0, y1)) s += `<line x1=${L} x2=${W - R} y1=${Y(v)} y2=${Y(v)} />`;
  s += `</g><g font-size=13 fill="#5d584b">`;
  for (const v of nice(x0, x1)) s += `<text x=${X(v)} y=${H - B + 18} text-anchor=middle>${v}</text>`;
  for (const v of nice(y0, y1)) s += `<text x=${L - 8} y=${Y(v) + 4} text-anchor=end>${v}</text>`;
  s += `<text x=${(L + W - R) / 2} y=${H - 6} text-anchor=middle font-size=14>${esc(p.x_label)}</text>`;
  s += `<text transform="translate(16 ${(T + H - B) / 2}) rotate(-90)" text-anchor=middle font-size=14>${esc(p.y_label)}</text></g>`;
  p.series.forEach((q, i) => {
    const f = fn(q.expr); const pts = [];
    for (let k = 0; k <= 200; k++) { const x = x0 + ((x1 - x0) * k) / 200, y = f(x); if (Number.isFinite(y) && y >= y0 - (y1 - y0) && y <= y1 + (y1 - y0)) pts.push(`${X(x).toFixed(1)},${Y(Math.max(y0, Math.min(y1, y))).toFixed(1)}`); }
    const at = seriesAt(q, i, steps) * STEP_S;
    s += `<polyline points="${pts.join(" ")}" fill=none stroke="${COLORS[i]}" stroke-width=3 data-at=${at} data-kind=draw data-len=2000 />`;
    s += `<g data-at=${at}><rect x=${L + 10} y=${T + 6 + i * 24} width=14 height=4 fill="${COLORS[i]}" /><text class=lbl x=${L + 30} y=${T + 12 + i * 24} font-size=14 fill="#1d1b16">${esc(q.label)}</text></g>`;
  });
  if (p.mark) {
    const f = fn(p.series[0].expr), mx = p.mark.x, my = f(mx), at = (steps.length - 1) * STEP_S;
    s += `<circle cx=${X(mx)} cy=${Y(my)} r=6 fill="#111" data-at=${at} />`;
    const hasTangentSeries = p.series.some((q) => /tangent/i.test(q.label));
    if (p.mark.overlay === "tangent" && !hasTangentSeries) {
      const h = 1e-4, m = (f(mx + h) - f(mx - h)) / (2 * h), dx = (x1 - x0) * 0.25;
      s += `<line x1=${X(mx - dx)} y1=${Y(my - m * dx)} x2=${X(mx + dx)} y2=${Y(my + m * dx)} stroke="#111" stroke-width=2 stroke-dasharray="6 4" data-at=${at} />`;
    }
  }
  return s + `</svg>`;
}

function figureSvg(fg, steps) {
  const last = (steps.length - 1) * STEP_S;
  if (fg.kind === "right_triangle") {
    const { a, b } = fg, k = 300 / Math.max(a, b), ox = 60, oy = 340;
    const P = [[ox, oy], [ox + b * k, oy], [ox, oy - a * k]];
    const c = Math.hypot(a, b);
    return `<svg viewBox="0 0 420 380" width="100%" height="100%" role=img aria-label="right triangle ${a}, ${b}">
<polygon points="${P.map((q) => q.join(",")).join(" ")}" fill="#e8efff" stroke="#2563eb" stroke-width=3 data-at=0 />
<rect x=${ox} y=${oy - 18} width=18 height=18 fill=none stroke="#2563eb" data-at=0 />
<text class=lbl x=${ox + (b * k) / 2} y=${oy + 28} text-anchor=middle font-size=20 data-at=0>b = ${b}</text>
<text class=lbl x=${ox - 12} y=${oy - (a * k) / 2} text-anchor=end font-size=20 data-at=0>a = ${a}</text>
<text class=lbl x=${ox + (b * k) / 2 + 22} y=${oy - (a * k) / 2 - 8} font-size=20 fill="#dc2626" data-at=${last}>c = ${+c.toFixed(3)}</text></svg>`;
  }
  if (fg.kind === "matrix_vector") {
    const [[a, b], [c, d]] = fg.m, [u, v] = fg.v;
    const row = (i, at) => `<div class=lbl data-at=${at} style="font-size:22px;margin:10px 0">${katex.renderToString(i ? `${c}\\cdot ${u} + ${d}\\cdot ${v} = ${c * u + d * v}` : `${a}\\cdot ${u} + ${b}\\cdot ${v} = ${a * u + b * v}`, { strict: "error", throwOnError: true })}</div>`;
    return `<div style="display:grid;place-content:center;height:100%"><div class=lbl data-at=0 style="font-size:28px">${katex.renderToString(`\\begin{bmatrix}${a}&${b}\\\\${c}&${d}\\end{bmatrix}\\begin{bmatrix}${u}\\\\${v}\\end{bmatrix}`, { strict: "error", throwOnError: true })}</div>${row(0, STEP_S)}${row(1, 2 * STEP_S)}</div>`;
  }
  throw new Error("figure kind");
}

function buildA(d) {
  const steps = d.steps;
  const eqs = steps.map((st, i) => `<div data-at=${i * STEP_S} ${i < steps.length - 1 ? `data-dim=${(i + 1) * STEP_S}` : ""}>${katex.renderToString(st.latex, { displayMode: true, strict: "error", throwOnError: true, trust: false })}</div>`).join("");
  const vis = d.plot ? plotSvg(d.plot, d, steps) : figureSvg(d.figure, steps);
  const css = `#main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:24px;min-height:0}
#eqs{overflow:hidden;display:flex;flex-direction:column;justify-content:center}#eqs .katex-display{margin:.35em 0;font-size:1.25em;text-align:left}#eqs .katex-display>.katex{text-align:left}
#vis{min-height:0}
@media (max-aspect-ratio:1/1){#main{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr);gap:8px}#eqs .katex-display{font-size:.82em;margin:.2em 0}}`;
  return page(d.title, `<link rel=stylesheet href="/katex/katex.min.css"><style>${css}</style>`, `<div id=eqs>${eqs}</div><div id=vis>${vis}</div>`, steps.map((s) => s.say)) + RUNTIME;
}

// ---------- B: manim-web ----------
const seriesAt = (q, i, steps) => { const k = steps.findIndex((st) => (st.say + st.latex).toLowerCase().includes(q.label.toLowerCase().split(/[ =]/)[0])); return Math.max(0, k >= 0 ? k : i); };
function buildB(d) {
  const data = JSON.stringify({ ...d, _at: d.plot ? d.plot.series.map((q, i) => seriesAt(q, i, d.steps)) : [] }).replace(/</g, "\\u003c");
  return page(d.title, `<style>#main{position:relative;min-height:0}#stage{position:absolute;inset:0}</style>`, `<div id=stage></div>`, d.steps.map((s) => s.say)) +
`<script type=module>
import * as M from '/manim/manim-web.browser.js';
const D = ${data}, S = ${STEP_S};
const st = document.getElementById('stage'), w = st.clientWidth, h = st.clientHeight, portrait = h > w;
const FW = portrait ? 8 : 14, FH = FW * h / w;
const scene = new M.Scene(st, { width: w, height: h, frameWidth: FW, frameHeight: FH, backgroundColor: '#fbfaf7' });
const caps = [...document.querySelectorAll('.cap')], cap = document.getElementById('cap');
window.__boxes = () => { const out = []; for (const m of window.__mobs) { const b = m.o.getBounds(); out.push({ t: m.t, x0: (b.min.x + FW / 2) / FW * w, x1: (b.max.x + FW / 2) / FW * w, y0: (FH / 2 - b.max.y) / FH * h, y1: (FH / 2 - b.min.y) / FH * h }); } return out; };
window.__mobs = [];
const fn = e => new Function('x', 'return (' + e.replace(/\\^/g, '**').replace(/\\b(sin|cos|exp|sqrt|log)\\b/g, 'Math.$1').replace(/(\\d)\\s*x/g, '$1*x').replace(/(\\d|\\))\\s*\\(/g, '$1*(') + ');');
// layout: equations column on the left (landscape) or top (portrait); visual on the right or bottom
const eqX = portrait ? 0 : -FW / 4 - 0.2, eqTop = FH / 2 - 0.5, eqH = portrait ? FH * 0.42 : FH - 1;
const visC = portrait ? [0, -FH / 4, 0] : [FW / 4, 0, 0], visW = portrait ? FW - 1 : FW / 2 - 0.8, visH = portrait ? FH / 2 - 1 : FH - 1.2;
const lines = D.steps.map(s => new M.MathTex({ latex: s.latex, color: '#1d1b16', fontSize: portrait ? 30 : 36 }));
const gap = eqH / D.steps.length;
lines.forEach((m, i) => { const maxW = (portrait ? FW : FW / 2) - 0.6; if (m.getWidth() > maxW) m.scale(maxW / m.getWidth()); m.moveTo([eqX, eqTop - gap * (i + 0.5), 0]); });
let vis = [], plotAnims = [];
if (D.plot) {
  const p = D.plot, ax = new M.Axes({ xRange: [p.x[0], p.x[1]], yRange: [p.y[0], p.y[1]], xLength: visW, yLength: visH * 0.85, tips: false, axisConfig: { color: '#5d584b', includeNumbers: true } });
  ax.moveTo(visC); vis.push(ax); window.__mobs.push({ t: 'axes', o: ax });
  const cols = ['#2563eb', '#dc2626'];
  p.series.forEach((q, i) => { const g = ax.plot(fn(q.expr), { color: cols[i], strokeWidth: 4 }); const lab = new M.Text({ text: q.label, fontSize: 22, color: cols[i] }); lab.moveTo([visC[0] - visW / 2 + 1.2, visC[1] + visH / 2 - 0.3 - i * 0.45, 0]); window.__mobs.push({ t: q.label, o: lab, text: true }); plotAnims.push([D._at[i], g, lab]); });
  if (p.mark) { const f = fn(p.series[0].expr); const dot = new M.Dot({ point: ax.coordsToPoint(p.mark.x, f(p.mark.x)), color: '#111', radius: 0.1 }); plotAnims.push([D.steps.length - 1, dot]); }
} else if (D.figure.kind === 'right_triangle') {
  const { a, b } = D.figure, k = Math.min(visW, visH) * 0.8 / Math.max(a, b), o = [visC[0] - b * k / 2, visC[1] - a * k / 2, 0];
  const tri = new M.Polygon({ vertices: [o, [o[0] + b * k, o[1], 0], [o[0], o[1] + a * k, 0]], color: '#2563eb', fillOpacity: 0.15 });
  const la = new M.Text({ text: 'a = ' + a, fontSize: 26, color: '#1d1b16' }); la.moveTo([o[0] - 0.8, o[1] + a * k / 2, 0]);
  const lb = new M.Text({ text: 'b = ' + b, fontSize: 26, color: '#1d1b16' }); lb.moveTo([o[0] + b * k / 2, o[1] - 0.4, 0]);
  const lc = new M.Text({ text: 'c = ' + Math.hypot(a, b), fontSize: 26, color: '#dc2626' }); lc.moveTo([o[0] + b * k / 2 + 0.7, o[1] + a * k / 2 + 0.3, 0]);
  vis.push(tri, la, lb); [la, lb, lc].forEach(x => window.__mobs.push({ t: x.text || 'label', o: x, text: true })); plotAnims.push([D.steps.length - 1, lc]);
} else {
  const [[a, b], [c, dd]] = D.figure.m, [u, v] = D.figure.v;
  const mv = new M.MathTex({ latex: '\\\\begin{bmatrix}' + a + '&' + b + '\\\\\\\\' + c + '&' + dd + '\\\\end{bmatrix}\\\\begin{bmatrix}' + u + '\\\\\\\\' + v + '\\\\end{bmatrix}', fontSize: 48, color: '#1d1b16' });
  mv.moveTo([visC[0], visC[1] + 1, 0]); vis.push(mv); window.__mobs.push({ t: 'matrix', o: mv, text: true });
  const r1 = new M.MathTex({ latex: a + '\\\\cdot ' + u + ' + ' + b + '\\\\cdot ' + v + ' = ' + (a * u + b * v), fontSize: 34, color: '#1d1b16' }); r1.moveTo([visC[0], visC[1] - 0.6, 0]);
  const r2 = new M.MathTex({ latex: c + '\\\\cdot ' + u + ' + ' + dd + '\\\\cdot ' + v + ' = ' + (c * u + dd * v), fontSize: 34, color: '#1d1b16' }); r2.moveTo([visC[0], visC[1] - 1.5, 0]);
  [r1, r2].forEach(x => window.__mobs.push({ t: 'row', o: x, text: true })); plotAnims.push([1, r1], [2, r2]);
}
lines.forEach((m, i) => window.__mobs.push({ t: D.steps[i].latex.slice(0, 30), o: m, text: true }));
const t0 = performance.now();
window.__duration = D.steps.length * S; window.__ready = false;
const setCap = i => { cap.textContent = caps[Math.min(i, caps.length - 1)].textContent; };
setCap(0);
// real-time playback (manim-web plays animations sequentially with await)
(async () => {
  window.__firstFrameMs = performance.now() - t0;
  for (const v of vis) await scene.play(new M.Create(v, { runTime: 0.6 }));
  for (let i = 0; i < D.steps.length; i++) {
    setCap(i); window.__step = i;
    const t = performance.now();
    const anims = [new M.Write(lines[i], { runTime: 0.8 })];
    for (const pa of plotAnims) if (pa[0] === i || (pa.length === 3 && pa[0] === i)) { anims.push(new M.Create(pa[1], { runTime: 0.8 })); if (pa[2]) anims.push(new M.FadeIn(pa[2], { runTime: 0.4 })); }
    if (i > 0) anims.push(lines[i - 1].animate.setFillOpacity(0.45));
    await scene.play(...anims);
    const left = S - (performance.now() - t) / 1000; if (left > 0) await scene.wait(left);
  }
  // series never mentioned by index still appear at the end (mirrors renderer A's fallback)
  window.__ready = true;
})().catch(e => { window.__error = String(e); });
</script>`;
}

// ---------- system diagrams: shared ----------
const SHAPE = { client: "person", database: "cylinder", queue: "queue", cdn: "cloud", external: "cloud", storage: "stored_data", dns: "hexagon", gateway: "hexagon", cache: "cylinder", service: "rectangle", worker: "rectangle" };
const FILL = { database: "#fde7d9", cache: "#fff3c4", queue: "#e5e0ff", storage: "#fde7d9", client: "#e8efff", cdn: "#dcf3ea", dns: "#eef", gateway: "#eaf6ff", external: "#eee", service: "#ffffff", worker: "#ffffff" };
const stepOf = (d) => { const m = {}; d.steps.forEach((s, i) => s.show.forEach((x) => (m[x] = i))); return m; };

function buildC(d, dir) {
  const src = [`direction: ${dir}`];
  for (const n of d.nodes) src.push(`${n.id}: ${JSON.stringify(n.label)} { shape: ${SHAPE[n.kind]}; style.fill: "${FILL[n.kind]}" }`);
  for (const e of d.edges) src.push(`${e.from} -> ${e.to}: ${JSON.stringify(e.label || "")}`);
  const tmp = path.join(OUT, "_d2"); fs.mkdirSync(tmp, { recursive: true });
  const f = path.join(tmp, `${crypto.createHash("sha1").update(src.join("\n")).digest("hex")}.d2`);
  fs.writeFileSync(f, src.join("\n"));
  const t = Date.now();
  execFileSync("d2", ["--layout=dagre", "--theme=0", "--pad=10", f, f + ".svg"], { stdio: "pipe" });
  const layoutMs = Date.now() - t;
  let svg = fs.readFileSync(f + ".svg", "utf8").replace(/<\?xml[^>]*>/, "");
  svg = svg.replace(/^<svg([^>]*?)\swidth="[^"]*"\sheight="[^"]*"/, '<svg$1 width="100%" height="100%"');
  const at = stepOf(d);
  // D2 tags each shape and edge group with class = base64(id); edge ids are HTML-escaped before encoding. Map ids to steps here, server side.
  const b64 = (s) => Buffer.from(s).toString("base64");
  const map = {};
  for (const n of d.nodes) map[b64(n.id)] = (at[n.id] ?? 0) * STEP_S;
  for (const e of d.edges) map[b64(`(${e.from} -&gt; ${e.to})[0]`)] = (at[`${e.from}->${e.to}`] ?? at[e.to] ?? 0) * STEP_S;
  svg = svg.replace(/<g class="([A-Za-z0-9+/=]+)"/g, (m, c) => (c in map ? `<g class="${c}" data-at=${map[c]}` : m));
  const css = `#main{min-height:0;display:grid;place-items:center}#main>svg{max-width:100%;max-height:100%}`;
  return { html: page(d.title, `<style>${css}</style>`, svg, d.steps.map((s) => s.say)) + RUNTIME, layoutMs, d2: src.join("\n") };
}

function buildD(d, portrait) {
  // longest-path layering on a DAG (back edges ignored), one barycenter pass, straight edges
  const ids = d.nodes.map((n) => n.id), layer = Object.fromEntries(ids.map((i) => [i, 0]));
  const fwd = d.edges.filter((e, k) => d.edges.findIndex((x) => x.from === e.to && x.to === e.from) === -1 || k < d.edges.findIndex((x) => x.from === e.to && x.to === e.from));
  for (let r = 0; r < ids.length; r++) for (const e of fwd) if (layer[e.to] < layer[e.from] + 1 && layer[e.from] + 1 < ids.length) layer[e.to] = layer[e.from] + 1;
  const L = Math.max(...Object.values(layer)) + 1, cols = Array.from({ length: L }, () => []);
  ids.forEach((i) => cols[layer[i]].push(i));
  for (let c = 1; c < L; c++) { const pos = (i) => { const ps = fwd.filter((e) => e.to === i).map((e) => cols[layer[e.from]].indexOf(e.from)); return ps.length ? ps.reduce((a, b) => a + b) / ps.length : 0; }; cols[c].sort((a, b) => pos(a) - pos(b)); }
  const maxRows = Math.max(...cols.map((c) => c.length));
  const BW = 150, BH = 58, GX = 90, GY = 46;
  const W = portrait ? maxRows * (BW + GX / 2) + 40 : L * (BW + GX) + 40, H = portrait ? L * (BH + GY + 20) + 40 : maxRows * (BH + GY) + 40;
  const P = {};
  cols.forEach((c, ci) => c.forEach((id, ri) => {
    const off = (maxRows - c.length) / 2;
    P[id] = portrait ? [20 + (ri + off) * (BW + GX / 2), 20 + ci * (BH + GY + 20)] : [20 + ci * (BW + GX), 20 + (ri + off) * (BH + GY)];
  }));
  const at = stepOf(d), kind = Object.fromEntries(d.nodes.map((n) => [n.id, n.kind]));
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" role=img aria-label="${esc(d.title)}"><defs><marker id=ar viewBox="0 0 10 10" refX=10 refY=5 markerWidth=8 markerHeight=8 orient=auto-start-reverse><path d="M0 0L10 5L0 10z" fill="#5d584b"/></marker></defs>`;
  const clip = (a, b) => { const [ax, ay] = [a[0] + BW / 2, a[1] + BH / 2], [bx, by] = [b[0] + BW / 2, b[1] + BH / 2]; const dx = bx - ax, dy = by - ay; const t = Math.min(Math.abs(BW / 2 / (dx || 1e-9)), Math.abs(BH / 2 / (dy || 1e-9))); return [ax + dx * t, ay + dy * t, bx - dx * t, by - dy * t]; };
  d.edges.forEach((e) => {
    const [x1, y1, x2, y2] = clip(P[e.from], P[e.to]), t = (at[`${e.from}->${e.to}`] ?? at[e.to] ?? 0) * STEP_S;
    const dup = d.edges.some((x) => x.from === e.to && x.to === e.from), o = dup ? 7 : 0;
    s += `<g data-at=${t}><line x1=${x1 + o} y1=${y1 + o} x2=${x2 + o} y2=${y2 + o} stroke="#5d584b" stroke-width=2 marker-end="url(#ar)"/>`;
    if (e.label) s += `<text class=lbl x=${(x1 + x2) / 2 + o * 2} y=${(y1 + y2) / 2 - 6 + o * 2} text-anchor=middle font-size=13 fill="#3b382f" paint-order=stroke stroke="#fbfaf7" stroke-width=4>${esc(e.label)}</text>`;
    s += `</g>`;
  });
  for (const n of d.nodes) {
    const [x, y] = P[n.id], k = n.kind, f = FILL[k];
    const shape = k === "database" || k === "cache" || k === "storage"
      ? `<path d="M${x} ${y + 8}a${BW / 2} 8 0 0 0 ${BW} 0v${BH - 16}a${BW / 2} 8 0 0 1 -${BW} 0z" fill="${f}" stroke="#3b382f" stroke-width="1.5"/><ellipse cx=${x + BW / 2} cy=${y + 8} rx=${BW / 2} ry=8 fill="${f}" stroke="#3b382f" stroke-width="1.5"/>`
      : k === "queue" ? `<rect x=${x} y=${y} width=${BW} height=${BH} rx=6 fill="${f}" stroke="#3b382f" stroke-width="1.5"/>${[1, 2, 3].map((i) => `<line x1=${x + BW - 12 * i} x2=${x + BW - 12 * i} y1=${y + 6} y2=${y + BH - 6} stroke="#8d86b8"/>`).join("")}`
      : k === "cdn" || k === "external" ? `<ellipse cx=${x + BW / 2} cy=${y + BH / 2} rx=${BW / 2} ry=${BH / 2} fill="${f}" stroke="#3b382f" stroke-width="1.5"/>`
      : `<rect x=${x} y=${y} width=${BW} height=${BH} rx=${k === "client" ? 18 : 6} fill="${f}" stroke="#3b382f" stroke-width="1.5"/>`;
    s += `<g data-at=${(at[n.id] ?? 0) * STEP_S}>${shape}<text x=${x + BW / 2} y=${y + BH / 2 + 6} text-anchor=middle font-size=16 font-weight=600>${esc(n.label)}</text></g>`;
  }
  s += `</svg>`;
  const css = `#main{min-height:0;display:grid;place-items:center}#main>svg{max-width:100%;max-height:100%}`;
  return page(d.title, `<style>${css}</style>`, s, d.steps.map((x) => x.say)) + RUNTIME;
}

// ---------- main ----------
fs.mkdirSync(OUT, { recursive: true });
const cases = JSON.parse(fs.readFileSync(path.join(HERE, "cases.json"), "utf8"));
const manifest = [];
for (const c of cases) {
  const d = JSON.parse(fs.readFileSync(path.join(HERE, "data", c.id + ".json"), "utf8"));
  for (const [size, [w, h]] of Object.entries(SIZES)) {
    const portrait = h > w, items = [];
    try {
      if (c.family === "math") {
        items.push(["A", () => ({ html: buildA(d) })], ["B", () => ({ html: buildB(d) })]);
      } else {
        items.push(["C", () => buildC(d, portrait ? "down" : "right")], ["D", () => ({ html: buildD(d, portrait) })]);
      }
    } catch (e) { console.error(c.id, e.message); }
    for (const [r, make] of items) {
      const name = `${c.id}-${r}-${size}`;
      try {
        const t = Date.now(); const res = make(); const buildMs = Date.now() - t;
        fs.writeFileSync(path.join(OUT, name + ".html"), res.html);
        manifest.push({ case: c.id, family: c.family, renderer: r, size, w, h, file: name + ".html", build_ms: buildMs, layout_ms: res.layoutMs ?? null, html_bytes: Buffer.byteLength(res.html), sha1: crypto.createHash("sha1").update(res.html).digest("hex") });
        if (res.d2) fs.writeFileSync(path.join(OUT, name + ".d2"), res.d2);
      } catch (e) { manifest.push({ case: c.id, family: c.family, renderer: r, size, w, h, file: null, build_error: String(e.message).slice(0, 200) }); }
    }
  }
}
fs.writeFileSync(path.join(OUT, "manifest.json"), JSON.stringify(manifest, null, 1));
console.log(manifest.length, "pages,", manifest.filter((m) => m.build_error).length, "build errors");
for (const m of manifest.filter((m) => m.build_error)) console.log(" ", m.case, m.renderer, m.size, m.build_error);

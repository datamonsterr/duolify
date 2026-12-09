#!/usr/bin/env python3
"""SPIKE: build screenshot host pages for the M0 gallery (docs/spikes/course-studio-m0-gallery.md).

Each page is 1280x800: the slide plays in a sandboxed 1280x720 iframe (allow-scripts, no same-origin, like
SandboxFrame.tsx) with the Engine's slot stylesheet prepended exactly as `engine_core::regions::layout` does,
and an 80 px label strip below. The Lesson test is not part of the Slide html (the app shows it in its own
quiz UI), so the check shot renders test question 1 as a plain card, labelled as harness-rendered.

  python3 -I gallery.py pages <out_dir> brief[,brief...]   # writes <brief>-<mode>-<n>.html + shots.json
  python3 -I gallery.py trace <brief>                       # Markdown tool trace of one (c) lesson
  python3 -I gallery.py vocab                               # Markdown tool usage table over all (c) lessons
"""
import html, json, os, sys, tomllib
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "../../.."))
MODES = {"a_html": "(a) today's HTML", "b_duo": "(b) .duo single-shot", "c_tools": "(c) .duo tool loop"}
SLOTS = tomllib.load(open(os.path.join(ROOT, "engine/config/regions.toml"), "rb"))["slots"]


def pct(v):
    s = f"{v * 100:.4f}".rstrip("0").rstrip(".")
    return f"{s}%"


def layout(slide_html, regions):
    """Port of engine_core::regions::layout (regions.rs)."""
    if not regions:
        return slide_html
    css = ("#root#root,#root#root :has([data-slot]){transform:none!important;filter:none!important;"
           "backdrop-filter:none!important;perspective:none!important;contain:none!important;"
           "will-change:auto!important;container-type:normal!important}")
    for slot in dict.fromkeys(r["slot"] for r in regions):
        x, y, w, h = SLOTS[slot]
        css += (f'#root#root [data-slot="{slot}"]{{position:fixed!important;left:{pct(x)}!important;'
                f"top:{pct(y)}!important;width:{pct(w)}!important;height:{pct(h)}!important;margin:0!important;"
                "box-sizing:border-box!important;overflow:hidden!important}")
    return f"<style data-duolify-regions>{css}</style>{slide_html}"


def quiz_card(q):
    items = "".join(f"<li>{html.escape(c)}</li>" for c in q["choices"])
    return ("<!doctype html><meta charset=utf-8><style>body{margin:0;font:22px/1.4 system-ui,sans-serif;"
            "background:#f6f4ef;color:#1d1b16;display:grid;place-items:center;height:100vh}"
            ".c{width:70%;background:#fff;border-radius:16px;padding:32px 40px;box-shadow:0 2px 12px #0002}"
            "h2{margin:0 0 8px;font-size:15px;text-transform:uppercase;letter-spacing:.08em;color:#7a7466}"
            "p{font-size:26px;margin:0 0 20px}ol{margin:0;padding-left:28px}li{margin:8px 0}</style>"
            f"<div class=c><h2>Lesson test · question 1 of {q['_n']}</h2><p>{html.escape(q['prompt'])}</p>"
            f"<ol type=A>{items}</ol></div>")


def host(doc, label):
    return ("<!doctype html><meta charset=utf-8><style>html,body{margin:0;width:1280px;height:800px;"
            "background:#111;overflow:hidden}iframe{display:block;width:1280px;height:720px;border:0;background:#fff}"
            "div{height:80px;display:flex;align-items:center;padding:0 24px;color:#ddd;"
            "font:16px system-ui,sans-serif}</style>"
            f'<iframe sandbox="allow-scripts" srcdoc="{html.escape(doc, quote=True)}"></iframe>'
            f"<div>{html.escape(label)}</div>")


def pick(slides):
    """Hook = slide 1; visual = first slide with a diagram (chart) region, else an example region."""
    roles = [[r["role"] for r in s.get("regions", [])] for s in slides]
    vis = next((i for i, s in enumerate(slides) if i and 'class="bar"' in s["html"]), None)
    if vis is None:
        vis = next((i for i, s in enumerate(slides) if i and "<svg" in s["html"]), None)
    if vis is None:
        vis = next((i for i, r in enumerate(roles) if i and "diagram" in r), None)
    if vis is None:
        vis = next((i for i, r in enumerate(roles) if i and "example" in r), 1)
    h = slides[vis]["html"]
    kind = "bar chart" if 'class="bar"' in h else "figure" if "<svg" in h else "diagram" if "diagram" in roles[vis] else "example"
    return [(0, "hook"), (vis, kind)]


def pages(out, briefs):
    os.makedirs(out, exist_ok=True)
    res = {r["brief"] + "/" + r["mode"]: r for r in json.load(open(os.path.join(HERE, "results.json")))["runs"]}
    shots = []
    for b in briefs:
        for m, mname in MODES.items():
            rec = res[f"{b}/{m}"]
            if not rec["valid_final"]:
                shots.append({"brief": b, "mode": m, "failed": rec.get("fail_cats") or rec.get("why_final")})
                continue
            lesson = json.load(open(os.path.join(HERE, "out/lessons-esc", f"{m}__{b}.json")))["lesson"]
            slides = lesson["slides"]
            for n, (i, kind) in enumerate(pick(slides), 1):
                s = slides[i]
                label = f"{b} · {mname} · slide {i + 1}/{len(slides)} ({kind}) · rendered with the engine slot stylesheet"
                name = f"{b}-{m}-{n}"
                open(os.path.join(out, name + ".html"), "w").write(host(layout(s["html"], s.get("regions", [])), label))
                shots.append({"brief": b, "mode": m, "file": name, "slide": i + 1, "kind": kind})
            q = dict(lesson["test"][0], _n=len(lesson["test"]))
            name = f"{b}-{m}-3"
            open(os.path.join(out, name + ".html"), "w").write(
                host(quiz_card(q), f"{b} · {mname} · Lesson test question 1 (harness card; the app's quiz UI renders it differently)"))
            shots.append({"brief": b, "mode": m, "file": name, "kind": "check"})
    json.dump(shots, open(os.path.join(out, "shots.json"), "w"), indent=1)
    print(f"{sum('file' in s for s in shots)} pages, {sum('failed' in s for s in shots)} failed mode(s)")


def fmt(op):
    a = op["args"]
    short = lambda v, n=48: (v if len(v) <= n else v[: n - 1] + "…") if isinstance(v, str) else v
    keys = {"scene_add": ["layout", "background", "transition_out"], "element_add": ["region", "style", "text"],
            "chart_add": ["region", "label", "x", "y"], "character_place": ["ref", "pos", "pose", "expr"],
            "dialog_say": ["who", "expr", "text"], "narrate": ["text"], "animate": ["target", "preset", "at"],
            "transition_set": ["preset"], "checkpoint_add": ["kind"], "finish": ["title"]}
    if op["op"] == "test_set":
        return f"`test_set(items={len(a['items'])}, variants={len(a['variants'])})`"
    parts = [f"{k}={json.dumps(short(a[k]), ensure_ascii=False) if isinstance(a[k], str) and k in ('text', 'title', 'label') else a[k]}"
             for k in keys.get(op["op"], []) if a.get(k) is not None]
    return f"`{op['op']}({', '.join(str(p) for p in parts)})`"


def trace(brief):
    raw = json.load(open(os.path.join(HERE, "out/raw", f"c_tools__{brief}.json")))
    rec = next(r for r in json.load(open(os.path.join(HERE, "results.json")))["runs"] if r["brief"] == brief and r["mode"] == "c_tools")
    groups, cur = [], None
    for op in raw["ops"]:
        sid = op["args"].get("scene_id")
        if op["op"] == "scene_add":
            cur = (f"Scene s{sum(1 for g in groups if g[0].startswith('Scene')) + 1}", [])
            groups.append(cur)
        elif sid is None and (cur is None or cur[0] != "Lesson-level"):
            cur = ("Lesson-level", [])
            groups.append(cur)
        cur[1].append(fmt(op))
    out = [f"Writes in the order GLM made them ({len(raw['ops'])} accepted write ops). Read calls are counted, not ordered, because the spike logged only writes:"]
    reads = {k: v for k, v in rec["tool_counts"].items() if k in ("catalog_search", "catalog_get", "plan_get", "validate")}
    out.append(f"reads {', '.join(f'`{k}` ×{v}' for k, v in reads.items())}; total tool calls {rec['tool_calls']}, model turns {rec['llm_calls']}.\n")
    for title, ops in groups:
        out.append(f"**{title}**\n")
        out += [f"{i}. {o}" for i, o in enumerate(ops, 1)]
        out.append("")
    if raw["tool_errors"]:
        out.append("Refused calls (the tool returned the error and GLM corrected itself in the same loop):\n")
        out += [f"- `{t}`: {e}" for t, e in raw["tool_errors"]]
        out.append("")
    out.append("| tool | calls |\n|---|---|")
    out += [f"| `{k}` | {v} |" for k, v in sorted(rec["tool_counts"].items(), key=lambda kv: -kv[1])]
    print("\n".join(out))


def vocab():
    sys.path.insert(0, HERE)
    from tools import tool_defs
    runs = [r for r in json.load(open(os.path.join(HERE, "results.json")))["runs"] if r["mode"] == "c_tools"]
    tot, used = Counter(), Counter()
    for r in runs:
        tot.update(r["tool_counts"])
        used.update(r["tool_counts"].keys())
    print(f"All {len(tool_defs())} tools the spike exposed, over {len(runs)} mode-(c) lessons (run 1, {sum(r['tool_calls'] for r in runs)} calls):\n")
    print("| tool | what it does | calls | per lesson | lessons using it |\n|---|---|---|---|---|")
    for d in tool_defs():
        f = d["function"]
        n = f["name"]
        print(f"| `{n}` | {f['description'].split(': ')[0].split('. ')[0].rstrip('.')} | {tot[n]} | {tot[n] / len(runs):.1f} | {used[n]}/{len(runs)} |")


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "pages":
        pages(sys.argv[2], sys.argv[3].split(","))
    elif cmd == "trace":
        trace(sys.argv[2])
    elif cmd == "vocab":
        vocab()

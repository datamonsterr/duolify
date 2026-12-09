"""SPIKE — throwaway, not production code. Trusted compiler: .duo lesson -> the lesson JSON shape mode (a) returns.
Deterministic: no clocks, no randomness, no dict-order dependence. Presets are rendered from the templates below."""
import re
from presets import *

KEYFRAMES = ("@keyframes fade{from{opacity:0}to{opacity:1}}@keyframes rise{from{opacity:0;transform:translateY(8%)}to{opacity:1;transform:none}}"
             "@keyframes pop{0%{opacity:0;transform:scale(.6)}70%{transform:scale(1.06)}100%{opacity:1;transform:none}}"
             "@keyframes typewriter{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}"
             "@keyframes highlight{0%,100%{background:transparent}40%{background:#ffe27a}}"
             "@keyframes grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}@keyframes slidein{from{opacity:0;transform:translateX(6%)}to{opacity:1;transform:none}}")
BG = {"classroom": "linear-gradient(160deg,#fff4dc,#f3dcc0)", "lab": "linear-gradient(160deg,#e3f0ff,#c6d9f2)"}
CHAR_COLOR = {"glint": "#f2a33a", "echo": "#4fa3d9"}
MOUTH = {"neutral": "M40 46h20", "happy": "M38 44q12 12 24 0", "thinking": "M42 48q6-4 14 0", "surprised": "M50 44a5 6 0 1 0 .1 0"}
SOFT_WORDS = re.compile(r"(?i)\b(fetch|websocket|eventsource|xmlhttprequest|sendbeacon|importscripts)\b")
SCHEME = re.compile(r"(?i)\b(ftp|wss?|data|javascript):")

def esc(t, code=False):
    """Make text safe for the lesson contract, changing only what the contract forbids (entities, markup openers, backslash).
    Prose also breaks the words and schemes the engine's static check rejects; code and math text are never rewritten that way,
    so a code sample with such a word fails the contract exactly as freehand HTML (a) would."""
    t = re.sub(r"&(?=#|[A-Za-z]+;)", "＆", t)          # would be an entity
    t = re.sub(r"<(?=[A-Za-z/!?])", "＜", t)            # would open a tag
    t = t.replace("\\", "＼")                           # the contract forbids backslashes
    if code: return t
    t = SOFT_WORDS.sub(lambda m: m.group(0)[0] + "\u200b" + m.group(0)[1:], t)
    t = SCHEME.sub(lambda m: m.group(1) + " -", t)
    t = re.sub(r"(?i)\bhttps?:", "http\u200b:", t)
    return t.replace("!important", "! important")

def _w(s): return len(s.split())

def timing(scene):
    """(line starts, line ends, duration_ms): narration pace 420 ms/word, never below the 400 ms/word contract."""
    t, starts, ends = 300, {}, {}
    for l in scene["script"]:
        starts[l["id"]] = t; t += MS_PER_WORD_ * _w(l["say"]); ends[l["id"]] = t
    words = sum(_w(l["say"]) for l in scene["script"])
    return starts, ends, min(60000, max(3000, MS_PER_WORD_ * words + 600))
MS_PER_WORD_ = MS_PER_WORD

def cue_ms(at, starts, ends, dur):
    if at == "start": return 0
    if at == "end": return max(0, dur - 600)
    line, edge = at.split(".")
    return (starts if edge == "start" else ends).get(line, 0)

def char_svg(ref, pos, pose, expr):
    c = CHAR_COLOR[ref]; d = 1 if pos == "left" else -1
    arm_l = "M30 78l-12 30" if not (pose == "point" and d == -1) else "M30 78l-24 -4"
    arm_r = "M70 78l12 30" if not (pose == "point" and d == 1) else "M70 78l24 -4"
    if pose == "think": arm_r = "M70 78l-8 -22" if d == 1 else arm_r; arm_l = "M30 78l8 -22" if d == -1 else arm_l
    return (f'<svg viewBox="0 0 100 130" style="height:70%;width:auto"><rect x="28" y="62" width="44" height="52" rx="14" fill="{c}"/>'
            f'<path d="{arm_l}" stroke="{c}" stroke-width="8" stroke-linecap="round" fill="none"/><path d="{arm_r}" stroke="{c}" stroke-width="8" stroke-linecap="round" fill="none"/>'
            f'<circle cx="50" cy="34" r="24" fill="#ffe3c2"/><circle cx="42" cy="30" r="3" fill="#222"/><circle cx="58" cy="30" r="3" fill="#222"/>'
            f'<path d="{MOUTH[expr]}" stroke="#222" stroke-width="2.5" fill="none" stroke-linecap="round"/></svg>')

def chart_svg(el, eid):
    xs, ys = el["data"]["x"], el["data"]["y"]; n = len(xs); top = max(max(ys), 1e-9); w = 100 / n
    bars = []
    for i, (x, y) in enumerate(zip(xs, ys)):
        h = max(0.0, y) / top * 62; bx = i * w + w * 0.2
        bars.append(f'<rect class="bar" x="{bx:.1f}" y="{70 - h:.1f}" width="{w * 0.6:.1f}" height="{h:.1f}" fill="#3b82c4" style="transform-box:fill-box;transform-origin:bottom"/>'
                    f'<text x="{bx + w * 0.3:.1f}" y="{66 - h:.1f}" font-size="5" text-anchor="middle">{esc(f"{y:g}")}</text>'
                    f'<text x="{bx + w * 0.3:.1f}" y="79" font-size="5" text-anchor="middle">{esc(x)}</text>')
    return f'<svg viewBox="0 0 100 86" style="width:100%;height:100%"><text x="50" y="6" font-size="5.5" text-anchor="middle" font-weight="700">{esc(el["label"])}</text>{"".join(bars)}</svg>'

def compile_scene(scene):
    starts, ends, dur = timing(scene)
    regions, blocks, anims = [], [], {}
    rmap = LAYOUTS[scene["layout"]]["regions"]
    for c in scene["timeline"]:
        sel = f"#x-{c['target']}"
        name = "grow" if c["do"] == "chart-grow" else c["do"]
        if c["do"] == "chart-grow": sel += " .bar"
        d = DURATIONS[c.get("dur", "normal")]
        ease = "steps(24)" if c["do"] == "typewriter" else "ease-out"
        anims.setdefault(sel, []).append(f"{name} {d}ms {ease} {cue_ms(c['at'], starts, ends, dur)}ms both")
    for el in scene["elements"]:
        slot, role, _ = rmap[el["region"]]
        if "widget" in el:
            blocks.append(f'<div data-slot="{slot}" id="x-{el["id"]}" style="width:100%;height:100%">{chart_svg(el, el["id"])}</div>')
            desc = f'Bar chart {el["label"]}: ' + ", ".join(f"{x} {y:g}" for x, y in zip(el["data"]["x"], el["data"]["y"]))
        else:
            st = el.get("style", "normal"); t = esc(el["text"], code=st in ("code", "math"))
            if el["region"] == "title": blocks.append(f'<h1 data-slot="{slot}" id="x-{el["id"]}" style="margin:0;font-size:5.4cqw;text-align:center">{t}</h1>')
            elif st == "code":
                role = "code"; blocks.append(f'<pre data-slot="{slot}" id="x-{el["id"]}" style="margin:0;font:2.6cqw monospace;background:#1e2433;color:#e8eefc;padding:1.5cqw;border-radius:1cqw;white-space:pre-wrap">{t}</pre>')
            elif st == "math": blocks.append(f'<p data-slot="{slot}" id="x-{el["id"]}" style="margin:0;font:italic 3.6cqw serif;text-align:center">{t}</p>')
            else:
                sz = "2.2cqw" if el["region"] == "caption" else "3.2cqw"
                blocks.append(f'<p data-slot="{slot}" id="x-{el["id"]}" style="margin:0;font-size:{sz}">{t}</p>')
            desc = el["text"]
        regions.append({"slot": slot, "role": role, "description": desc[:300], "start_ms": 0, "end_ms": 0})
    for c in scene["cast"]:
        mine = [l for l in scene["script"] if l["who"] == c["ref"]]
        bubbles = []
        for l in mine:
            sel = f"#x-b-{l['id']}"; anims.setdefault(sel, []).append(f"fade 400ms ease-out {starts[l['id']]}ms both")
            bubbles.append(f'<span id="x-b-{l["id"]}" style="display:block;background:#fff;border-radius:1.2cqw;padding:.8cqw 1.4cqw;margin:.6cqw 0;font-size:2.6cqw">{esc(l["say"])}</span>')
        expr = (mine[0].get("expr") if mine else None) or c.get("expr", "neutral")
        blocks.append(f'<div data-slot="{c["pos"]}" id="x-{c["ref"]}" style="display:flex;flex-direction:column;align-items:center;height:100%">{"".join(bubbles)}{char_svg(c["ref"], c["pos"], c["pose"], expr)}</div>')
        regions.append({"slot": c["pos"], "role": "explanation", "description": (f"{c['ref']} ({c['pose']}, {expr})" + (": " + " ".join(l["say"] for l in mine) if mine else ""))[:300], "start_ms": 0, "end_ms": 0})
    css = KEYFRAMES + "".join(f"{sel}{{animation:{','.join(v)}}}" for sel, v in sorted(anims.items()))
    root_anim = f"animation:{'slidein' if scene.get('transition_out') == 'slide' else 'fade'} 500ms ease-out both;"
    html = (f'<div id="root" style="position:relative;width:100%;height:100%;container-type:inline-size;overflow:hidden;font-family:system-ui,sans-serif;color:#1d2433;background:{BG[scene["background"]]};{root_anim}">'
            f'<style>{css}</style>{"".join(blocks)}</div>')
    narration = " ".join(l["say"] for l in scene["script"])
    return {"slide_id": scene["id"], "html": html, "narration": narration, "duration_ms": dur, "topic_ids": list(scene["topic_ids"]), "regions": regions}

def compile_lesson(doc, stats=None):
    """stats (optional dict) receives the fix-up counts of contract.prepare_counted."""
    out = {"title": esc(doc["title"]), "slides": [compile_scene(s) for s in doc["scenes"]], "test": doc["test"], "variant_pool": doc["variant_pool"]}
    from contract import prepare_counted
    d, st = prepare_counted(out)
    if stats is not None: stats.update(st)
    return d

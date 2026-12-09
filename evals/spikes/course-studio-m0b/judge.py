#!/usr/bin/env python3
"""SPIKE (M0b, throwaway): screenshot judge. One binary call per criterion per page, on a different model family
(Google Gemini via OpenRouter) from the author model (GLM). Input: 3 wide frames + the final phone frame, plus the
typed scene data. Key from OPENROUTER_API_KEY only (the eval key); never printed or stored. Cost from OpenRouter usage.
  python3 -I judge.py <out_dir>     # writes <out_dir>/judge/{prompts,replies}/ and <out_dir>/judge.json
"""
import base64, json, os, sys, time, urllib.request, urllib.error
HERE = os.path.dirname(os.path.abspath(__file__))
MODEL, URL, CAP_USD = "google/gemini-3.8-flash", "https://openrouter.ai/api/v1/chat/completions", 1.0
CRITERIA = {
    "correct": "CORRECT CONTENT: what is drawn matches the scene data and narration, is factually and mathematically correct, and every thing the title names (each compared series, each component) is visible in the final frame.",
    "legible": "LEGIBLE: in both the wide frames and the phone frame, all text and formulas are readable; nothing is cut off, clipped, off-screen, overlapping other text, or too small to read; axes and labels are not garbled.",
    "motion": "MOTION EXPLAINS: across the three wide frames the visual builds up step by step in the order of the narration, so each frame shows the part the caption is talking about.",
    "on_style": "ON STYLE: the scene looks like one clean, consistent teaching slide (consistent colours, fonts and spacing, no stray artefacts, empty boxes, debug marks or broken shapes).",
}
ASK = """You judge one animated teaching scene from screenshots. Images in order: wide frame 1 (start), wide frame 2 (middle), wide frame 3 (end), phone frame (end, 360x640).
Scene data the renderer was given (typed JSON written by another model):
{data}

Criterion: {crit}
Answer this one criterion only. Return JSON only: {{"pass": true|false, "reason": "<= 25 words"}}"""

def img(p): return {"type": "image_url", "image_url": {"url": "data:image/png;base64," + base64.b64encode(open(p, "rb").read()).decode()}}

def call(content):
    body = {"model": MODEL, "max_tokens": 3000, "reasoning": {"effort": "low"}, "temperature": 0, "messages": [{"role": "user", "content": content}]}
    hdr = {"Authorization": "Bearer " + os.environ["OPENROUTER_API_KEY"], "Content-Type": "application/json"}
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(URL, json.dumps(body).encode(), hdr), timeout=180) as r: j = json.load(r)
            return j["choices"][0]["message"].get("content") or "", float((j.get("usage") or {}).get("cost", 0.0))
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503) or i == 3: raise RuntimeError(f"HTTP {e.code} {e.read()[:300]!r}")
            time.sleep(3 * 2 ** i)

def main(out):
    if "OPENROUTER_API_KEY" not in os.environ: sys.exit("OPENROUTER_API_KEY not set")
    shots = json.load(open(os.path.join(out, "shots.json")))
    for d in ("prompts", "replies"): os.makedirs(os.path.join(out, "judge", d), exist_ok=True)
    res, usd = [], 0.0
    for s in [x for x in shots if x["size"] == "wide"]:
        data = json.load(open(os.path.join(HERE, "data", s["case"] + ".json")))
        imgs = [os.path.join(out, "shots", f"{s['case']}-{s['renderer']}-wide-{k}.png") for k in (1, 2, 3)] + [os.path.join(out, "shots", f"{s['case']}-{s['renderer']}-phone-3.png")]
        row = {"case": s["case"], "renderer": s["renderer"]}
        for key, crit in CRITERIA.items():
            text = ASK.format(data=json.dumps(data, ensure_ascii=False), crit=crit)
            name = f"{s['case']}-{s['renderer']}-{key}"
            open(os.path.join(out, "judge", "prompts", name + ".txt"), "w").write(text)
            reply, c = call([{"type": "text", "text": text}] + [img(p) for p in imgs])
            usd += c
            open(os.path.join(out, "judge", "replies", name + ".json"), "w").write(reply)
            try: v = json.loads(reply[reply.index("{"):reply.rindex("}") + 1]); row[key] = bool(v["pass"]); row[key + "_why"] = v.get("reason", "")
            except Exception: row[key] = None; row[key + "_why"] = "unparsed"
            if usd > CAP_USD: sys.exit(f"judge cap reached at {usd:.3f} USD")
        res.append(row)
        print(s["case"], s["renderer"], {k: row[k] for k in CRITERIA}, f"{usd:.4f}")
    json.dump({"model": MODEL, "usd": round(usd, 4), "rows": res}, open(os.path.join(out, "judge.json"), "w"), indent=1)
    print(f"judge spend {usd:.4f} USD")

if __name__ == "__main__": main(sys.argv[1])

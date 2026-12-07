#!/usr/bin/env python3
"""SPIKE (M0b, throwaway): GLM glm-5.3-flash fills typed scene data for 10 cases. One JSON-mode call per case plus at
most one repair call when validation fails. Key from ZAI_API_KEY only; never printed or stored.
  python3 -I gen.py            # writes data/<id>.json and spend.json
"""
import json, os, re, sys, time, urllib.request, urllib.error
HERE = os.path.dirname(os.path.abspath(__file__))
URL, MODEL = "https://api.z.ai/api/paas/v4/chat/completions", "glm-5.3-flash"
PRICE = {"in": 0.15, "out": 0.50, "cached": 0.03}   # USD per 1M tokens, engine/config/prices.toml
CAP_USD = 1.0
EXPR = re.compile(r"^(?:[0-9x+\-*/^(). ]|sin|cos|exp|sqrt|log)+$")
KINDS = ["client", "service", "gateway", "database", "cache", "queue", "worker", "storage", "cdn", "dns", "external"]

MATH = """Return JSON only:
{"title": str (<= 48 chars, must name what the plot shows if there is a plot),
 "steps": [{"latex": KaTeX string for one equation line, "say": narration sentence <= 20 words}]  (3 to 6 steps; each step is the full next line of the derivation),
 "plot": null or {"x": [xmin, xmax], "y": [ymin, ymax], "x_label": str, "y_label": str,
                  "series": [{"label": str <= 24 chars, "expr": expression in x using only digits, x, + - * / ^ ( ) . sin cos exp sqrt log}] (1 to 2 series),
                  "mark": null or {"x": number, "overlay": "tangent" | "point"}},
 "figure": null or {"kind": "right_triangle", "a": number, "b": number} or {"kind": "matrix_vector", "m": [[n,n],[n,n]], "v": [n,n]}}
Use a plot for functions and curves, the figure for triangles or matrix products. If the title names two things to compare, the plot must have a series for each."""
SYSTEM = """Return JSON only:
{"title": str <= 48 chars,
 "nodes": [{"id": snake_case str, "label": str <= 18 chars, "kind": one of %s}]  (4 to 9 nodes),
 "edges": [{"from": node id, "to": node id, "label": str <= 16 chars}]  (<= 12 edges),
 "steps": [{"say": narration sentence <= 20 words, "show": [node ids and edge refs "from->to" revealed at this step]}]  (3 to 6 steps; every node and edge is revealed exactly once, in teaching order)}""" % KINDS

def usd(u):
    c = (u.get("prompt_tokens_details") or {}).get("cached_tokens", 0) or 0
    return ((u.get("prompt_tokens", 0) - c) * PRICE["in"] + c * PRICE["cached"] + u.get("completion_tokens", 0) * PRICE["out"]) / 1e6

def chat(messages):
    body = {"model": MODEL, "messages": messages, "reasoning_effort": "low", "max_tokens": 6000, "response_format": {"type": "json_object"}}
    for i in range(5):
        req = urllib.request.Request(URL, json.dumps(body).encode(), {"Authorization": "Bearer " + os.environ["ZAI_API_KEY"], "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r: j = json.load(r)
            return j["choices"][0]["message"]["content"], j.get("usage") or {}
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and i < 4: time.sleep(2 * 2 ** i); continue
            raise RuntimeError(f"zai HTTP {e.code}")
        except Exception as e:
            if i < 4: time.sleep(2 * 2 ** i); continue
            raise

def check_math(d):
    err = []
    if not 3 <= len(d.get("steps", [])) <= 6: err.append("steps: need 3 to 6")
    if len(d.get("title", "")) > 48: err.append("title: over 48 chars")
    p = d.get("plot")
    if p:
        for s in p.get("series", []):
            if not EXPR.match(s.get("expr", "")): err.append(f"plot.series.expr not allowed: {s.get('expr')}")
        if not 1 <= len(p.get("series", [])) <= 2: err.append("plot.series: need 1 to 2")
    if not p and not d.get("figure"): err.append("need a plot or a figure")
    return err

def check_system(d):
    err, ids = [], {n["id"] for n in d.get("nodes", [])}
    if not 4 <= len(ids) <= 9: err.append("nodes: need 4 to 9")
    for n in d.get("nodes", []):
        if n.get("kind") not in KINDS: err.append(f"node {n.get('id')}: bad kind")
        if len(n.get("label", "")) > 18: err.append(f"node {n.get('id')}: label over 18")
    refs = {f"{e['from']}->{e['to']}" for e in d.get("edges", [])}
    for e in d.get("edges", []):
        if e["from"] not in ids or e["to"] not in ids: err.append(f"edge {e['from']}->{e['to']}: unknown node")
    shown = [x for s in d.get("steps", []) for x in s.get("show", [])]
    missing = (ids | refs) - set(shown)
    if missing: err.append(f"steps: never revealed {sorted(missing)}")
    if len(shown) != len(set(shown)): err.append("steps: an item is revealed twice")
    return err

def main():
    os.makedirs(os.path.join(HERE, "data"), exist_ok=True)
    spend = {"model": MODEL, "calls": 0, "tokens_in": 0, "tokens_out": 0, "usd": 0.0, "cases": {}}
    for c in json.load(open(os.path.join(HERE, "cases.json"))):
        fmt, check = (MATH, check_math) if c["family"] == "math" else (SYSTEM, check_system)
        msgs = [{"role": "system", "content": "You fill typed data for a lesson scene. Trusted code renders it. " + fmt},
                {"role": "user", "content": c["brief"]}]
        rec = {"calls": 0, "repaired": False, "errors_first": [], "errors_final": []}
        for attempt in range(2):
            if spend["usd"] >= CAP_USD: raise SystemExit("spend cap reached")
            txt, u = chat(msgs)
            spend["calls"] += 1; rec["calls"] += 1; spend["tokens_in"] += u.get("prompt_tokens", 0); spend["tokens_out"] += u.get("completion_tokens", 0); spend["usd"] += usd(u)
            try: d = json.loads(txt); err = check(d)
            except Exception as e: d, err = None, [f"json: {e}"]
            if attempt == 0: rec["errors_first"] = err
            if not err: break
            rec["repaired"] = True
            msgs += [{"role": "assistant", "content": txt}, {"role": "user", "content": "Fix these errors and return the full JSON: " + "; ".join(err)}]
        rec["errors_final"] = err
        spend["cases"][c["id"]] = rec
        if d: json.dump(d, open(os.path.join(HERE, "data", c["id"] + ".json"), "w"), indent=1, ensure_ascii=False)
        print(c["id"], "ok" if not err else err, flush=True)
    spend["usd"] = round(spend["usd"], 5)
    json.dump(spend, open(os.path.join(HERE, "spend.json"), "w"), indent=1)
    print("spend", spend["usd"], "USD over", spend["calls"], "calls")

if __name__ == "__main__":
    main()

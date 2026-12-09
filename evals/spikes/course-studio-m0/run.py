#!/usr/bin/env python3
"""SPIKE — throwaway, not production code. Course Studio M0 format spike: GLM glm-5.3-flash authors lessons
(a) as freehand Motion HTML (today), (b) as a single-shot .duo doc, (c) as .duo via a tool loop. Not wired into engine:eval.
Keys come from the environment only (ZAI_API_KEY; ANTHROPIC_API_KEY for the API judge) and are never printed or stored.
  python3 -I run.py run --budget 6            # 20 briefs x 3 modes, writes results.json and out/
  python3 -I run.py judge-export              # rubric prompts to out/judge/prompts/<criterion>/<mode>__<brief>.txt
  python3 -I run.py judge-ingest --source claude-code-subagent
  python3 -I run.py judge --judge-provider anthropic --judge-model claude-haiku-5-5 --budget 1
"""
import re, argparse, concurrent.futures as cf, datetime, json, os, sys, threading, time, urllib.request, urllib.error
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import compiler, contract, duo, judge, prompts, tools

URL = "https://api.z.ai/api/paas/v4/chat/completions"
MODEL = "glm-5.3-flash"
PRICE = {"in": 0.15, "out": 0.50, "cached": 0.03}   # USD per 1M tokens, engine/config/prices.toml [models."glm-5.3-flash"]
MODES = {"a": "a_html", "b": "b_duo", "c": "c_tools"}
TOOL_CAP = 60

class Budget:
    def __init__(self, cap): self.cap, self.spent, self.lock = cap, 0.0, threading.Lock()
    def add(self, usd):
        with self.lock: self.spent += usd
    def check(self):
        with self.lock:
            if self.spent >= self.cap: raise RuntimeError(f"budget {self.cap} USD reached")

def usd(u):
    cached = (u.get("prompt_tokens_details") or {}).get("cached_tokens", 0) or 0
    return ((u.get("prompt_tokens", 0) - cached) * PRICE["in"] + cached * PRICE["cached"] + u.get("completion_tokens", 0) * PRICE["out"]) / 1e6

class Run:
    """Per (brief, mode) accounting."""
    def __init__(self): self.calls = self.pin = self.pout = 0; self.usd = 0.0; self.t0 = time.time()

def chat(budget, run, messages, tools_=None, json_mode=False, max_tokens=12000):
    budget.check()
    body = {"model": MODEL, "messages": messages, "reasoning_effort": "low", "max_tokens": max_tokens}   # never `thinking: disabled` (error 1210)
    if json_mode: body["response_format"] = {"type": "json_object"}
    if tools_: body["tools"], body["tool_choice"] = tools_, "auto"
    for i in range(5):
        req = urllib.request.Request(URL, json.dumps(body).encode(), {"Authorization": "Bearer " + os.environ["ZAI_API_KEY"], "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=180) as r: j = json.load(r)
            break
        except urllib.error.HTTPError as e:
            msg = e.read()[:300].decode("utf8", "replace")
            if (e.code in (429, 500, 502, 503, 504) or '"1302"' in msg or "1305" in msg) and i < 4: time.sleep(2 * 2 ** i); continue
            raise RuntimeError(f"zai HTTP {e.code} {msg[:200]}")
        except Exception as e:
            if i < 4: time.sleep(2 * 2 ** i); continue
            raise RuntimeError(f"zai {str(e)[:200]}")
    u = j.get("usage") or {}; c = usd(u)
    budget.add(c); run.calls += 1; run.pin += u.get("prompt_tokens", 0); run.pout += u.get("completion_tokens", 0); run.usd += c
    ch = j["choices"][0]
    return ch["message"], ch.get("finish_reason")

def reasons(why): return ", ".join(why)

def category(w):
    """Failure category of one validator error or contract code: the path (indices dropped) or the code."""
    return re.sub(r"\[\d+\]", "[]", w.split(":")[0].split("=")[0])

def finish_record(run, brief, mode, lesson, ok_first, ok_final, why_first, why_final, t_valid, extra, full_final=None):
    return {"brief": brief["id"], "mode": mode, "area": brief["area"], "valid_first": ok_first, "valid_final": ok_final,
            "why_first": why_first, "why_final": why_final, "fail_cats": sorted({category(w) for w in (full_final if full_final is not None else why_final)}), "llm_calls": run.calls, "tokens_in": run.pin, "tokens_out": run.pout,
            "usd": round(run.usd, 5), "latency_s": round(t_valid, 2) if ok_final else None, "wall_s": round(time.time() - run.t0, 2),
            "words_over_40": any(w.startswith("words>40") for w in why_final), **extra}

def parse_json(text):
    try: return json.loads(contract.strip_json(text or "")), None
    except Exception as e: return None, f"json: {str(e)[:80]}"

def mode_a(brief, budget, run):
    msgs = [{"role": "user", "content": prompts.prod_prompt(brief["input"])}]
    m, _ = chat(budget, run, msgs, json_mode=True); txt = m.get("content") or ""
    def judge_it(t):
        d, err = parse_json(t)
        if d is None: return None, False, [err]
        d = contract.prepare(d); ok, why = contract.valid(d); return d, ok, why
    d, ok1, why1 = judge_it(txt); d1, tv = d, time.time() - run.t0
    ok2, why2, d2 = ok1, why1, d
    if not ok1:   # production's one bounded repair
        msgs += [{"role": "assistant", "content": txt}, {"role": "user", "content": prompts.repair_message(reasons(why1))}]
        m2, _ = chat(budget, run, msgs, json_mode=True); d2, ok2, why2 = judge_it(m2.get("content") or ""); tv = time.time() - run.t0
    rec = finish_record(run, brief, "a_html", d2, ok1, ok2, why1, why2, tv, {"repaired": not ok1})
    return rec, d2, {"raw_first": txt[:200000]}

def mode_b(brief, budget, run):
    msgs = [{"role": "system", "content": prompts.duo_system()}, {"role": "user", "content": prompts.user_message(brief["input"])}]
    pst = {}
    def attempt(text):
        doc, err = parse_json(text)
        if doc is None: return None, None, [err], [err]
        errs, _ = duo.validate(doc)
        if errs: return doc, None, ["duo:" + e for e in errs[:3]], errs
        pst.clear(); les = compiler.compile_lesson(doc, pst); ok, why = contract.valid(les)
        return doc, (les if ok else None), ([] if ok else why), ([] if ok else why)
    m, _ = chat(budget, run, msgs, json_mode=True); txt = m.get("content") or ""
    doc, les, why1, errs1 = attempt(txt); ok1 = les is not None; tv = time.time() - run.t0
    ok2, why2, les2, doc2, full2 = ok1, why1, les, doc, errs1
    ncount = len(errs1)
    if not ok1:   # one self-correct call with the validator errors
        msgs += [{"role": "assistant", "content": txt}, {"role": "user", "content": "Validator errors:\n" + "\n".join(errs1[:15]) + "\nReturn the corrected complete .duo JSON object only."}]
        m2, _ = chat(budget, run, msgs, json_mode=True); txt2 = m2.get("content") or ""
        doc2, les2, why2, full2 = attempt(txt2); ok2 = les2 is not None; tv = time.time() - run.t0
    rec = finish_record(run, brief, "b_duo", les2, ok1, ok2, why1, why2, tv, {"repaired": not ok1, "first_error_count": ncount, "prepare": dict(pst)}, full_final=full2)
    return rec, les2, {"doc": doc2}

def mode_c(brief, budget, run):
    inp = brief["input"]
    plan = {"title": inp["lesson"]["title"], "goal": inp["lesson"]["goal"], "level": inp["learner"]["level"], "locale": inp["learner"]["locale"], "outline": inp["outline"]["title"]}
    st = tools.Studio(plan, cap=TOOL_CAP); defs = tools.tool_defs()
    msgs = [{"role": "system", "content": prompts.tools_system()}, {"role": "user", "content": prompts.user_message(inp)}]
    nudges = turns = 0; err = None
    try:
        while not st.finished and turns < TOOL_CAP + 25:
            turns += 1
            m, fr = chat(budget, run, msgs, tools_=defs, max_tokens=6000)
            tcs = m.get("tool_calls") or []
            msgs.append({"role": "assistant", "content": m.get("content") or "", **({"tool_calls": tcs} if tcs else {})})
            if not tcs:
                if nudges >= 2 or st.capped: break
                nudges += 1; msgs.append({"role": "user", "content": "Continue with tool calls, and call finish when the lesson is complete."}); continue
            for tc in tcs:
                try: args = json.loads(tc["function"].get("arguments") or "{}")
                except Exception: args = None
                res = st.call(tc["function"]["name"], args) if args is not None else {"ok": False, "error": "arguments are not valid JSON"}
                msgs.append({"role": "tool", "tool_call_id": tc["id"], "content": json.dumps(res, separators=(",", ":"), ensure_ascii=False)[:3000]})
            if st.capped and not st.finished: break
    except RuntimeError as e: err = str(e)
    if err and "budget" in err: raise
    capped = st.capped and not st.finished
    filled = False
    if not st.finished:
        st.fill_defaults(); filled = True
    errs, _ = duo.validate(st.doc); les = None; pst = {}; full = ["duo:" + e for e in errs]; why = ["duo:" + e for e in errs[:3]]
    if not errs:
        les = compiler.compile_lesson(st.doc, pst); ok, w = contract.valid(les); why = [] if ok else w; full = why; les = les if ok else None
    ok_final = les is not None; tv = time.time() - run.t0
    ok_first = bool(st.first_finish_ok) and not capped
    why_first = [] if ok_first else (["capped"] if capped else (["no_finish"] if st.finish_attempts == 0 else ["finish_refused:" + str(st.finish_attempts)]))
    rec = finish_record(run, brief, "c_tools", les, ok_first, ok_final, why_first, why, tv, {
        "tool_calls": st.calls, "tool_counts": st.tool_counts, "finish_attempts": st.finish_attempts, "capped": capped, "filled_defaults": filled,
        "validate_calls": st.tool_counts.get("validate", 0), "rejected_writes": st.rejected, "error": err, "prepare": pst}, full_final=full)
    return rec, les, {"doc": st.doc, "ops": st.ops, "transcript_len": len(msgs), "tool_errors": st.error_log}

RUNNERS = {"a": mode_a, "b": mode_b, "c": mode_c}

def pct(xs, p):
    xs = sorted(xs)
    if not xs: return None
    return xs[min(len(xs) - 1, max(0, int(-(-p * len(xs) // 100)) - 1))]

def summarize(runs):
    out = {}
    for mode in MODES.values():
        r = [x for x in runs if x["mode"] == mode]
        if not r: continue
        lat = [x["latency_s"] for x in r if x["latency_s"] is not None]; tc = [x["tool_calls"] for x in r if "tool_calls" in x]
        fails = {}   # failure category -> number of failed briefs (deduped per brief, from the full validator output)
        for x in r:
            for k in x.get("fail_cats", sorted({category(w) for w in x["why_final"]})): fails[k] = fails.get(k, 0) + 1
        out[mode] = {"n": len(r), "valid_first": round(sum(x["valid_first"] for x in r) / len(r), 3), "valid_final": round(sum(x["valid_final"] for x in r) / len(r), 3),
                     "usd_per_lesson": round(sum(x["usd"] for x in r) / len(r), 5), "llm_calls_mean": round(sum(x["llm_calls"] for x in r) / len(r), 1),
                     "latency_p50_s": pct(lat, 50), "latency_p95_s": pct(lat, 95), "valid_latency_n": len(lat),
                     "over_40_words_rate": round(sum(x["words_over_40"] for x in r) / len(r), 3), "failed_briefs_by_category": fails}
        if tc: out[mode].update({"tool_calls_mean": round(sum(tc) / len(tc), 1), "tool_calls_p50": pct(tc, 50), "tool_calls_p95": pct(tc, 95),
                                 "capped": sum(x["capped"] for x in r), "filled_defaults": sum(x["filled_defaults"] for x in r)})
    return out

def judge_summary(runs, jres):
    """Judged = lessons that passed the contract. score_valid: mean pass fraction over judged lessons; score_all: invalid lessons count 0."""
    out = {}
    for mode in MODES.values():
        rs = [x for x in runs if x["mode"] == mode]; per = []; crit = {c: 0 for c in judge.CRITERIA}
        for x in rs:
            r = jres.get(f"{mode}__{x['brief']}")
            if r is None: continue
            per.append(sum(r[c] for c in judge.CRITERIA) / len(judge.CRITERIA))
            for c in judge.CRITERIA: crit[c] += r[c]
        n = max(1, len(per))
        out[mode] = {"judged": len(per), "score_valid": round(sum(per) / n, 3), "score_all": round(sum(per) / max(1, len(rs)), 3),
                     "per_criterion": {c: round(crit[c] / n, 3) for c in judge.CRITERIA}}
    return out

def scene_valid(doc):
    """Is the scene part of a .duo doc valid on its own? The test and variant_pool are replaced by a valid dummy built from the taught topics."""
    import copy
    try:
        d = copy.deepcopy(doc); topics = sorted({t for s in d["scenes"] for t in s["topic_ids"]})
        d["test"] = [{"question_id": f"q{i}", "topic_id": t, "prompt": "p", "choices": ["a", "b"], "answer_index": 0, "explanation": "e"} for i, t in enumerate(topics)]
        d["variant_pool"] = [{"topic_id": t, "variants": [{"question_id": f"v{i}", "variant_of": f"q{i}", "prompt": "p", "choices": ["b", "a"], "answer_index": 1}]} for i, t in enumerate(topics)]
        return duo.validate(d)[0]
    except Exception as e: return [f"shape:{type(e).__name__}"]

def cmd_errors(a):
    """Post-hoc, offline: how many final .duo docs are valid in their scenes alone (b and c), and the error categories of the whole doc."""
    import re, collections
    outdir = os.path.join(HERE, a.outdir); resp = os.path.join(HERE, a.out); res = json.load(open(resp)); out = {}
    for mode in ("b_duo", "c_tools"):
        cats, ok, n = collections.Counter(), 0, 0
        for x in res["runs"]:
            if x["mode"] != mode: continue
            n += 1; f = os.path.join(outdir, "raw", f"{mode}__{x['brief']}.json"); doc = (json.load(open(f)) if os.path.exists(f) else {}).get("doc")
            if not doc: continue
            sv = scene_valid(doc); ok += not sv
            for e in duo.validate(doc)[0]: cats[re.sub(r"\[\d+\]", "[]", e.split(":")[0]) + ":" + re.sub(r"\d+", "N", e.split(":", 1)[1] if ":" in e else "")[:60]] += 1
        out[mode] = {"scene_valid_rate": round(ok / max(1, n), 3), "final_doc_error_categories": dict(cats.most_common(8))}
    for x in res["runs"]:   # recompute categories from the full validator output of the saved final docs (the stored why_final is truncated to 3 for .duo)
        if x["valid_final"]: x["fail_cats"] = []; continue
        if x["mode"] == "a_html": x["fail_cats"] = sorted({category(w) for w in x["why_final"]}); continue
        f = os.path.join(outdir, "raw", f"{x['mode']}__{x['brief']}.json"); doc = (json.load(open(f)) if os.path.exists(f) else {}).get("doc")
        if not doc: x["fail_cats"] = sorted({category(w) for w in x["why_final"]}); continue
        errs = duo.validate(doc)[0]
        if not errs: ok, errs = contract.valid(compiler.compile_lesson(doc))
        x["fail_cats"] = sorted({category(w) for w in errs})
    res["doc_errors"] = out; save_results(resp, res); print(json.dumps(out, indent=1))

def render_md(res):
    s, j = res["summary"], res.get("judge")
    L = ["# Course Studio M0: results", "", "SPIKE — throwaway, not production code.", "",
         f"Model `{res['meta']['model']}` (Z.ai, reasoning_effort low), {res['meta']['briefs']} briefs, run `{res['meta']['started']}`, GLM spend ${res['meta']['glm_usd']:.3f}.", "",
         "| mode | valid first | valid after self-correct | judge R2/R4/R5/R6/R7 score | USD/lesson | latency p50 / p95 s | tool calls mean / p50 / p95 | >40 words |", "|---|---|---|---|---|---|---|---|"]
    for m, v in s.items():
        jd = "pending" if not j else f"{j['summary'][m]['score_valid']:.2f} (n={j['summary'][m]['judged']}); all-20 {j['summary'][m]['score_all']:.2f}"
        tc = f"{v['tool_calls_mean']} / {v['tool_calls_p50']} / {v['tool_calls_p95']}" if "tool_calls_mean" in v else "n/a"
        L.append(f"| {m} | {v['valid_first']:.0%} | {v['valid_final']:.0%} | {jd} | {v['usd_per_lesson']:.4f} | {v['latency_p50_s']} / {v['latency_p95_s']} | {tc} | {v['over_40_words_rate']:.0%} |")
    if j:
        L += ["", f"Judge: {j['source']}, model `{j['model']}`. Unparseable replies counted FAIL: {j['unparseable']}; missing: {j['missing']}.", "", "| mode | " + " | ".join(judge.CRITERIA) + " |", "|---|" + "---|" * len(judge.CRITERIA)]
        for m, v in j["summary"].items(): L.append(f"| {m} | " + " | ".join(f"{v['per_criterion'][c]:.2f}" for c in judge.CRITERIA) + " |")
    if res.get("doc_errors"): L += ["", "Scene-only validity of final .duo docs (test and variant_pool excluded): " + json.dumps({m: v["scene_valid_rate"] for m, v in res["doc_errors"].items()})]
    if res.get("judge_pre_esc_fix"):
        p = res["judge_pre_esc_fix"]["summary"]
        L += ["", "Earlier pass (lessons compiled before the escaping fix; the headline numbers above rejudge the 19 changed lessons): " + "; ".join(f"{m} {v['score_valid']:.2f} (R2 {v['per_criterion']['R2']:.2f}, R4 {v['per_criterion']['R4']:.2f}, R5 {v['per_criterion']['R5']:.2f}, R6 {v['per_criterion']['R6']:.2f}, R7 {v['per_criterion']['R7']:.2f})" for m, v in p.items())]
    L += ["", "Failed briefs after self-correct, by category (a brief counts once per category, from the full validator output; a brief with several categories appears under each): " + json.dumps({m: v["failed_briefs_by_category"] for m, v in s.items()})]
    return "\n".join(L) + "\n"

def load_briefs(only=None):
    b = [json.loads(l) for l in open(os.path.join(HERE, "briefs.jsonl"))]
    return [x for x in b if not only or x["id"] in only]

def save_results(path, res):
    res["summary"] = summarize(res["runs"]); json.dump(res, open(path, "w"), indent=1, ensure_ascii=False)
    b = os.path.basename(path); md = "RESULTS.md" if b == "results.json" else "RESULTS-" + b[len("results-"):-5] + ".md"
    open(os.path.join(os.path.dirname(path), md), "w").write(render_md(res))

def cmd_run(a):
    if "ZAI_API_KEY" not in os.environ: sys.exit("ZAI_API_KEY not set")
    outdir = os.path.join(HERE, a.outdir); os.makedirs(os.path.join(outdir, "lessons"), exist_ok=True); os.makedirs(os.path.join(outdir, "raw"), exist_ok=True)
    resp = os.path.join(HERE, a.out)
    res = json.load(open(resp)) if a.resume and os.path.exists(resp) else {"meta": {}, "runs": []}
    done = {(r["brief"], r["mode"]) for r in res["runs"]}
    briefs = load_briefs(set(a.only.split(",")) if a.only else None); modes = [MODES[m] for m in a.modes.split(",")]
    budget = Budget(a.budget); budget.add(res["meta"].get("glm_usd", 0.0))
    tasks = [(b, m) for b in briefs for m in a.modes.split(",") if (b["id"], MODES[m]) not in done]
    res["meta"] = {**res["meta"], "model": MODEL, "briefs": len(briefs), "started": res["meta"].get("started") or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "budget_usd": a.budget, "tool_cap": TOOL_CAP, "concurrency": a.conc}
    lock = threading.Lock()
    def work(t):
        b, m = t
        run = Run()
        try: rec, les, extra = RUNNERS[m](b, budget, run)
        except Exception as e:
            if "budget" in str(e): return None
            rec = {"brief": b["id"], "mode": MODES[m], "area": b["area"], "valid_first": False, "valid_final": False, "why_first": ["provider_error"], "why_final": ["provider_error"], "fail_cats": ["provider_error"], "llm_calls": run.calls, "tokens_in": run.pin, "tokens_out": run.pout, "usd": round(run.usd, 5), "latency_s": None, "wall_s": round(time.time() - run.t0, 2), "words_over_40": False, "error": str(e)[:200]}; les, extra = None, {}
        key = f"{MODES[m]}__{b['id']}"
        json.dump({"input": b["input"], "lesson": les, "valid": rec["valid_final"]}, open(os.path.join(outdir, "lessons", key + ".json"), "w"), ensure_ascii=False)
        json.dump(extra, open(os.path.join(outdir, "raw", key + ".json"), "w"), ensure_ascii=False)
        with lock:
            res["runs"].append(rec); res["meta"]["glm_usd"] = round(budget.spent, 4); save_results(resp, res)
            print(f"{key} first={rec['valid_first']} final={rec['valid_final']} usd={rec['usd']} spent={budget.spent:.3f}", flush=True)
    with cf.ThreadPoolExecutor(a.conc) as ex: list(ex.map(work, tasks))
    res["meta"]["glm_usd"] = round(budget.spent, 4); save_results(resp, res)
    print(json.dumps(res["summary"], indent=1)); print(f"spent {budget.spent:.3f} USD")

def merge_judge(a, source, model, cost=0.0, esc=False):
    """Ingest verdicts/<source>/ into results[judges][source]; the subagent source is also the primary results[judge] shown in RESULTS.md.
    Sources never overwrite each other."""
    resp = os.path.join(HERE, a.out); res = json.load(open(resp)); outdir = os.path.join(HERE, a.outdir)
    jres = judge.ingest(outdir, source, esc=esc); unp, mis = jres.pop("_unparseable"), jres.pop("_missing")
    block = {"source": source, "model": model, "criteria": judge.CRITERIA, "unparseable": unp, "missing": mis, "usd": round(cost, 4), "per_lesson": jres,
             "summary": judge_summary(res["runs"], jres),
             "note": "reply parsing per rubric.rs parse_verdict; unparseable or missing replies count as FAIL; only lessons that passed the contract are judged (score_all counts the others as 0)"}
    sup = judge.ingest(outdir, source, superseded=True); sup.pop("_unparseable"); sup.pop("_missing")
    if sup:   # verdicts replaced by a rejudge: keep the originals so both numbers stay in this file
        orig = {k: {**jres.get(k, {}), **v} for k, v in sup.items()}; orig = {**jres, **orig}
        block["superseded"] = {"note": "original verdicts replaced by a rejudge (files in out/judge/verdicts-superseded/)", "per_lesson": sup, "summary": judge_summary(res["runs"], orig)}
    old = (res.get("judge") or {}).get("observations")
    if old: block["observations"] = old
    label = source + (":esc-fix" if esc else "")
    res.setdefault("judges", {})[label] = block
    if source == "claude-code-subagent":   # headline = the escaping-fixed lessons once judged; the earlier pass stays disclosed
        if esc: block["note"] += "; headline pass: lessons recompiled with the escaping fix, changed lessons rejudged blind"; res["judge"] = block; res["judge_pre_esc_fix"] = res["judges"]["claude-code-subagent"]
        elif "claude-code-subagent:esc-fix" not in res["judges"]: res["judge"] = block
    save_results(resp, res); print(json.dumps(block["summary"], indent=1)); print("unparseable", unp, "missing", mis)

def cmd_recompile(a):
    """Offline, no provider calls: recompile the saved .duo docs with the current compiler, compare with the lessons that were judged,
    re-check contract validity and the quiz-text lint, export the prompts whose judge input changed."""
    import shutil
    outdir = os.path.join(HERE, a.outdir); resp = os.path.join(HERE, a.out); res = json.load(open(resp))
    rep = {"changed_judged": [], "validity_before": {}, "validity_after": {}, "quiz_lint_failures": [], "now_invalid": [], "prepare": {"duration_raised": 0, "variant_index_fixed": 0, "skipped_malformed": 0}}
    esc_dir = os.path.join(outdir, "lessons-esc"); os.makedirs(esc_dir, exist_ok=True)   # out/lessons stays as judged
    for x in res["runs"]:
        if x["mode"] == "a_html": continue
        key = f"{x['mode']}__{x['brief']}"; lf = os.path.join(outdir, "lessons", key + ".json"); rf = os.path.join(outdir, "raw", key + ".json")
        doc = (json.load(open(rf)) if os.path.exists(rf) else {}).get("doc"); old = json.load(open(lf))
        rep["validity_before"][x["mode"]] = rep["validity_before"].get(x["mode"], 0) + bool(old["valid"])
        errs = duo.validate(doc)[0] if doc else ["no doc"]; new = None; st = {}
        if not errs:
            les = compiler.compile_lesson(doc, st); ok, why = contract.valid(les); new = les if ok else None
            for k in ("duration_raised", "variant_index_fixed"): rep["prepare"][k] += st.get(k, 0)
            rep["prepare"]["skipped_malformed"] += bool(st.get("skipped_malformed"))
            if not ok: errs = why
        if any("markup" in e for e in errs): rep["quiz_lint_failures"].append(key)
        rep["validity_after"][x["mode"]] = rep["validity_after"].get(x["mode"], 0) + (new is not None)
        if old["valid"] and new is None: rep["now_invalid"].append(key)
        if old["valid"] and new is not None and judge.output_string(new) != judge.output_string(old["lesson"]): rep["changed_judged"].append(key)
        if not old["valid"] and new is not None: rep["now_invalid"].append("newly valid: " + key)
        if new is not None and not a.dry: json.dump({"input": old["input"], "lesson": new, "valid": True}, open(os.path.join(esc_dir, key + ".json"), "w"), ensure_ascii=False)
    if not a.dry:
        for x in res["runs"]:
            if x["mode"] == "a_html": shutil.copy(os.path.join(outdir, "lessons", f"a_html__{x['brief']}.json"), os.path.join(esc_dir, f"a_html__{x['brief']}.json"))
        for key in rep["changed_judged"]:
            rec = json.load(open(os.path.join(esc_dir, key + ".json"))); o = judge.output_string(rec["lesson"])
            for c in judge.CRITERIA:
                d = os.path.join(outdir, "judge", "rejudge-esc", "prompts", c); os.makedirs(d, exist_ok=True); open(os.path.join(d, key + ".txt"), "w").write(judge.prompt(c, rec["input"], o))
    res["recompile_esc"] = rep; json.dump(res, open(resp, "w"), indent=1, ensure_ascii=False); print(json.dumps(rep, indent=1))

def cmd_judge_export(a): print(judge.export(os.path.join(HERE, a.outdir)), "prompts under", os.path.join(HERE, a.outdir, "judge", "prompts"))
def cmd_judge_ingest(a):
    if a.source != "claude-code-subagent": sys.exit("only --source claude-code-subagent")
    merge_judge(a, "claude-code-subagent", a.judge_model, esc=a.esc)
def cmd_judge(a):
    judge.check_family(a.judge_model, MODEL); outdir = os.path.join(HERE, a.outdir)
    env = dict(os.environ); need = {"anthropic": "ANTHROPIC_API_KEY", "openrouter": "OPENROUTER_API_KEY", "zai": "ZAI_API_KEY"}[a.judge_provider]
    if need not in env: sys.exit(f"{need} not set")
    judge.export(outdir); cost, lock = 0.0, threading.Lock(); jobs = []; src = "api-" + a.judge_provider; EST = 0.01
    for c in judge.CRITERIA:
        d = os.path.join(outdir, "judge", "prompts", c)
        for f in sorted(os.listdir(d)): jobs.append((c, f))
    def one(j):
        nonlocal cost
        c, f = j; v = os.path.join(outdir, "judge", "verdicts", src, c); os.makedirs(v, exist_ok=True)
        with lock:   # reserve an estimate under the lock so concurrent calls cannot overshoot the budget by more than the estimate error
            if cost + EST >= a.budget: return
            cost += EST
        txt, usd_ = judge.ask(a.judge_provider, a.judge_model, open(os.path.join(outdir, "judge", "prompts", c, f)).read(), env)
        open(os.path.join(v, f), "w").write(txt.strip())
        with lock: cost += usd_ - EST
    with cf.ThreadPoolExecutor(min(a.conc, 4)) as ex: list(ex.map(one, jobs))
    merge_judge(a, src, a.judge_model, cost); print(f"judge spend {cost:.3f} USD")

def main():
    p = argparse.ArgumentParser(); sub = p.add_subparsers(dest="cmd", required=True)
    def common(s):
        s.add_argument("--out", default="results.json"); s.add_argument("--outdir", default="out"); s.add_argument("--conc", type=int, default=4)
    r = sub.add_parser("run"); common(r); r.add_argument("--budget", type=float, required=True); r.add_argument("--modes", default="a,b,c"); r.add_argument("--only"); r.add_argument("--resume", action="store_true")
    e = sub.add_parser("judge-export"); common(e)
    i = sub.add_parser("judge-ingest"); common(i); i.add_argument("--source", required=True); i.add_argument("--judge-model", default="claude-haiku-5-5"); i.add_argument("--esc", action="store_true", help="ingest lessons-esc/ with rejudge-esc/verdicts/ for the changed lessons")
    er = sub.add_parser("errors"); common(er)
    rc = sub.add_parser("recompile"); common(rc); rc.add_argument("--dry", action="store_true")
    j = sub.add_parser("judge"); common(j); j.add_argument("--judge-provider", default="anthropic", choices=["anthropic", "openrouter", "zai"]); j.add_argument("--judge-model", default="claude-haiku-5-5"); j.add_argument("--budget", type=float, default=1.0)
    a = p.parse_args(); {"run": cmd_run, "judge-export": cmd_judge_export, "judge-ingest": cmd_judge_ingest, "judge": cmd_judge, "errors": cmd_errors, "recompile": cmd_recompile}[a.cmd](a)

if __name__ == "__main__": main()

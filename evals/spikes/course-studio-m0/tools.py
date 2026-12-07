"""SPIKE — throwaway, not production code. Typed subset of the spec §7 tools over an op log (mode c)."""
import copy, json, re
import duo, presets
from presets import *

READ_TOOLS = {"catalog_search", "catalog_get", "plan_get", "validate"}
TOOL_NAMES = None  # set after tool_defs

def _obj(props, req): return {"type": "object", "properties": props, "required": req}
S = {"type": "string"}
def _enum(v): return {"type": "string", "enum": v}
SCENE = {"scene_id": S}

def tool_defs():
    t = lambda n, d, p: {"type": "function", "function": {"name": n, "description": d, "parameters": p}}
    return [
        t("catalog_search", "Find presets. kind: layout|background|character|animation|transition|checkpoint|widget. Returns ids and one-line purposes.", _obj({"kind": S, "query": S}, ["kind"])),
        t("catalog_get", "Slots, limits and variants of one preset id (for a layout: its regions and word limits).", _obj({"id": S}, ["id"])),
        t("plan_get", "The lesson brief: title, goal, learner level and locale, outline.", _obj({}, [])),
        t("scene_add", "Add a scene (one slide) at the end. Returns scene_id.", _obj({"layout": _enum(sorted(LAYOUTS)), "background": _enum(sorted(BACKGROUNDS)),
             "topic_ids": {"type": "array", "items": S}, "transition_out": _enum(TRANSITIONS)}, ["layout", "background", "topic_ids"])),
        t("element_add", "Add a text element to a layout region. style: normal|code|math. Returns element id.", _obj({**SCENE, "region": S, "text": S, "style": _enum(STYLES)}, ["scene_id", "region", "text"])),
        t("chart_add", "Add a bar chart to a visual region of a scene.", _obj({**SCENE, "region": S, "x": {"type": "array", "items": S}, "y": {"type": "array", "items": {"type": "number"}}, "label": S}, ["scene_id", "region", "x", "y", "label"])),
        t("character_place", "Place a character in a dialog scene (two characters, left and right).", _obj({**SCENE, "ref": _enum(sorted(CHARACTERS)), "pos": _enum(POSITIONS), "pose": _enum(POSES), "expr": _enum(EXPRESSIONS)}, ["scene_id", "ref", "pos"])),
        t("dialog_say", "Add a spoken line by a placed character (dialog scenes). Returns line id.", _obj({**SCENE, "who": _enum(sorted(CHARACTERS)), "text": S, "expr": _enum(EXPRESSIONS)}, ["scene_id", "who", "text"])),
        t("narrate", "Add a narrator line (not shown on screen, spoken). Returns line id.", _obj({**SCENE, "text": S}, ["scene_id", "text"])),
        t("animate", "Run an animation preset on an element. at: start|end|<line_id>.start|<line_id>.end.", _obj({**SCENE, "target": S, "preset": _enum(sorted(ANIMATIONS)), "at": S, "dur": _enum(sorted(DURATIONS))}, ["scene_id", "target", "preset", "at"])),
        t("transition_set", "Transition out of the scene.", _obj({**SCENE, "preset": _enum(TRANSITIONS)}, ["scene_id", "preset"])),
        t("checkpoint_add", "Mark an interaction checkpoint at the scene end.", _obj({**SCENE, "kind": _enum(CHECKPOINTS)}, ["scene_id", "kind"])),
        t("test_set", "Set the lesson test: one question per taught topic_id, and one variant per question (same choice strings reordered, answer_index on the same correct text, new question_id).",
          _obj({"items": {"type": "array", "items": {"type": "object", "properties": {"question_id": S, "topic_id": S, "prompt": S, "choices": {"type": "array", "items": S}, "answer_index": {"type": "integer"}, "explanation": S}, "required": ["question_id", "topic_id", "prompt", "choices", "answer_index", "explanation"]}},
                "variants": {"type": "array", "items": {"type": "object", "properties": {"question_id": S, "variant_of": S, "prompt": S, "choices": {"type": "array", "items": S}, "answer_index": {"type": "integer"}}, "required": ["question_id", "variant_of", "prompt", "choices", "answer_index"]}}}, ["items", "variants"])),
        t("validate", "Run all checks on the lesson so far; returns blocking errors with paths.", _obj({}, [])),
        t("finish", "Finish the lesson with a title. Refused with errors if validation fails.", _obj({"title": S}, ["title"])),
    ]

class Studio:
    def __init__(self, plan, cap=60):
        self.plan, self.cap = plan, cap
        self.doc = {"schema": "duolify.studio/lesson@m0", "title": plan.get("title", "Lesson"), "scenes": [], "test": [], "variant_pool": []}
        self.ops, self.calls, self.finish_attempts, self.finished, self.first_finish_ok = [], 0, 0, False, None
        self.tool_counts, self.rejected, self.error_log = {}, 0, []

    @property
    def capped(self): return self.calls >= self.cap

    def call(self, name, args):
        """A model-facing call: counted against the cap, refused when unknown or when a write follows a finished lesson."""
        if self.capped: return {"ok": False, "error": f"tool call cap {self.cap} reached"}
        self.calls += 1; self.tool_counts[name] = self.tool_counts.get(name, 0) + 1
        if name not in TOOL_NAMES: res = {"ok": False, "error": f"unknown tool {name}"}
        elif not isinstance(args, dict): res = {"ok": False, "error": "arguments must be a JSON object"}
        elif self.finished and name not in READ_TOOLS: res = {"ok": False, "error": "the lesson is finished; only read tools are allowed"}
        else: res = self._dispatch(name, args)
        if res.get("ok") is False:
            self.rejected += 1; self.error_log.append([name, str(res.get("error") or res.get("errors"))[:200]])
        res["calls_left"] = self.cap - self.calls
        return res

    def _dispatch(self, name, args):
        fn = getattr(self, "t_" + name, None)
        if not fn: return {"ok": False, "error": f"unknown tool {name}"}
        try: return fn(**args)
        except TypeError as e: return {"ok": False, "error": f"bad arguments: {e}"}
        except Exception as e: return {"ok": False, "error": f"{type(e).__name__}: {e}"}

    # --- op log -----------------------------------------------------------------------------
    def _write(self, name, args, mutate, changed):
        """Apply on a copy, validate structurally and by lint; only a valid result is committed and logged."""
        new = copy.deepcopy(self.doc); out = mutate(new)
        errs = duo.validate_partial(new)
        if errs: return {"ok": False, "error": "; ".join(errs[:4])}
        self.doc = new; self.ops.append({"op": name, "args": args})
        warn = [w for i, s in enumerate(new["scenes"]) for w in duo.lint_scene(i, s, True) if f"scenes[{i}]" in changed[0]] if changed else []
        return {"ok": True, **out, "changed": changed, "warnings": warn[:4]}

    def replay(self, ops):
        """Rebuild the doc from an op log: direct dispatch, no cap or call accounting."""
        for o in ops:
            if o["op"] != "load": self._dispatch(o["op"], o["args"])
    def replay_doc(self, doc):
        """Load a finished doc as if built by tools (tests)."""
        self.doc = copy.deepcopy(doc); self.ops.append({"op": "load", "args": {}})

    def _scene(self, doc, sid):
        for i, s in enumerate(doc["scenes"]):
            if s["id"] == sid: return i, s
        raise KeyError(f"unknown scene_id {sid}")

    # --- read tools -------------------------------------------------------------------------
    def t_catalog_search(self, kind, query=""):
        c = presets.catalog().get(kind)
        if c is None: return {"ok": False, "error": f"kind must be one of {sorted(presets.catalog())}"}
        return {"ok": True, "kind": kind, "items": {k: (v if not isinstance(v, dict) else v.get("purpose", v)) for k, v in c.items()} if isinstance(c, dict) else c}
    def t_catalog_get(self, id):
        for kind, c in presets.catalog().items():
            if isinstance(c, dict) and id in c: return {"ok": True, "kind": kind, "id": id, "spec": c[id]}
        return {"ok": False, "error": f"unknown preset id {id}"}
    def t_plan_get(self): return {"ok": True, "plan": self.plan, "rules": f"<= {MAX_SLIDE_WORDS} visible words per scene; 3 to 8 scenes; one test question and one variant per topic_id"}
    def t_validate(self):
        errs, _ = duo.validate(self.doc)
        return {"ok": True, "valid": not errs, "errors": errs[:12], "error_count": len(errs)}

    # --- write tools ------------------------------------------------------------------------
    def t_scene_add(self, layout, background, topic_ids, transition_out="fade"):
        sid = f"s{len(self.doc['scenes']) + 1}"
        sc = {"id": sid, "layout": layout, "background": background, "topic_ids": topic_ids, "elements": [], "cast": [], "script": [], "timeline": [], "transition_out": transition_out}
        return self._write("scene_add", dict(layout=layout, background=background, topic_ids=topic_ids, transition_out=transition_out),
                           lambda d: (d["scenes"].append(sc), {"scene_id": sid})[1], [f"scenes[{len(self.doc['scenes'])}]"])
    def _in_scene(self, op, args, sid, fn, what):
        i, _ = self._scene(self.doc, sid)
        return self._write(op, args, lambda d: fn(d["scenes"][i]), [f"scenes[{i}].{what}"])
    def t_element_add(self, scene_id, region, text, style="normal"):
        def f(s):
            eid = f"e{len(s['elements']) + 1}"; el = {"id": eid, "region": region, "text": text}
            if style != "normal": el["style"] = style
            s["elements"].append(el); return {"element_id": eid}
        return self._in_scene("element_add", dict(scene_id=scene_id, region=region, text=text, style=style), scene_id, f, "elements")
    def t_chart_add(self, scene_id, region, x, y, label):
        def f(s):
            eid = f"c{sum('widget' in e for e in s['elements']) + 1}"
            s["elements"].append({"id": eid, "region": region, "widget": "chart.bar", "data": {"x": x, "y": y}, "label": label}); return {"element_id": eid}
        return self._in_scene("chart_add", dict(scene_id=scene_id, region=region, x=x, y=y, label=label), scene_id, f, "elements")
    def t_character_place(self, scene_id, ref, pos, pose="stand", expr="neutral"):
        def f(s):
            s["cast"] = [c for c in s["cast"] if c["ref"] != ref and c["pos"] != pos] + [{"ref": ref, "pos": pos, "pose": pose, "expr": expr}]; return {}
        return self._in_scene("character_place", dict(scene_id=scene_id, ref=ref, pos=pos, pose=pose, expr=expr), scene_id, f, "cast")
    def _line(self, op, args, scene_id, who, text, expr=None):
        def f(s):
            lid = f"l{len(s['script']) + 1}"; l = {"id": lid, "who": who, "say": text}
            if expr: l["expr"] = expr
            s["script"].append(l); return {"line_id": lid}
        return self._in_scene(op, args, scene_id, f, "script")
    def t_dialog_say(self, scene_id, who, text, expr=None): return self._line("dialog_say", dict(scene_id=scene_id, who=who, text=text, expr=expr), scene_id, who, text, expr)
    def t_narrate(self, scene_id, text): return self._line("narrate", dict(scene_id=scene_id, text=text), scene_id, "narrator", text)
    def t_animate(self, scene_id, target, preset, at, dur="normal"):
        return self._in_scene("animate", dict(scene_id=scene_id, target=target, preset=preset, at=at, dur=dur), scene_id,
                              lambda s: (s["timeline"].append({"at": at, "do": preset, "target": target, "dur": dur}), {})[1], "timeline")
    def t_transition_set(self, scene_id, preset): return self._in_scene("transition_set", dict(scene_id=scene_id, preset=preset), scene_id, lambda s: (s.__setitem__("transition_out", preset), {})[1], "transition_out")
    def t_checkpoint_add(self, scene_id, kind): return self._in_scene("checkpoint_add", dict(scene_id=scene_id, kind=kind), scene_id, lambda s: (s.__setitem__("checkpoint", {"kind": kind}), {})[1], "checkpoint")
    def t_test_set(self, items, variants):
        def f(d):
            d["test"] = items; pools = {}
            src = {q.get("question_id"): q for q in items if isinstance(q, dict)}
            for v in variants:
                topic = src.get(v.get("variant_of"), {}).get("topic_id", "?")
                pools.setdefault(topic, []).append(v)
            d["variant_pool"] = [{"topic_id": k, "variants": v} for k, v in pools.items()]; return {}
        res = self._write("test_set", dict(items=items, variants=variants), f, ["test", "variant_pool"])
        return res
    def t_finish(self, title):
        self.finish_attempts += 1
        doc = copy.deepcopy(self.doc); doc["title"] = title
        errs, _ = duo.validate(doc)
        if self.first_finish_ok is None: self.first_finish_ok = not errs
        if errs: return {"ok": False, "errors": errs[:12], "error_count": len(errs), "hint": "fix with the write tools, then call finish again"}
        self.doc = doc; self.finished = True; self.ops.append({"op": "finish", "args": {"title": title}})
        return {"ok": True, "finished": True}

    def fill_defaults(self):
        """Cap hit: fill gaps from layout defaults. Recorded as one op so the log replays to the final doc."""
        self._dispatch("fill_defaults", {}); return self.doc

    def t_fill_defaults(self):
        d, title = self.doc, self.plan.get("title", "Lesson")
        topic = (d["scenes"][0]["topic_ids"][0] if d["scenes"] else "main")
        if not d["scenes"]:
            d["scenes"].append({"id": "s1", "layout": "title_hook", "background": "classroom", "topic_ids": [topic], "elements": [], "cast": [], "script": [], "timeline": [], "transition_out": "fade"})
        for s in d["scenes"]:
            if not any(e["region"] == "title" for e in s["elements"]) and "title" in LAYOUTS[s["layout"]]["regions"]:
                s["elements"].insert(0, {"id": "d_t", "region": "title", "text": " ".join(title.split()[:8])})
            if not s["script"]: s["script"].append({"id": "d1", "who": "narrator", "say": " ".join(title.split()[:12]) + "."})
            if s["layout"] == "dialog":
                free = [p for p in POSITIONS if p not in {c["pos"] for c in s["cast"]}]
                for ref in sorted(CHARACTERS):
                    if len(s["cast"]) < 2 and ref not in {c["ref"] for c in s["cast"]} and free:
                        s["cast"].append({"ref": ref, "pos": free.pop(0), "pose": "stand", "expr": "neutral"})
                if not any(l["who"] != "narrator" for l in s["script"]) and s["cast"]: s["script"][0]["who"] = s["cast"][0]["ref"]
        d["title"] = d.get("title") or title
        self.ops.append({"op": "fill_defaults", "args": {}})
        return {"ok": True}

TOOL_NAMES = {d["function"]["name"] for d in tool_defs()}

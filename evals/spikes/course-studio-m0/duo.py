"""SPIKE — throwaway, not production code. .duo lesson: JSON Schema (stdlib subset validator) + lint."""
import re
from presets import *

ID = {"type": "string", "pattern": r"^[a-z][a-z0-9_]{0,15}$"}
TXT = {"type": "string", "minLength": 1, "maxLength": 400}
QITEM = {"type": "object", "required": ["question_id", "topic_id", "prompt", "choices", "answer_index", "explanation"], "additionalProperties": False,
         "properties": {"question_id": {"type": "string", "minLength": 1, "maxLength": 40}, "topic_id": {"type": "string", "minLength": 1, "maxLength": 40},
                        "prompt": TXT, "choices": {"type": "array", "minItems": 2, "maxItems": 6, "items": {"type": "string", "minLength": 1, "maxLength": 120}},
                        "answer_index": {"type": "integer", "minimum": 0, "maximum": 5}, "explanation": TXT}}
VITEM = {"type": "object", "required": ["question_id", "variant_of", "prompt", "choices", "answer_index"], "additionalProperties": False,
         "properties": {"question_id": {"type": "string", "minLength": 1, "maxLength": 40}, "variant_of": {"type": "string", "minLength": 1, "maxLength": 40},
                        "prompt": TXT, "choices": QITEM["properties"]["choices"], "answer_index": {"type": "integer", "minimum": 0, "maximum": 5}}}

def json_schema():
    el_text = {"type": "object", "required": ["id", "region", "text"], "additionalProperties": False,
               "properties": {"id": ID, "region": {"enum": sorted({r for l in LAYOUTS.values() for r in l["regions"]})}, "text": {"type": "string", "minLength": 1, "maxLength": 300}, "style": {"enum": STYLES}}}
    el_chart = {"type": "object", "required": ["id", "region", "widget", "data", "label"], "additionalProperties": False,
                "properties": {"id": ID, "region": el_text["properties"]["region"], "widget": {"enum": ["chart.bar"]}, "label": {"type": "string", "minLength": 1, "maxLength": 80},
                               "data": {"type": "object", "required": ["x", "y"], "additionalProperties": False,
                                        "properties": {"x": {"type": "array", "minItems": 2, "maxItems": 6, "items": {"type": "string", "minLength": 1, "maxLength": 24}},
                                                       "y": {"type": "array", "minItems": 2, "maxItems": 6, "items": {"type": "number"}}}}}}
    scene = {"type": "object", "required": ["id", "layout", "background", "topic_ids", "elements", "cast", "script", "timeline"], "additionalProperties": False,
             "properties": {
                 "id": ID, "layout": {"enum": sorted(LAYOUTS)}, "background": {"enum": sorted(BACKGROUNDS)},
                 "topic_ids": {"type": "array", "minItems": 1, "maxItems": 3, "items": {"type": "string", "minLength": 1, "maxLength": 40}},
                 "elements": {"type": "array", "maxItems": 6, "items": {"oneOf": [el_text, el_chart]}},
                 "cast": {"type": "array", "maxItems": 2, "items": {"type": "object", "required": ["ref", "pos", "pose"], "additionalProperties": False,
                          "properties": {"ref": {"enum": sorted(CHARACTERS)}, "pos": {"enum": POSITIONS}, "pose": {"enum": POSES}, "expr": {"enum": EXPRESSIONS}}}},
                 "script": {"type": "array", "maxItems": 8, "items": {"type": "object", "required": ["id", "who", "say"], "additionalProperties": False,
                            "properties": {"id": ID, "who": {"enum": ["narrator"] + sorted(CHARACTERS)}, "say": {"type": "string", "minLength": 1, "maxLength": 300}, "expr": {"enum": EXPRESSIONS}}}},
                 "timeline": {"type": "array", "maxItems": 8, "items": {"type": "object", "required": ["at", "do", "target"], "additionalProperties": False,
                              "properties": {"at": {"type": "string", "pattern": r"^(start|end|[a-z][a-z0-9_]{0,15}\.(start|end))$"}, "do": {"enum": sorted(ANIMATIONS)},
                                             "target": ID, "dur": {"enum": sorted(DURATIONS)}}}},
                 "checkpoint": {"type": "object", "required": ["kind"], "additionalProperties": False, "properties": {"kind": {"enum": CHECKPOINTS}}},
                 "transition_out": {"enum": TRANSITIONS}}}
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", "title": "duolify.studio/lesson@m0 (spike)", "type": "object",
            "required": ["schema", "title", "scenes", "test", "variant_pool"], "additionalProperties": False,
            "properties": {"schema": {"enum": ["duolify.studio/lesson@m0"]}, "title": {"type": "string", "minLength": 1, "maxLength": 80},
                           "scenes": {"type": "array", "minItems": 3, "maxItems": 8, "items": scene},
                           "test": {"type": "array", "minItems": 1, "maxItems": 6, "items": QITEM},
                           "variant_pool": {"type": "array", "maxItems": 6, "items": {"type": "object", "required": ["topic_id", "variants"], "additionalProperties": False,
                                            "properties": {"topic_id": {"type": "string", "minLength": 1, "maxLength": 40}, "variants": {"type": "array", "minItems": 1, "maxItems": 3, "items": VITEM}}}}}}

def _type_ok(t, v):
    return {"object": isinstance(v, dict), "array": isinstance(v, list), "string": isinstance(v, str), "integer": isinstance(v, int) and not isinstance(v, bool),
            "number": isinstance(v, (int, float)) and not isinstance(v, bool)}[t]

def check(schema, v, path, out):
    """Stdlib JSON Schema subset: type, enum, pattern, min/max(Length|Items|imum), required, additionalProperties, items, oneOf."""
    if "oneOf" in schema:  # first branch whose discriminating shape fits: widget present or not
        branch = schema["oneOf"][1] if isinstance(v, dict) and "widget" in v else schema["oneOf"][0]
        return check(branch, v, path, out)
    if "enum" in schema:
        if v not in schema["enum"]: out.append(f"{path}: {v!r} not one of {schema['enum']}")
        return
    t = schema.get("type")
    if t and not _type_ok(t, v): return out.append(f"{path}: expected {t}")
    if isinstance(v, str):
        if len(v) < schema.get("minLength", 0) or len(v) > schema.get("maxLength", 10**9): out.append(f"{path}: length {len(v)} outside {schema.get('minLength', 0)}..{schema.get('maxLength', 'inf')}")
        if "pattern" in schema and not re.fullmatch(schema["pattern"], v): out.append(f"{path}: {v!r} does not match {schema['pattern']}")
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        if v < schema.get("minimum", -1e18) or v > schema.get("maximum", 1e18): out.append(f"{path}: {v} out of range")
    if isinstance(v, list):
        if len(v) < schema.get("minItems", 0) or len(v) > schema.get("maxItems", 10**9): out.append(f"{path}: {len(v)} items outside {schema.get('minItems', 0)}..{schema.get('maxItems', 'inf')}")
        for i, x in enumerate(v):
            if "items" in schema: check(schema["items"], x, f"{path}[{i}]", out)
    if isinstance(v, dict):
        for k in schema.get("required", []):
            if k not in v: out.append(f"{path}.{k}: required")
        props = schema.get("properties", {})
        for k, x in v.items():
            if k in props: check(props[k], x, f"{path}.{k}" if path else k, out)
            elif schema.get("additionalProperties") is False: out.append(f"{path}.{k}: unknown field")

def words(s): return len(s.split())
BAD_TEXT = re.compile(r"https?:|&(?:#|\w+;)|\\|<\s*[A-Za-z/!?]")   # URLs, entities, backslash, tag openers; a bare < or > (math) is allowed
def bad_text(path, t): return [f"{path}: no markup, URLs, entities or backslashes"] if BAD_TEXT.search(t) else []

def lint_scene(i, s, complete):
    """Deterministic lint of one scene that passed the schema. complete=False skips 'not written yet' checks."""
    e, p = [], f"scenes[{i}]"
    lay = LAYOUTS[s["layout"]]; regions = lay["regions"]
    ids, seen_regions, visible = set(), set(), 0
    for j, el in enumerate(s["elements"]):
        q = f"{p}.elements[{j}]"
        if el["id"] in ids: e.append(f"{q}.id: duplicate id {el['id']}")
        ids.add(el["id"])
        if el["region"] not in regions: e.append(f"{q}.region: layout {s['layout']} has no region {el['region']} (has {sorted(regions)})"); continue
        if el["region"] in seen_regions: e.append(f"{q}.region: region {el['region']} already used")
        seen_regions.add(el["region"])
        if "widget" in el:
            if el["region"] not in VISUAL_REGIONS[s["layout"]]: e.append(f"{q}.region: chart needs a visual region {VISUAL_REGIONS[s['layout']]}")
            if len(el["data"]["x"]) != len(el["data"]["y"]): e.append(f"{q}.data: chart x and y lengths differ")
            n = words(el["label"]) + sum(words(x) for x in el["data"]["x"]) + len(el["data"]["y"])
            if n > regions[el["region"]][2]: e.append(f"{q}: {n} words > {regions[el['region']][2]} (region {el['region']})")
            visible += n
        else:
            e += bad_text(f"{q}.text", el["text"])
            n = words(el["text"])
            if n > regions[el["region"]][2]: e.append(f"{q}.text: {n} words > {regions[el['region']][2]} (region {el['region']})")
            visible += n
    if s["layout"] == "dialog":
        visible += sum(words(l["say"]) for l in s["script"] if l["who"] != "narrator")
        if complete:
            if len({c["pos"] for c in s["cast"]}) != 2 or len({c["ref"] for c in s["cast"]}) != 2: e.append(f"{p}.cast: dialog needs two different characters at left and right")
        if complete and not any(l["who"] != "narrator" for l in s["script"]): e.append(f"{p}.script: dialog needs lines by characters")
    elif s["cast"]: e.append(f"{p}.cast: only layout dialog has character slots")
    if visible > MAX_SLIDE_WORDS: e.append(f"{p}: slide shows {visible} visible words > {MAX_SLIDE_WORDS}")
    lines = {}
    for j, l in enumerate(s["script"]):
        if l["id"] in lines: e.append(f"{p}.script[{j}].id: duplicate id")
        lines[l["id"]] = l
        if words(l["say"]) > MAX_LINE_WORDS and s["layout"] == "dialog" and l["who"] != "narrator": e.append(f"{p}.script[{j}].say: {words(l['say'])} words > {MAX_LINE_WORDS}")
        if l["who"] != "narrator" and s["layout"] != "dialog": e.append(f"{p}.script[{j}].who: characters speak only in layout dialog (use narrator)")
        if l["who"] != "narrator" and s["layout"] == "dialog" and l["who"] not in {c["ref"] for c in s["cast"]} and complete: e.append(f"{p}.script[{j}].who: {l['who']} is not placed in cast")
    if sum(words(l["say"]) for l in s["script"]) > MAX_NARRATION_WORDS: e.append(f"{p}.script: more than {MAX_NARRATION_WORDS} narration words")
    byid = {el["id"]: el for el in s["elements"]}
    for j, c in enumerate(s["timeline"]):
        q = f"{p}.timeline[{j}]"
        if "." in c["at"] and c["at"].split(".")[0] not in lines: e.append(f"{q}.at: unknown script line {c['at'].split('.')[0]}")
        if c["target"] not in byid: e.append(f"{q}.target: unknown element {c['target']}")
        elif c["do"] == "chart-grow" and "widget" not in byid[c["target"]]: e.append(f"{q}: chart-grow targets chart elements only")
        elif c["do"] == "typewriter" and "widget" in byid[c["target"]]: e.append(f"{q}: typewriter targets text elements only")
    if complete:
        if not s["script"]: e.append(f"{p}.script: scene has no narration line")
        if not any(el["region"] == "title" for el in s["elements"]): e.append(f"{p}.elements: scene has no title element")
    return e

def validate(doc, complete=True):
    """Return (errors, warnings). errors block compile."""
    e = []
    check(json_schema(), doc, "", e)
    if e: return e[:40], []
    ids = [s["id"] for s in doc["scenes"]]
    if len(set(ids)) != len(ids): e.append("scenes: duplicate scene id")
    topics = set()
    for i, s in enumerate(doc["scenes"]):
        e += lint_scene(i, s, complete); topics |= set(s["topic_ids"])
    qids = [q["question_id"] for q in doc["test"]]
    if len(set(qids)) != len(qids): e.append("test: duplicate question_id")
    if {q["topic_id"] for q in doc["test"]} != topics: e.append(f"test: topics {sorted({q['topic_id'] for q in doc['test']})} must equal taught topic_ids {sorted(topics)} (one question per topic)")
    for i, q in enumerate(doc["test"]):
        if len(set(q["choices"])) != len(q["choices"]): e.append(f"test[{i}].choices: choices must differ")
        if q["answer_index"] >= len(q["choices"]): e.append(f"test[{i}].answer_index: out of range")
    for i, q in enumerate(doc["test"]):
        for f in ("prompt", "explanation"): e += bad_text(f"test[{i}].{f}", q[f])
        for j, c in enumerate(q["choices"]): e += bad_text(f"test[{i}].choices[{j}]", c)
    src = {q["question_id"]: q for q in doc["test"]}
    if {v["topic_id"] for v in doc["variant_pool"]} != topics: e.append("variant_pool: one entry per tested topic")
    for i, pool in enumerate(doc["variant_pool"]):
        for j, v in enumerate(pool["variants"]):
            q = f"variant_pool[{i}].variants[{j}]"; s0 = src.get(v["variant_of"])
            e += bad_text(q + ".prompt", v["prompt"]); [e.extend(bad_text(f"{q}.choices[{k}]", c)) for k, c in enumerate(v["choices"])]
            if not s0: e.append(f"{q}.variant_of: unknown question_id"); continue
            if v["question_id"] in src: e.append(f"{q}.question_id: must be new")
            if sorted(v["choices"]) != sorted(s0["choices"]): e.append(f"{q}.choices: must be the exact source choice strings reordered")
            elif v["answer_index"] >= len(v["choices"]) or v["choices"][v["answer_index"]] != s0["choices"][s0["answer_index"]]: e.append(f"{q}.answer_index: must point at the source's correct text")
    return e, []

def validate_partial(doc):
    """Errors in the scenes and test items written so far (a lesson under construction): schema per scene, lint without completeness."""
    sch = json_schema()["properties"]; e = []
    for i, s in enumerate(doc["scenes"]):
        n = len(e); check(sch["scenes"]["items"], s, f"scenes[{i}]", e)
        if len(e) == n: e += lint_scene(i, s, False)
    for i, q in enumerate(doc["test"]): check(QITEM, q, f"test[{i}]", e)
    for i, p in enumerate(doc["variant_pool"]):
        for j, v in enumerate(p.get("variants", [])): check(VITEM, v, f"variant_pool[{i}].variants[{j}]", e)
    return e

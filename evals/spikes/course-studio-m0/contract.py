"""SPIKE — throwaway, not production code. Lesson contract checks, mirroring prompt-routing `score.valid`
plus engine-core slide::DANGEROUS, the ADR 0027 40-word cap and test/variant rules. Same checks for every mode."""
import copy, json, re
ROLES = ["title", "explanation", "example", "diagram", "code", "question", "caption"]
SLOTS = ["top", "body", "left", "right", "left_top", "left_bottom", "right_top", "right_bottom", "bottom"]
DANGEROUS = re.compile(r"(?i)(?:&(?:#|[a-z]+;)|\\|\b(?:fetch|websocket|eventsource|xmlhttprequest|sendbeacon|importscripts)\b|@import|\b(?:ftp|wss?|data|javascript):|<\s*(?:iframe|object|embed|base)\b)")
UNSAFE = re.compile(r"(?i)<script|https?:|!important")
MS_PER_WORD = 400

def strip_json(t):
    t = (t or "").strip()
    m = re.match(r"^```(?:json)?\s*(.*?)\s*```$", t, re.S)
    return m.group(1) if m else t

def visible_words(html):
    h = re.sub(r"(?s)<style.*?</style>", " ", html)
    h = re.sub(r"<[^>]+>", " ", h)
    return len(h.split())

def prepare_counted(lesson):
    """Deterministic fix-up production does before acceptance (prepare_lesson): raise durations to 400 ms/word; point a reordered
    variant at the source's correct text. Returns (lesson, stats); a malformed payload is left for `valid` and flagged in stats."""
    d = copy.deepcopy(lesson); st = {"duration_raised": 0, "variant_index_fixed": 0, "skipped_malformed": False}
    for s in d.get("slides") or []:
        if isinstance(s, dict) and isinstance(s.get("narration"), str) and isinstance(s.get("duration_ms"), int):
            want = max(s["duration_ms"], min(60000, MS_PER_WORD * len(s["narration"].split())))
            if want != s["duration_ms"]: s["duration_ms"] = want; st["duration_raised"] += 1
    try:
        src = {q["question_id"]: q for q in d["test"]}
        for pool in d["variant_pool"]:
            for v in pool["variants"]:
                q = src.get(v["variant_of"])
                if q and sorted(v["choices"]) == sorted(q["choices"]) and q["choices"][q["answer_index"]] in v["choices"]:
                    i = v["choices"].index(q["choices"][q["answer_index"]])
                    if v["answer_index"] != i: v["answer_index"] = i; st["variant_index_fixed"] += 1
    except (KeyError, TypeError, AttributeError, IndexError, ValueError): st["skipped_malformed"] = True
    return d, st

def prepare(lesson): return prepare_counted(lesson)[0]

def valid(d):
    try: return _valid(d)
    except Exception as e: return False, [f"shape:{type(e).__name__}"]

def _valid(d):
    """-> (ok, sorted list of failure codes with a short detail)."""
    why = []
    if not isinstance(d, dict): return False, ["json"]
    slides = d.get("slides") or []
    if not (3 <= len(slides) <= 8): why.append(f"slide_count={len(slides)}")
    topics = set()
    for i, s in enumerate(slides):
        if not isinstance(s, dict): why.append("slide_shape"); continue
        h = s.get("html", "") if isinstance(s.get("html"), str) else ""
        if 'id="root"' not in h: why.append("root")
        if UNSAFE.search(h) or DANGEROUS.search(h): why.append("unsafe_html:" + (DANGEROUS.search(h) or UNSAFE.search(h)).group(0)[:20])
        n = len(str(s.get("narration", "")).split()); dur = s.get("duration_ms", 0)
        if not isinstance(dur, int) or not 3000 <= dur <= 60000 or dur < MS_PER_WORD * n: why.append("duration")
        if visible_words(h) > 40: why.append(f"words>40:slide{i}={visible_words(h)}")
        topics |= set(s.get("topic_ids") or [])
        regs = s.get("regions") or []
        if not 1 <= len(regs) <= 6: why.append("regions")
        slots = [r.get("slot") for r in regs]
        if len(set(slots)) != len(slots): why.append("slot_dup")
        for r in regs:
            if r.get("slot") not in SLOTS: why.append("slot_unknown")
            if r.get("role") not in ROLES or not 0 < len(r.get("description", "")) <= 300: why.append("region_fields")
            if f'data-slot="{r.get("slot")}"' not in h: why.append("slot_missing")
    test = d.get("test") or []
    if {q.get("topic_id") for q in test} != topics or not topics: why.append("test_topics")
    qids = [q.get("question_id") for q in test]
    if len(set(qids)) != len(qids): why.append("question_ids")
    for q in test:
        c = q.get("choices") or []
        if not 2 <= len(c) <= 6 or len(set(c)) != len(c) or not isinstance(q.get("answer_index"), int) or not 0 <= q["answer_index"] < len(c): why.append("choices")
        if not q.get("explanation"): why.append("explanation")
    pool = d.get("variant_pool") or []
    if len(pool) != len(topics): why.append("variant_pool")
    src = {q.get("question_id"): q for q in test}
    for p in pool:
        for v in p.get("variants") or []:
            q = src.get(v.get("variant_of"))
            if not q or sorted(v.get("choices") or []) != sorted(q.get("choices") or []): why.append("variant_choices"); continue
            ai = v.get("answer_index")
            if not isinstance(ai, int) or not 0 <= ai < len(v["choices"]) or v["choices"][ai] != q["choices"][q["answer_index"]]: why.append("variant_answer")
            if v.get("question_id") in src: why.append("variant_id")
    why = sorted(set(why))
    return not why, why

def output_string(lesson): return json.dumps(lesson, separators=(",", ":"), ensure_ascii=False)

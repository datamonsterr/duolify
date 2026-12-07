import json, unittest
import duo, tools
from sample import sample

PLAN = {"title": "Why ice floats", "goal": "explain density", "level": "beginner", "locale": "en"}

def build(st):
    r = st.call("scene_add", {"layout": "title_hook", "background": "classroom", "topic_ids": ["density"]})
    sid = r["scene_id"]
    st.call("element_add", {"scene_id": sid, "region": "title", "text": "Hello"})
    st.call("narrate", {"scene_id": sid, "text": "Welcome to the lesson."})
    return sid

class T(unittest.TestCase):
    def test_write_appends_op_and_returns_paths(self):
        st = tools.Studio(PLAN)
        r = st.call("scene_add", {"layout": "title_hook", "background": "lab", "topic_ids": ["a"]})
        self.assertTrue(r["ok"]); self.assertEqual(r["scene_id"], "s1"); self.assertIn("scenes[0]", r["changed"][0])
        self.assertEqual(len(st.ops), 1)
    def test_rejected_write_has_no_op(self):
        st = tools.Studio(PLAN); sid = build(st); n = len(st.ops)
        r = st.call("element_add", {"scene_id": sid, "region": "title", "text": "one two three four five six seven eight nine ten eleven"})
        self.assertFalse(r["ok"]); self.assertEqual(len(st.ops), n)
    def test_unknown_tool_and_scene(self):
        st = tools.Studio(PLAN)
        self.assertFalse(st.call("nope", {})["ok"])
        self.assertFalse(st.call("narrate", {"scene_id": "s9", "text": "x"})["ok"])
    def test_replay_is_identical(self):
        st = tools.Studio(PLAN); build(st)
        st2 = tools.Studio(PLAN); st2.replay(st.ops)
        self.assertEqual(json.dumps(st.doc, sort_keys=True), json.dumps(st2.doc, sort_keys=True))
    def test_cap_counts_calls(self):
        st = tools.Studio(PLAN, cap=3)
        for _ in range(3): st.call("plan_get", {})
        self.assertTrue(st.capped)
        self.assertFalse(st.call("plan_get", {})["ok"])
    def test_finish_refuses_invalid(self):
        st = tools.Studio(PLAN); build(st)
        r = st.call("finish", {"title": "T"})
        self.assertFalse(r["ok"]); self.assertTrue(r["errors"]); self.assertEqual(st.finish_attempts, 1)
    def test_full_sample_via_tools_finishes(self):
        st = tools.Studio(PLAN); st.replay_doc(sample())
        r = st.call("finish", {"title": "Why ice floats"})
        self.assertTrue(r["ok"], r); self.assertTrue(st.finished)
    def test_fill_defaults_makes_gaps_valid_or_fewer(self):
        st = tools.Studio(PLAN); st.call("scene_add", {"layout": "dialog", "background": "lab", "topic_ids": ["density"]})
        before = len(duo.lint_scene(0, st.doc["scenes"][0], True)); st.fill_defaults(); after = len(duo.lint_scene(0, st.doc["scenes"][0], True))
        self.assertLess(after, before)
    def test_chart_tool(self):
        st = tools.Studio(PLAN)
        sid = st.call("scene_add", {"layout": "explain_visual", "background": "lab", "topic_ids": ["a"]})["scene_id"]
        r = st.call("chart_add", {"scene_id": sid, "region": "visual", "x": ["a", "b"], "y": [1, 2], "label": "L"})
        self.assertTrue(r["ok"], r)
    def test_animate_validates_target(self):
        st = tools.Studio(PLAN); sid = build(st)
        self.assertFalse(st.call("animate", {"scene_id": sid, "target": "zz", "preset": "fade", "at": "start"})["ok"])
        self.assertTrue(st.call("animate", {"scene_id": sid, "target": "e1", "preset": "fade", "at": "start"})["ok"])

if __name__ == "__main__": unittest.main()

class Review(unittest.TestCase):
    def test_replay_ignores_cap(self):
        st = tools.Studio(PLAN); build(st); n = len(st.ops)
        st2 = tools.Studio(PLAN, cap=2); st2.replay(st.ops)
        self.assertEqual(st2.calls, 0); self.assertEqual(json.dumps(st.doc, sort_keys=True), json.dumps(st2.doc, sort_keys=True)); self.assertEqual(len(st2.ops), n)
    def test_no_writes_after_finish(self):
        st = tools.Studio(PLAN); st.replay_doc(sample()); self.assertTrue(st.call("finish", {"title": "T"})["ok"])
        before = json.dumps(st.doc, sort_keys=True); nops = len(st.ops)
        self.assertFalse(st.call("scene_add", {"layout": "title_hook", "background": "lab", "topic_ids": ["a"]})["ok"])
        self.assertFalse(st.call("finish", {"title": "U"})["ok"])
        self.assertEqual(json.dumps(st.doc, sort_keys=True), before); self.assertEqual(len(st.ops), nops)
        self.assertTrue(st.call("validate", {})["ok"])
    def test_fill_defaults_is_an_op_and_replays(self):
        st = tools.Studio(PLAN); sid = st.call("scene_add", {"layout": "dialog", "background": "lab", "topic_ids": ["density"]})["scene_id"]
        st.call("character_place", {"scene_id": sid, "ref": "echo", "pos": "right", "pose": "think", "expr": "surprised"})
        st.fill_defaults()
        self.assertEqual(st.ops[-1]["op"], "fill_defaults")
        echo = [c for c in st.doc["scenes"][0]["cast"] if c["ref"] == "echo"][0]
        self.assertEqual((echo["pose"], echo["expr"], echo["pos"]), ("think", "surprised", "right"))
        self.assertEqual(sorted(c["pos"] for c in st.doc["scenes"][0]["cast"]), ["left", "right"])
        st2 = tools.Studio(PLAN); st2.replay(st.ops)
        self.assertEqual(json.dumps(st.doc, sort_keys=True), json.dumps(st2.doc, sort_keys=True))

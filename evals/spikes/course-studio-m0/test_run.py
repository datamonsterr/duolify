import json, unittest
import run
from sample import sample

BRIEF = {"id": "t", "area": "science", "input": {"lesson": {"title": "Why ice floats", "goal": "g"}, "learner": {"level": "beginner", "locale": "en"}, "outline": {"title": "o"}}}

class T(unittest.TestCase):
    def test_mode_b_valid_and_counts_usage(self):
        def fake(budget, r, msgs, **kw):
            r.calls += 1; r.usd += 0.001; return {"content": json.dumps(sample())}, "stop"
        old, run.chat = run.chat, fake
        try: rec, les, extra = run.mode_b(BRIEF, run.Budget(1), run.Run())
        finally: run.chat = old
        self.assertTrue(rec["valid_first"]); self.assertEqual(rec["fail_cats"], []); self.assertEqual(rec["llm_calls"], 1); self.assertIn("prepare", rec)
    def test_mode_b_failure_categories_from_full_output(self):
        bad = sample(); bad["variant_pool"][0]["variants"][0]["choices"] = ["x", "y", "z", "w"]; bad["scenes"][0]["elements"][0]["text"] = "one two three four five six seven eight nine ten"
        def fake(budget, r, msgs, **kw): r.calls += 1; return {"content": json.dumps(bad)}, "stop"
        old, run.chat = run.chat, fake
        try: rec, les, extra = run.mode_b(BRIEF, run.Budget(1), run.Run())
        finally: run.chat = old
        self.assertFalse(rec["valid_final"]); self.assertEqual(rec["llm_calls"], 2)
        self.assertEqual(rec["fail_cats"], ["scenes[].elements[].text", "variant_pool[].variants[].choices"])
    def test_budget_check_is_locked_and_raises(self):
        b = run.Budget(0.01); b.add(0.02)
        with self.assertRaises(RuntimeError): b.check()

if __name__ == "__main__": unittest.main()

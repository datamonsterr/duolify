import json, re, unittest
import compiler, contract
from sample import sample

class T(unittest.TestCase):
    def test_deterministic(self):
        a = json.dumps(compiler.compile_lesson(sample()), sort_keys=True)
        b = json.dumps(compiler.compile_lesson(sample()), sort_keys=True)
        self.assertEqual(a, b)
    def test_contract_valid(self):
        les = compiler.compile_lesson(sample())
        ok, why = contract.valid(les)
        self.assertEqual(why, []); self.assertTrue(ok)
    def test_shape(self):
        les = compiler.compile_lesson(sample())
        self.assertEqual(len(les["slides"]), 5)
        for s in les["slides"]:
            for k in ("slide_id", "html", "narration", "duration_ms", "topic_ids", "regions"): self.assertIn(k, s)
            self.assertGreaterEqual(s["duration_ms"], 400 * len(s["narration"].split()))
    def test_html_safe_and_escaped(self):
        d = sample(); d["scenes"][0]["elements"][1]["text"] = "if a<b && c>d \\ then"
        h = compiler.compile_lesson(d)["slides"][0]["html"]
        self.assertFalse(re.search(r"<script|https?:|&\w+;|\\|!important", h))
        self.assertNotIn("a<b", h)
    def test_motion_in_css(self):
        h = compiler.compile_lesson(sample())["slides"][1]["html"]
        self.assertIn("@keyframes", h); self.assertIn("animation:", h)
    def test_visible_words(self):
        for s in compiler.compile_lesson(sample())["slides"]:
            self.assertLessEqual(contract.visible_words(s["html"]), 40)

if __name__ == "__main__": unittest.main()

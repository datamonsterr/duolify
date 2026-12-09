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

class Esc(unittest.TestCase):
    def test_code_text_is_left_alone(self):
        self.assertEqual(compiler.esc('print("hi") if a < b and x > 1: it\'s', code=True), 'print("hi") if a < b and x > 1: it\'s')
        self.assertNotIn("<b", compiler.esc("if a<b", code=True))  # would open a tag
        self.assertEqual(compiler.esc("fetch(url)", code=True), "fetch(url)")
    def test_only_forbidden_forms_change(self):
        self.assertEqual(compiler.esc('say "hi" a < b'), 'say "hi" a < b')
        self.assertNotIn("&amp;", compiler.esc("x &amp; y")); self.assertNotIn("<script", compiler.esc("<script>x"))
        self.assertNotIn("\\", compiler.esc("a\\nb"))
    def test_prose_forbidden_words_are_broken(self):
        self.assertIn("​", compiler.esc("we fetch data")); self.assertNotRegex(compiler.esc("see data: here"), r"\bdata:")
    def test_code_with_forbidden_word_fails_contract_like_a(self):
        d = sample(); d["scenes"][3]["elements"][2].update(text="fetch(url)", style="code")
        ok, why = contract.valid(compiler.compile_lesson(d)); self.assertFalse(ok); self.assertTrue(any(w.startswith("unsafe_html") for w in why))
    def test_narration_is_not_rewritten(self):
        d = sample(); d["scenes"][0]["script"][0]["say"] = 'He said "fetch" it'
        self.assertEqual(compiler.compile_lesson(d)["slides"][0]["narration"], 'He said "fetch" it')
    def test_prepare_counts(self):
        les = compiler.compile_lesson(sample()); les["slides"][0]["duration_ms"] = 3000; les["slides"][0]["narration"] = " ".join(["w"] * 20)
        d, st = contract.prepare_counted(les); self.assertEqual(st["duration_raised"], 1); self.assertEqual(d["slides"][0]["duration_ms"], 8000)
        d, st = contract.prepare_counted({"slides": [], "test": "oops", "variant_pool": []}); self.assertTrue(st["skipped_malformed"])

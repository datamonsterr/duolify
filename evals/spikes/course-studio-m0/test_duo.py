import json, os, unittest
import duo
from sample import sample

class T(unittest.TestCase):
    def errs(self, d): return duo.validate(d)[0]
    def test_sample_valid(self): self.assertEqual(self.errs(sample()), [])
    def test_unknown_layout(self):
        d = sample(); d["scenes"][0]["layout"] = "carousel"
        self.assertTrue(any("layout" in e for e in self.errs(d)))
    def test_title_too_long(self):
        d = sample(); d["scenes"][0]["elements"][0]["text"] = "one two three four five six seven eight nine ten"
        self.assertTrue(any("words" in e and "title" in e for e in self.errs(d)))
    def test_slide_over_40(self):
        d = sample(); s = d["scenes"][3]
        s["elements"][1]["text"] = " ".join(["w"] * 20); s["elements"][2]["text"] = " ".join(["w"] * 20)
        s["elements"][0]["text"] = "Title here ok"
        self.assertTrue(any("slide shows" in e for e in self.errs(d)))
    def test_bad_timeline_target(self):
        d = sample(); d["scenes"][0]["timeline"][0]["target"] = "zz"
        self.assertTrue(any("timeline" in e and "target" in e for e in self.errs(d)))
    def test_bad_cue_line(self):
        d = sample(); d["scenes"][0]["timeline"][0]["at"] = "l9.start"
        self.assertTrue(any("timeline" in e and "at" in e for e in self.errs(d)))
    def test_chart_grow_on_text(self):
        d = sample(); d["scenes"][0]["timeline"][0].update(do="chart-grow", target="e2")
        self.assertTrue(any("chart-grow" in e for e in self.errs(d)))
    def test_missing_narration(self):
        d = sample(); d["scenes"][0]["script"] = []
        self.assertTrue(any("narration" in e for e in self.errs(d)))
    def test_cast_outside_dialog(self):
        d = sample(); d["scenes"][0]["cast"] = [{"ref": "glint", "pos": "left", "pose": "stand"}]
        self.assertTrue(any("cast" in e for e in self.errs(d)))
    def test_topics_vs_test(self):
        d = sample(); d["test"][0]["topic_id"] = "other"
        self.assertTrue(any("topic" in e for e in self.errs(d)))
    def test_chart_lengths(self):
        d = sample(); d["scenes"][1]["elements"][2]["data"]["y"] = [1.0, 2.0, 3.0]
        self.assertTrue(any("chart" in e for e in self.errs(d)))
    def test_schema_file_in_sync(self):
        p = os.path.join(os.path.dirname(__file__), "schema.json")
        self.assertEqual(json.load(open(p)), duo.json_schema())
    def test_schema_validator_reports_path(self):
        d = sample(); d["scenes"][0]["background"] = "moon"
        self.assertTrue(any("scenes[0].background" in e for e in self.errs(d)))

if __name__ == "__main__": unittest.main()

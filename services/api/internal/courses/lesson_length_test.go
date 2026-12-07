package courses

import "testing"

func TestLessonLengthFromBrief(t *testing.T) {
	for in, want := range map[string]string{
		"":           "medium",
		"short":      "short",
		"Long":       "long",
		" medium ":   "medium",
		"5 minutes":  "short",
		"5m":         "short",
		"10 minutes": "medium",
		"15 minutes": "long",
		"2 minutes":  "short",
		"whatever":   "medium",
	} {
		if got := LessonLengthFromBrief(in); got != want {
			t.Fatalf("%q: %s, want %s", in, got, want)
		}
	}
}

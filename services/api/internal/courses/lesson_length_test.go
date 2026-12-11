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
		// Leading text, tildes and units.
		"about 5 minutes":       "short",
		"~5 min":                "short",
		"around 10 minutes":     "medium",
		"roughly 15 min":        "long",
		"1 hour":                "long",
		"1h":                    "long",
		"half an hour, 0.5 hrs": "long",
		"30 seconds":            "short",
		"90 secs":               "short",
		"1.5 hours":             "long",
		"7 minutes":             "medium",
		"12 min":                "medium",
		"13 minutes":            "long",
		"6 minutes":             "short",
		"20":                    "long",
		"5-10 minutes":          "short",
		// The suggested answers offered by the brief, English and Arabic digits.
		"٥ دقائق":  "short",
		"١٠ دقائق": "medium",
		"١٥ دقيقة": "long",
	} {
		if got := LessonLengthFromBrief(in); got != want {
			t.Fatalf("%q: %s, want %s", in, got, want)
		}
	}
}

func TestNewCourseLessonLengthUsesRolloutFlag(t *testing.T) {
	for _, tc := range []struct {
		name     string
		disabled bool
		want     string
	}{
		{name: "enabled uses brief", want: "long"},
		{name: "disabled defaults to medium", disabled: true, want: "medium"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := New(Options{LessonLengthDisabled: tc.disabled})
			if got := service.lessonLengthFromBrief("15 minutes"); got != tc.want {
				t.Fatalf("lesson length %q, want %q", got, tc.want)
			}
		})
	}
}

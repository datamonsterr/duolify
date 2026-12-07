package pricing

import (
	"testing"
	"time"
)

func lengthConfig(t *testing.T, byLength map[string]any) Config {
	t.Helper()
	cfg := sampleValidConfig()
	if byLength != nil {
		cfg["lesson_content_by_length"] = byLength
	}
	c, err := Parse(mustJSON(t, cfg))
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestLessonContentCreditsFallsBackToTheSinglePrice(t *testing.T) {
	for name, byLength := range map[string]map[string]any{
		"no object":   nil,
		"empty":       {},
		"other keys":  {"short": 90},
		"long absent": {"short": 90, "medium": 140},
	} {
		c := lengthConfig(t, byLength)
		want := map[string]int{"short": 140, "medium": 140, "long": 140}
		if name == "other keys" {
			want["short"] = 90
		}
		if name == "long absent" {
			want["short"] = 90
		}
		for length, credits := range want {
			if got := c.LessonContentCredits(length); got != credits {
				t.Fatalf("%s/%s: %d, want %d", name, length, got, credits)
			}
		}
		if got := c.LessonContentCredits(""); got != 140 {
			t.Fatalf("%s: unknown length %d", name, got)
		}
	}
}

func TestLessonContentByLengthRejectsUnknownKeysAndNegativePrices(t *testing.T) {
	for name, byLength := range map[string]map[string]any{
		"unknown key": {"huge": 10},
		"negative":    {"long": -1},
		"fraction":    {"long": 1.5},
	} {
		cfg := sampleValidConfig()
		cfg["lesson_content_by_length"] = byLength
		if _, err := Parse(mustJSON(t, cfg)); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}

func TestQuoteUsesTheCourseLessonLengthPrice(t *testing.T) {
	c := lengthConfig(t, map[string]any{"short": 90, "long": 200})
	policy := QuotePolicy{TTLSeconds: 600, USDNanosPerCredit: 1500000, Models: map[string]ModelRate{"sonnet": {Provider: "anthropic", Model: "m", ContextMax: 1000000, Input: 1, Output: 1, CacheWrite: 1, CacheRead: 1}}, ActionModels: map[string]string{"lesson_content": "sonnet"}}
	for length, want := range map[string]int64{"": 140, "short": 90, "medium": 140, "long": 200} {
		q, err := CalculateQuote(c, policy, QuoteInput{Action: "lesson_content", LessonLength: length}, time.Now())
		if err != nil || q.ContentCeiling != want || q.ContentMinimum != want {
			t.Fatalf("%q: %+v %v, want %d", length, q, err, want)
		}
	}
	if _, err := CalculateQuote(c, policy, QuoteInput{Action: "lesson_content", LessonLength: "epic"}, time.Now()); err == nil {
		t.Fatal("unknown length quoted")
	}
}

func TestPerLengthPriceIntroductionAndRaiseAreAdverse(t *testing.T) {
	base := func(by map[string]any) []byte {
		cfg := sampleValidConfig()
		if by != nil {
			cfg["lesson_content_by_length"] = by
		}
		return mustJSON(t, cfg)
	}
	for name, tc := range map[string]struct {
		before, after map[string]any
		adverse       bool
	}{
		"introduce": {nil, map[string]any{"long": 200}, true},
		"raise":     {map[string]any{"long": 200}, map[string]any{"long": 210}, true},
		"add key":   {map[string]any{"long": 200}, map[string]any{"long": 200, "short": 100}, true},
		"lower":     {map[string]any{"long": 200}, map[string]any{"long": 190}, false},
		"unchanged": {map[string]any{"long": 200}, map[string]any{"long": 200}, false},
	} {
		got, err := classifyAdverse(base(tc.before), base(tc.after))
		if err != nil || got != tc.adverse {
			t.Fatalf("%s: adverse=%v err=%v, want %v", name, got, err, tc.adverse)
		}
	}
}

func TestLessonContentQuoteWithoutALengthIsPricedAsMedium(t *testing.T) {
	c := lengthConfig(t, map[string]any{"short": 90, "medium": 150, "long": 200})
	policy := QuotePolicy{TTLSeconds: 600, USDNanosPerCredit: 1500000, Models: map[string]ModelRate{"sonnet": {Provider: "anthropic", Model: "m", ContextMax: 1000000, Input: 1, Output: 1, CacheWrite: 1, CacheRead: 1}}, ActionModels: map[string]string{"lesson_content": "sonnet"}}
	q, err := CalculateQuote(c, policy, QuoteInput{Action: "lesson_content"}, time.Now())
	if err != nil || q.ContentCeiling != 150 || q.ContentMinimum != 150 {
		t.Fatalf("no length: %+v %v, want the medium price 150", q, err)
	}
}

func TestQuoteCoversLessonLengthComparesPricesWhenTheQuoteHasNoLength(t *testing.T) {
	distinct := lengthConfig(t, map[string]any{"short": 90, "medium": 150, "long": 200})
	flat := lengthConfig(t, nil)
	for name, tc := range map[string]struct {
		cfg    Config
		quote  Quote
		course string
		want   bool
	}{
		"label matches":                {distinct, Quote{Input: QuoteInput{LessonLength: "short"}, ContentCeiling: 999}, "short", true},
		"label differs":                {distinct, Quote{Input: QuoteInput{LessonLength: "medium"}, ContentCeiling: 150}, "short", false},
		"old quote at the short price": {distinct, Quote{ContentCeiling: 90}, "short", true},
		"old quote at the plain price": {distinct, Quote{ContentCeiling: 140}, "short", false},
		"medium quote on long course":  {distinct, Quote{ContentCeiling: 150}, "long", false},
		"medium quote on medium":       {distinct, Quote{ContentCeiling: 150}, "medium", true},
		"flat prices any length":       {flat, Quote{ContentCeiling: 140}, "long", true},
		"unknown course length":        {flat, Quote{ContentCeiling: 140}, "epic", false},
	} {
		if got := QuoteCoversLessonLength(tc.cfg, tc.quote, tc.course); got != tc.want {
			t.Fatalf("%s: %v, want %v", name, got, tc.want)
		}
	}
}

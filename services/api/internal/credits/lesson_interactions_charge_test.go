package credits_test

import (
	"testing"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
)

func TestLessonContentLearnerChargeUnchangedWhenPostAcceptanceCardPassIsPlatformAbsorbed(t *testing.T) {
	q := pricing.Quote{
		Action:         "lesson_content",
		PricingVersion: "v1",
		ContentCeiling: 140,
		ContentMinimum: 100,
		AudioCeiling:   50,
		Bounds: map[string]int64{
			"input_tokens":   8000,
			"output_tokens":  14000,
			"max_attempts":   2,
			"timeout_ms":     180000,
			"max_cost_nanos": 500_000_000,
		},
		Rate: pricing.ModelRate{
			Provider: "zai",
			Model:    "glm-5.3-flash",
			Input:    40,
			Output:   79,
		},
		Policy: pricing.QuotePolicy{
			USDNanosPerCredit: 1_500_000,
		},
		CreatedAt: time.Now(),
	}
	// Engine.GenerateLesson emits only the lesson attempt(s); the post-acceptance card pass runs
	// outside the learner's charged envelope and never enters settlement usage.
	lessonOnly := []*enginev1.Usage{
		{
			Provider:     "zai",
			Model:        "glm-5.3-flash",
			Attempt:      1,
			Component:    "content",
			Delivered:    true,
			InputTokens:  3000,
			OutputTokens: 2000,
		},
	}
	settled, err := credits.CalculateSettlement(q, lessonOnly)
	if err != nil {
		t.Fatalf("unexpected settlement error: %v", err)
	}
	if settled.ContentSpent != 100 || settled.CostNanos != 3000*40+2000*79 {
		t.Fatalf("unexpected settlement: %+v", settled)
	}
}

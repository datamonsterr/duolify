package credits_test

import (
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
)

// routeQuote quotes lesson_content on tencent/hy4-flash with z-ai/glm-5.3-flash as fallback (ADR 0015).
func routeQuote() pricing.Quote {
	hy4 := pricing.ModelRate{Provider: "openrouter", Model: "tencent/hy4-flash", ContextMax: 1048576, Input: 35, Output: 141, CacheWrite: 35, CacheRead: 2}
	glm := pricing.ModelRate{Provider: "openrouter", Model: "z-ai/glm-5.3-flash", ContextMax: 1048576, Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30}
	q := settlementQuote()
	q.Rate = hy4
	q.Input.Model = "hy4_flash"
	q.Policy.Models = map[string]pricing.ModelRate{"hy4_flash": hy4, "glm_flash": glm}
	q.Policy.FallbackModels = map[string]string{"hy4_flash": "glm_flash"}
	return q
}

func contentUsage(model string, fallback bool, in, out uint32) *enginev1.Usage {
	return &enginev1.Usage{Provider: "openrouter", Model: model, Attempt: 1, Component: "content", Delivered: true, FallbackUsed: fallback, InputTokens: in, OutputTokens: out}
}

func TestSettlementChargesTheServedModelOfTheQuotedRoute(t *testing.T) {
	q := routeQuote()
	cases := []struct {
		name  string
		usage []*enginev1.Usage
		cost  int64
		bad   bool
	}{
		{name: "primary served", usage: []*enginev1.Usage{contentUsage("tencent/hy4-flash", false, 1000, 400)}, cost: 1000*35 + 400*141},
		{name: "fallback served at its own rate", usage: []*enginev1.Usage{contentUsage("z-ai/glm-5.3-flash", true, 1000, 400)}, cost: 1000*40 + 400*79},
		{name: "reasoning tokens bill as output", usage: []*enginev1.Usage{contentUsage("tencent/hy4-flash", false, 100, 1822)}, cost: 100*35 + 1822*141},
		{name: "cache read uses the served model rate", usage: []*enginev1.Usage{{Provider: "openrouter", Model: "z-ai/glm-5.3-flash", Attempt: 1, Component: "content", Delivered: true, FallbackUsed: true, CacheReadTokens: 1000}}, cost: 1000 * 30},
		{name: "unknown model rejected", usage: []*enginev1.Usage{contentUsage("anthropic/claude-haiku-5.5", true, 10, 10)}, bad: true},
		{name: "known model on another provider rejected", usage: []*enginev1.Usage{{Provider: "anthropic", Model: "z-ai/glm-5.3-flash", Attempt: 1, Component: "content", FallbackUsed: true}}, bad: true},
		{name: "fallback without the fallback flag rejected", usage: []*enginev1.Usage{contentUsage("z-ai/glm-5.3-flash", false, 10, 10)}, bad: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := credits.CalculateSettlement(q, tc.usage)
			if (err != nil) != tc.bad {
				t.Fatalf("error: %v", err)
			}
			if err == nil && got.CostNanos != tc.cost {
				t.Fatalf("cost %d, want %d", got.CostNanos, tc.cost)
			}
		})
	}
}

func TestSettlementAcceptsEveryModelOfALongerRouteAndIgnoresCycles(t *testing.T) {
	q := routeQuote()
	third := pricing.ModelRate{Provider: "openrouter", Model: "vendor/third", ContextMax: 1048576, Input: 50, Output: 90, CacheWrite: 50, CacheRead: 5}
	q.Policy.Models["third"] = third
	q.Policy.FallbackModels["glm_flash"] = "third"
	q.Policy.FallbackModels["third"] = "hy4_flash" // cycle back to the primary
	got, err := credits.CalculateSettlement(q, []*enginev1.Usage{contentUsage("vendor/third", true, 100, 100)})
	if err != nil || got.CostNanos != 100*50+100*90 {
		t.Fatalf("third hop: %+v %v", got, err)
	}
	// Unknown usage reserves the dearest input and output rate of the whole route.
	got, err = credits.CalculateSettlement(q, []*enginev1.Usage{{Provider: "openrouter", Model: "tencent/hy4-flash", Attempt: 1, Component: "content", UsageUnavailable: true}})
	if err != nil || got.CostNanos != 8000*50+14000*141 {
		t.Fatalf("worst case: %+v %v", got, err)
	}
}

func TestGatewayFailureIsOneQuotedAttemptAndTheDirectRetryAnother(t *testing.T) {
	q := routeQuote()
	// A failed gateway leg reports unknown usage: it reserves a whole worst-case attempt.
	failed := &enginev1.Usage{
		Provider: "openrouter", Model: "tencent/hy4-flash", Attempt: 1, Component: "content", UsageUnavailable: true,
		LlmTransport: &enginev1.LlmTransport{Route: enginev1.LlmTransport_ROUTE_GATEWAY, GatewayReason: enginev1.LlmTransport_REASON_NONE},
	}
	direct := contentUsage("z-ai/glm-5.3-flash", true, 1000, 400)
	direct.Attempt = 2
	direct.LlmTransport = &enginev1.LlmTransport{
		Route: enginev1.LlmTransport_ROUTE_DIRECT, GatewayFallback: true, GatewayReason: enginev1.LlmTransport_REASON_TIMEOUT,
	}
	worst := q.WorstRate()
	possible := q.Bounds["input_tokens"]*max(worst.Input, worst.CacheWrite, worst.CacheRead) + q.Bounds["output_tokens"]*worst.Output
	got, err := credits.CalculateSettlement(q, []*enginev1.Usage{failed, direct})
	if err != nil || got.CostNanos != possible+1000*40+400*79 {
		t.Fatalf("gateway then direct: %+v, %v", got, err)
	}
	// A one-attempt quote has no room for the direct retry.
	q.Bounds["max_attempts"] = 1
	if _, err := credits.CalculateSettlement(q, []*enginev1.Usage{failed, direct}); err == nil {
		t.Fatal("expected the direct retry beyond max_attempts to be rejected")
	}
}

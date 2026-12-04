package analytics

import (
	"math"
	"reflect"
	"slices"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

func TestAIGenerationAllowsOnlyBoundedGatewayProperties(t *testing.T) {
	valid := map[string]any{
		"transport_route": "direct", "gateway_cache_status": "bypass",
		"gateway_fallback": true, "gateway_reason": "timeout",
	}
	got := safeProperties("$ai_generation", valid)
	for key, value := range valid {
		if got[key] != value {
			t.Errorf("%s = %v, want %v", key, got[key], value)
		}
	}
	for key := range valid {
		valid[key] = "untrusted response text"
	}
	got = safeProperties("$ai_generation", valid)
	for key := range valid {
		if _, ok := got[key]; ok {
			t.Errorf("unexpected property %s", key)
		}
	}
}

// With no gateway configured the engine reports no transport, and events stay exactly as before CF-01.
func TestWithoutGatewayTransportEventsAreUnchanged(t *testing.T) {
	props := map[string]any{"feature": "chat", "attempt": 1}
	for _, transport := range []*enginev1.LlmTransport{nil, {}} {
		got := WithLLMTransport(map[string]any{"feature": "chat", "attempt": 1}, transport)
		if !reflect.DeepEqual(got, props) {
			t.Fatalf("transport %v changed the event: %v", transport, got)
		}
	}
}

// PostHog LLM analytics expects $ai_latency in seconds, a trace id and a USD cost.
func TestAIGenerationMapsToLLMAnalyticsSchema(t *testing.T) {
	got := safeProperties("$ai_generation", map[string]any{
		"source": "api", "platform": "web", "app_version": "0.1.0",
		"feature": "lesson", "provider": "openrouter", "model": "tencent/hy4-flash",
		"input_tokens": uint32(1200), "output_tokens": uint32(400), "latency_ms": uint32(2500),
		"provider_cost_nanos": uint64(63000), "succeeded": true, "fallback_used": false,
		"trace_id": "gen-abc123",
	})
	if v, ok := got["$ai_latency"].(float64); !ok || math.Abs(v-2.5) > 1e-9 {
		t.Fatalf("$ai_latency must be seconds, got %v", got["$ai_latency"])
	}
	if got["latency_ms"] != uint32(2500) {
		t.Fatalf("latency_ms kept for operators, got %v", got["latency_ms"])
	}
	if v, ok := got["$ai_total_cost_usd"].(float64); !ok || math.Abs(v-0.000063) > 1e-12 {
		t.Fatalf("$ai_total_cost_usd, got %v", got["$ai_total_cost_usd"])
	}
	if got["$ai_trace_id"] != "gen-abc123" || got["$ai_model"] != "tencent/hy4-flash" || got["$ai_provider"] != "openrouter" {
		t.Fatalf("trace/model/provider: %v", got)
	}
}

func TestAIGenerationGeneratesTraceIDAndSkipsUnknownCost(t *testing.T) {
	got := safeProperties("$ai_generation", map[string]any{"source": "api", "platform": "web", "app_version": "0.1.0", "feature": "chat", "model": "z-ai/glm-5.3-flash"})
	if id, _ := got["$ai_trace_id"].(string); id == "" {
		t.Fatalf("missing generated trace id: %v", got)
	}
	if _, ok := got["$ai_total_cost_usd"]; ok {
		t.Fatal("cost must be absent when unknown")
	}
	if _, ok := got["$ai_latency"]; ok {
		t.Fatal("latency must be absent when unknown")
	}
}

func TestAIGenerationSanitizesPlanPresent(t *testing.T) {
	for _, want := range []bool{true, false} {
		got := safeProperties("$ai_generation", map[string]any{
			"source": "api", "platform": "web", "app_version": "0.1.0",
			"feature": "lesson_content", "plan_present": want,
		})
		if v, ok := got["plan_present"].(bool); !ok || v != want {
			t.Fatalf("plan_present=%v (ok=%v), want %v", got["plan_present"], ok, want)
		}
	}
	omitted := safeProperties("$ai_generation", map[string]any{
		"source": "api", "platform": "web", "app_version": "0.1.0",
		"feature": "outline",
	})
	if _, ok := omitted["plan_present"]; ok {
		t.Fatalf("plan_present must stay absent when omitted: %v", omitted)
	}
	bad := safeProperties("$ai_generation", map[string]any{
		"source": "api", "platform": "web", "app_version": "0.1.0",
		"feature": "lesson_content", "plan_present": "true",
	})
	if _, ok := bad["plan_present"]; ok {
		t.Fatalf("non-boolean plan_present must be dropped: %v", bad)
	}
	other := safeProperties("lesson_generated", map[string]any{
		"source": "api", "platform": "web", "app_version": "0.1.0",
		"course_id": "c1", "lesson_id": "l1", "plan_present": true,
	})
	if _, ok := other["plan_present"]; ok {
		t.Fatalf("non-$ai_generation event must drop plan_present: %v", other)
	}
}

func TestAIGenerationAllowsOnlyClosedQualityWarnings(t *testing.T) {
	for _, tc := range []struct {
		name  string
		input any
		want  []string
	}{
		{"typed list", []string{"visible_words", "private lesson text"}, []string{"visible_words"}},
		{"outbox list", []any{"narration_wpm", 1, "private lesson text", "narration_overlap"}, []string{"narration_wpm", "narration_overlap"}},
		{"only unknown codes", []any{"private lesson text"}, nil},
		{"scalar", "visible_words", nil},
		{"empty list", []string{}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, exists := safeProperties("$ai_generation", map[string]any{"quality_warnings": tc.input})["quality_warnings"]
			warnings, _ := got.([]string)
			if exists != (len(tc.want) > 0) || !slices.Equal(warnings, tc.want) {
				t.Fatalf("quality_warnings = %v (present: %t), want %v", got, exists, tc.want)
			}
		})
	}
}

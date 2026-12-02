package pricing

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"
)

// zaiRoutePolicy mirrors the shape of usd-zai-routing-2026-12-03: the openrouter route is action_models
// (Hy4 then GLM), and the zai entry sends every action to Z.ai GLM with a same-model retry.
func zaiRoutePolicy() QuotePolicy {
	return QuotePolicy{
		ActionModels:   map[string]string{"preview": "hy4_flash", "outline": "hy4_flash"},
		FallbackModels: map[string]string{"hy4_flash": "glm_flash", "glm_zai": "glm_zai_retry"},
		ProviderActionModels: map[string]map[string]string{
			"zai": {"preview": "glm_zai", "outline": "glm_zai"},
		},
		Models: map[string]ModelRate{
			"hy4_flash":     {Provider: "openrouter", Model: "tencent/hy4-flash", ContextMax: 1048576, Input: 35, Output: 141, CacheWrite: 35, CacheRead: 2},
			"glm_flash":     {Provider: "openrouter", Model: "z-ai/glm-5.3-flash", ContextMax: 1048576, Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30},
			"glm_zai":       {Provider: "zai", Model: "glm-5.3-flash", ContextMax: 1048576, Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30},
			"glm_zai_retry": {Provider: "zai", Model: "glm-5.3-flash", ContextMax: 1048576, Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30},
		},
	}
}

// withLLMProvider selects the process LLM provider for one test and restores the previous one.
// Tests using it must not run in parallel.
func withLLMProvider(t *testing.T, provider string) {
	t.Helper()
	previous := LLMProvider()
	if err := SetLLMProvider(provider); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = SetLLMProvider(previous) })
}

func TestLLMProviderDefaultsToZaiAndRejectsUnknown(t *testing.T) {
	if got := LLMProvider(); got != ProviderZai {
		t.Fatalf("default LLM provider %q, want %q (the engine default)", got, ProviderZai)
	}
	for _, bad := range []string{"bogus", "ZAI", " zai", "anthropic"} {
		if err := SetLLMProvider(bad); err == nil {
			t.Fatalf("SetLLMProvider(%q) must fail closed", bad)
		}
	}
	if got := LLMProvider(); got != ProviderZai {
		t.Fatalf("a rejected provider changed the selection to %q", got)
	}
}

func TestForProviderSelectsProviderRoute(t *testing.T) {
	p := zaiRoutePolicy()
	zai := p.ForProvider(ProviderZai)
	if zai.ActionModels["preview"] != "glm_zai" || zai.ActionModels["outline"] != "glm_zai" {
		t.Fatalf("zai route %v", zai.ActionModels)
	}
	if p.ActionModels["preview"] != "hy4_flash" {
		t.Fatal("ForProvider must not mutate the receiver's action models")
	}
	if or := p.ForProvider(ProviderOpenRouter); or.ActionModels["preview"] != "hy4_flash" {
		t.Fatalf("openrouter has no provider entry, so it must keep action_models: %v", or.ActionModels)
	}
	old := QuotePolicy{ActionModels: map[string]string{"preview": "hy4_flash"}}
	if got := old.ForProvider(ProviderZai); got.ActionModels["preview"] != "hy4_flash" {
		t.Fatalf("a policy without provider routes must quote as before: %v", got.ActionModels)
	}
	// Resolving twice is stable, so a stored quote snapshot can be resolved again safely.
	if again := zai.ForProvider(ProviderZai); again.ActionModels["preview"] != "glm_zai" {
		t.Fatalf("re-resolve %v", again.ActionModels)
	}
	// Fallbacks never repeat a key, so the same-model retry needs its own key.
	if fb := p.Fallbacks("glm_zai"); len(fb) != 1 || fb[0].Provider != "zai" || fb[0].Model != "glm-5.3-flash" {
		t.Fatalf("zai fallback chain %+v", fb)
	}
}

func TestQuotePolicyJSONWithoutProviderRoutesIsUnchanged(t *testing.T) {
	raw, err := json.Marshal(QuotePolicy{ActionModels: map[string]string{"preview": "p"}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "provider_action_models") {
		t.Fatalf("old policies must marshal exactly as before: %s", raw)
	}
	var p QuotePolicy
	if err = json.Unmarshal([]byte(`{"action_models":{"preview":"p"},"provider_action_models":{"zai":{"preview":"z"}}}`), &p); err != nil {
		t.Fatal(err)
	}
	if p.ProviderActionModels["zai"]["preview"] != "z" {
		t.Fatalf("decoded %+v", p.ProviderActionModels)
	}
}

func TestCalculateQuoteOnSelectedRoute(t *testing.T) {
	raw, err := os.ReadFile("fixtures/usd_character_create.json")
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	p := zaiRoutePolicy()
	p.TTLSeconds, p.USDNanosPerCredit = 600, 1500000
	q, err := CalculateQuote(cfg, p.ForProvider(ProviderZai), QuoteInput{Action: "preview"}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if q.Input.Model != "glm_zai" || q.Rate.Provider != "zai" || q.Rate.Model != "glm-5.3-flash" {
		t.Fatalf("zai quote %s %+v", q.Input.Model, q.Rate)
	}
	if fb := q.Policy.Fallbacks(q.Input.Model); len(fb) != 1 || fb[0].Provider != "zai" || fb[0].Model != "glm-5.3-flash" {
		t.Fatalf("zai quote fallback %+v", fb)
	}
	if _, err = CalculateQuote(cfg, p.ForProvider(ProviderZai), QuoteInput{Action: "preview", Model: "hy4_flash"}, time.Now()); err == nil {
		t.Fatal("the zai route must refuse the openrouter model key")
	}
	q, err = CalculateQuote(cfg, p.ForProvider(ProviderOpenRouter), QuoteInput{Action: "preview"}, time.Now())
	if err != nil || q.Rate.Provider != "openrouter" || q.Rate.Model != "tencent/hy4-flash" {
		t.Fatalf("openrouter quote %+v %v", q.Rate, err)
	}
}

func TestUnservedRoutesUsesSelectedProviderRoute(t *testing.T) {
	cfg := Config{Version: "v1", Actions: map[string]Action{"preview": {}, "outline": {}}}
	withLLMProvider(t, ProviderZai)
	if gaps := UnservedRoutes(cfg, zaiRoutePolicy(), []string{"zai", "zai"}); len(gaps) != 0 {
		t.Fatalf("zai engine under LLM_PROVIDER=zai: %+v", gaps)
	}
	if gaps := UnservedRoutes(cfg, zaiRoutePolicy(), []string{"openrouter", "openrouter"}); len(gaps) != 2 {
		t.Fatalf("openrouter engine under LLM_PROVIDER=zai must be a gap: %+v", gaps)
	}
	withLLMProvider(t, ProviderOpenRouter)
	if gaps := UnservedRoutes(cfg, zaiRoutePolicy(), []string{"openrouter", "openrouter"}); len(gaps) != 0 {
		t.Fatalf("openrouter engine under LLM_PROVIDER=openrouter: %+v", gaps)
	}
	if gaps := UnservedRoutes(cfg, zaiRoutePolicy(), []string{"zai", "zai"}); len(gaps) != 2 {
		t.Fatalf("zai engine under LLM_PROVIDER=openrouter must be a gap: %+v", gaps)
	}
}

func TestRouteProtectedCostCoversEveryProviderRoute(t *testing.T) {
	p := zaiRoutePolicy()
	p.MaxAttempts = 2
	base, err := routeProtectedCost(p, "preview", 2000, 6000)
	if err != nil {
		t.Fatal(err)
	}
	// A dearer provider route must raise the protected cost even when it is not the selected one.
	p.Models["glm_zai"] = ModelRate{Provider: "zai", Model: "glm-5.3-flash", Input: 150, Output: 500}
	dear, err := routeProtectedCost(p, "preview", 2000, 6000)
	if err != nil || dear <= base {
		t.Fatalf("protected cost %g (base %g), %v", dear, base, err)
	}
	p.ProviderActionModels["zai"]["preview"] = "missing"
	if _, err = routeProtectedCost(p, "preview", 2000, 6000); err == nil {
		t.Fatal("a provider route without rates must fail closed")
	}
}

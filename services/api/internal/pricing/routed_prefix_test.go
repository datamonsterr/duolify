package pricing

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"testing"
	"time"
)

// action -> engine skills file whose budget_tokens the routed prefix must cover.
var routedSkillFiles = map[string]string{
	"preview":        "course_preview",
	"outline":        "course_outline",
	"outline_replan": "outline_replan",
	"lesson_content": "lesson_slides",
	"tutor_short":    "tutor_chat",
	"tutor_long":     "tutor_chat",
}

func TestOutlineQuoteIncludesClarificationAllowanceInSettlementBound(t *testing.T) {
	raw, err := os.ReadFile("fixtures/usd_design_chat_owner_approved.json")
	if err != nil {
		t.Fatal(err)
	}
	c, err := Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	var limits struct {
		Outline struct {
			InputTokens int64 `json:"input_tokens"`
		} `json:"outline"`
	}
	if err := json.Unmarshal(c.Limits, &limits); err != nil {
		t.Fatal(err)
	}
	base := limits.Outline.InputTokens
	p := QuotePolicy{
		TTLSeconds: 600, USDNanosPerCredit: 1500000, MaxAttempts: 2,
		ActionModels:         map[string]string{"outline": "primary"},
		ProviderActionModels: map[string]map[string]string{"zai": {"outline": "zai"}},
		FallbackModels:       map[string]string{"primary": "fallback", "zai": "zai_retry"},
		Models: map[string]ModelRate{
			"primary":   {Provider: "openrouter", Model: "tencent/hy4-flash", Input: 35, Output: 141, CacheWrite: 35, CacheRead: 2, ContextMax: 1048576},
			"fallback":  {Provider: "openrouter", Model: "z-ai/glm-5.3-flash", Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30, ContextMax: 1048576},
			"zai":       {Provider: "zai", Model: "glm-5.3-flash", Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30, ContextMax: 1048576},
			"zai_retry": {Provider: "zai", Model: "glm-5.3-flash", Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30, ContextMax: 1048576},
		},
	}
	q, err := CalculateQuote(c, p, QuoteInput{Action: "outline"}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if got, want := q.Bounds["input_tokens"], base+routedPrefixTokens["outline"]; got != want {
		t.Fatalf("outline settlement input bound %d, want base plus clarification allowance %d", got, want)
	}
	wrongAction := q
	wrongAction.Action = "preview"
	if wrongAction.AllowsOutlineClarifications() {
		t.Fatal("non-outline quote allowed outline clarifications")
	}
	if got := q.Bounds["input_tokens"] - base; got < int64(3*2*300*len("界")+200) {
		t.Fatalf("outline settlement has %d additional input tokens, too few for three maximum CJK pairs plus JSON framing", got)
	}
	if want := int64(c.Actions["outline"].Credits); q.ContentCeiling != want || q.ContentMinimum != want {
		t.Fatalf("outline quote changed credit price: got %d–%d, want %d", q.ContentMinimum, q.ContentCeiling, want)
	}
	p.ActionModels["preview"] = "primary"
	preview, err := CalculateQuote(c, p, QuoteInput{Action: "preview"}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if preview.Bounds["outline_clarification_tokens"] != routedPrefixTokens["outline"] {
		t.Fatalf("preview quote did not expose the outline route's clarification allowance: %v", preview.Bounds)
	}
	if preview.Bounds["input_tokens"] != 2000 || preview.ContentCeiling != int64(c.Actions["preview"].Credits) {
		t.Fatalf("preview allowance changed preview bounds or credit price: %v, %d", preview.Bounds, preview.ContentCeiling)
	}
	for _, provider := range []string{"openrouter", "zai"} {
		t.Run(provider, func(t *testing.T) {
			q, err := CalculateQuote(c, p.ForProvider(provider), QuoteInput{Action: "outline"}, time.Now())
			if err != nil || q.Bounds["input_tokens"] != base+routedPrefixTokens["outline"] || q.Bounds["outline_clarification_tokens"] != routedPrefixTokens["outline"] {
				t.Fatalf("routed outline quote did not pin its clarification allowance: %v, %v", q.Bounds, err)
			}
		})
	}
	t.Run("legacy route cannot afford allowance", func(t *testing.T) {
		legacy := QuotePolicy{
			TTLSeconds: 600, USDNanosPerCredit: 1500000, MaxAttempts: 1,
			ActionModels: map[string]string{"outline": "sonnet"},
			Models: map[string]ModelRate{"sonnet": {
				Provider: "anthropic", Model: "claude-sonnet-5-5", Input: 2000, Output: 10000, CacheWrite: 2500, CacheRead: 100, ContextMax: 100000,
			}},
		}
		q, err := CalculateQuote(c, legacy, QuoteInput{Action: "outline"}, time.Now())
		if err != nil || q.Bounds["input_tokens"] != base || q.Bounds["outline_clarification_tokens"] != 0 || q.ContentCeiling != int64(c.Actions["outline"].Credits) {
			t.Fatalf("legacy quote changed base bounds or price: %v, %v", q.Bounds, err)
		}
	})
	t.Run("quote job budget can fit only the base outline", func(t *testing.T) {
		// At $0.0021 the Hy4/GLM route can reserve its base outline, but the expanded one costs $0.0025.
		if got := outlineClarificationAllowance(p, base, q.Bounds["output_tokens"], q.ContentCeiling, 0.0015, 0.0021); got != 0 {
			t.Fatalf("allowance %d exceeds the job budget", got)
		}
	})
	t.Run("fallback context can fit only the base outline", func(t *testing.T) {
		fallback := p.Models["fallback"]
		fallback.ContextMax = base + q.Bounds["output_tokens"]
		p.Models["fallback"] = fallback
		limited, err := CalculateQuote(c, p, QuoteInput{Action: "outline"}, time.Now())
		if err != nil || limited.Bounds["input_tokens"] != base || limited.AllowsOutlineClarifications() {
			t.Fatalf("expanded outline does not fit fallback context: %v, %v", limited.Bounds, err)
		}
	})
}

// Instruction tokens that move from the monolithic prompt into skills (already in the quote).
var movedIntoSkills = map[string]int64{"tutor_short": 175, "tutor_long": 175}

func TestRoutedPrefixCoversSkillBudgets(t *testing.T) {
	re := regexp.MustCompile(`(?m)^budget_tokens\s*=\s*(\d+)`)
	for action, file := range routedSkillFiles {
		raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "engine", "config", "skills", file+".toml")) //nolint:gosec // fixed repo path, table keys only
		if err != nil {
			t.Fatal(err)
		}
		m := re.FindSubmatch(raw)
		if m == nil {
			t.Fatalf("%s has no budget_tokens", file)
		}
		budget, _ := strconv.ParseInt(string(m[1]), 10, 64)
		want := budget - movedIntoSkills[action]
		if file == "course_outline" {
			want = 0 // no skills: the routed prompt is the monolithic one split in two
		}
		if routedPrefixTokens[action] < want {
			t.Fatalf("%s prefix %d does not cover skill budget %d", action, routedPrefixTokens[action], want)
		}
	}
	for action := range routedPrefixTokens {
		if _, ok := routedSkillFiles[action]; !ok {
			t.Fatalf("%s has a prefix but no skills file mapping", action)
		}
	}
}

func TestRoutedWorstCaseInputStaysInsideTheProtectedBudget(t *testing.T) {
	route := QuotePolicy{
		MaxAttempts:    2,
		ActionModels:   map[string]string{"lesson_content": "primary"},
		FallbackModels: map[string]string{"primary": "fallback"},
		Models: map[string]ModelRate{
			"primary":  {Provider: "openrouter", Model: "tencent/hy4-flash", Input: 35, Output: 141},
			"fallback": {Provider: "openrouter", Model: "z-ai/glm-5.3-flash", Input: 40, Output: 79},
		},
	}
	// A routed lesson at the quote's 6,000-token output cap with 4,000 quoted input tokens.
	in := int64(4000) + routedPrefixTokens["lesson_content"]
	routed, err := routeProtectedCost(route, "lesson_content", in, 6000)
	if err != nil {
		t.Fatal(err)
	}
	plain, _ := routeProtectedCost(route, "lesson_content", 4000, 6000)
	if routed <= plain {
		t.Fatalf("routed bound %g must exceed the plain bound %g", routed, plain)
	}
	if err := enforceRouteBudget(route, "lesson_content", in, 6000, 25, 0.0015); err != nil {
		t.Fatalf("routed worst case leaves the protected budget: %v", err)
	}
}

package pricing

import (
	"encoding/json"
	"os"
	"testing"
)

func parseWithBuilderFree(t *testing.T, section any) (Config, error) {
	t.Helper()
	raw, err := os.ReadFile("fixtures/usd_design_chat_owner_approved.json")
	if err != nil {
		t.Fatal(err)
	}
	var cfg map[string]any
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatal(err)
	}
	if section != nil {
		cfg["limits"].(map[string]any)["builder_free"] = section
	}
	out, _ := json.Marshal(cfg)
	return Parse(out)
}

func defaultsAsMap(t *testing.T) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(DefaultBuilderFreeLimits())
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestBuilderLimitConfigValidation(t *testing.T) {
	t.Run("absent section parses and is reported missing", func(t *testing.T) {
		c, err := parseWithBuilderFree(t, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, ok, err := c.BuilderFree(); ok || err != nil {
			t.Fatalf("ok=%v err=%v", ok, err)
		}
	})
	t.Run("defaults are valid and round-trip", func(t *testing.T) {
		c, err := parseWithBuilderFree(t, defaultsAsMap(t))
		if err != nil {
			t.Fatal(err)
		}
		got, ok, err := c.BuilderFree()
		if !ok || err != nil || got != DefaultBuilderFreeLimits() {
			t.Fatalf("got=%+v ok=%v err=%v", got, ok, err)
		}
	})
	rejects := map[string]func(m map[string]any){
		"zero per-session plans":       func(m map[string]any) { m["plan_generations_per_session"] = 0 },
		"negative window":              func(m map[string]any) { m["window_seconds"] = -1 },
		"missing platform concurrency": func(m map[string]any) { delete(m, "platform_concurrency") },
		"unknown key":                  func(m map[string]any) { m["unlimited"] = true },
		"zero platform spend":          func(m map[string]any) { m["platform_usd_per_day"] = 0 },
		"window over a day":            func(m map[string]any) { m["window_seconds"] = 86401 },
		"too many plan attempts":       func(m map[string]any) { m["plan"].(map[string]any)["max_attempts"] = 4 },
		"lease shorter than attempts":  func(m map[string]any) { m["lease_seconds"] = 5 },
		"one plan above daily spend":   func(m map[string]any) { m["platform_usd_per_day"] = 0.001 },
		"zero plan token bound":        func(m map[string]any) { m["plan"].(map[string]any)["input_tokens"] = 0 },
	}
	for name, mutate := range rejects {
		t.Run(name, func(t *testing.T) {
			m := defaultsAsMap(t)
			mutate(m)
			if _, err := parseWithBuilderFree(t, m); err == nil {
				t.Fatal("invalid builder_free accepted")
			}
		})
	}
	t.Run("zero value struct is invalid", func(t *testing.T) {
		if (BuilderFreeLimits{}).Validate() == nil {
			t.Fatal("zero limits accepted")
		}
	})
}

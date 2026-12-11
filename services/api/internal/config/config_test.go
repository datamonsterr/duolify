package config

import (
	"strings"
	"testing"
)

func TestLoad(t *testing.T) {
	for _, tt := range []struct{ name, key, value, want string }{
		{name: "defaults"},
		{"missing postgres", "DATABASE_URL", "", "DATABASE_URL"},
		{"missing redis", "REDIS_URL", "", "REDIS_URL"},
		{"missing engine", "ENGINE_ADDR", "", "ENGINE_ADDR"},
		{"bad postgres", "DATABASE_URL", "garbage", "DATABASE_URL"},
		{"bad redis", "REDIS_URL", "http://localhost", "REDIS_URL"},
		{"bad engine", "ENGINE_ADDR", "ftp://localhost", "ENGINE_ADDR"},
		{"bad listen", "API_ADDR", "invalid", "API_ADDR"},
		{"bad log level", "LOG_LEVEL", "bogus", "LOG_LEVEL"},
		{"bad analytics opt out", "ANALYTICS_OPT_OUT", "bogus", "ANALYTICS_OPT_OUT"},
		{"analytics opt out", "ANALYTICS_OPT_OUT", "true", ""},
		{"bad tracer flag", "LESSON_TEST_TRACER_ENABLED", "bogus", "LESSON_TEST_TRACER_ENABLED"},
		{"tracer enabled", "LESSON_TEST_TRACER_ENABLED", "true", ""},
		{"tracer kill switch", "LESSON_TEST_TRACER_ENABLED", "false", ""},
		{"bad review flag", "REVIEW_QUESTIONS_ENABLED", "bogus", "REVIEW_QUESTIONS_ENABLED"},
		{"review kill switch", "REVIEW_QUESTIONS_ENABLED", "false", ""},
		{"bad lesson length flag", "LESSON_LENGTH_ENABLED", "bogus", "LESSON_LENGTH_ENABLED"},
		{"lesson length kill switch", "LESSON_LENGTH_ENABLED", "false", ""},
		{"bad outline clarify flag", "OUTLINE_CLARIFY_ENABLED", "bogus", "OUTLINE_CLARIFY_ENABLED"},
		{"outline clarify kill switch", "OUTLINE_CLARIFY_ENABLED", "false", ""},
		{"bad chat edge flag", "CHAT_EDGE_ENABLED", "bogus", "CHAT_EDGE_ENABLED"},
		{"missing chat edge secret", "CHAT_EDGE_ENABLED", "true", "EDGE_SERVICE_SECRET"},
		{"tls engine", "ENGINE_ADDR", "https://engine:50051", ""},
		{"zai provider", "LLM_PROVIDER", "zai", ""},
		{"openrouter provider", "LLM_PROVIDER", "openrouter", ""},
		{"unknown provider", "LLM_PROVIDER", "anthropic", "LLM_PROVIDER"},
		{"blank provider", "LLM_PROVIDER", "", ""},
		{"whitespace provider", "LLM_PROVIDER", " \t ", ""},
		{"upper-case provider", "LLM_PROVIDER", " ZAI ", ""},
		{"mixed-case openrouter", "LLM_PROVIDER", " OpenRouter\n", ""},
		{"unknown padded provider", "LLM_PROVIDER", " open router ", "LLM_PROVIDER"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			env := map[string]string{"DATABASE_URL": "postgres://localhost:5432/local", "REDIS_URL": "redis://localhost:6379/0", "ENGINE_ADDR": "http://localhost:50051"}
			if tt.key != "" {
				env[tt.key] = tt.value
			}
			cfg, err := Load(func(key string) string { return env[key] })
			if tt.want != "" {
				if err == nil || !strings.Contains(err.Error(), tt.want) {
					t.Fatalf("error=%v, want %s", err, tt.want)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.Addr != ":8080" || cfg.PostHogHost != "https://us.i.posthog.com" {
				t.Fatalf("bad defaults: %+v", cfg)
			}
			if tt.key == "ANALYTICS_OPT_OUT" && tt.value == "true" && !cfg.AnalyticsOptOut {
				t.Fatal("analytics opt-out ignored")
			}
			if wantReview := tt.key != "REVIEW_QUESTIONS_ENABLED" || tt.value != "false"; cfg.ReviewQuestionsEnabled != wantReview {
				t.Fatalf("ReviewQuestionsEnabled=%v want %v", cfg.ReviewQuestionsEnabled, wantReview)
			}
			if wantClarify := tt.key != "OUTLINE_CLARIFY_ENABLED" || tt.value != "false"; cfg.OutlineClarifyEnabled != wantClarify {
				t.Fatalf("OutlineClarifyEnabled=%v want %v", cfg.OutlineClarifyEnabled, wantClarify)
			}
			if tt.key == "LESSON_TEST_TRACER_ENABLED" && tt.value == "true" && !cfg.LessonTestTracerEnabled {
				t.Fatal("lesson test tracer enabled ignored")
			}
			if want := map[string]string{"defaults": "zai", "zai provider": "zai", "openrouter provider": "openrouter", "blank provider": "zai", "whitespace provider": "zai", "upper-case provider": "zai", "mixed-case openrouter": "openrouter"}[tt.name]; want != "" && cfg.LLMProvider != want {
				t.Fatalf("LLMProvider=%q, want %q (same variable and default as the engine)", cfg.LLMProvider, want)
			}
			if tt.name == "defaults" && !cfg.LessonTestTracerEnabled {
				t.Fatal("lesson test tracer must default to enabled (ADR 0017)")
			}
			if tt.name == "defaults" && cfg.ChatEdgeEnabled {
				t.Fatal("chat edge must default to disabled")
			}
			if tt.name == "defaults" && !cfg.LessonLengthEnabled {
				t.Fatal("lesson length must default to enabled")
			}
			if tt.name == "lesson length kill switch" && cfg.LessonLengthEnabled {
				t.Fatal("LESSON_LENGTH_ENABLED=false must disable the lesson length control")
			}
			if tt.name == "tracer kill switch" && cfg.LessonTestTracerEnabled {
				t.Fatal("LESSON_TEST_TRACER_ENABLED=false must disable the lesson test")
			}
		})
	}
}

func TestRetentionFlagsDefaultOff(t *testing.T) {
	env := map[string]string{"DATABASE_URL": "postgres://localhost:5432/local", "REDIS_URL": "redis://localhost:6379/0", "ENGINE_ADDR": "http://localhost:50051"}
	cfg, err := Load(func(k string) string { return env[k] })
	if err != nil {
		t.Fatal(err)
	}
	if cfg.RetentionReviewEnabled || cfg.ConfidenceTapEnabled {
		t.Fatalf("KR-3 flags must default off: review=%v tap=%v", cfg.RetentionReviewEnabled, cfg.ConfidenceTapEnabled)
	}
	env["RETENTION_REVIEW_ENABLED"], env["CONFIDENCE_TAP_ENABLED"] = "true", "true"
	cfg, err = Load(func(k string) string { return env[k] })
	if err != nil || !cfg.RetentionReviewEnabled || !cfg.ConfidenceTapEnabled {
		t.Fatalf("explicit enable failed: %+v err=%v", cfg, err)
	}
}

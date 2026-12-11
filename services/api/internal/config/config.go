// Package config validates runtime environment variables before opening dependencies.
package config

import (
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

// Config contains service settings. Secrets must never be logged.
type Config struct {
	Addr                          string
	DatabaseURL                   string
	RedisURL                      string
	EngineAddr                    string
	PostHogKey                    string
	PostHogHost                   string
	LogLevel                      slog.Level
	AnalyticsOptOut               bool
	LessonTestTracerEnabled       bool
	ReviewQuestionsEnabled        bool
	RetentionReviewEnabled        bool
	ConfidenceTapEnabled          bool
	InteractionCardsEnabled       bool
	LessonLengthEnabled           bool
	OutlineClarifyEnabled         bool
	ChatEdgeEnabled               bool
	EdgeServiceSecret             string
	LessonTestMinGap              int
	LessonTestMaxVariantsPerTopic int
	LessonTestMaxVariantsPerTest  int
	LessonTestSessionTTL          time.Duration
	// LLMProvider is the engine's text-task provider (LLM_PROVIDER, same variable, parsing and default as
	// the engine): "zai" or "openrouter". Quotes name the route the engine serves; other values fail startup.
	LLMProvider string
}

// Load reads a supplied environment, allowing tests without process-global mutations.
func Load(getenv func(string) string) (Config, error) {
	cfg := Config{
		Addr:                          defaultValue(getenv("API_ADDR"), ":8080"),
		DatabaseURL:                   getenv("DATABASE_URL"),
		RedisURL:                      getenv("REDIS_URL"),
		EngineAddr:                    getenv("ENGINE_ADDR"),
		PostHogKey:                    getenv("POSTHOG_API_KEY"),
		PostHogHost:                   defaultValue(getenv("POSTHOG_HOST"), "https://us.i.posthog.com"),
		EdgeServiceSecret:             getenv("EDGE_SERVICE_SECRET"),
		LessonTestMinGap:              2,
		LessonTestMaxVariantsPerTopic: 3,
		LessonTestMaxVariantsPerTest:  12,
		LessonTestSessionTTL:          7 * 24 * time.Hour,
		// ADR 0017: the lesson test is on by default; LESSON_TEST_TRACER_ENABLED=false is the kill switch.
		LessonTestTracerEnabled: true,
		ReviewQuestionsEnabled:  true,
		// KR-3 release flags are off until explicitly enabled.
		RetentionReviewEnabled: false,
		ConfidenceTapEnabled:   false,
		// Rollout flag: false defaults new Courses, quotes, estimates and prepares to medium.
		LessonLengthEnabled: true,
		// design.md section 5: OUTLINE_CLARIFY_ENABLED=false stops preview clarifying questions and answers.
		OutlineClarifyEnabled: true,
	}
	if value := getenv("LESSON_TEST_MIN_GAP"); value != "" {
		if val, err := strconv.Atoi(value); err == nil && val > 0 {
			cfg.LessonTestMinGap = val
		}
	}
	if value := getenv("LESSON_TEST_MAX_VARIANTS_PER_TOPIC"); value != "" {
		if val, err := strconv.Atoi(value); err == nil && val > 0 {
			cfg.LessonTestMaxVariantsPerTopic = val
		}
	}
	if value := getenv("LESSON_TEST_MAX_VARIANTS_PER_TEST"); value != "" {
		if val, err := strconv.Atoi(value); err == nil && val > 0 {
			cfg.LessonTestMaxVariantsPerTest = val
		}
	}
	if value := getenv("LESSON_TEST_SESSION_TTL"); value != "" {
		if strings.HasSuffix(value, "d") {
			if days, err := strconv.Atoi(strings.TrimSuffix(value, "d")); err == nil && days > 0 {
				cfg.LessonTestSessionTTL = time.Duration(days) * 24 * time.Hour
			}
		} else if dur, err := time.ParseDuration(value); err == nil && dur > 0 {
			cfg.LessonTestSessionTTL = dur
		}
	}
	if value := getenv("ANALYTICS_OPT_OUT"); value != "" {
		var err error
		cfg.AnalyticsOptOut, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("ANALYTICS_OPT_OUT is invalid")
		}
	}
	// Parsed like the engine (engine_core::LlmConfig): trimmed and lower-cased; unset or blank is zai, since
	// Railway may pass an empty reference variable.
	switch cfg.LLMProvider = defaultValue(strings.ToLower(strings.TrimSpace(getenv("LLM_PROVIDER"))), "zai"); cfg.LLMProvider {
	case "zai", "openrouter":
	default:
		return Config{}, fmt.Errorf("LLM_PROVIDER must be zai or openrouter")
	}
	if value := getenv("LESSON_TEST_TRACER_ENABLED"); value != "" {
		var err error
		cfg.LessonTestTracerEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("LESSON_TEST_TRACER_ENABLED is invalid")
		}
	}
	if value := getenv("REVIEW_QUESTIONS_ENABLED"); value != "" {
		var err error
		cfg.ReviewQuestionsEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("REVIEW_QUESTIONS_ENABLED is invalid")
		}
	}
	if value := getenv("RETENTION_REVIEW_ENABLED"); value != "" {
		var err error
		cfg.RetentionReviewEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("RETENTION_REVIEW_ENABLED is invalid")
		}
	}
	if value := getenv("CONFIDENCE_TAP_ENABLED"); value != "" {
		var err error
		cfg.ConfidenceTapEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("CONFIDENCE_TAP_ENABLED is invalid")
		}
	}
	if value := getenv("INTERACTION_CARDS_ENABLED"); value != "" {
		var err error
		cfg.InteractionCardsEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("INTERACTION_CARDS_ENABLED is invalid")
		}
	}
	if value := getenv("LESSON_LENGTH_ENABLED"); value != "" {
		var err error
		cfg.LessonLengthEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("LESSON_LENGTH_ENABLED is invalid")
		}
	}
	if value := getenv("OUTLINE_CLARIFY_ENABLED"); value != "" {
		var err error
		cfg.OutlineClarifyEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("OUTLINE_CLARIFY_ENABLED is invalid")
		}
	}
	if value := getenv("CHAT_EDGE_ENABLED"); value != "" {
		var err error
		cfg.ChatEdgeEnabled, err = strconv.ParseBool(value)
		if err != nil {
			return Config{}, fmt.Errorf("CHAT_EDGE_ENABLED is invalid")
		}
	}
	if cfg.ChatEdgeEnabled && len(strings.TrimSpace(cfg.EdgeServiceSecret)) < 32 {
		return Config{}, fmt.Errorf("EDGE_SERVICE_SECRET must be at least 32 bytes when chat edge is enabled")
	}
	for _, v := range []struct{ name, value string }{
		{"DATABASE_URL", cfg.DatabaseURL},
		{"REDIS_URL", cfg.RedisURL},
		{"ENGINE_ADDR", cfg.EngineAddr},
	} {
		if strings.TrimSpace(v.value) == "" {
			return Config{}, fmt.Errorf("%s is required", v.name)
		}
	}
	if _, _, err := net.SplitHostPort(cfg.Addr); err != nil {
		return Config{}, fmt.Errorf("API_ADDR must be host:port")
	}
	if !strings.HasPrefix(cfg.DatabaseURL, "postgres://") && !strings.HasPrefix(cfg.DatabaseURL, "postgresql://") {
		return Config{}, fmt.Errorf("DATABASE_URL must be a postgres URL")
	}
	if _, err := pgxpool.ParseConfig(cfg.DatabaseURL); err != nil {
		return Config{}, fmt.Errorf("DATABASE_URL is invalid")
	}
	if _, err := redis.ParseURL(cfg.RedisURL); err != nil {
		return Config{}, fmt.Errorf("REDIS_URL is invalid")
	}
	if err := validateHTTPURL(cfg.EngineAddr); err != nil {
		return Config{}, fmt.Errorf("ENGINE_ADDR must be an http(s) URL with host:port")
	}
	engineURL, _ := url.Parse(cfg.EngineAddr)
	if _, _, err := net.SplitHostPort(engineURL.Host); err != nil {
		return Config{}, fmt.Errorf("ENGINE_ADDR must include a port")
	}
	if err := validateHTTPURL(cfg.PostHogHost); err != nil {
		return Config{}, fmt.Errorf("POSTHOG_HOST must be an http(s) URL")
	}
	if err := cfg.LogLevel.UnmarshalText([]byte(defaultValue(getenv("LOG_LEVEL"), "info"))); err != nil {
		return Config{}, fmt.Errorf("LOG_LEVEL is invalid")
	}
	return cfg, nil
}
func defaultValue(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
func validateHTTPURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return fmt.Errorf("invalid URL")
	}
	return nil
}

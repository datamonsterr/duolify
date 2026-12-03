package pricing

import (
	"encoding/json"
	"errors"
	"fmt"
)

// BuilderPlanBounds are the provider bounds of one platform-funded planning call.
type BuilderPlanBounds struct {
	InputTokens         uint32 `json:"input_tokens"`
	OutputTokens        uint32 `json:"output_tokens"`
	AttemptTimeoutMS    uint32 `json:"attempt_timeout_ms"`
	MaxAttempts         uint32 `json:"max_attempts"`
	MaxCostNanos        uint64 `json:"max_cost_nanos"`
	InputNanosPerToken  uint64 `json:"input_nanos_per_token"`
	OutputNanosPerToken uint64 `json:"output_nanos_per_token"`
}

// BuilderPreviewBounds are the provider bounds of one platform-funded Lesson preview call. The
// spend ceiling is BuilderFreeLimits.PreviewMaxCostNanos.
type BuilderPreviewBounds struct {
	InputTokens         uint32 `json:"input_tokens"`
	OutputTokens        uint32 `json:"output_tokens"`
	AttemptTimeoutMS    uint32 `json:"attempt_timeout_ms"`
	MaxAttempts         uint32 `json:"max_attempts"`
	InputNanosPerToken  uint64 `json:"input_nanos_per_token"`
	OutputNanosPerToken uint64 `json:"output_nanos_per_token"`
	// Optional cache rates. The Engine rejects bounds with a zero cache rate, so an absent value
	// defaults to the input rate (a safe upper bound for cache reads, the same rule planning uses).
	CacheWriteNanosPerToken uint64 `json:"cache_write_nanos_per_token,omitempty"`
	CacheReadNanosPerToken  uint64 `json:"cache_read_nanos_per_token,omitempty"`
}

// CacheWriteRate is the configured cache-write rate, or the input rate when none is configured.
func (b BuilderPreviewBounds) CacheWriteRate() uint64 {
	if b.CacheWriteNanosPerToken > 0 {
		return b.CacheWriteNanosPerToken
	}
	return b.InputNanosPerToken
}

// CacheReadRate is the configured cache-read rate, or the input rate when none is configured.
func (b BuilderPreviewBounds) CacheReadRate() uint64 {
	if b.CacheReadNanosPerToken > 0 {
		return b.CacheReadNanosPerToken
	}
	return b.InputNanosPerToken
}

// BuilderFreeLimits is the `limits.builder_free` section: abuse limits per Learner and session and
// platform spend/concurrency ceilings for free (platform-funded) builder work. Every value is
// finite and positive; a missing or invalid section disables free builder provider work.
// Production values belong to E12 sign-off; DefaultBuilderFreeLimits is for development and tests.
type BuilderFreeLimits struct {
	PlanGenerationsPerSession    int                  `json:"plan_generations_per_session"`
	PlanGenerationsPerDay        int                  `json:"plan_generations_per_day"`
	PreviewGenerationsPerSession int                  `json:"preview_generations_per_session"`
	PreviewGenerationsPerDay     int                  `json:"preview_generations_per_day"`
	RevisionsPerSession          int                  `json:"revisions_per_session"`
	RevisionsPerDay              int                  `json:"revisions_per_day"`
	RequestsPerWindow            int                  `json:"requests_per_window"`
	WindowSeconds                int                  `json:"window_seconds"`
	PlatformConcurrency          int                  `json:"platform_concurrency"`
	PlatformRequestsPerDay       int                  `json:"platform_requests_per_day"`
	PlatformUSDPerDay            float64              `json:"platform_usd_per_day"`
	LeaseSeconds                 int                  `json:"lease_seconds"`
	ConcurrencyRetrySeconds      int                  `json:"concurrency_retry_seconds"`
	PreviewMaxCostNanos          int64                `json:"preview_max_cost_nanos"`
	RevisionMaxCostNanos         int64                `json:"revision_max_cost_nanos"`
	Plan                         BuilderPlanBounds    `json:"plan"`
	Preview                      BuilderPreviewBounds `json:"preview"`
}

// DefaultBuilderFreeLimits are finite development/test defaults (never used in production).
// Per session: 3 plans, 2 previews, 5 revisions. Per Learner and rolling day: 20 plans,
// 10 previews, 25 revisions; 30 requests per 60 s. Platform: 8 concurrent, 5000 requests and
// 100 USD per rolling day. A plan costs at most 0.02 USD and takes at most 2 x 60 s.
func DefaultBuilderFreeLimits() BuilderFreeLimits {
	return BuilderFreeLimits{
		PlanGenerationsPerSession: 3, PlanGenerationsPerDay: 20,
		PreviewGenerationsPerSession: 2, PreviewGenerationsPerDay: 10,
		RevisionsPerSession: 5, RevisionsPerDay: 25,
		RequestsPerWindow: 30, WindowSeconds: 60,
		PlatformConcurrency: 8, PlatformRequestsPerDay: 5000, PlatformUSDPerDay: 100,
		LeaseSeconds: 300, ConcurrencyRetrySeconds: 10,
		PreviewMaxCostNanos: 50_000_000, RevisionMaxCostNanos: 50_000_000,
		Plan:    BuilderPlanBounds{InputTokens: 16000, OutputTokens: 8000, AttemptTimeoutMS: 60000, MaxAttempts: 2, MaxCostNanos: 20_000_000, InputNanosPerToken: 100, OutputNanosPerToken: 400},
		Preview: BuilderPreviewBounds{InputTokens: 24000, OutputTokens: 16000, AttemptTimeoutMS: 120000, MaxAttempts: 2, InputNanosPerToken: 100, OutputNanosPerToken: 400, CacheWriteNanosPerToken: 125, CacheReadNanosPerToken: 10},
	}
}

// Validate rejects any non-positive value and inconsistent bounds.
func (l BuilderFreeLimits) Validate() error {
	for name, v := range map[string]int64{
		"plan_generations_per_session": int64(l.PlanGenerationsPerSession), "plan_generations_per_day": int64(l.PlanGenerationsPerDay),
		"preview_generations_per_session": int64(l.PreviewGenerationsPerSession), "preview_generations_per_day": int64(l.PreviewGenerationsPerDay),
		"revisions_per_session": int64(l.RevisionsPerSession), "revisions_per_day": int64(l.RevisionsPerDay),
		"requests_per_window": int64(l.RequestsPerWindow), "window_seconds": int64(l.WindowSeconds),
		"platform_concurrency": int64(l.PlatformConcurrency), "platform_requests_per_day": int64(l.PlatformRequestsPerDay),
		"lease_seconds": int64(l.LeaseSeconds), "concurrency_retry_seconds": int64(l.ConcurrencyRetrySeconds),
		"preview_max_cost_nanos": l.PreviewMaxCostNanos, "revision_max_cost_nanos": l.RevisionMaxCostNanos,
		"plan.input_tokens": int64(l.Plan.InputTokens), "plan.output_tokens": int64(l.Plan.OutputTokens),
		"plan.attempt_timeout_ms": int64(l.Plan.AttemptTimeoutMS), "plan.max_attempts": int64(l.Plan.MaxAttempts),
		"plan.max_cost_nanos": int64(l.Plan.MaxCostNanos), "plan.input_nanos_per_token": int64(l.Plan.InputNanosPerToken), //nolint:gosec // bounded by schema
		"plan.output_nanos_per_token": int64(l.Plan.OutputNanosPerToken), //nolint:gosec // bounded by schema
		"preview.input_tokens":        int64(l.Preview.InputTokens), "preview.output_tokens": int64(l.Preview.OutputTokens),
		"preview.attempt_timeout_ms": int64(l.Preview.AttemptTimeoutMS), "preview.max_attempts": int64(l.Preview.MaxAttempts),
		"preview.input_nanos_per_token": int64(l.Preview.InputNanosPerToken), "preview.output_nanos_per_token": int64(l.Preview.OutputNanosPerToken), //nolint:gosec // bounded by schema
	} {
		if v <= 0 {
			return fmt.Errorf("builder_free.%s must be positive", name)
		}
	}
	if l.PlatformUSDPerDay <= 0 {
		return errors.New("builder_free.platform_usd_per_day must be positive")
	}
	if l.WindowSeconds > 86400 || l.Plan.MaxAttempts > 3 || l.Preview.MaxAttempts > 3 {
		return errors.New("builder_free: window_seconds must be <= 86400 and plan/preview max_attempts <= 3")
	}
	if int64(l.Plan.AttemptTimeoutMS)*int64(l.Plan.MaxAttempts) > int64(l.LeaseSeconds)*1000 || int64(l.Preview.AttemptTimeoutMS)*int64(l.Preview.MaxAttempts) > int64(l.LeaseSeconds)*1000 {
		return errors.New("builder_free.lease_seconds must cover plan and preview attempts x attempt_timeout_ms")
	}
	day := int64(l.PlatformUSDPerDay * 1e9)
	for _, cost := range []int64{int64(l.Plan.MaxCostNanos), l.PreviewMaxCostNanos, l.RevisionMaxCostNanos} { //nolint:gosec // bounded by schema
		if cost > day {
			return errors.New("builder_free: one action may not cost more than platform_usd_per_day")
		}
	}
	return nil
}

// BuilderFree returns the configured section; ok is false when the config carries none.
func (c Config) BuilderFree() (limits BuilderFreeLimits, ok bool, err error) {
	var sections map[string]json.RawMessage
	if json.Unmarshal(c.Limits, &sections) != nil {
		return limits, false, nil
	}
	raw, present := sections["builder_free"]
	if !present {
		return limits, false, nil
	}
	if err := json.Unmarshal(raw, &limits); err != nil {
		return BuilderFreeLimits{}, true, err
	}
	return limits, true, limits.Validate()
}

func validateBuilderFree(c Config) error {
	_, _, err := c.BuilderFree()
	return err
}

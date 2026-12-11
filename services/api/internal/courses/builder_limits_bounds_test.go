package courses

import (
	"testing"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
)

// The Engine rejects usage bounds with any zero field ("missing API usage bounds", credits
// validate_limits), so free preview and revision requests must set every one of them.
func requireEngineBounds(t *testing.T, name string, l *enginev1.UsageLimits) {
	t.Helper()
	for field, v := range map[string]uint64{
		"input_tokens": uint64(l.GetInputTokens()), "output_tokens": uint64(l.GetOutputTokens()),
		"timeout_ms": uint64(l.GetTimeoutMs()), "max_attempts": uint64(l.GetMaxAttempts()),
		"max_cost_nanos": l.GetMaxCostNanos(), "input_nanos": l.GetInputNanos(), "output_nanos": l.GetOutputNanos(),
		"cache_write_nanos": l.GetCacheWriteNanos(), "cache_read_nanos": l.GetCacheReadNanos(),
		"deadline_unix_ms": l.GetDeadlineUnixMs(),
	} {
		if v == 0 {
			t.Errorf("%s: %s is zero; the Engine would reject the bounds", name, field)
		}
	}
}

func TestBuilderPreviewAndRevisionBoundsAreEngineComplete(t *testing.T) {
	now := time.Now()
	noCache := pricing.DefaultBuilderFreeLimits()
	noCache.Preview.CacheWriteNanosPerToken, noCache.Preview.CacheReadNanosPerToken = 0, 0
	for name, cfg := range map[string]pricing.BuilderFreeLimits{"defaults": pricing.DefaultBuilderFreeLimits(), "cache rates absent": noCache} {
		limits := &BuilderLimits{cfg: cfg}
		requireEngineBounds(t, name+" preview", limits.PreviewLimits(now))
		requireEngineBounds(t, name+" revision", limits.RevisionLimits(now))
	}
	absent := &BuilderLimits{cfg: noCache}
	if got := absent.PreviewLimits(now); got.CacheWriteNanos != got.InputNanos || got.CacheReadNanos != got.InputNanos {
		t.Fatalf("absent cache rates must default to the input rate: %+v", got)
	}
	set := &BuilderLimits{cfg: pricing.DefaultBuilderFreeLimits()}
	if got := set.RevisionLimits(now); got.CacheWriteNanos != 125 || got.CacheReadNanos != 10 {
		t.Fatalf("configured cache rates not used: %+v", got)
	}
}

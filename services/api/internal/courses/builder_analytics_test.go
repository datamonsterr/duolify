package courses

import (
	"regexp"
	"slices"
	"testing"

	"github.com/datamonsterr/duolify/services/api/internal/analytics"
)

// builder_terminal_event_deduplication: a terminal event is keyed by the persisted transition, so
// the same transition always yields the same ID (a replay is dropped by the unique row) and any
// other transition, event or Learner yields another.
func TestBuilderTerminalEventDeduplication(t *testing.T) {
	const owner, other = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	key := "session:turn-create-preview-v1"
	id := builderEventID(owner, "builder_preview_ready", key)
	if id != builderEventID(owner, "builder_preview_ready", key) {
		t.Fatal("event ID is not stable for one transition")
	}
	for name, other := range map[string]string{
		"another turn":    builderEventID(owner, "builder_preview_ready", "session:turn-create-preview-v2"),
		"another event":   builderEventID(owner, "builder_preview_failed", key),
		"another learner": builderEventID(other, "builder_preview_ready", key),
	} {
		if other == id {
			t.Errorf("%s shares the event ID", name)
		}
	}
	if !regexp.MustCompile(`^[A-Za-z0-9_./:+-]{1,100}$`).MatchString(id) || len(id) > 100 {
		t.Fatalf("event ID %q is not an allowlisted identifier", id)
	}
	// Two events of one transition (approval success and build start) never collide.
	if builderEventID(owner, "builder_approval_succeeded", key) == builderEventID(owner, "builder_build_started", key) {
		t.Fatal("distinct events of one turn share an ID")
	}
}

// Every reason mapped for analytics is a registered reason ID, whatever the stored code says.
func TestBuilderReasonIDsAreRegistered(t *testing.T) {
	for _, code := range []string{"limit_exceeded", "unavailable", "invalid_response", "conflict", "stopped", "timeout", "insufficient_credits", "quote_expired", "something raw: 401 key=sk-abc", ""} {
		if reason := builderReasonID(code); !slices.Contains(analytics.BuilderReasons, reason) {
			t.Errorf("%q mapped to unregistered reason %q", code, reason)
		}
	}
}

// The stage of every lifecycle state is a registered stage ID.
func TestBuilderStagesAreRegistered(t *testing.T) {
	for _, state := range []string{"guided", "details", "planning", "plan_ready", "plan_failed", "creating", "create_failed", "preview_generating", "preview_failed", "preview_ready", "revising", "building", "build_failed", "built"} {
		if stage := builderStageOf(state); !slices.Contains(analytics.BuilderStages, stage) {
			t.Errorf("%s -> unregistered stage %q", state, stage)
		}
	}
}

// Only a count of the selected options leaves the answer.
func TestBuilderSelectedCountIsContentFree(t *testing.T) {
	for raw, want := range map[string]int{`["a","b","c"]`: 3, `"free text"`: 1, `""`: 0, `null`: 0, `4`: 1, `false`: 0, `{`: 0} {
		if got := selectedCount([]byte(raw)); got != want {
			t.Errorf("selectedCount(%s) = %d, want %d", raw, got, want)
		}
	}
}

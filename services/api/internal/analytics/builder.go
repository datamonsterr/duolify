package analytics

import (
	"regexp"
	"slices"
	"sort"
)

// CB18 course builder events. The table mirrors the "Course builder event catalogue" requirement in
// openspec/changes/course-builder-chat/specs/analytics/spec.md and a test keeps them equal. Every
// domain property is an opaque ID, an integer count or a closed enum: no free text can pass.

type builderKind int

const (
	bUUID builderKind = iota
	bCount
	bID
	bStage
	bReason
	bLimit
	bAction
	bChips
	bCheckpoint
)

var (
	builderUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

	// BuilderStages are the registered stage IDs.
	BuilderStages = []string{"guided", "details", "plan_create", "preview_refine"}
	// BuilderChips are the registered refinement chip IDs.
	BuilderChips = []string{"short", "ex", "simple", "voice", "quiz"}
	// BuilderReasons are the registered reason IDs.
	BuilderReasons = []string{"stale_revision", "stale_plan", "stale_version", "busy", "invalid_output", "unsupported_schema", "timeout", "stopped", "insufficient_credits", "quote_expired", "expired", "limit", "provider_unavailable", "storage_failure", "input_blocked"}
	// BuilderLimits are the configured limit IDs (the free-usage scopes of the limiter).
	BuilderLimits = []string{"session", "learner_window", "learner_day", "platform_concurrency", "platform_requests", "platform_spend"}
	// BuilderActions are the closed work kinds a limit can reject.
	BuilderActions = []string{"plan", "preview", "revision", "approve"}
	// BuilderCheckpoints are the registered checkpoint IDs (the brief field names).
	BuilderCheckpoints = []string{"topic", "goal", "include_topics", "skip_topics", "level", "maths", "viewing_conditions", "language", "duration", "lesson_length", "days_per_week", "character_id", "lesson_styles"}
)

type builderEvent struct {
	client bool
	props  map[string]builderKind
}

func apiOwned(props map[string]builderKind) builderEvent { return builderEvent{props: props} }
func clientOwned(props map[string]builderKind) builderEvent {
	return builderEvent{client: true, props: props}
}

type bp = map[string]builderKind

var builderEvents = map[string]builderEvent{
	"builder_session_started":    apiOwned(bp{"session_id": bUUID, "schema_version": bCount}),
	"builder_session_resumed":    clientOwned(bp{"session_id": bUUID, "session_revision": bCount, "stage_id": bStage}),
	"builder_stage_changed":      apiOwned(bp{"session_id": bUUID, "session_revision": bCount, "from_stage_id": bStage, "to_stage_id": bStage, "event_id": bID}),
	"builder_answer_saved":       apiOwned(bp{"checkpoint_id": bCheckpoint, "answer_revision": bCount, "selected_count": bCount, "event_id": bID}),
	"builder_checkpoint_edited":  apiOwned(bp{"checkpoint_id": bCheckpoint, "answer_revision": bCount, "stale_checkpoint_count": bCount, "event_id": bID}),
	"builder_plan_requested":     apiOwned(bp{"plan_revision": bCount, "brief_revision": bCount, "lesson_count": bCount, "event_id": bID}),
	"builder_plan_ready":         apiOwned(bp{"plan_revision": bCount, "unit_count": bCount, "lesson_count": bCount, "event_id": bID}),
	"builder_plan_failed":        apiOwned(bp{"plan_revision": bCount, "reason_id": bReason, "event_id": bID}),
	"builder_course_created":     apiOwned(bp{"plan_revision": bCount, "event_id": bID}),
	"builder_preview_ready":      apiOwned(bp{"plan_revision": bCount, "version_id": bUUID, "version_number": bCount, "slide_count": bCount, "event_id": bID}),
	"builder_preview_failed":     apiOwned(bp{"job_id": bUUID, "reason_id": bReason, "event_id": bID}),
	"builder_preview_opened":     clientOwned(bp{"version_id": bUUID, "version_number": bCount}),
	"builder_revision_requested": apiOwned(bp{"base_version_id": bUUID, "revision_request_id": bUUID, "chip_ids": bChips, "event_id": bID}),
	"builder_revision_ready":     apiOwned(bp{"base_version_id": bUUID, "version_id": bUUID, "version_number": bCount, "changed_slide_count": bCount, "event_id": bID}),
	"builder_revision_failed":    apiOwned(bp{"base_version_id": bUUID, "revision_request_id": bUUID, "reason_id": bReason, "event_id": bID}),
	"builder_revision_blocked":   apiOwned(bp{"base_version_id": bUUID, "reason_id": bReason, "event_id": bID}),
	"builder_version_selected":   apiOwned(bp{"version_id": bUUID, "version_number": bCount, "session_revision": bCount, "event_id": bID}),
	"builder_approval_requested": apiOwned(bp{"approval_id": bUUID, "quote_id": bUUID, "pricing_version": bID, "plan_revision": bCount, "version_id": bUUID, "event_id": bID}),
	"builder_approval_succeeded": apiOwned(bp{"approval_id": bUUID, "quote_id": bUUID, "plan_revision": bCount, "version_id": bUUID, "event_id": bID}),
	"builder_approval_failed":    apiOwned(bp{"approval_id": bUUID, "reason_id": bReason, "event_id": bID}),
	"builder_build_started":      apiOwned(bp{"approval_id": bUUID, "job_id": bUUID, "lesson_count": bCount, "event_id": bID}),
	"builder_build_completed":    apiOwned(bp{"approval_id": bUUID, "job_id": bUUID, "completed_lesson_count": bCount, "event_id": bID}),
	"builder_build_failed":       apiOwned(bp{"approval_id": bUUID, "job_id": bUUID, "completed_lesson_count": bCount, "remaining_lesson_count": bCount, "reason_id": bReason, "event_id": bID}),
	"builder_limit_reached":      apiOwned(bp{"action_id": bAction, "limit_id": bLimit, "retry_after_seconds": bCount, "event_id": bID}),
	"builder_job_stopped":        apiOwned(bp{"job_id": bUUID, "completed_count": bCount, "event_id": bID}),
	"builder_session_expired":    apiOwned(bp{"session_id": bUUID, "version_count": bCount, "event_id": bID}),
}

// BuilderEventSchema lists every builder event and its additional allowed properties, sorted.
// owner is "api" or "client".
func BuilderEventSchema() map[string]struct {
	Owner string
	Props []string
} {
	out := map[string]struct {
		Owner string
		Props []string
	}{}
	for name, e := range builderEvents {
		owner := "api"
		if e.client {
			owner = "client"
		}
		props := make([]string, 0, len(e.props))
		for p := range e.props {
			props = append(props, p)
		}
		sort.Strings(props)
		out[name] = struct {
			Owner string
			Props []string
		}{owner, props}
	}
	return out
}

// builderProperties copies only registered properties with a valid value. A bad value is dropped,
// never sanitized, so free text cannot survive.
func builderProperties(event string, input, out map[string]any) {
	e := builderEvents[event]
	for key, kind := range e.props {
		v, present := input[key]
		if !present {
			continue
		}
		switch kind {
		case bCount:
			if n, ok := number(v); ok && n >= 0 && n == float64(int64(n)) {
				out[key] = v
			}
		case bUUID:
			if s, ok := v.(string); ok && builderUUID.MatchString(s) {
				out[key] = s
			}
		case bID:
			if s, ok := v.(string); ok && identifier.MatchString(s) {
				out[key] = s
			}
		case bStage:
			if s, ok := v.(string); ok && slices.Contains(BuilderStages, s) {
				out[key] = s
			}
		case bReason:
			if s, ok := v.(string); ok && slices.Contains(BuilderReasons, s) {
				out[key] = s
			}
		case bLimit:
			if s, ok := v.(string); ok && slices.Contains(BuilderLimits, s) {
				out[key] = s
			}
		case bAction:
			if s, ok := v.(string); ok && slices.Contains(BuilderActions, s) {
				out[key] = s
			}
		case bCheckpoint:
			if s, ok := v.(string); ok && slices.Contains(BuilderCheckpoints, s) {
				out[key] = s
			}
		case bChips:
			if list, ok := v.([]string); ok && len(list) <= len(BuilderChips) {
				safe := make([]string, 0, len(list))
				for _, c := range list {
					if slices.Contains(BuilderChips, c) && !slices.Contains(safe, c) {
						safe = append(safe, c)
					}
				}
				out[key] = safe
			}
		}
	}
}

// Filter returns exactly the properties the PostHog client would send for event, or nil when the
// event is not allowlisted or lacks the common source, platform and app_version properties.
func Filter(event string, props map[string]any) map[string]any {
	if !allowlisted(event) {
		return nil
	}
	out := safeProperties(event, props)
	if out["source"] == nil || out["platform"] == nil || out["app_version"] == nil {
		return nil
	}
	return out
}

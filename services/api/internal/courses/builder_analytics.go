package courses

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/analytics"
)

// CB18 builder analytics. Every event is derived from persisted state (a committed session
// transition, a job or approval row), carries only IDs, counts and closed enums (the analytics
// package drops anything else) and is emitted at most once per persisted transition: the first
// emission inserts its event ID into builder_analytics_events, a replay finds the row and sends
// nothing. Analytics never changes the result of a builder request: every failure is swallowed.

// builderStageOf maps a lifecycle state to its registered stage ID.
func builderStageOf(state string) string {
	switch state {
	case "guided":
		return "guided"
	case "details":
		return "details"
	case "planning", "plan_ready", "plan_failed", "creating", "create_failed":
		return "plan_create"
	}
	return "preview_refine"
}

// builderReasonID maps stored failure codes to registered reason IDs. Unknown codes map to the
// provider-unavailable ID rather than leaking a raw string.
func builderReasonID(code string) string {
	switch code {
	case "limit_exceeded", "limit":
		return "limit"
	case "unavailable", "provider_unavailable":
		return "provider_unavailable"
	case "invalid_response", "invalid_output":
		return "invalid_output"
	case "conflict":
		return "stale_revision"
	case "stopped", "timeout", "insufficient_credits", "quote_expired", "expired", "stale_plan", "stale_version", "busy", "unsupported_schema", "storage_failure", "input_blocked", "stale_revision":
		return code
	}
	return "provider_unavailable"
}

func asCount(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, n >= 0
	case int32:
		return int(n), n >= 0
	case int64:
		return int(n), n >= 0
	case uint32:
		return int(n), true
	case float64:
		return int(n), n >= 0 && n == float64(int(n))
	}
	return 0, false
}

func asString(v any) string {
	s, _ := v.(string)
	return s
}

// builderEventID is the stable one-way ID of one persisted transition's event. It is at most 42
// characters, so it satisfies the analytics identifier rules and the table's length check.
func builderEventID(owner, name, key string) string {
	sum := sha256.Sum256([]byte(owner + "\x00" + name + "\x00" + key))
	return "b-" + hex.EncodeToString(sum[:20])
}

// builderEmit sends one event once. key names the persisted transition (a turn, job, approval or
// operation ID); the event ID is a one-way hash of the Learner, event and key.
func (s *Service) builderEmit(ctx context.Context, owner, name, key string, props map[string]any) {
	if s.opts.Events == nil || s.opts.Pool == nil || owner == "" {
		return
	}
	defer func() { _ = recover() }() // analytics must never fail a builder request
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	var optOut bool
	if s.opts.Pool.QueryRow(ctx, "SELECT analytics_opt_out FROM learner_profiles WHERE learner_id=$1::uuid", owner).Scan(&optOut) != nil || optOut {
		return
	}
	eventID := builderEventID(owner, name, key)
	tag, err := s.opts.Pool.Exec(ctx, `INSERT INTO builder_analytics_events(event_id, learner_id, event_kind) VALUES($1,$2::uuid,$3) ON CONFLICT DO NOTHING`, eventID, owner, name)
	if err != nil || tag.RowsAffected() != 1 {
		return
	}
	out := map[string]any{"source": "api", "platform": "web", "app_version": "0.1.0", "event_id": eventID}
	for k, v := range props {
		out[k] = v
	}
	_ = s.opts.Events.Capture(owner, name, out)
}

// observeBuilderTransition emits the events a committed session change implies. head is the saved
// snapshot before the change and saved the one after; both are read-only here.
func (s *Service) observeBuilderTransition(ctx context.Context, owner string, head, saved BuilderSession) {
	if s.opts.Events == nil || s.opts.Pool == nil {
		return
	}
	defer func() { _ = recover() }()
	sid := saved.SessionID
	at := fmt.Sprintf("%s:%d", sid, saved.Revision)

	if from, to := builderStageOf(head.State), builderStageOf(saved.State); head.State != saved.State && from != to {
		s.builderEmit(ctx, owner, "builder_stage_changed", at, map[string]any{"session_id": sid, "session_revision": int(saved.Revision), "from_stage_id": from, "to_stage_id": to})
	}
	s.observeBuilderAnswers(ctx, owner, head, saved, at)

	if saved.State == "planning" && head.State != "planning" {
		if brief, rev, err := briefFromAnswers(saved.Answers, saved.CheckpointRevisions); err == nil {
			if lessons, _, _, e := planScope(brief); e == nil {
				s.builderEmit(ctx, owner, "builder_plan_requested", fmt.Sprintf("%s:plan:%d", sid, saved.PlanRevision), map[string]any{"plan_revision": int(saved.PlanRevision), "brief_revision": int(rev), "lesson_count": lessons})
			}
		}
	}
	if head.CourseID == nil && saved.CourseID != nil {
		s.builderEmit(ctx, owner, "builder_course_created", sid+":course", map[string]any{"plan_revision": int(saved.PlanRevision)})
	}
	if saved.State == "revising" && head.State != "revising" && saved.JobID != nil {
		var base string
		var chips []string
		if s.opts.Pool.QueryRow(ctx, `SELECT base_version_id::text, chips FROM builder_revisions WHERE id=$1::uuid AND learner_id=$2::uuid`, *saved.JobID, owner).Scan(&base, &chips) == nil {
			s.builderEmit(ctx, owner, "builder_revision_requested", "revision:"+*saved.JobID, map[string]any{"base_version_id": base, "revision_request_id": *saved.JobID, "chip_ids": chips})
		}
	}
	for i := len(head.Turns); i < len(saved.Turns); i++ {
		s.observeBuilderTurn(ctx, owner, head, saved, saved.Turns[i])
	}
	if len(saved.Turns) == len(head.Turns) && head.State == "preview_ready" && saved.State == "preview_ready" && saved.SelectedPreviewVersionID != nil &&
		(head.SelectedPreviewVersionID == nil || *head.SelectedPreviewVersionID != *saved.SelectedPreviewVersionID) {
		var number int
		if s.opts.Pool.QueryRow(ctx, `SELECT version_number FROM builder_preview_versions WHERE id=$1::uuid AND learner_id=$2::uuid`, *saved.SelectedPreviewVersionID, owner).Scan(&number) == nil {
			s.builderEmit(ctx, owner, "builder_version_selected", at, map[string]any{"version_id": *saved.SelectedPreviewVersionID, "version_number": number, "session_revision": int(saved.Revision)})
		}
	}
}

func (s *Service) observeBuilderAnswers(ctx context.Context, owner string, head, saved BuilderSession, at string) {
	for _, id := range analytics.BuilderCheckpoints {
		if saved.CheckpointRevisions[id] == head.CheckpointRevisions[id] {
			continue
		}
		revision := int(saved.CheckpointRevisions[id])
		if head.CheckpointRevisions[id] == 0 {
			s.builderEmit(ctx, owner, "builder_answer_saved", at+":"+id, map[string]any{"checkpoint_id": id, "answer_revision": revision, "selected_count": selectedCount(saved.Answers[id])})
			continue
		}
		stale := 0
		if string(head.Answers["brief_confirmed"]) == "true" && string(saved.Answers["brief_confirmed"]) != "true" {
			stale++
		}
		if head.PlanID != nil && saved.PlanID == nil {
			stale++
		}
		s.builderEmit(ctx, owner, "builder_checkpoint_edited", at+":"+id, map[string]any{"checkpoint_id": id, "answer_revision": revision, "stale_checkpoint_count": stale})
	}
}

// selectedCount is how many options an answer holds. The values themselves never leave this function.
func selectedCount(raw json.RawMessage) int {
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return 0
	}
	switch v := value.(type) {
	case []any:
		return len(v)
	case string:
		if strings.TrimSpace(v) != "" {
			return 1
		}
	case float64:
		return 1
	case bool:
		if v {
			return 1
		}
	}
	return 0
}

// observeBuilderTurn maps one newly persisted server turn to its terminal event. The turn ID is the
// persisted transition ID, so a republished turn (a no-op) never emits twice.
func (s *Service) observeBuilderTurn(ctx context.Context, owner string, head, saved BuilderSession, turn BuilderTurn) {
	sid := saved.SessionID
	key := sid + ":" + turn.TurnID
	var diff, preview *BuilderBlock
	for i := range turn.Blocks {
		switch turn.Blocks[i].Type {
		case "preview.diff":
			diff = &turn.Blocks[i]
		case "preview.lesson":
			preview = &turn.Blocks[i]
		}
	}
	for _, block := range turn.Blocks {
		p := block.Payload
		switch block.Type {
		case "plan":
			units, _ := asCount(p["unit_count"])
			lessons, _ := asCount(p["lesson_count"])
			s.builderEmit(ctx, owner, "builder_plan_ready", key, map[string]any{"plan_revision": int(saved.PlanRevision), "unit_count": units, "lesson_count": lessons})
		case "status.error":
			s.observeBuilderFailure(ctx, owner, head, saved, key, p)
		case "text.rich":
			if saved.State == "built" && head.State != "built" && saved.JobID != nil {
				s.builderEmit(ctx, owner, "builder_build_completed", key, map[string]any{"approval_id": *saved.JobID, "job_id": *saved.JobID, "completed_lesson_count": s.installedLessons(ctx, owner, *saved.JobID)})
			}
		case "confirm.credits":
			if saved.State == "building" && head.State != "building" && saved.JobID != nil {
				s.observeBuilderApproved(ctx, owner, saved, key)
			}
		}
	}
	if preview != nil && saved.State == "preview_ready" {
		version := asString(preview.Payload["version_id"])
		number, _ := asCount(preview.Payload["version_number"])
		slides, _ := asCount(preview.Payload["slide_count"])
		if diff != nil {
			changed := map[string]bool{}
			if list, ok := diff.Payload["changes"].([]any); ok {
				for _, c := range list {
					if m, ok := c.(map[string]any); ok {
						if ids, ok := m["slide_ids"].([]any); ok {
							for _, id := range ids {
								changed[asString(id)] = true
							}
						}
					}
				}
			}
			s.builderEmit(ctx, owner, "builder_revision_ready", key, map[string]any{"base_version_id": asString(diff.Payload["base_version_id"]), "version_id": version, "version_number": number, "changed_slide_count": len(changed)})
		} else {
			s.builderEmit(ctx, owner, "builder_preview_ready", key, map[string]any{"plan_revision": int(saved.PlanRevision), "version_id": version, "version_number": number, "slide_count": slides})
		}
	}
}

func (s *Service) observeBuilderApproved(ctx context.Context, owner string, saved BuilderSession, key string) {
	approval := *saved.JobID
	var quote, version, planID string
	var planRevision, lessons int
	if s.opts.Pool.QueryRow(ctx, `SELECT a.quote_id::text, a.version_id::text, a.plan_revision, a.plan_id::text, p.lesson_count FROM builder_approvals a JOIN builder_plans p ON p.id=a.plan_id WHERE a.id=$1::uuid AND a.learner_id=$2::uuid`, approval, owner).Scan(&quote, &version, &planRevision, &planID, &lessons) != nil {
		return
	}
	s.builderEmit(ctx, owner, "builder_approval_succeeded", key, map[string]any{"approval_id": approval, "quote_id": quote, "plan_revision": planRevision, "version_id": version})
	s.builderEmit(ctx, owner, "builder_build_started", key, map[string]any{"approval_id": approval, "job_id": approval, "lesson_count": lessons})
}

// observeBuilderFailure maps a status.error turn by the state it left the session in. A stop is its
// own terminal event; every other failure carries a registered reason ID only.
func (s *Service) observeBuilderFailure(ctx context.Context, owner string, head, saved BuilderSession, key string, p map[string]any) {
	reason := builderReasonID(asString(p["reason_code"]))
	job := asString(p["job_id"])
	switch saved.State {
	case "plan_failed":
		s.builderEmit(ctx, owner, "builder_plan_failed", key, map[string]any{"plan_revision": int(saved.PlanRevision), "reason_id": reason})
	case "create_failed", "preview_failed":
		if reason == "stopped" {
			safe, _ := p["safe_checkpoint_ids"].([]any)
			s.builderEmit(ctx, owner, "builder_job_stopped", key, map[string]any{"job_id": job, "completed_count": len(safe)})
			return
		}
		s.builderEmit(ctx, owner, "builder_preview_failed", key, map[string]any{"job_id": job, "reason_id": reason})
	case "preview_ready":
		if head.State != "revising" {
			return // an approval refusal emits its own approval_failed event
		}
		var base string
		if s.opts.Pool.QueryRow(ctx, `SELECT base_version_id::text FROM builder_revisions WHERE id=$1::uuid AND learner_id=$2::uuid`, job, owner).Scan(&base) != nil {
			return
		}
		if reason == "stopped" {
			safe, _ := p["safe_checkpoint_ids"].([]any)
			s.builderEmit(ctx, owner, "builder_job_stopped", key, map[string]any{"job_id": job, "completed_count": len(safe)})
			return
		}
		s.builderEmit(ctx, owner, "builder_revision_failed", key, map[string]any{"base_version_id": base, "revision_request_id": job, "reason_id": reason})
	case "build_failed":
		completed := s.installedLessons(ctx, owner, job)
		if reason == "stopped" {
			s.builderEmit(ctx, owner, "builder_job_stopped", key, map[string]any{"job_id": job, "completed_count": completed})
			return
		}
		var total int
		_ = s.opts.Pool.QueryRow(ctx, `SELECT total_lessons FROM builder_build_requests WHERE approval_id=$1::uuid AND learner_id=$2::uuid`, job, owner).Scan(&total)
		s.builderEmit(ctx, owner, "builder_build_failed", key, map[string]any{"approval_id": job, "job_id": job, "completed_lesson_count": completed, "remaining_lesson_count": max(total-completed, 0), "reason_id": reason})
	}
}

func (s *Service) installedLessons(ctx context.Context, owner, approval string) int {
	var n int
	_ = s.opts.Pool.QueryRow(ctx, `SELECT count(*) FROM builder_build_lessons WHERE approval_id=$1::uuid AND learner_id=$2::uuid AND state='installed'`, approval, owner).Scan(&n)
	return n
}

// builderLimitReached reports a rejected free-work reservation. The idempotency key is the persisted
// request identity, so a retried request never counts twice.
func (s *Service) builderLimitReached(ctx context.Context, kind BuilderWork, owner, session, key string, limit *LimitError) {
	if !slices.Contains(analytics.BuilderLimits, limit.Scope) {
		return
	}
	props := map[string]any{"action_id": string(kind), "limit_id": limit.Scope, "retry_after_seconds": 0}
	if limit.RetryAfterSeconds != nil {
		props["retry_after_seconds"] = *limit.RetryAfterSeconds
	}
	s.builderEmit(ctx, owner, "builder_limit_reached", fmt.Sprintf("%s:%s:%s", session, kind, key), props)
}

// builderFundingMode is the closed funding ID of a builder provider attempt: everything before
// Approve is platform-funded; the approved build is funded by the Learner approval.
func builderFundingMode(task string) string {
	if task == "builder_build" {
		return "approval"
	}
	return "platform"
}

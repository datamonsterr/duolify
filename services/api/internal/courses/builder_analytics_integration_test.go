//go:build integration

package courses_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
)

type captured struct {
	name  string
	props map[string]any
}

// eventRecorder is the sink behind the real consent gate: it records what PostHog would receive
// after the production allowlist filter, which the production Events client applies. The filter
// is exercised here through analytics.Filter.
type eventRecorder struct {
	mu     sync.Mutex
	events []captured
}

func (r *eventRecorder) Capture(_ string, name string, props map[string]any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.events = append(r.events, captured{name, analytics.Filter(name, props)})
	return nil
}
func (r *eventRecorder) Close() error { return nil }
func (r *eventRecorder) named(name string) []captured {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []captured
	for _, e := range r.events {
		if e.name == name {
			out = append(out, e)
		}
	}
	return out
}
func (r *eventRecorder) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.events)
}

func TestBuilderEventsHonorConsentAndContainNoText(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	if err := worker.Migrate(t.Context(), pool, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-events", 3), mail)
	if err != nil {
		t.Fatal(err)
	}
	recorder := &eventRecorder{}
	events := analytics.WithConsent(recorder, analytics.DatabaseConsent(pool))
	lessons := &revisingLessons{scriptedLessons: &scriptedLessons{}}
	objects := &previewObjects{values: map[string][]byte{}}
	service := courses.New(courses.Options{Pool: pool, Objects: objects, PlanEngine: &planEngine{}, LessonEngine: lessons, Events: events, AssetOrigin: "https://assets.example.test", Environment: "test"})
	server := httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, CourseBrief: service}, slog.New(slog.NewTextHandler(io.Discard, nil))))
	defer server.Close()
	call := func(method, path, token string, headers map[string]string, body any) (int, []byte) {
		t.Helper()
		raw, _ := json.Marshal(body)
		req, err := http.NewRequestWithContext(t.Context(), method, server.URL+path, bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		response, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = response.Body.Close() }()
		out, _ := io.ReadAll(response.Body)
		return response.StatusCode, out
	}
	call("POST", "/v1/auth/code", "", nil, map[string]any{"email": "events@example.test", "age_confirmed": true})
	_, raw := call("POST", "/v1/auth/verify", "", nil, map[string]any{"email": "events@example.test", "age_confirmed": true, "code": mail.Code("events@example.test")})
	var login struct {
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(raw, &login) != nil || login.AccessToken == "" {
		t.Fatal("login failed")
	}
	token := login.AccessToken

	// Distinctive free text that must never reach an event.
	const topic, goal, secretFeedback = "Zanzibar cartography", "Map the Quokka trade routes", "Make the pelican jokes funnier"
	secrets := []string{"Zanzibar", "Quokka", "pelican", "cartography", "balcony", "Planets"}

	var session courses.BuilderSession
	status, raw := call("POST", "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": "ev"}, map[string]any{})
	if status != 201 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("create session", status)
	}
	answers := map[string]any{"topic": topic, "goal": goal, "include_topics": "Planets, Moon phases", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "2w", "days_per_week": 1, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": true}
	if status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": "ev-answers", "If-Match": `"1"`}, map[string]any{"answers": answers}); status != 200 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("answers", status, string(raw))
	}
	var learner string
	if err := pool.QueryRow(t.Context(), `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&learner); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), `UPDATE learner_profiles SET analytics_opt_out=false WHERE learner_id=$1::uuid`, learner); err != nil {
		t.Fatal(err)
	}
	// An edit of an existing answer is a checkpoint edit, not a first save.
	if status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": "ev-edit", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"answers": map[string]any{"level": "intermediate", "brief_confirmed": true}}); status != 200 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("edit", status, string(raw))
	}
	session.State = "details"
	var e error
	if session, e = service.CommitBuilderSession(t.Context(), learner, session, session.Revision, "ev-details", true); e != nil {
		t.Fatal(e)
	}
	if status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/plan", token, map[string]string{"Idempotency-Key": "ev-plan", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{}); status != 200 || json.Unmarshal(raw, &session) != nil || session.State != "plan_ready" {
		t.Fatal("plan", status, string(raw))
	}
	createAction := ""
	for _, b := range session.Turns[len(session.Turns)-1].Blocks {
		for _, a := range b.Actions {
			if a.Kind == "create_course" {
				createAction = a.ActionID
			}
		}
	}
	if status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/create", token, map[string]string{"Idempotency-Key": "ev-create", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"action_id": createAction, "plan_id": *session.PlanID, "plan_revision": session.PlanRevision}); status != 200 {
		t.Fatal("create", status, string(raw))
	}
	var job string
	if err := pool.QueryRow(t.Context(), `SELECT id::text FROM builder_creations WHERE session_id=$1::uuid`, session.SessionID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	if err := service.RunBuilderCreation(t.Context(), job, false); err != nil {
		t.Fatal(err)
	}
	// Running a finished job again republishes nothing and so emits nothing.
	_ = service.RunBuilderCreation(t.Context(), job, false)
	_, raw = call("GET", "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
	var ready courses.BuilderSession
	if json.Unmarshal(raw, &ready) != nil || ready.State != "preview_ready" || ready.HeadPreviewVersionID == nil {
		t.Fatalf("v1 not ready: %s", raw)
	}
	v1 := *ready.HeadPreviewVersionID
	reviseAction := ""
	for _, b := range ready.Turns[len(ready.Turns)-1].Blocks {
		for _, a := range b.Actions {
			if a.Kind == "request_revision" {
				reviseAction = a.ActionID
			}
		}
	}
	status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/revisions", token, map[string]string{"Idempotency-Key": "ev-rev", "If-Match": fmt.Sprintf(`"%d"`, ready.Revision)}, map[string]any{"action_id": reviseAction, "base_version_id": v1, "feedback": map[string]any{"chips": []string{"short", "voice"}, "text": secretFeedback}})
	var revising courses.BuilderSession
	if status != 200 || json.Unmarshal(raw, &revising) != nil || revising.JobID == nil {
		t.Fatal("revise", status, string(raw))
	}
	if err := service.RunBuilderRevision(t.Context(), *revising.JobID, false); err != nil {
		t.Fatal(err)
	}
	_ = service.RunBuilderRevision(t.Context(), *revising.JobID, false)
	_, raw = call("GET", "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
	var revised courses.BuilderSession
	if json.Unmarshal(raw, &revised) != nil || revised.State != "preview_ready" {
		t.Fatalf("revision not ready: %s", raw)
	}
	if status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID+"/selection", token, map[string]string{"Idempotency-Key": "ev-select", "If-Match": fmt.Sprintf(`"%d"`, revised.Revision)}, map[string]any{"version_id": v1}); status != 200 {
		t.Fatal("select", status, string(raw))
	}

	// Required funnel events were emitted, each terminal one exactly once.
	once := map[string]int{"builder_session_started": 1, "builder_plan_requested": 1, "builder_plan_ready": 1, "builder_course_created": 1, "builder_preview_ready": 1, "builder_revision_requested": 1, "builder_revision_ready": 1, "builder_version_selected": 1}
	for name, n := range once {
		if got := len(recorder.named(name)); got != n {
			t.Errorf("%s emitted %d times, want %d", name, got, n)
		}
	}
	if len(recorder.named("builder_checkpoint_edited")) < 1 || len(recorder.named("builder_answer_saved")) < 1 || len(recorder.named("builder_stage_changed")) < 3 {
		t.Errorf("missing answer, edit or stage events: %d events", recorder.count())
	}
	if got := recorder.named("builder_revision_requested")[0].props["chip_ids"]; fmt.Sprint(got) != "[short voice]" {
		t.Errorf("chip_ids = %v", got)
	}
	if len(recorder.named("$ai_generation")) == 0 {
		t.Fatal("no usage event for platform-funded attempts")
	}
	for _, e := range recorder.named("$ai_generation") {
		if e.props["funding_mode"] != "platform" {
			t.Errorf("usage funding_mode = %v", e.props["funding_mode"])
		}
	}

	// One persisted dedupe row exists per emitted builder event, so a replayed transition has nothing to send.
	builderEvents := 0
	recorder.mu.Lock()
	for _, e := range recorder.events {
		if strings.HasPrefix(e.name, "builder_") {
			builderEvents++
		}
	}
	recorder.mu.Unlock()
	var rows int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM builder_analytics_events WHERE learner_id=$1::uuid`, learner).Scan(&rows); err != nil || rows != builderEvents {
		t.Fatalf("dedupe rows %d (%v), builder events %d", rows, err, builderEvents)
	}

	// Every builder event is in the allowlist, carries only registered properties, and no value
	// contains any of the free text the Learner typed.
	schema := analytics.BuilderEventSchema()
	recorder.mu.Lock()
	seenIDs := map[string]bool{}
	for _, e := range recorder.events {
		if strings.HasPrefix(e.name, "builder_") {
			entry, ok := schema[e.name]
			if !ok || entry.Owner != "api" {
				t.Errorf("event %s is not an allowlisted API builder event", e.name)
			}
			for k := range e.props {
				if k == "source" || k == "platform" || k == "app_version" {
					continue
				}
				found := false
				for _, p := range entry.Props {
					found = found || p == k
				}
				if !found {
					t.Errorf("%s has unregistered property %s", e.name, k)
				}
			}
			if id, _ := e.props["event_id"].(string); id != "" {
				if seenIDs[id] {
					t.Errorf("%s reused event_id %s", e.name, id)
				}
				seenIDs[id] = true
			}
		}
		encoded, _ := json.Marshal(e.props)
		for _, secret := range append(secrets, secretFeedback, topic, goal) {
			if strings.Contains(string(encoded), secret) {
				t.Errorf("%s leaked %q: %s", e.name, secret, encoded)
			}
		}
		if strings.Contains(string(encoded), "http") || strings.Contains(string(encoded), "<") {
			t.Errorf("%s carries a URL or markup: %s", e.name, encoded)
		}
	}
	recorder.mu.Unlock()

	// Opt-out suppresses every later event, and the work itself still succeeds.
	if _, err := pool.Exec(t.Context(), `UPDATE learner_profiles SET analytics_opt_out=true WHERE learner_id=$1::uuid`, learner); err != nil {
		t.Fatal(err)
	}
	before := recorder.count()
	_, raw = call("GET", "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
	var current courses.BuilderSession
	_ = json.Unmarshal(raw, &current)
	if status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID+"/selection", token, map[string]string{"Idempotency-Key": "ev-select-2", "If-Match": fmt.Sprintf(`"%d"`, current.Revision)}, map[string]any{"version_id": *revised.HeadPreviewVersionID}); status != 200 {
		t.Fatal("select while opted out", status, string(raw))
	}
	if recorder.count() != before {
		t.Fatalf("opted-out learner produced %d events", recorder.count()-before)
	}
}

// Approval and build outcomes: success, build start and completion once each with IDs only; a stopped
// build reports the stop (never a failure) and approval refusals report their registered reason.
func TestBuilderApprovalAndBuildEvents(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("ev-build")
	if _, err := h.pool.Exec(t.Context(), `UPDATE learner_profiles SET analytics_opt_out=false WHERE learner_id=$1::uuid`, h.learner); err != nil {
		t.Fatal(err)
	}
	for name, n := range map[string]int{"builder_approval_succeeded": 1, "builder_build_started": 1} {
		if got := len(h.events.named(name)); got != n {
			t.Errorf("%s emitted %d times, want %d", name, got, n)
		}
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	completed := h.events.named("builder_build_completed")
	if len(completed) != 1 || completed[0].props["approval_id"] != b.approval || completed[0].props["completed_lesson_count"] != b.lessons {
		t.Fatalf("build completion events: %+v (lessons %d)", completed, b.lessons)
	}
	if len(h.events.named("builder_build_failed")) != 0 || len(h.events.named("builder_job_stopped")) != 0 {
		t.Fatal("successful build reported a failure or stop")
	}
	for _, e := range h.events.named("$ai_generation") {
		if e.props["funding_mode"] != "approval" && e.props["funding_mode"] != "platform" {
			t.Errorf("usage funding_mode = %v", e.props["funding_mode"])
		}
	}
}

func TestBuilderStoppedBuildReportsStopOnce(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("ev-stop")
	if _, err := h.pool.Exec(t.Context(), `UPDATE learner_profiles SET analytics_opt_out=false WHERE learner_id=$1::uuid`, h.learner); err != nil {
		t.Fatal(err)
	}
	b.engine.onLesson = func(string, int) {
		_, _ = h.pool.Exec(context.Background(), `UPDATE builder_build_requests SET stop_requested=true WHERE approval_id=$1::uuid`, b.approval)
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	stopped := h.events.named("builder_job_stopped")
	if len(stopped) != 1 || stopped[0].props["job_id"] != b.approval || len(h.events.named("builder_build_failed")) != 0 {
		t.Fatalf("stop events: %+v", stopped)
	}
}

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

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
)

// planEngine is a scripted Engine: it records every request and answers like a well-behaved
// planner unless told to answer with a wrong Lesson count or to be unavailable.
type planEngine struct {
	mu          sync.Mutex
	requests    []*enginev1.PlanCourseRequest
	shortBy     int
	unavailable bool
}

func (e *planEngine) PlanCourse(_ context.Context, r *enginev1.PlanCourseRequest) (*enginev1.PlanCourseResponse, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.requests = append(e.requests, r)
	if e.unavailable {
		return &enginev1.PlanCourseResponse{Unavailable: true, Attempts: []*enginev1.BriefAttempt{{Provider: "mock", Model: "mock"}}}, nil
	}
	names := []string{}
	for _, topic := range strings.Split(r.GetBrief().GetIncludeTopics(), ",") {
		if topic = strings.TrimSpace(topic); topic != "" {
			names = append(names, topic)
		}
	}
	for len(names) < (int(r.GetLessonCount())+19)/20 || len(names) == 0 {
		names = append(names, fmt.Sprintf("Part %d", len(names)+1))
	}
	total := int(r.GetLessonCount()) - e.shortBy
	response := &enginev1.PlanCourseResponse{LessonCount: r.GetLessonCount(), Rationale: []string{"Fits your schedule."}, Attempts: []*enginev1.BriefAttempt{{Provider: "mock", Model: "mock", Succeeded: true}}}
	for i, name := range names {
		size := total / len(names)
		if i < total%len(names) {
			size++
		}
		unit := &enginev1.Unit{UnitId: fmt.Sprintf("unit-%d", i+1), Title: name}
		for j := 1; j <= size; j++ {
			unit.Lessons = append(unit.Lessons, &enginev1.LessonRef{LessonId: fmt.Sprintf("lesson-%d-%d", i+1, j), Title: fmt.Sprintf("%s %d", name, j), Goal: fmt.Sprintf("Practise %s step %d.", name, j)})
		}
		response.Units = append(response.Units, unit)
	}
	return response, nil
}

func (e *planEngine) calls() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.requests)
}

func TestBuilderPlanUsesConfirmedPreferences(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-plan", 4), mail)
	if err != nil {
		t.Fatal(err)
	}
	engine := &planEngine{}
	service := courses.New(courses.Options{Pool: pool, PlanEngine: engine, Environment: "test"})
	server := httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, CourseBrief: service}, slog.New(slog.NewTextHandler(io.Discard, nil))))
	defer server.Close()
	post := func(path, token string, headers map[string]string, body any) (int, []byte) {
		t.Helper()
		method := http.MethodPost
		if strings.HasPrefix(path, "GET ") {
			method, path = http.MethodGet, strings.TrimPrefix(path, "GET ")
		} else if strings.HasPrefix(path, "PUT ") {
			method, path = http.MethodPut, strings.TrimPrefix(path, "PUT ")
		}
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
	login := func(email string) string {
		t.Helper()
		post("/v1/auth/code", "", nil, map[string]any{"email": email, "age_confirmed": true})
		_, raw := post("/v1/auth/verify", "", nil, map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
		var out struct {
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(raw, &out) != nil || out.AccessToken == "" {
			t.Fatal("login failed")
		}
		return out.AccessToken
	}
	token, other := login("planner@example.test"), login("other-planner@example.test")
	var learner string
	newSession := func(key string, confirm bool, duration string, days int) courses.BuilderSession {
		t.Helper()
		status, raw := post("/v1/builder-sessions", token, map[string]string{"Idempotency-Key": key}, map[string]any{})
		var session courses.BuilderSession
		if status != 201 || json.Unmarshal(raw, &session) != nil {
			t.Fatal("create", status)
		}
		answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Moon phases, Stars", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": duration, "days_per_week": days, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": confirm}
		status, raw = post("PUT /v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": key + "-answers", "If-Match": `"1"`}, map[string]any{"answers": answers})
		if status != 200 || json.Unmarshal(raw, &session) != nil {
			t.Fatal("answers", status, string(raw))
		}
		if err := pool.QueryRow(t.Context(), `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&learner); err != nil {
			t.Fatal(err)
		}
		session.State = "details"
		session, err := service.CommitBuilderSession(t.Context(), learner, session, session.Revision, key+"-details", true)
		if err != nil {
			t.Fatal(err)
		}
		return session
	}
	plan := func(session courses.BuilderSession, tok, key string) (int, courses.BuilderSession) {
		t.Helper()
		status, raw := post("/v1/builder-sessions/"+session.SessionID+"/plan", tok, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{})
		var result courses.BuilderSession
		_ = json.Unmarshal(raw, &result)
		return status, result
	}

	// 1m at 4 days a week plans exactly 14 Lessons from the confirmed focus and exclusions.
	session := newSession("plan-a", true, "1m", 4)
	if status, _ := plan(session, other, "foreign"); status != 404 || engine.calls() != 0 {
		t.Fatal("foreign plan", status, engine.calls())
	}
	status, ready := plan(session, token, "plan-a-run")
	if status != 200 || ready.State != "plan_ready" || ready.PlanRevision != 1 || ready.PlanID == nil || ready.Stage != 3 || engine.calls() != 1 {
		t.Fatalf("plan: %d %+v calls=%d", status, ready, engine.calls())
	}
	request := engine.requests[0]
	if request.GetBrief().GetDuration() != "1m" || request.GetBrief().GetDaysPerWeek() != 4 || request.GetLessonCount() != 14 || request.GetEstimatePolicyVersion() != 1 || request.GetBrief().GetSkipTopics() != "Astrology" || request.GetBrief().GetIncludeTopics() != "Planets, Moon phases, Stars" || request.GetLimits().GetMaxAttempts() != 2 {
		t.Fatalf("engine did not receive the confirmed preferences: %+v", request)
	}
	last := ready.Turns[len(ready.Turns)-1]
	block := last.Blocks[0]
	if block.Type != "plan" || block.Payload["lesson_count"] != float64(14) || block.Payload["unit_count"] != float64(3) || block.Payload["outline_ref"] != "outlines/"+*ready.PlanID {
		t.Fatalf("plan block: %+v", block)
	}
	if err := courses.ValidateBuilderTurn(&last); err != nil || len(block.Actions) != 2 || block.Actions[0].Kind != "create_course" || block.Actions[0].ExpectedSessionRevision != uint32(ready.Revision) { //nolint:gosec // test revision
		t.Fatal("plan turn invalid", err)
	}
	// The stored outline is the full plan, units grouped by focus topics, nothing excluded.
	status, raw := post("GET /v1/builder-sessions/"+session.SessionID+"/plan", token, nil, nil)
	var stored courses.BuilderPlan
	if status != 200 || json.Unmarshal(raw, &stored) != nil || stored.LessonCount != 14 || len(stored.Units) != 3 || stored.Units[0].Title != "Planets" || stored.Brief.Duration != "1m" {
		t.Fatalf("stored plan: %d %s", status, raw)
	}
	outline, _ := json.Marshal([]any{stored.Units, stored.Rationale})
	if strings.Contains(strings.ToLower(string(outline)), "astrology") {
		t.Fatal("excluded topic in the outline")
	}
	if status, _ = post("GET /v1/builder-sessions/"+session.SessionID+"/plan", other, nil, nil); status != 404 {
		t.Fatal("foreign plan read", status)
	}
	// Replaying the key returns the original outcome without a second provider call.
	status, replay := plan(session, token, "plan-a-run")
	if status != 200 || replay.Revision != ready.Revision || replay.State != "plan_ready" || engine.calls() != 1 {
		t.Fatalf("replay: %d %+v calls=%d", status, replay, engine.calls())
	}
	// A plan that is ready cannot be silently re-planned.
	if status, _ = plan(ready, token, "plan-a-again"); status != 400 || engine.calls() != 1 {
		t.Fatal("re-plan from plan_ready", status)
	}
	// Planning is free: no ledger entry, quote or reservation exists for the Learner.
	var entries int
	if err := pool.QueryRow(t.Context(), `SELECT (SELECT count(*) FROM credit_entries WHERE learner_id=$1::uuid)+(SELECT count(*) FROM pricing_quotes WHERE learner_id=$1::uuid)`, learner).Scan(&entries); err != nil || entries != 0 {
		t.Fatal("planning touched credits", entries, err)
	}

	// An unconfirmed brief plans nothing and calls no provider.
	unconfirmed := newSession("plan-b", false, "1m", 4)
	if status, _ = plan(unconfirmed, token, "plan-b-run"); status != 400 || engine.calls() != 1 {
		t.Fatal("unconfirmed brief planned", status, engine.calls())
	}

	// A plan with the wrong Lesson count is refused: failed state, structured error, retry offered.
	engine.shortBy = 1
	short := newSession("plan-c", true, "ongoing", 7)
	status, failed := plan(short, token, "plan-c-run")
	if status != 200 || failed.State != "plan_failed" || failed.PlanID != nil {
		t.Fatalf("short plan: %d %+v", status, failed)
	}
	errBlock := failed.Turns[len(failed.Turns)-1].Blocks[0]
	if errBlock.Type != "status.error" || errBlock.Payload["reason_code"] != "invalid_response" || errBlock.Actions[0].Kind != "retry_plan" || engine.requests[1].GetLessonCount() != 50 {
		t.Fatalf("error block: %+v", errBlock)
	}
	// Retry from plan_failed succeeds and is the second plan revision; ongoing stays at 50.
	engine.shortBy = 0
	status, retried := plan(failed, token, "plan-c-retry")
	if status != 200 || retried.State != "plan_ready" || retried.PlanRevision != 2 {
		t.Fatalf("retry: %d %+v", status, retried)
	}
	if status, raw = post("GET /v1/builder-sessions/"+short.SessionID+"/plan", token, nil, nil); status != 200 || json.Unmarshal(raw, &stored) != nil || stored.LessonCount != 50 || stored.PlanRevision != 2 {
		t.Fatalf("ongoing plan: %d %s", status, raw)
	}

	// An unavailable Engine fails closed with a retryable error and no plan.
	engine.unavailable = true
	down := newSession("plan-d", true, "2w", 1)
	status, failed = plan(down, token, "plan-d-run")
	if status != 200 || failed.State != "plan_failed" || failed.Turns[len(failed.Turns)-1].Blocks[0].Payload["reason_code"] != "unavailable" {
		t.Fatalf("outage: %d %+v", status, failed)
	}
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM builder_plans WHERE session_id=$1::uuid`, down.SessionID).Scan(&entries); err != nil || entries != 0 {
		t.Fatal("outage stored a plan", entries, err)
	}
}

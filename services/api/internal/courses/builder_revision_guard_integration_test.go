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
	"testing"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/chat"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/engine"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
)

// scriptedGuard refuses text the way the Engine's GuardInput verdict does: a code per decision.
type scriptedGuard struct{ seen []string }

func (g *scriptedGuard) CheckInput(_ context.Context, surface, text, _ string) error {
	g.seen = append(g.seen, surface+":"+text)
	switch {
	case strings.Contains(text, "HARM"):
		return &engine.BlockedError{Surface: surface, ReasonCode: "self_harm", Source: "classifier"}
	case strings.Contains(text, "BLOCKME"):
		return &engine.BlockedError{Surface: surface, ReasonCode: "unsafe_content", Source: "pre_filter"}
	}
	return nil
}

// Free-text revision feedback passes the input guard before any job, reservation or provider call.
func TestBuilderRevisionFeedbackIsGuarded(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	if err := worker.Migrate(t.Context(), pool, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-guard", 3), mail)
	if err != nil {
		t.Fatal(err)
	}
	lessons := &revisingLessons{scriptedLessons: &scriptedLessons{}}
	guard := &scriptedGuard{}
	service := courses.New(courses.Options{Pool: pool, Objects: &previewObjects{values: map[string][]byte{}}, PlanEngine: &planEngine{}, LessonEngine: lessons, InputGuard: guard, AssetOrigin: "https://assets.example.test", Environment: "test"})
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
	email := "guarded-reviser@example.test"
	call("POST", "/v1/auth/code", "", nil, map[string]any{"email": email, "age_confirmed": true})
	_, raw := call("POST", "/v1/auth/verify", "", nil, map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
	var login struct {
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(raw, &login) != nil || login.AccessToken == "" {
		t.Fatal("login failed")
	}
	token := login.AccessToken

	status, raw := call("POST", "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": "gd"}, map[string]any{})
	var session courses.BuilderSession
	if status != 201 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("create session", status)
	}
	answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Moon phases", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "2w", "days_per_week": 1, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": true}
	if status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": "gd-answers", "If-Match": `"1"`}, map[string]any{"answers": answers}); status != 200 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("answers", status, string(raw))
	}
	var learner string
	if err = pool.QueryRow(t.Context(), `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&learner); err != nil {
		t.Fatal(err)
	}
	session.State = "details"
	if session, err = service.CommitBuilderSession(t.Context(), learner, session, session.Revision, "gd-details", true); err != nil {
		t.Fatal(err)
	}
	if status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/plan", token, map[string]string{"Idempotency-Key": "gd-plan", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{}); status != 200 || json.Unmarshal(raw, &session) != nil || session.State != "plan_ready" {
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
	if status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/create", token, map[string]string{"Idempotency-Key": "gd-create", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"action_id": createAction, "plan_id": *session.PlanID, "plan_revision": session.PlanRevision}); status != 200 {
		t.Fatal("create", status, string(raw))
	}
	var job string
	if err = pool.QueryRow(t.Context(), `SELECT id::text FROM builder_creations WHERE session_id=$1::uuid`, session.SessionID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	if err = service.RunBuilderCreation(t.Context(), job, false); err != nil {
		t.Fatal(err)
	}
	status, raw = call("GET", "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
	var ready courses.BuilderSession
	if status != 200 || json.Unmarshal(raw, &ready) != nil || ready.State != "preview_ready" || ready.HeadPreviewVersionID == nil {
		t.Fatalf("v1 not ready: %d %s", status, raw)
	}
	reviseAction := ""
	for _, b := range ready.Turns[len(ready.Turns)-1].Blocks {
		for _, a := range b.Actions {
			if a.Kind == "request_revision" {
				reviseAction = a.ActionID
			}
		}
	}
	count := func(query string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(t.Context(), query, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	revise := func(key, lang, text string) (int, []byte) {
		t.Helper()
		return call("POST", "/v1/builder-sessions/"+session.SessionID+"/revisions", token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, ready.Revision), "Accept-Language": lang}, map[string]any{"action_id": reviseAction, "base_version_id": *ready.HeadPreviewVersionID, "feedback": map[string]any{"chips": []string{"short"}, "text": text}})
	}
	nothingSpent := func(what string) {
		t.Helper()
		if n := count(`SELECT count(*) FROM builder_revisions WHERE session_id=$1::uuid`, session.SessionID); n != 0 {
			t.Fatalf("%s: %d revision rows", what, n)
		}
		if n := count(`SELECT count(*) FROM river_job WHERE kind='builder_revision'`); n != 0 {
			t.Fatalf("%s: %d revision jobs", what, n)
		}
		if n := count(`SELECT count(*) FROM builder_limit_reservations WHERE learner_id=$1::uuid AND kind='revision'`, learner); n != 0 {
			t.Fatalf("%s: %d reservations", what, n)
		}
		if n := count(`SELECT count(*) FROM credit_entries WHERE learner_id=$1::uuid`, learner); n != 0 {
			t.Fatalf("%s: %d credit entries", what, n)
		}
		if lessons.count() != 0 {
			t.Fatalf("%s: provider called", what)
		}
		status, raw := call("GET", "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
		var now courses.BuilderSession
		if status != 200 || json.Unmarshal(raw, &now) != nil || now.Revision != ready.Revision || now.State != "preview_ready" {
			t.Fatalf("%s: session changed: %d %s", what, status, raw)
		}
	}

	// A refused text is a 422 with its reason code; nothing is created, reserved or charged.
	status, raw = revise("gd-blocked", "en", "BLOCKME please")
	var refusal map[string]any
	if status != 422 || json.Unmarshal(raw, &refusal) != nil || refusal["error"] != "input_blocked" || refusal["reason_code"] != "unsafe_content" || refusal["safe_response"] != nil {
		t.Fatalf("blocked: %d %s", status, raw)
	}
	nothingSpent("unsafe_content")

	// self_harm carries the owner-approved safe-response copy in the request's language.
	status, raw = revise("gd-harm", "vi-VN", "HARM")
	refusal = nil
	if status != 422 || json.Unmarshal(raw, &refusal) != nil || refusal["reason_code"] != "self_harm" || refusal["safe_response"] != chat.SafeResponseCopy("vi") {
		t.Fatalf("self_harm: %d %s", status, raw)
	}
	nothingSpent("self_harm")

	// Chips only (no free text) skip the guard; allowed text passes it and starts the one job.
	seen := len(guard.seen)
	if status, raw = revise("gd-ok", "en", "Keep it friendly."); status != 200 {
		t.Fatalf("allowed text: %d %s", status, raw)
	}
	if len(guard.seen) != seen+1 || guard.seen[seen] != engine.SurfaceCourseTopic+":Keep it friendly." {
		t.Fatalf("guard calls: %q", guard.seen)
	}
	if n := count(`SELECT count(*) FROM builder_revisions WHERE session_id=$1::uuid`, session.SessionID); n != 1 {
		t.Fatalf("allowed text made %d revisions", n)
	}
}

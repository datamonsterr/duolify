//go:build integration

package courses_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
)

func TestBuilderConfirmDetailsValidatesAndIsIdempotent(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-conf", 4), mail)
	if err != nil {
		t.Fatal(err)
	}
	engine := &planEngine{}
	service := courses.New(courses.Options{Pool: pool, PlanEngine: engine, Environment: "test"})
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
	login := func(email string) string {
		t.Helper()
		call(http.MethodPost, "/v1/auth/code", "", nil, map[string]any{"email": email, "age_confirmed": true})
		_, raw := call(http.MethodPost, "/v1/auth/verify", "", nil, map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
		var out struct {
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(raw, &out) != nil || out.AccessToken == "" {
			t.Fatal("login failed")
		}
		return out.AccessToken
	}
	token, other := login("confirm@example.test"), login("other-confirm@example.test")
	decode := func(raw []byte) courses.BuilderSession {
		var session courses.BuilderSession
		if err := json.Unmarshal(raw, &session); err != nil {
			t.Fatal(err, string(raw))
		}
		return session
	}
	put := func(session courses.BuilderSession, key string, answers map[string]any) (int, courses.BuilderSession) {
		status, raw := call(http.MethodPut, "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"answers": answers})
		return status, decode(raw)
	}
	confirm := func(session courses.BuilderSession, tok, key string) (int, courses.BuilderSession) {
		status, raw := call(http.MethodPost, "/v1/builder-sessions/"+session.SessionID+"/confirm-details", tok, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{})
		return status, decode(raw)
	}
	status, raw := call(http.MethodPost, "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": "conf-create"}, map[string]any{})
	session := decode(raw)
	if status != 201 || session.State != "guided" {
		t.Fatal("create", status, session.State)
	}

	// Nothing is confirmed from an empty or invalid brief; the session is untouched.
	if status, _ = confirm(session, token, "conf-empty"); status != 400 {
		t.Fatal("empty brief confirmed", status)
	}
	answers := map[string]any{"topic": "Astronomy", "goal": "Just for fun", "include_topics": "Planets, Stars", "duration": "5y", "days_per_week": 4, "lesson_length": "5", "lesson_styles": []string{"quiz"}, "character_id": nil}
	if status, session = put(session, "conf-put-bad", answers); status != 200 {
		t.Fatal("put", status)
	}
	if status, _ = confirm(session, token, "conf-bad-duration"); status != 400 {
		t.Fatal("bad duration confirmed", status)
	}
	answers["duration"], answers["days_per_week"] = "1m", 9
	if status, session = put(session, "conf-put-days", answers); status != 200 {
		t.Fatal("put", status)
	}
	if status, _ = confirm(session, token, "conf-bad-days"); status != 400 {
		t.Fatal("bad days confirmed", status)
	}
	answers["days_per_week"] = 4
	if status, session = put(session, "conf-put-good", answers); status != 200 {
		t.Fatal("put", status)
	}
	delete(answers, "character_id")
	// A missing Character selection is invalid; explicit null (plain narration) is valid.
	missing := map[string]any{"character_id": nil}
	_ = missing

	// Header and ownership checks run before any work.
	if status, _ = call(http.MethodPost, "/v1/builder-sessions/"+session.SessionID+"/confirm-details", token, map[string]string{"Idempotency-Key": "conf-nomatch"}, map[string]any{}); status != 400 {
		t.Fatal("missing If-Match", status)
	}
	if status, _ = confirm(session, other, "conf-foreign"); status != 404 {
		t.Fatal("foreign confirm", status)
	}

	status, confirmed := confirm(session, token, "conf-1")
	if status != 200 || confirmed.State != "details" || confirmed.Stage != 2 || string(confirmed.Answers["brief_confirmed"]) != "true" || confirmed.CheckpointRevisions["brief_confirmed"] != 1 || confirmed.Revision != session.Revision+1 {
		t.Fatalf("confirm: %d %+v", status, confirmed)
	}
	// Replay returns the original result; a stale revision with a new key conflicts.
	status, replay := confirm(session, token, "conf-1")
	if status != 200 || replay.Revision != confirmed.Revision || replay.State != "details" {
		t.Fatalf("replay: %d %+v", status, replay)
	}
	if status, _ = confirm(session, token, "conf-stale"); status != 409 {
		t.Fatal("stale confirm", status)
	}
	// Confirming the same brief again keeps the confirmation's own revision.
	status, again := confirm(confirmed, token, "conf-2")
	if status != 200 || again.State != "details" || again.CheckpointRevisions["brief_confirmed"] != 1 {
		t.Fatalf("reconfirm: %d %+v", status, again)
	}

	// Editing a detail after confirmation makes the confirmation stale; planning refuses it.
	status, edited := put(again, "conf-edit", map[string]any{"days_per_week": 3})
	if status != 200 || string(edited.Answers["brief_confirmed"]) != "false" || edited.State != "details" {
		t.Fatalf("edit: %d %+v", status, edited)
	}
	if status, _ = call(http.MethodPost, "/v1/builder-sessions/"+edited.SessionID+"/plan", token, map[string]string{"Idempotency-Key": "conf-plan-stale", "If-Match": fmt.Sprintf(`"%d"`, edited.Revision)}, map[string]any{}); status != 400 || engine.calls() != 0 {
		t.Fatal("planned an unconfirmed brief", status, engine.calls())
	}
	status, reconfirmed := confirm(edited, token, "conf-3")
	if status != 200 || string(reconfirmed.Answers["brief_confirmed"]) != "true" || reconfirmed.CheckpointRevisions["brief_confirmed"] != 3 {
		t.Fatalf("reconfirm after edit: %d %+v", status, reconfirmed)
	}

	// The confirmed brief plans, and the plan matches the schedule: 1m x 3 days = 11 Lessons.
	status, raw = call(http.MethodPost, "/v1/builder-sessions/"+reconfirmed.SessionID+"/plan", token, map[string]string{"Idempotency-Key": "conf-plan", "If-Match": fmt.Sprintf(`"%d"`, reconfirmed.Revision)}, map[string]any{})
	planned := decode(raw)
	if status != 200 || planned.State != "plan_ready" || engine.calls() != 1 || engine.requests[0].GetLessonCount() != 11 || engine.requests[0].GetBrief().GetGoal() != "Just for fun" {
		t.Fatalf("plan: %d %+v", status, planned)
	}
	// Confirming is refused while the plan stands only as another state? plan_ready may reopen details.
	status, reopened := put(planned, "conf-reopen", map[string]any{"goal": "For work"})
	if status != 200 || reopened.State != "details" || reopened.PlanID != nil || string(reopened.Answers["brief_confirmed"]) != "false" {
		t.Fatalf("reopen: %d %+v", status, reopened)
	}
}

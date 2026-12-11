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

func TestBuilderGuideOwnershipAndExplicitNone(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	ctx := t.Context()
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-guide", 4), mail)
	if err != nil {
		t.Fatal(err)
	}
	engine := &planEngine{}
	service := courses.New(courses.Options{Pool: pool, PlanEngine: engine})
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
	token, other := login("guide@example.test"), login("other-guide@example.test")
	decode := func(raw []byte) courses.BuilderSession {
		var session courses.BuilderSession
		if err := json.Unmarshal(raw, &session); err != nil {
			t.Fatal(err, string(raw))
		}
		return session
	}
	status, raw := call(http.MethodPost, "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": "g-create"}, map[string]any{})
	session := decode(raw)
	if status != 201 {
		t.Fatal("create", status)
	}
	var owner string
	if err := pool.QueryRow(ctx, `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&owner); err != nil {
		t.Fatal(err)
	}
	const stranger = "cb090000-0000-4000-8000-0000000000aa"
	if _, err := pool.Exec(ctx, `INSERT INTO learners(id,display_name) VALUES($1::uuid,'Stranger')`, stranger); err != nil {
		t.Fatal(err)
	}
	const mine, theirs, gone = "cb090000-0000-4000-8000-000000000001", "cb090000-0000-4000-8000-000000000002", "cb090000-0000-4000-8000-000000000003"
	for id, learner := range map[string]string{mine: owner, theirs: stranger, gone: owner} {
		if _, err := pool.Exec(ctx, `INSERT INTO characters(id,learner_id,current_version) VALUES($1::uuid,$2::uuid,2)`, id, learner); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE characters SET deleted_at=now() WHERE id=$1::uuid`, gone); err != nil {
		t.Fatal(err)
	}
	n := 0
	choose := func(character any) {
		t.Helper()
		n++
		answers := map[string]any{"topic": "Astronomy", "goal": "Just for fun", "include_topics": "Planets", "duration": "1m", "days_per_week": 4, "lesson_length": "5", "lesson_styles": []string{"quiz"}, "character_id": character}
		status, raw := call(http.MethodPut, "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": fmt.Sprintf("g-put-%d", n), "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"answers": answers})
		if status != 200 {
			t.Fatal("put", status)
		}
		session = decode(raw)
	}
	confirm := func(tok string) (int, courses.BuilderSession) {
		t.Helper()
		n++
		status, raw := call(http.MethodPost, "/v1/builder-sessions/"+session.SessionID+"/confirm-details", tok, map[string]string{"Idempotency-Key": fmt.Sprintf("g-confirm-%d", n), "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{})
		return status, decode(raw)
	}

	// Someone else's, a deleted, or a malformed Character is refused and nothing is confirmed.
	for _, bad := range []any{theirs, gone, "not-a-uuid"} {
		choose(bad)
		if status, _ := confirm(token); status != 400 {
			t.Fatalf("confirmed unavailable character %v: %d", bad, status)
		}
	}
	if status, _ := confirm(other); status != 404 {
		t.Fatal("foreign session confirm", status)
	}
	// An owned Character confirms and its current version is pinned in the session.
	choose(mine)
	status, owned := confirm(token)
	if status != 200 || string(owned.Answers["character_id"]) != `"`+mine+`"` || string(owned.Answers["character_version"]) != "2" {
		t.Fatalf("owned: %d %+v", status, owned.Answers)
	}
	// Explicit none is plain narration: it confirms and pins nothing.
	session = owned
	choose(nil)
	status, none := confirm(token)
	if _, pinned := none.Answers["character_version"]; status != 200 || pinned || string(none.Answers["character_id"]) != "null" {
		t.Fatalf("none: %d %+v", status, none.Answers)
	}
	// Absent is not explicit none: a builder brief without a Character selection stays invalid.
	if _, err := pool.Exec(ctx, `UPDATE builder_sessions SET answers=answers-'character_id' WHERE id=$1::uuid`, session.SessionID); err != nil {
		t.Fatal(err)
	}
	status, raw = call(http.MethodGet, "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
	if status != 200 {
		t.Fatal("get", status)
	}
	session = decode(raw)
	if _, present := session.Answers["character_id"]; present {
		t.Fatal("character_id still present")
	}
	if status, _ = confirm(token); status != 400 {
		t.Fatal("absent character confirmed", status)
	}
}

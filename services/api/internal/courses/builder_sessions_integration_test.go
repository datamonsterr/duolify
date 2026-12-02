//go:build integration

package courses_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/accountstest"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/retention"
)

func TestBuilderSessionOwnershipConflictAndErasure(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-key", 5), mail)
	if err != nil {
		t.Fatal(err)
	}
	auth.ConfigureDeletionLedger(accountstest.NewDeletionLedger())
	service := courses.New(courses.Options{Pool: pool})
	server := httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, CourseBrief: service}, slog.New(slog.NewTextHandler(io.Discard, nil))))
	defer server.Close()
	call := func(method, path, token, key, match string, body any) (int, courses.BuilderSession) {
		t.Helper()
		raw, _ := json.Marshal(body)
		req, err := http.NewRequestWithContext(t.Context(), method, server.URL+path, bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Idempotency-Key", key)
		req.Header.Set("If-Match", match)
		response, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = response.Body.Close() }()
		var result courses.BuilderSession
		_ = json.NewDecoder(response.Body).Decode(&result)
		return response.StatusCode, result
	}
	post := func(url string, raw []byte) (*http.Response, error) {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, url, bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		return server.Client().Do(req)
	}
	login := func(email string) string {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"email": email, "age_confirmed": true})
		response, err := post(server.URL+"/v1/auth/code", raw)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
		raw, _ = json.Marshal(map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
		response, err = post(server.URL+"/v1/auth/verify", raw)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = response.Body.Close() }()
		var out struct {
			AccessToken string `json:"access_token"`
		}
		if json.NewDecoder(response.Body).Decode(&out) != nil || out.AccessToken == "" {
			t.Fatal("login failed")
		}
		return out.AccessToken
	}
	token, other := login("builder@example.test"), login("other-builder@example.test")
	status, created := call("POST", "/v1/builder-sessions", token, "create", "", map[string]any{})
	if status != 201 || created.Revision != 1 {
		t.Fatalf("create: %d %+v", status, created)
	}
	_, replay := call("POST", "/v1/builder-sessions", token, "create", "", map[string]any{})
	if replay.SessionID != created.SessionID {
		t.Fatal("creation replay duplicated session")
	}
	path := "/v1/builder-sessions/" + created.SessionID
	if status, _ := call("GET", path, other, "", "", nil); status != 404 {
		t.Fatal("foreign read", status)
	}
	input := map[string]any{"answers": map[string]any{"topic": "Stars", "focus": []string{"galaxies"}}}
	status, saved := call("PUT", path, token, "answer", `"1"`, input)
	if status != 200 || saved.Revision != 2 || saved.CheckpointRevisions["topic"] != 1 {
		t.Fatalf("save: %d %+v", status, saved)
	}
	status, stale := call("PUT", path, token, "stale", `"1"`, map[string]any{"answers": map[string]string{"topic": "stale"}})
	if status != 409 || string(stale.Answers["topic"]) != `"Stars"` || stale.Revision != 2 {
		t.Fatalf("stale overwrote head: %d %+v", status, stale)
	}
	status, replay = call("PUT", path, token, "answer", `"1"`, input)
	if status != 200 || replay.Revision != 2 {
		t.Fatal("idempotent replay failed", status)
	}
	if status, _ := call("PUT", path, token, "answer", `"1"`, map[string]any{"answers": map[string]string{"topic": "changed"}}); status != 409 {
		t.Fatal("reused key changed payload", status)
	}
	if status, _ := call("PUT", path, other, "foreign", `"2"`, input); status != 404 {
		t.Fatal("foreign write", status)
	}
	if status, _ := call("PUT", path, token, "authority", `"2"`, map[string]any{"state": "built", "answers": map[string]string{}}); status != 400 {
		t.Fatal("client set lifecycle state", status)
	}
	// A different API replica reads the canonical durable state, including ordered typed turns.
	var learner string
	if err := pool.QueryRow(t.Context(), `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, created.SessionID).Scan(&learner); err != nil {
		t.Fatal(err)
	}
	turn := courses.BuilderTurn{SchemaVersion: 1, SessionID: created.SessionID, SessionRevision: 3, TurnID: "turn-1", Blocks: []courses.BuilderBlock{{BlockID: "text-1", Type: "text.rich", PayloadVersion: 1, Payload: map[string]any{"markdown": "Saved checkpoint"}, Actions: []courses.BuilderAction{}}}}
	saved.State = "details"
	saved.Turns = append(saved.Turns, turn)
	advanced, err := service.CommitBuilderSession(t.Context(), learner, saved, 2, "server-turn", false)
	if err != nil {
		t.Fatal(err)
	}
	replica := courses.New(courses.Options{Pool: pool})
	resumed, err := replica.LoadBuilderSession(t.Context(), learner, created.SessionID)
	if err != nil || resumed.Stage != 2 || resumed.Revision != 3 || len(resumed.Turns) != 1 || resumed.Turns[0].TurnID != advanced.Turns[0].TurnID {
		t.Fatalf("resume: %+v %v", resumed, err)
	}
	// Worker checkpoints cannot extend the 30-day learner-idle expiry.
	if !resumed.ExpiresAt.Equal(*saved.ExpiresAt) {
		t.Fatal("worker extended expiry")
	}
	// Concurrent replicas compete for one revision. Exactly one can publish.
	var writers sync.WaitGroup
	results := make(chan int, 2)
	for _, key := range []string{"writer-a", "writer-b"} {
		writers.Go(func() {
			code, _ := call("PUT", path, token, key, `"3"`, map[string]any{"answers": map[string]string{"topic": key}})
			results <- code
		})
	}
	writers.Wait()
	close(results)
	wins, conflicts := 0, 0
	for code := range results {
		if code == 200 {
			wins++
		}
		if code == 409 {
			conflicts++
		}
	}
	if wins != 1 || conflicts != 1 {
		t.Fatal("concurrent writers", wins, conflicts)
	}
	resumed, err = replica.LoadBuilderSession(t.Context(), learner, created.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	course, _, prefix := seedGeneratedLesson(t, pool, learner, 0)
	if _, err = pool.Exec(t.Context(), `UPDATE courses SET deleted_at=NULL WHERE id=$1::uuid`, course); err != nil {
		t.Fatal(err)
	}
	planID, jobID, versionID := "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"
	for _, state := range []string{"planning", "plan_ready", "creating", "preview_generating", "preview_ready"} {
		next := resumed
		next.State = state
		next.PlanID = &planID
		next.PlanRevision = 2
		next.JobID = &jobID
		if state == "preview_generating" || state == "preview_ready" {
			next.CourseID = &course
		}
		if state == "preview_ready" {
			next.SelectedPreviewVersionID = &versionID
		}
		resumed, err = service.CommitBuilderSession(t.Context(), learner, next, resumed.Revision, "transition-"+state, false)
		if err != nil {
			t.Fatal(state, err)
		}
	}
	resumed, err = replica.LoadBuilderSession(t.Context(), learner, created.SessionID)
	if err != nil || resumed.Stage != 4 || resumed.PlanRevision != 2 || *resumed.SelectedPreviewVersionID != versionID || *resumed.CourseID != course || *resumed.JobID != jobID || *resumed.PlanID != planID {
		t.Fatalf("stage 4 references lost: %+v %v", resumed, err)
	}
	// Owner exports include every persistent session row and ordered turn payload.
	req, err := http.NewRequestWithContext(t.Context(), "GET", server.URL+"/v1/me/data-export", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	response, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var exported struct {
		Tables map[string]json.RawMessage `json:"tables"`
	}
	err = json.NewDecoder(response.Body).Decode(&exported)
	_ = response.Body.Close()
	if err != nil || response.StatusCode != 200 {
		t.Fatal("export", response.StatusCode, err)
	}
	for _, table := range []string{"builder_sessions", "builder_session_turns", "builder_session_operations"} {
		if len(exported.Tables[table]) < 3 {
			t.Fatal("missing export", table)
		}
	}
	if _, err := pool.Exec(t.Context(), `UPDATE builder_sessions SET expires_at=now()-interval '1 day' WHERE id=$1::uuid`, created.SessionID); err != nil {
		t.Fatal(err)
	}
	if status, _ := call("GET", path, token, "", "", nil); status != 404 {
		t.Fatal("expired read", status)
	}
	if _, err := service.CommitBuilderSession(t.Context(), learner, resumed, resumed.Revision, "late-worker", false); err == nil {
		t.Fatal("expired worker published")
	}
	if _, err := retention.New(pool, retention.Config{}, nil).PurgeExpiredRows(t.Context()); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM builder_session_turns WHERE session_id=$1::uuid`, created.SessionID).Scan(&count); err != nil || count != 0 {
		t.Fatal("expiry kept transcript", count, err)
	}
	objects := &fakeObjects{keys: []string{prefix + "manifest.json", prefix + "slide.html"}}
	if n, err := courses.New(courses.Options{Pool: pool, Objects: objects}).SweepPurgedObjects(t.Context(), time.Now().Add(time.Second)); err != nil || n != 1 || len(objects.deleted) != 2 {
		t.Fatal("expired objects not purged immediately", n, err, objects.deleted)
	}
	var exists bool
	if err := pool.QueryRow(t.Context(), `SELECT EXISTS(SELECT 1 FROM courses WHERE id=$1::uuid)`, course).Scan(&exists); err != nil || exists {
		t.Fatal("expired course survived", err)
	}
	// Account erasure cascades session state and idempotent response snapshots.
	status, created = call("POST", "/v1/builder-sessions", token, "erase-me", "", map[string]any{})
	if status != 201 {
		t.Fatal(status)
	}
	if status, _ = call("PUT", "/v1/builder-sessions/"+created.SessionID, token, "erase-answer", `"1"`, input); status != 200 {
		t.Fatal(status)
	}
	if status, _ = call("POST", "/v1/me/deletion-request", token, "", "", map[string]string{"confirmation": "DELETE"}); status != 200 {
		t.Fatal("account deletion", status)
	}
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM builder_sessions WHERE id=$1::uuid`, created.SessionID).Scan(&count); err != nil || count != 0 {
		t.Fatal("erasure kept session", count, err)
	}
}

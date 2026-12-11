//go:build integration

package courses_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
	"github.com/datamonsterr/duolify/services/api/internal/worker"
	"google.golang.org/protobuf/proto"
)

// revisingLessons adds the Engine's ReviseLesson to the scripted Lesson engine: one visible change
// per chip, nothing else, so a test can name exactly what a revision produced.
type revisingLessons struct {
	*scriptedLessons
	mu       sync.Mutex
	calls    int
	fail     bool
	same     bool
	requests []*enginev1.ReviseLessonRequest
}

func (e *revisingLessons) ReviseLesson(ctx context.Context, r *enginev1.ReviseLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	e.mu.Lock()
	e.calls++
	fail, same := e.fail, e.same
	e.requests = append(e.requests, r)
	e.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if fail {
		return nil, nil, errors.New("all providers failed")
	}
	next, _ := proto.Clone(r.GetBase()).(*enginev1.Lesson)
	if next == nil || len(next.Slides) == 0 {
		return nil, nil, errors.New("base lesson missing")
	}
	next.VariantPool = []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
		{QuestionId: "v1", TopicId: "eclipse", VariantOf: "q1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
	}}}
	if same {
		return next, nil, nil
	}
	for _, chip := range r.GetChips() {
		switch chip {
		case "short":
			next.Slides[0].Narration = "Shadows."
		case "ex":
			next.Slides = append(next.Slides, &enginev1.Slide{SlideId: fmt.Sprintf("ex%d", len(next.Slides)), Html: `<div id="root"><p>For example, a solar eclipse.</p></div>`, DurationMs: 3000, Narration: "For example.", TopicIds: []string{"eclipse"}})
		case "voice":
			next.Slides[0].Narration = "Here is a warm look at how shadows line up."
		}
	}
	if len(r.GetChips()) == 0 {
		next.Slides[0].Narration = "Updated by feedback."
	}
	return next, []*enginev1.Usage{{Provider: "mock", Model: "mock-lesson", Attempt: 1, Delivered: true, InputTokens: 10, OutputTokens: 10}}, nil
}

func (e *revisingLessons) count() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.calls
}

func TestBuilderRevisionIdempotencyAndBaseConflict(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	if err := worker.Migrate(t.Context(), pool, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-revise", 3), mail)
	if err != nil {
		t.Fatal(err)
	}
	plans := &planEngine{}
	lessons := &revisingLessons{scriptedLessons: &scriptedLessons{}}
	objects := &previewObjects{values: map[string][]byte{}}
	service := courses.New(courses.Options{Pool: pool, Objects: objects, PlanEngine: plans, LessonEngine: lessons, AssetOrigin: "https://assets.example.test", Environment: "test"})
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
		call("POST", "/v1/auth/code", "", nil, map[string]any{"email": email, "age_confirmed": true})
		_, raw := call("POST", "/v1/auth/verify", "", nil, map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
		var out struct {
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(raw, &out) != nil || out.AccessToken == "" {
			t.Fatal("login failed")
		}
		return out.AccessToken
	}
	token, other := login("reviser@example.test"), login("other-reviser@example.test")
	count := func(query string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(t.Context(), query, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	get := func(sessionID string) courses.BuilderSession {
		t.Helper()
		status, raw := call("GET", "/v1/builder-sessions/"+sessionID, token, nil, nil)
		var out courses.BuilderSession
		if status != 200 || json.Unmarshal(raw, &out) != nil {
			t.Fatal("get session", status, string(raw))
		}
		return out
	}

	// A session with v1 ready.
	var learner string
	status, raw := call("POST", "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": "rv"}, map[string]any{})
	var session courses.BuilderSession
	if status != 201 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("create session", status)
	}
	answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Moon phases", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "2w", "days_per_week": 1, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": true}
	if status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": "rv-answers", "If-Match": `"1"`}, map[string]any{"answers": answers}); status != 200 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("answers", status, string(raw))
	}
	if err := pool.QueryRow(t.Context(), `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&learner); err != nil {
		t.Fatal(err)
	}
	session.State = "details"
	if session, err = service.CommitBuilderSession(t.Context(), learner, session, session.Revision, "rv-details", true); err != nil {
		t.Fatal(err)
	}
	if status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/plan", token, map[string]string{"Idempotency-Key": "rv-plan", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{}); status != 200 || json.Unmarshal(raw, &session) != nil || session.State != "plan_ready" {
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
	if status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/create", token, map[string]string{"Idempotency-Key": "rv-create", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"action_id": createAction, "plan_id": *session.PlanID, "plan_revision": session.PlanRevision}); status != 200 {
		t.Fatal("create", status, string(raw))
	}
	var job string
	if err := pool.QueryRow(t.Context(), `SELECT id::text FROM builder_creations WHERE session_id=$1::uuid`, session.SessionID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	if err := service.RunBuilderCreation(t.Context(), job, false); err != nil {
		t.Fatal(err)
	}
	ready := get(session.SessionID)
	if ready.State != "preview_ready" || ready.SelectedPreviewVersionID == nil || ready.HeadPreviewVersionID == nil || *ready.HeadPreviewVersionID != *ready.SelectedPreviewVersionID {
		t.Fatalf("v1 not ready: %+v", ready)
	}
	v1 := *ready.HeadPreviewVersionID
	readPreview := func(version string) string {
		t.Helper()
		status, raw := call("GET", "/v1/builder-sessions/"+session.SessionID+"/previews/"+version, token, nil, nil)
		if status != 200 {
			t.Fatal("preview read", status, string(raw))
		}
		return string(raw)
	}
	v1Bytes := readPreview(v1)
	var v1Manifest []byte
	var v1Key string
	if err := pool.QueryRow(t.Context(), `SELECT manifest_key FROM builder_preview_versions WHERE id=$1::uuid`, v1).Scan(&v1Key); err != nil {
		t.Fatal(err)
	}
	v1Manifest = append(v1Manifest, objects.values[v1Key]...)
	v1Row := ""
	if err := pool.QueryRow(t.Context(), `SELECT to_jsonb(v)::text FROM builder_preview_versions v WHERE id=$1::uuid`, v1).Scan(&v1Row); err != nil {
		t.Fatal(err)
	}

	action := func(s courses.BuilderSession, kind string) courses.BuilderAction {
		t.Helper()
		for i := len(s.Turns) - 1; i >= 0; i-- {
			for _, b := range s.Turns[i].Blocks {
				for _, a := range b.Actions {
					if a.Kind == kind {
						return a
					}
				}
			}
		}
		t.Fatal("no action", kind)
		return courses.BuilderAction{}
	}
	type feedback struct {
		Chips []string `json:"chips"`
		Text  string   `json:"text"`
	}
	revise := func(tok, key string, revision int32, actionID, base string, fb feedback) (int, courses.BuilderSession) {
		t.Helper()
		status, raw := call("POST", "/v1/builder-sessions/"+session.SessionID+"/revisions", tok, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, revision)}, map[string]any{"action_id": actionID, "base_version_id": base, "feedback": fb})
		var out courses.BuilderSession
		_ = json.Unmarshal(raw, &out)
		return status, out
	}
	reviseV1 := action(ready, "request_revision")
	if len(reviseV1.TargetIDs) != 1 || reviseV1.TargetIDs[0] != v1 {
		t.Fatalf("v1 revise action: %+v", reviseV1)
	}

	// Bad requests do nothing: unknown chip, empty, foreign owner, unknown action, stale session revision.
	for name, c := range map[string]struct {
		tok    string
		key    string
		rev    int32
		action string
		fb     feedback
		want   int
	}{
		"unknown chip":   {token, "bad-1", ready.Revision, reviseV1.ActionID, feedback{Chips: []string{"loud"}}, 400},
		"empty feedback": {token, "bad-2", ready.Revision, reviseV1.ActionID, feedback{}, 400},
		"unknown action": {token, "bad-3", ready.Revision, "action-unknown", feedback{Chips: []string{"short"}}, 400},
		"foreign owner":  {other, "bad-4", ready.Revision, reviseV1.ActionID, feedback{Chips: []string{"short"}}, 404},
		"stale revision": {token, "bad-5", ready.Revision - 1, reviseV1.ActionID, feedback{Chips: []string{"short"}}, 409},
	} {
		if status, _ := revise(c.tok, c.key, c.rev, c.action, v1, c.fb); status != c.want {
			t.Fatalf("%s: got %d want %d", name, status, c.want)
		}
	}
	if count(`SELECT count(*) FROM builder_revisions`) != 0 || lessons.count() != 0 {
		t.Fatal("rejected requests did work")
	}

	// A valid request starts one job, publishes progress and reserves nothing yet; replays and
	// concurrent duplicates never make a second job.
	chips := feedback{Chips: []string{"short", "voice"}, Text: "Keep it friendly."}
	status, started := revise(token, "rev-1", ready.Revision, reviseV1.ActionID, v1, chips)
	if status != 200 || started.State != "revising" || started.JobID == nil {
		t.Fatalf("revise: %d %+v", status, started)
	}
	progress := started.Turns[len(started.Turns)-1].Blocks[0]
	if progress.Type != "progress.live" || progress.Payload["step_id"] != "revise_lesson" || progress.Actions[0].Kind != "stop_job" {
		t.Fatalf("progress: %+v", progress)
	}
	if started.SelectedPreviewVersionID == nil || *started.SelectedPreviewVersionID != v1 || *started.HeadPreviewVersionID != v1 {
		t.Fatal("head or selection moved while revising")
	}
	if status, replay := revise(token, "rev-1", ready.Revision, reviseV1.ActionID, v1, chips); status != 200 || replay.Revision != started.Revision {
		t.Fatalf("replay: %d %+v", status, replay)
	}
	// The same key with a different request conflicts instead of replaying.
	if status, _ := revise(token, "rev-1", ready.Revision, reviseV1.ActionID, v1, feedback{Chips: []string{"ex"}}); status != 409 {
		t.Fatalf("key reuse with another body: %d", status)
	}
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			revise(token, "rev-1", ready.Revision, reviseV1.ActionID, v1, chips)
		}()
	}
	wg.Wait()
	// A different key while one revision runs is a conflict, never a second job.
	if status, _ := revise(token, "rev-2", started.Revision, reviseV1.ActionID, v1, feedback{Chips: []string{"ex"}}); status != 409 {
		t.Fatalf("second concurrent revision: %d", status)
	}
	if count(`SELECT count(*) FROM builder_revisions WHERE session_id=$1::uuid`, session.SessionID) != 1 || count(`SELECT count(*) FROM river_job WHERE kind='builder_revision'`) != 1 || lessons.count() != 0 {
		t.Fatal("duplicates made more than one job or called the provider early")
	}

	// The worker calls the provider once under one revision reservation and appends v2 with a diff.
	if err := service.RunBuilderRevision(t.Context(), *started.JobID, false); err != nil {
		t.Fatal(err)
	}
	if err := service.RunBuilderRevision(t.Context(), *started.JobID, false); err != nil {
		t.Fatal("finished job is not a no-op", err)
	}
	if lessons.count() != 1 || count(`SELECT count(*) FROM builder_limit_reservations WHERE learner_id=$1::uuid AND kind='revision'`, learner) != 1 {
		t.Fatalf("provider calls=%d", lessons.count())
	}
	req := lessons.requests[0]
	if req.GetBase() == nil || len(req.GetBase().GetVariantPool()) != 0 || strings.Join(req.GetChips(), ",") != "short,voice" || req.GetFeedback() != "Keep it friendly." || req.GetLimits().GetProvider() != "" || req.GetLimits().GetMaxCostNanos() == 0 {
		t.Fatalf("engine request: %+v", req)
	}
	v2s := get(session.SessionID)
	if v2s.State != "preview_ready" || v2s.HeadPreviewVersionID == nil || *v2s.HeadPreviewVersionID == v1 || *v2s.SelectedPreviewVersionID != *v2s.HeadPreviewVersionID {
		t.Fatalf("after v2: %+v", v2s)
	}
	v2 := *v2s.HeadPreviewVersionID
	last := v2s.Turns[len(v2s.Turns)-1]
	if len(last.Blocks) != 2 || last.Blocks[0].Type != "preview.diff" || last.Blocks[1].Type != "preview.lesson" || last.Blocks[0].Payload["base_version_id"] != v1 || last.Blocks[0].Payload["version_id"] != v2 || last.Blocks[1].Payload["version_number"] != float64(2) {
		t.Fatalf("v2 turn: %+v", last)
	}
	if err := courses.ValidateBuilderTurn(&last); err != nil {
		t.Fatal(err)
	}
	changes := last.Blocks[0].Payload["changes"].([]any)
	if len(changes) != 1 || changes[0].(map[string]any)["kind"] != "changed" {
		t.Fatalf("diff changes: %v", changes)
	}
	// Earlier decks never change: bytes, manifest object and row are identical; v1 still plays.
	var rowAfter string
	_ = pool.QueryRow(t.Context(), `SELECT to_jsonb(v)::text FROM builder_preview_versions v WHERE id=$1::uuid`, v1).Scan(&rowAfter)
	if readPreview(v1) != v1Bytes || !bytes.Equal(objects.values[v1Key], v1Manifest) || rowAfter != v1Row {
		t.Fatal("v1 changed after revision")
	}
	if got := readPreview(v2); !strings.Contains(got, "warm look") || strings.Contains(got, "answer_index") || !strings.Contains(got, `"base_version_id":"`+v1+`"`) {
		t.Fatalf("v2 preview: %s", got)
	}
	if _, err := pool.Exec(t.Context(), `UPDATE builder_preview_versions SET diff='[]'::jsonb WHERE id=$1::uuid`, v2); err == nil {
		t.Fatal("v2 diff was rewritten")
	}
	// Free: no quote, reservation, ledger entry or lesson job; the original response replays after completion.
	if count(`SELECT (SELECT count(*) FROM credit_entries WHERE learner_id=$1::uuid)+(SELECT count(*) FROM pricing_quotes WHERE learner_id=$1::uuid)+(SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid)+(SELECT count(*) FROM lesson_generations WHERE learner_id=$1::uuid)`, learner) != 0 {
		t.Fatal("revision touched credits")
	}
	if status, replay := revise(token, "rev-1", ready.Revision, reviseV1.ActionID, v1, chips); status != 200 || replay.Revision != started.Revision || count(`SELECT count(*) FROM builder_preview_versions WHERE session_id=$1::uuid`, session.SessionID) != 2 {
		t.Fatalf("replay after completion: %d", status)
	}

	// A stale base (v1 is no longer the head) conflicts with the canonical head and does nothing.
	status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/revisions", token, map[string]string{"Idempotency-Key": "stale-1", "If-Match": fmt.Sprintf(`"%d"`, v2s.Revision)}, map[string]any{"action_id": reviseV1.ActionID, "base_version_id": v1, "feedback": feedback{Chips: []string{"ex"}}})
	var conflict courses.BuilderSession
	if status != 409 || json.Unmarshal(raw, &conflict) != nil || conflict.HeadPreviewVersionID == nil || *conflict.HeadPreviewVersionID != v2 || conflict.Revision != v2s.Revision {
		t.Fatalf("stale base: %d %s", status, raw)
	}
	if count(`SELECT count(*) FROM builder_revisions WHERE session_id=$1::uuid`, session.SessionID) != 1 || lessons.count() != 1 {
		t.Fatal("stale base did work")
	}

	// v3 from v2 with an example slide; v1 and v2 stay byte-identical.
	v2Bytes := readPreview(v2)
	reviseV2 := action(v2s, "request_revision")
	status, started3 := revise(token, "rev-3", v2s.Revision, reviseV2.ActionID, v2, feedback{Chips: []string{"ex"}})
	if status != 200 {
		t.Fatal("revise v3", status)
	}
	if err := service.RunBuilderRevision(t.Context(), *started3.JobID, false); err != nil {
		t.Fatal(err)
	}
	v3s := get(session.SessionID)
	v3 := *v3s.HeadPreviewVersionID
	diff3 := v3s.Turns[len(v3s.Turns)-1].Blocks[0].Payload["changes"].([]any)
	kinds := map[string]bool{}
	for _, c := range diff3 {
		kinds[c.(map[string]any)["kind"].(string)] = true
	}
	if v3 == v2 || !kinds["added"] || !kinds["kept"] || v3s.Turns[len(v3s.Turns)-1].Blocks[0].Payload["base_version_id"] != v2 {
		t.Fatalf("v3 diff: %v", diff3)
	}
	if readPreview(v1) != v1Bytes || readPreview(v2) != v2Bytes {
		t.Fatal("earlier versions changed after v3")
	}

	// Any current-plan version stays selectable; list shows chain, head and selection; strangers cannot select.
	chooseVersion := func(tok, key string, revision int32, version string) (int, courses.BuilderSession) {
		t.Helper()
		status, raw := call("PUT", "/v1/builder-sessions/"+session.SessionID+"/selection", tok, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, revision)}, map[string]any{"version_id": version})
		var out courses.BuilderSession
		_ = json.Unmarshal(raw, &out)
		return status, out
	}
	if status, _ := chooseVersion(other, "sel-x", v3s.Revision, v1); status != 404 {
		t.Fatal("foreign select", status)
	}
	if status, _ := chooseVersion(token, "sel-0", v3s.Revision, "33333333-3333-4333-8333-333333333333"); status != 400 {
		t.Fatal("unknown version selected", status)
	}
	if status, _ := chooseVersion(token, "sel-stale", v3s.Revision-1, v1); status != 409 {
		t.Fatal("stale selection", status)
	}
	status, picked := chooseVersion(token, "sel-1", v3s.Revision, v1)
	if status != 200 || picked.SelectedPreviewVersionID == nil || *picked.SelectedPreviewVersionID != v1 || *picked.HeadPreviewVersionID != v3 || picked.Revision != v3s.Revision+1 {
		t.Fatalf("select v1: %d %+v", status, picked)
	}
	if _, replay := chooseVersion(token, "sel-1", v3s.Revision, v1); replay.Revision != picked.Revision {
		t.Fatal("selection replay moved the session")
	}
	status, raw = call("GET", "/v1/builder-sessions/"+session.SessionID+"/previews", token, nil, nil)
	var list struct {
		HeadVersionID     string `json:"head_version_id"`
		SelectedVersionID string `json:"selected_version_id"`
		Versions          []struct {
			VersionID     string  `json:"version_id"`
			VersionNumber int     `json:"version_number"`
			BaseVersionID *string `json:"base_version_id"`
			Stale         bool    `json:"stale"`
		} `json:"versions"`
	}
	if status != 200 || json.Unmarshal(raw, &list) != nil || len(list.Versions) != 3 || list.HeadVersionID != v3 || list.SelectedVersionID != v1 ||
		list.Versions[0].BaseVersionID != nil || *list.Versions[1].BaseVersionID != v1 || *list.Versions[2].BaseVersionID != v2 || list.Versions[2].Stale || strings.Contains(string(raw), "answer_index") {
		t.Fatalf("version list: %d %s", status, raw)
	}
	if status, _ = call("GET", "/v1/builder-sessions/"+session.SessionID+"/previews", other, nil, nil); status != 404 {
		t.Fatal("foreign list", status)
	}

	// A failed revision keeps the head and the selection, charges nothing and offers a free retry.
	lessons.fail = true
	reviseV3 := action(v3s, "request_revision")
	status, started4 := revise(token, "rev-4", picked.Revision, reviseV3.ActionID, v3, feedback{Chips: []string{"short"}})
	if status != 200 {
		t.Fatal("revise v4", status)
	}
	if err := service.RunBuilderRevision(t.Context(), *started4.JobID, false); err != nil {
		t.Fatal(err)
	}
	broken := get(session.SessionID)
	errBlock := broken.Turns[len(broken.Turns)-1].Blocks[0]
	if broken.State != "preview_ready" || *broken.HeadPreviewVersionID != v3 || *broken.SelectedPreviewVersionID != v1 || errBlock.Type != "status.error" || errBlock.Payload["reason_code"] != "unavailable" || errBlock.Payload["retry_action_id"] == nil || strings.Contains(string(raw), "all providers failed") {
		t.Fatalf("failed revision: %+v", broken)
	}
	if count(`SELECT count(*) FROM builder_preview_versions WHERE session_id=$1::uuid`, session.SessionID) != 3 || readPreview(v1) != v1Bytes {
		t.Fatal("failed revision changed versions")
	}
	lessons.fail = false
	retry := func(s courses.BuilderSession, key, actionID, job string) (int, courses.BuilderSession) {
		t.Helper()
		status, raw := call("POST", "/v1/builder-sessions/"+session.SessionID+"/retry", token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, s.Revision)}, map[string]any{"action_id": actionID, "job_id": job})
		var out courses.BuilderSession
		_ = json.Unmarshal(raw, &out)
		return status, out
	}
	if status, _ = retry(broken, "rt-bad", "action-unknown", *started4.JobID); status != 400 {
		t.Fatal("unknown retry action", status)
	}
	status, retried := retry(broken, "rt-1", errBlock.Actions[0].ActionID, *started4.JobID)
	if status != 200 || retried.State != "revising" {
		t.Fatalf("retry: %d %+v", status, retried)
	}
	if err := service.RunBuilderRevision(t.Context(), *started4.JobID, false); err != nil {
		t.Fatal(err)
	}
	v4s := get(session.SessionID)
	if v4s.State != "preview_ready" || *v4s.HeadPreviewVersionID == v3 || count(`SELECT count(*) FROM builder_preview_versions WHERE session_id=$1::uuid`, session.SessionID) != 4 {
		t.Fatalf("retry result: %+v", v4s)
	}
	// Every provider ask took exactly one bounded revision reservation (fail, retry, and the earlier two).
	if lessons.count() != 4 || count(`SELECT count(*) FROM builder_limit_reservations WHERE learner_id=$1::uuid AND kind='revision'`, learner) != 4 {
		t.Fatalf("calls=%d", lessons.count())
	}

	// A revision that changes nothing never becomes a version.
	lessons.same = true
	reviseV4 := action(v4s, "request_revision")
	status, started5 := revise(token, "rev-5", v4s.Revision, reviseV4.ActionID, *v4s.HeadPreviewVersionID, feedback{Text: "No real change"})
	if status != 200 {
		t.Fatal("revise v5", status)
	}
	if err := service.RunBuilderRevision(t.Context(), *started5.JobID, false); err != nil {
		t.Fatal(err)
	}
	same := get(session.SessionID)
	if same.State != "preview_ready" || *same.HeadPreviewVersionID != *v4s.HeadPreviewVersionID || same.Turns[len(same.Turns)-1].Blocks[0].Payload["reason_code"] != "invalid_response" {
		t.Fatalf("no-change revision: %+v", same)
	}

	// Erasing the session removes every revision row and version.
	if _, err := pool.Exec(t.Context(), `DELETE FROM builder_sessions WHERE id=$1::uuid`, session.SessionID); err != nil {
		t.Fatal(err)
	}
	if count(`SELECT (SELECT count(*) FROM builder_revisions)+(SELECT count(*) FROM builder_preview_versions)`) != 0 {
		t.Fatal("session deletion left revision data")
	}
}

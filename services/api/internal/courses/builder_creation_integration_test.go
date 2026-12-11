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
)

// scriptedLessons is the Lesson engine: a valid Lesson unless a mode says otherwise. onCall runs
// first and may simulate a worker shutdown by cancelling the job's context.
type scriptedLessons struct {
	mu     sync.Mutex
	calls  int
	fail   bool
	onCall func()
	limits []*enginev1.UsageLimits
	// lengths records each request's lesson length (LQ-3).
	lengths []string
}

func (e *scriptedLessons) GenerateLesson(ctx context.Context, r *enginev1.GenerateLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	e.mu.Lock()
	e.calls++
	hook, fail := e.onCall, e.fail
	e.limits = append(e.limits, r.GetLimits())
	e.lengths = append(e.lengths, r.GetLessonLength())
	e.mu.Unlock()
	if hook != nil {
		hook()
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if fail {
		return nil, nil, errors.New("all providers failed")
	}
	if r.GetLesson().GetLessonId() == "" || len(r.GetOutline().GetUnits()) == 0 {
		return nil, nil, errors.New("incomplete request")
	}
	return &enginev1.Lesson{
		Slides: []*enginev1.Slide{{SlideId: "s1", Html: `<div id="root"><h1>Eclipses</h1></div>`, DurationMs: 3000, Narration: "Shadows line up.", TopicIds: []string{"eclipse"}}},
		Test:   []*enginev1.Question{{QuestionId: "q1", TopicId: "eclipse", Prompt: "What lines up?", Choices: []string{"Shadows", "Clouds"}, AnswerIndex: 0, Explanation: "Shadows line up."}},
		VariantPool: []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
			{QuestionId: "v1", TopicId: "eclipse", VariantOf: "q1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
		}}},
	}, []*enginev1.Usage{{Provider: "mock", Model: "mock-lesson", Attempt: 1, Delivered: true, InputTokens: 10, OutputTokens: 10}}, nil
}

// ReviseLesson is not scripted here: revisions are covered by revisingLessons.
func (e *scriptedLessons) ReviseLesson(context.Context, *enginev1.ReviseLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	return nil, nil, errors.New("revisions are not scripted")
}

func (e *scriptedLessons) count() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.calls
}

// previewObjects is a write-once object store whose writes can be made to fail.
type previewObjects struct {
	mu      sync.Mutex
	values  map[string][]byte
	failPut int
}

func (o *previewObjects) Put(_ context.Context, key string, value []byte) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.failPut > 0 {
		o.failPut--
		return errors.New("object store unavailable")
	}
	if old, ok := o.values[key]; ok && !bytes.Equal(old, value) {
		return errors.New("object rewritten")
	}
	o.values[key] = value
	return nil
}

func (o *previewObjects) PurgePrefix(_ context.Context, prefix string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	for key := range o.values {
		if strings.HasPrefix(key, prefix) {
			delete(o.values, key)
		}
	}
	return nil
}

func TestBuilderCreateOnceAndResumePreview(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	if err := worker.Migrate(t.Context(), pool, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-create", 3), mail)
	if err != nil {
		t.Fatal(err)
	}
	plans, lessons := &planEngine{}, &scriptedLessons{}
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
	token, other := login("creator@example.test"), login("other-creator@example.test")
	var learner string
	readySession := func(key string) courses.BuilderSession {
		t.Helper()
		status, raw := call("POST", "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": key}, map[string]any{})
		var session courses.BuilderSession
		if status != 201 || json.Unmarshal(raw, &session) != nil {
			t.Fatal("create session", status)
		}
		answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Moon phases", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "2w", "days_per_week": 1, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": true}
		status, raw = call("PUT", "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": key + "-answers", "If-Match": `"1"`}, map[string]any{"answers": answers})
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
		status, raw = call("POST", "/v1/builder-sessions/"+session.SessionID+"/plan", token, map[string]string{"Idempotency-Key": key + "-plan", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{})
		var ready courses.BuilderSession
		if status != 200 || json.Unmarshal(raw, &ready) != nil || ready.State != "plan_ready" {
			t.Fatal("plan", status, string(raw))
		}
		return ready
	}
	create := func(session courses.BuilderSession, tok, key, action string, revision int32) (int, courses.BuilderSession) {
		t.Helper()
		status, raw := call("POST", "/v1/builder-sessions/"+session.SessionID+"/create", tok, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, revision)}, map[string]any{"action_id": action, "plan_id": *session.PlanID, "plan_revision": session.PlanRevision})
		var out courses.BuilderSession
		_ = json.Unmarshal(raw, &out)
		return status, out
	}
	createAction := func(session courses.BuilderSession) string {
		for _, b := range session.Turns[len(session.Turns)-1].Blocks {
			for _, a := range b.Actions {
				if a.Kind == "create_course" {
					return a.ActionID
				}
			}
		}
		t.Fatal("no create_course action")
		return ""
	}
	count := func(query string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(t.Context(), query, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	ready := readySession("create-a")
	// Plan steps are the design's five; Create is now, nothing is saved yet.
	steps := ready.Turns[len(ready.Turns)-1].Blocks[0].Payload["steps"].([]any)
	if len(steps) != 5 || steps[0].(map[string]any)["id"] != "plan" || steps[4].(map[string]any)["id"] != "build" {
		t.Fatalf("plan steps: %v", steps)
	}
	action := createAction(ready)
	if status, _ := create(ready, token, "c-wrong", "action-unknown", ready.Revision); status != 400 {
		t.Fatal("unknown action accepted", status)
	}
	if status, _ := create(ready, other, "c-foreign", action, ready.Revision); status != 404 {
		t.Fatal("foreign create", status)
	}
	if status, _ := create(ready, token, "c-stale", action, ready.Revision-1); status != 409 || count(`SELECT count(*) FROM builder_creations`) != 0 {
		t.Fatal("stale create did work", status)
	}

	status, started := create(ready, token, "c-1", action, ready.Revision)
	if status != 200 || started.State != "creating" || started.JobID == nil || started.CourseID != nil {
		t.Fatalf("create: %d %+v", status, started)
	}
	progress := started.Turns[len(started.Turns)-1].Blocks[0]
	if progress.Type != "progress.live" || progress.Payload["step_id"] != "create_course" || progress.Payload["completed_count"] != float64(0) || progress.Payload["can_stop"] != true || progress.Actions[0].Kind != "stop_job" {
		t.Fatalf("progress: %+v", progress)
	}
	// Duplicates: the same key replays, the same action under a new key is a duplicate, never a second job.
	if status, replay := create(ready, token, "c-1", action, ready.Revision); status != 200 || replay.Revision != started.Revision {
		t.Fatalf("replay: %d %+v", status, replay)
	}
	if status, dup := create(ready, token, "c-2", action, started.Revision); status != 200 || dup.JobID == nil || *dup.JobID != *started.JobID {
		t.Fatalf("duplicate: %d %+v", status, dup)
	}
	if count(`SELECT count(*) FROM builder_creations WHERE session_id=$1::uuid`, ready.SessionID) != 1 || count(`SELECT count(*) FROM river_job WHERE kind='builder_creation'`) != 1 || count(`SELECT count(*) FROM courses WHERE learner_id=$1::uuid`, learner) != 0 {
		t.Fatal("duplicate create made more than one job or any course early")
	}

	// A worker shutdown during the provider call resumes: the Course is saved once, the call is retried
	// under the same free-limit reservation, nothing is published and nothing is lost.
	ctx, cancel := context.WithCancel(t.Context())
	lessons.onCall = cancel
	if err := service.RunBuilderCreation(ctx, *started.JobID, false); err == nil {
		t.Fatal("interrupted run reported success")
	}
	lessons.onCall = nil
	if count(`SELECT count(*) FROM courses WHERE learner_id=$1::uuid`, learner) != 1 || count(`SELECT count(*) FROM builder_preview_versions`) != 0 {
		t.Fatal("interrupted run state")
	}
	// The next run produces a valid Lesson but object storage is down: the Lesson is stored validated.
	objects.failPut = 1
	if err := service.RunBuilderCreation(t.Context(), *started.JobID, false); err == nil {
		t.Fatal("storage outage reported success")
	}
	if state := ""; pool.QueryRow(t.Context(), `SELECT state FROM builder_creations WHERE id=$1::uuid`, *started.JobID).Scan(&state) != nil || state != "validated" || lessons.count() != 2 {
		t.Fatalf("validated checkpoint missing: %s calls=%d", state, lessons.count())
	}
	// Restart again: no second provider call, no second Course, one version.
	if err := service.RunBuilderCreation(t.Context(), *started.JobID, false); err != nil {
		t.Fatal(err)
	}
	if err := service.RunBuilderCreation(t.Context(), *started.JobID, false); err != nil {
		t.Fatal("finished job is not a no-op", err)
	}
	if lessons.count() != 2 || count(`SELECT count(*) FROM courses WHERE learner_id=$1::uuid`, learner) != 1 || count(`SELECT count(*) FROM builder_preview_versions WHERE session_id=$1::uuid`, ready.SessionID) != 1 {
		t.Fatalf("resume duplicated work: calls=%d", lessons.count())
	}
	if count(`SELECT count(*) FROM builder_limit_reservations WHERE learner_id=$1::uuid AND kind='preview'`, learner) != 1 {
		t.Fatal("restarts consumed free-limit capacity again")
	}
	// Free: nothing was quoted, reserved or posted; no remaining-lesson job exists and every stub stays locked.
	if count(`SELECT (SELECT count(*) FROM credit_entries WHERE learner_id=$1::uuid)+(SELECT count(*) FROM pricing_quotes WHERE learner_id=$1::uuid)+(SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid)+(SELECT count(*) FROM lesson_generations WHERE learner_id=$1::uuid)`, learner) != 0 ||
		count(`SELECT count(*) FROM river_job WHERE kind='lesson_generation'`) != 0 ||
		count(`SELECT count(*) FROM course_lesson_stubs WHERE learner_id=$1::uuid AND status<>'locked'`, learner) != 0 ||
		count(`SELECT count(*) FROM course_enrollments WHERE learner_id=$1::uuid`, learner) != 1 {
		t.Fatal("creation touched credits, started lesson jobs or left stubs unlocked")
	}
	// LQ-3: the brief's 5-minute answer seeds a short Course, and Lesson 1 is written at that length.
	var courseLength string
	if err := pool.QueryRow(t.Context(), `SELECT lesson_length FROM courses WHERE learner_id=$1::uuid`, learner).Scan(&courseLength); err != nil || courseLength != "short" {
		t.Fatalf("builder Course lesson length: %q %v", courseLength, err)
	}
	for _, length := range lessons.lengths {
		if length != "short" {
			t.Fatalf("preview request lesson length: %v", lessons.lengths)
		}
	}
	if lim := lessons.limits[0]; lim.GetMaxCostNanos() == 0 || lim.GetInputTokens() == 0 || lim.GetMaxAttempts() == 0 || lim.GetProvider() != "" {
		t.Fatalf("free preview limits: %+v", lim)
	}

	// The session reached preview_ready with a preview.lesson block that references immutable v1.
	status, raw := call("GET", "/v1/builder-sessions/"+ready.SessionID, token, nil, nil)
	var done courses.BuilderSession
	if status != 200 || json.Unmarshal(raw, &done) != nil || done.State != "preview_ready" || done.CourseID == nil || done.SelectedPreviewVersionID == nil || done.Stage != 4 {
		t.Fatalf("session after preview: %d %s", status, raw)
	}
	var kinds []string
	for _, turn := range done.Turns {
		for _, b := range turn.Blocks {
			kinds = append(kinds, b.Type)
		}
	}
	last := done.Turns[len(done.Turns)-1].Blocks[0]
	if last.Type != "preview.lesson" || last.Payload["version_number"] != float64(1) || last.Payload["slide_count"] != float64(1) || last.Payload["version_id"] != *done.SelectedPreviewVersionID || last.Payload["manifest_ref"] != "previews/"+*done.SelectedPreviewVersionID {
		t.Fatalf("preview block: %+v (%v)", last, kinds)
	}
	if err := courses.ValidateBuilderTurn(&done.Turns[len(done.Turns)-1]); err != nil {
		t.Fatal(err)
	}
	// The owner plays v1; tests and retry pools stay private; a stranger cannot read it.
	version := *done.SelectedPreviewVersionID
	status, raw = call("GET", "/v1/builder-sessions/"+ready.SessionID+"/previews/"+version, token, nil, nil)
	if status != 200 || !strings.Contains(string(raw), "Eclipses") || strings.Contains(string(raw), "answer_index") || strings.Contains(string(raw), "What lines up") || strings.Contains(string(raw), "Alignment of") {
		t.Fatalf("preview read: %d %s", status, raw)
	}
	if status, _ = call("GET", "/v1/builder-sessions/"+ready.SessionID+"/previews/"+version, other, nil, nil); status != 404 {
		t.Fatal("foreign preview read", status)
	}
	// Versions are immutable and their objects are content addressed under the session prefix.
	if _, err := pool.Exec(t.Context(), `UPDATE builder_preview_versions SET slide_count=2 WHERE id=$1::uuid`, version); err == nil {
		t.Fatal("version row was rewritten")
	}
	var key, manifest string
	if err := pool.QueryRow(t.Context(), `SELECT manifest_key, manifest_sha256 FROM builder_preview_versions WHERE id=$1::uuid`, version).Scan(&key, &manifest); err != nil || !strings.HasPrefix(key, "lessons/generated/"+ready.SessionID+"/") || len(manifest) != 64 || objects.values[key] == nil {
		t.Fatalf("manifest object: %s %v", key, err)
	}

	// Failure keeps the saved Course, offers a free retry, and a retry resumes without a second Course.
	failing := readySession("create-b")
	failing2Action := createAction(failing)
	lessons.fail = true
	status, startedB := create(failing, token, "b-1", failing2Action, failing.Revision)
	if status != 200 {
		t.Fatal("create b", status)
	}
	if err := service.RunBuilderCreation(t.Context(), *startedB.JobID, false); err != nil {
		t.Fatal(err)
	}
	_, raw = call("GET", "/v1/builder-sessions/"+failing.SessionID, token, nil, nil)
	var broken courses.BuilderSession
	if json.Unmarshal(raw, &broken) != nil || broken.State != "preview_failed" || broken.CourseID == nil {
		t.Fatalf("failure state: %s", raw)
	}
	errBlock := broken.Turns[len(broken.Turns)-1].Blocks[0]
	if errBlock.Type != "status.error" || errBlock.Payload["reason_code"] != "unavailable" || errBlock.Payload["retry_action_id"] == nil || strings.Contains(string(raw), "all providers failed") {
		t.Fatalf("error block: %+v", errBlock)
	}
	if count(`SELECT count(*) FROM courses WHERE learner_id=$1::uuid`, learner) != 2 {
		t.Fatal("failed preview lost or duplicated the Course")
	}
	lessons.fail = false
	retry := func(session courses.BuilderSession, revision int32, key, actionID, job string) (int, courses.BuilderSession) {
		status, raw := call("POST", "/v1/builder-sessions/"+session.SessionID+"/retry", token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, revision)}, map[string]any{"action_id": actionID, "job_id": job})
		var out courses.BuilderSession
		_ = json.Unmarshal(raw, &out)
		return status, out
	}
	if status, _ = retry(broken, broken.Revision, "r-bad", "action-unknown", *startedB.JobID); status != 400 {
		t.Fatal("unknown retry action accepted", status)
	}
	status, retried := retry(broken, broken.Revision, "r-1", errBlock.Actions[0].ActionID, *startedB.JobID)
	if status != 200 || retried.State != "preview_generating" {
		t.Fatalf("retry: %d %+v", status, retried)
	}
	if _, replay := retry(broken, broken.Revision, "r-1", errBlock.Actions[0].ActionID, *startedB.JobID); replay.Revision != retried.Revision {
		t.Fatal("retry replay changed the session")
	}
	if err := service.RunBuilderCreation(t.Context(), *startedB.JobID, false); err != nil {
		t.Fatal(err)
	}
	_, raw = call("GET", "/v1/builder-sessions/"+failing.SessionID, token, nil, nil)
	var fixed courses.BuilderSession
	if json.Unmarshal(raw, &fixed) != nil || fixed.State != "preview_ready" || count(`SELECT count(*) FROM courses WHERE learner_id=$1::uuid`, learner) != 2 || count(`SELECT count(*) FROM builder_preview_versions WHERE session_id=$1::uuid`, failing.SessionID) != 1 {
		t.Fatalf("retry result: %s", raw)
	}
	// Each provider ask took one bounded reservation; none touched credits.
	if count(`SELECT count(*) FROM builder_limit_reservations WHERE learner_id=$1::uuid AND kind='preview'`, learner) != 3 {
		t.Fatal("retry reservations")
	}

	// Stop ends the job at its next checkpoint without a provider call, keeps what is saved and offers a retry.
	stopping := readySession("create-c")
	status, startedC := create(stopping, token, "cc-1", createAction(stopping), stopping.Revision)
	if status != 200 {
		t.Fatal("create c", status)
	}
	stopAction := startedC.Turns[len(startedC.Turns)-1].Blocks[0].Actions[0]
	stop := func(session courses.BuilderSession, tok string) int {
		status, _ := call("POST", "/v1/builder-sessions/"+session.SessionID+"/stop", tok, map[string]string{"Idempotency-Key": "stop-" + stopAction.ActionID, "If-Match": fmt.Sprintf(`"%d"`, startedC.Revision)}, map[string]any{"action_id": stopAction.ActionID, "job_id": *startedC.JobID})
		return status
	}
	if stop(startedC, other) != 404 {
		t.Fatal("foreign stop")
	}
	if stop(startedC, token) != 200 {
		t.Fatal("stop")
	}
	before := lessons.count()
	if err := service.RunBuilderCreation(t.Context(), *startedC.JobID, false); err != nil {
		t.Fatal(err)
	}
	_, raw = call("GET", "/v1/builder-sessions/"+stopping.SessionID, token, nil, nil)
	var stopped courses.BuilderSession
	if json.Unmarshal(raw, &stopped) != nil || stopped.State != "create_failed" || lessons.count() != before {
		t.Fatalf("stopped: %s", raw)
	}
	stoppedBlock := stopped.Turns[len(stopped.Turns)-1].Blocks[0]
	if stoppedBlock.Payload["reason_code"] != "stopped" || stoppedBlock.Actions[0].Kind != "retry_job" {
		t.Fatalf("stopped block: %+v", stoppedBlock)
	}
	status, resumed := retry(stopped, stopped.Revision, "r-c", stoppedBlock.Actions[0].ActionID, *startedC.JobID)
	if status != 200 || resumed.State != "creating" {
		t.Fatalf("resume after stop: %d %+v", status, resumed)
	}
	if err := service.RunBuilderCreation(t.Context(), *startedC.JobID, false); err != nil {
		t.Fatal(err)
	}
	_, raw = call("GET", "/v1/builder-sessions/"+stopping.SessionID, token, nil, nil)
	var finished courses.BuilderSession
	if json.Unmarshal(raw, &finished) != nil || finished.State != "preview_ready" || count(`SELECT count(*) FROM courses WHERE learner_id=$1::uuid`, learner) != 3 {
		t.Fatalf("after stop and retry: %s", raw)
	}
}

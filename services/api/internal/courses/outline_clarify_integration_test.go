//go:build integration

package courses_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/accountstest"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
	"google.golang.org/protobuf/proto"
)

// recordingEngine keeps the last request so a test can see what the planner receives.
type recordingEngine struct {
	creationEngine
	mu   sync.Mutex
	last *enginev1.GenerateCourseOutlineRequest
}

func (e *recordingEngine) GenerateCourseOutline(ctx context.Context, r *enginev1.GenerateCourseOutlineRequest) (*enginev1.GenerateCourseOutlineResponse, error) {
	e.mu.Lock()
	e.last = proto.CloneOf(r)
	e.mu.Unlock()
	return e.creationEngine.GenerateCourseOutline(ctx, r)
}

func TestOutlineClarificationsAreStoredOnTheDraftAndPassedToThePlannerIntegration(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Minute)
	defer cancel()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("clarify"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.CleanupContainer(t, container)
	url, err := container.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	if err = migrations.Up(ctx, url); err != nil {
		t.Fatal(err)
	}
	db, err := store.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mail := new(accounts.MailSink)
	auth, err := accounts.New(db.Pool, strings.Repeat("test-key", 5), mail)
	if err != nil {
		t.Fatal(err)
	}
	auth.ConfigureDeletionLedger(accountstest.NewDeletionLedger())
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err = worker.Migrate(ctx, db.Pool, logger); err != nil {
		t.Fatal(err)
	}
	// The PostHog test double: every captured event of the run.
	var mu sync.Mutex
	var captured []map[string]any
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var batch struct {
			Batch []map[string]any `json:"batch"`
		}
		if err := json.NewDecoder(r.Body).Decode(&batch); err != nil {
			t.Error(err)
		}
		mu.Lock()
		captured = append(captured, batch.Batch...)
		mu.Unlock()
		w.WriteHeader(200)
	}))
	defer sink.Close()
	events, err := analytics.New("fixture-only", sink.URL, func(context.Context, string) (bool, error) { return true, nil })
	if err != nil {
		t.Fatal(err)
	}
	cat, err := pricing.Load(ctx, db.Queries)
	if err != nil {
		t.Fatal(err)
	}
	financial := credits.NewServiceWithCatalogue(db.Pool, nil, cat, events)
	fixture := new(recordingEngine)
	service := courses.New(courses.Options{Pool: db.Pool, OutlineEngine: fixture, Financial: financial, Events: events})
	queue, err := service.CreationQueue(logger)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, Quotes: pricing.NewQuotes(db.Pool), CourseBrief: service}, logger))
	defer server.Close()
	call := func(method, path string, body any, token string) (int, map[string]any) {
		raw, _ := json.Marshal(body)
		req, err := http.NewRequestWithContext(ctx, method, server.URL+path, bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	login := func(email string) string {
		if code, _ := call("POST", "/v1/auth/code", map[string]any{"email": email, "age_confirmed": true}, ""); code != 202 {
			t.Fatal(code)
		}
		code, out := call("POST", "/v1/auth/verify", map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)}, "")
		if code != 200 {
			t.Fatal(code, out)
		}
		return out["access_token"].(string)
	}
	token := login("clarify@example.test")
	other := login("clarify-other@example.test")
	optedOutToken := login("clarify-opted-out@example.test")
	var owner string
	if err = db.Pool.QueryRow(ctx, "SELECT learner_id::text FROM auth_identities WHERE email='clarify@example.test'").Scan(&owner); err != nil {
		t.Fatal(err)
	}
	var optedOutOwner string
	if err = db.Pool.QueryRow(ctx, "SELECT learner_id::text FROM auth_identities WHERE email='clarify-opted-out@example.test'").Scan(&optedOutOwner); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, "UPDATE learner_profiles SET analytics_opt_out=true WHERE learner_id=$1::uuid", optedOutOwner); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO credit_entries(learner_id,kind,amount,reference,pricing_version,provenance) VALUES($1,'purchase',1000,'clarify-fixture',$2,'{}')`, owner, cat.Config().Version); err != nil {
		t.Fatal(err)
	}
	newDraft := func(topic string) (string, string) {
		code, brief := call("POST", "/v1/course-brief/confirm", map[string]any{"confirmed": true, "brief": map[string]string{"topic": topic}}, token)
		if code != 201 {
			t.Fatal(code, brief)
		}
		outline := []any{map[string]any{"id": "u1", "title": "Basics", "lessons": []any{map[string]string{"id": "l1", "title": "Variables", "goal": "Name a value"}}}}
		code, draft := call("POST", "/v1/outline-drafts", map[string]any{"brief_revision": brief["id"], "outline": outline}, token)
		if code != 201 {
			t.Fatal(code, draft)
		}
		if answers, ok := draft["clarifications"].([]any); !ok || len(answers) != 0 {
			t.Fatal("a new draft starts with no clarifications", draft)
		}
		return draft["id"].(string), brief["id"].(string)
	}
	confirm := func(id string, questions []map[string]string) (int, map[string]any) {
		in := map[string]any{"expected_revision": 1}
		if questions != nil {
			in["questions"] = questions
		}
		return call("POST", "/v1/outline-drafts/"+id+"/confirm", in, token)
	}
	quoteDraft := func(id string) string {
		in := map[string]any{"draft_id": id, "expected_revision": 1}
		c, q := call("POST", "/v1/course-creations/quote", in, token)
		if c != 201 {
			t.Fatal(c, q)
		}
		return q["id"].(string)
	}
	submit := func(id, quoteID string) map[string]any {
		if c, _ := call("POST", "/v1/quotes/"+quoteID+"/accept", map[string]any{}, token); c != 200 {
			t.Fatal(c)
		}
		in := map[string]any{"draft_id": id, "expected_revision": 1, "quote_id": quoteID}
		c, creation := call("POST", "/v1/course-creations", in, token)
		if c != 202 {
			t.Fatal(c, creation)
		}
		return creation
	}
	create := func(id string) map[string]any { return submit(id, quoteDraft(id)) }
	run := func(creation map[string]any) map[string]any {
		if err := queue.Start(ctx); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(20 * time.Second)
		var done map[string]any
		for time.Now().Before(deadline) {
			_, done = call("GET", "/v1/course-creations/"+creation["id"].(string), nil, token)
			if done["state"] == "enrolled" || done["state"] == "failed" {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err := queue.Stop(ctx); err != nil {
			t.Fatal(err)
		}
		return done
	}

	// Answers: stored on the draft without a new revision; the same question replaces its answer.
	draftID, _ := newDraft("Python")
	path := "/v1/outline-drafts/" + draftID + "/clarifications"
	questionIDs := []string{}
	answer := func(id, question, text string) (int, map[string]any) {
		found := false
		for _, questionID := range questionIDs {
			found = found || questionID == id
		}
		if !found {
			questionIDs = append(questionIDs, id)
		}
		return call("POST", path, map[string]any{"question_ids": questionIDs, "question_id": id, "question": question, "answer": text}, token)
	}
	if code, out := answer("prior", "How much do you know?", "Start from zero"); code != 200 || out["revision"] != float64(1) {
		t.Fatal("answer", code, out)
	}
	if code, out := answer("prior", "How much do you know?", "I already know variables"); code != 200 {
		t.Fatal("replace", code, out)
	}
	code, out := answer("result", "What should you do at the end?", "Read code")
	if code != 200 {
		t.Fatal("second answer", code, out)
	}
	want := []any{
		map[string]any{"question_id": "prior", "question": "How much do you know?", "answer": "I already know variables"},
		map[string]any{"question_id": "result", "question": "What should you do at the end?", "answer": "Read code"},
	}
	if raw, _ := json.Marshal(out["clarifications"]); string(raw) != clarifyJSON(want) {
		t.Fatal("stored answers", string(raw))
	}
	if out["revision"] != float64(1) || out["confirmed"] != nil {
		t.Fatal("answers change the outline revision or confirmation", out)
	}
	// Bounds and ownership.
	if c, _ := answer("third", "Q?", "A"); c != 200 {
		t.Fatal("third answer", c)
	}
	if c, _ := answer("fourth", "Q?", "A"); c != 400 {
		t.Fatal("a fourth question is refused", c)
	}
	for name, body := range map[string]map[string]any{
		"blank answer":  {"question_id": "prior", "question": "Q?", "answer": " "},
		"blank id":      {"question_id": "", "question": "Q?", "answer": "A"},
		"bad id":        {"question_id": "has space", "question": "Q?", "answer": "A"},
		"non-ASCII id":  {"question_id": "période", "question": "Q?", "answer": "A"},
		"long answer":   {"question_id": "prior", "question": "Q?", "answer": strings.Repeat("a", 301)},
		"long question": {"question_id": "prior", "question": strings.Repeat("q", 301), "answer": "A"},
		"unknown field": {"question_id": "prior", "question": "Q?", "answer": "A", "extra": 1},
		"no answer":     {"question_id": "prior", "question": "Q?"},
	} {
		if c, _ := call("POST", path, body, token); c != 400 {
			t.Fatal(name, c)
		}
	}
	if c, _ := call("POST", path, map[string]any{"question_ids": []string{"prior", "result", "third"}, "question_id": "prior", "question": "Q?", "answer": "A"}, other); c != 404 {
		t.Fatal("foreign draft", c)
	}
	if c, _ := call("POST", "/v1/outline-drafts/00000000-0000-4000-8000-000000000000/clarifications", map[string]any{"question_ids": []string{"prior"}, "question_id": "prior", "question": "Q?", "answer": "A"}, token); c != 404 {
		t.Fatal("missing draft", c)
	}
	// Skip stores nothing and is not an answer.
	if c, o := call("POST", path, map[string]any{"question_ids": []string{"prior", "result", "third"}, "question_id": "prior", "skipped": true}, token); c != 200 || len(o["clarifications"].([]any)) != 3 {
		t.Fatal("skip", c, o)
	}
	// The latest-draft read carries them too (reload).
	_, latest := call("GET", "/v1/outline-drafts/"+draftID, nil, token)
	if len(latest["clarifications"].([]any)) != 3 {
		t.Fatal("reload", latest)
	}
	// Creation sends answers to the confirmed preview questions as untrusted data.
	if _, err = db.Pool.Exec(ctx, `UPDATE outline_drafts SET clarifications=$2 WHERE id=$1::uuid`, draftID, clarifyJSON(want)); err != nil {
		t.Fatal(err)
	}
	currentQuestions := []map[string]string{
		{"question_id": "prior", "question": "How much do you know?"},
		{"question_id": "result", "question": "What should you do at the end?"},
	}
	if c, snapshot := confirm(draftID, currentQuestions); c != 200 {
		t.Fatal("confirm with current questions", c, snapshot)
	}
	if c, snapshot := confirm(draftID, nil); c != 200 {
		t.Fatal("replay confirmed revision", c, snapshot)
	}
	if done := run(create(draftID)); done["state"] != "enrolled" {
		t.Fatal(done)
	}
	var storedRequest []byte
	if err = db.Pool.QueryRow(ctx, `SELECT request FROM course_creations WHERE draft_id=$1::uuid`, draftID).Scan(&storedRequest); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(storedRequest), "clarifications") {
		t.Fatal("terminal creation retained learner clarifications", string(storedRequest))
	}
	if _, err = db.Pool.Exec(ctx, `UPDATE outline_drafts SET confirmed=NULL WHERE id=$1::uuid`, draftID); err != nil {
		t.Fatal("prepare creation-row guard", err)
	}
	if c, refused := call("POST", path, map[string]any{"question_ids": []string{"prior", "result"}, "question_id": "prior", "question": "Q?", "answer": "A"}, token); c != 409 || refused["code"] != "outline_confirmed" {
		t.Fatal("draft with a creation row accepted clarification", c, refused)
	}
	fixture.mu.Lock()
	sent := fixture.last.GetClarifications()
	fixture.mu.Unlock()
	if len(sent) != 2 || sent[0].GetQuestionId() != "prior" || sent[0].GetAnswer() != "I already know variables" || sent[1].GetQuestion() != "What should you do at the end?" {
		t.Fatal("planner clarifications", sent)
	}
	// A new preview question set replaces answers from the prior set.
	repreviewID, _ := newDraft("Cooking")
	for _, id := range []string{"old1", "old2", "old3"} {
		if c, _ := call("POST", "/v1/outline-drafts/"+repreviewID+"/clarifications", map[string]any{"question_ids": []string{"old1", "old2", "old3"}, "question_id": id, "question": "Old?", "answer": "Old"}, token); c != 200 {
			t.Fatal("old answer", c)
		}
	}
	if c, saved := call("POST", "/v1/outline-drafts/"+repreviewID+"/clarifications", map[string]any{"question_ids": []string{"old1", "old2", "new1"}, "question_id": "new1", "question": "New?", "answer": "New"}, token); c != 200 || len(saved["clarifications"].([]any)) != 3 || saved["clarifications"].([]any)[2].(map[string]any)["question_id"] != "new1" {
		t.Fatal("re-preview did not replace the old answer set", c, saved)
	}
	// A removed ID and a reused ID with new question text are both obsolete at confirmation.
	if c, snapshot := confirm(repreviewID, []map[string]string{
		{"question_id": "old2", "question": "A different question?"},
		{"question_id": "new1", "question": " New? "},
	}); c != 200 {
		t.Fatal("confirm re-preview draft", c, snapshot)
	}
	_, pruned := call("GET", "/v1/outline-drafts/"+repreviewID, nil, token)
	if got := clarifyJSON(pruned["clarifications"]); got != `[{"answer":"New","question":"New?","question_id":"new1"}]` {
		t.Fatal("stale answers remained on confirmed draft", got)
	}
	// Confirmed drafts reject clarification writes with a stable conflict code.
	if c, refused := call("POST", "/v1/outline-drafts/"+repreviewID+"/clarifications", map[string]any{"question_ids": []string{"new1", "new2"}, "question_id": "new1", "question": "New?", "answer": "Later"}, token); c != 409 || refused["code"] != "outline_confirmed" {
		t.Fatal("confirmed draft accepted clarification", c, refused)
	}
	if done := run(create(repreviewID)); done["state"] != "enrolled" {
		t.Fatal("re-preview creation", done)
	}
	fixture.mu.Lock()
	repreview := fixture.last
	fixture.mu.Unlock()
	if sent := repreview.GetClarifications(); repreview.GetDraftId() != repreviewID || len(sent) != 1 || sent[0].GetQuestionId() != "new1" || sent[0].GetAnswer() != "New" {
		t.Fatal("planner received obsolete answers after re-preview", repreview)
	}
	// A reloaded draft has no in-memory preview question set. Confirming with that
	// unknown set must preserve saved answers rather than treating it as empty.
	reloadedID, _ := newDraft("Cooking")
	if c, saved := call("POST", "/v1/outline-drafts/"+reloadedID+"/clarifications", map[string]any{
		"question_ids": []string{"prior"}, "question_id": "prior", "question": "How much cooking have you done?", "answer": "Some basics",
	}, token); c != 200 || len(saved["clarifications"].([]any)) != 1 {
		t.Fatal("save clarification before reload", c, saved)
	}
	if _, loaded := call("GET", "/v1/outline-drafts/"+reloadedID, nil, token); len(loaded["clarifications"].([]any)) != 1 {
		t.Fatal("reload lost clarification", loaded)
	}
	if c, snapshot := confirm(reloadedID, nil); c != 200 {
		t.Fatal("confirm reloaded draft without preview questions", c, snapshot)
	}
	if done := run(create(reloadedID)); done["state"] != "enrolled" {
		t.Fatal("reloaded creation", done)
	}
	fixture.mu.Lock()
	reloaded := fixture.last
	fixture.mu.Unlock()
	if sent := reloaded.GetClarifications(); reloaded.GetDraftId() != reloadedID || len(sent) != 1 || sent[0].GetAnswer() != "Some basics" {
		t.Fatal("creation lost answers after reload and confirm", reloaded)
	}
	serializedID, _ := newDraft("Serialized cap")
	longUnicode := strings.Repeat("🙂", courses.MaxClarifyText)
	for i, id := range []string{"unicode1", "unicode2", "unicode3"} {
		code, _ := call("POST", "/v1/outline-drafts/"+serializedID+"/clarifications", map[string]any{
			"question_ids": []string{"unicode1", "unicode2", "unicode3"},
			"question_id":  id,
			"question":     longUnicode,
			"answer":       longUnicode,
		}, token)
		if i < 2 && code != 200 || i == 2 && code != 400 {
			t.Fatal("serialized clarification cap", i, code)
		}
	}

	// Rollout flag: with OUTLINE_CLARIFY_ENABLED=false the endpoint is a 404 and nothing is stored.
	off := httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, Quotes: pricing.NewQuotes(db.Pool), CourseBrief: courses.New(courses.Options{Pool: db.Pool, OutlineEngine: fixture, Financial: financial, Events: events, OutlineClarifyDisabled: true})}, logger))
	defer off.Close()
	offReq, _ := http.NewRequestWithContext(ctx, "POST", off.URL+path, strings.NewReader(`{"question_id":"prior","question":"Q?","answer":"A"}`))
	offReq.Header.Set("Content-Type", "application/json")
	offReq.Header.Set("Authorization", "Bearer "+token)
	if resp, err := off.Client().Do(offReq); err != nil || resp.StatusCode != 404 {
		t.Fatal("disabled clarifications endpoint", err, resp)
	} else {
		_ = resp.Body.Close()
	}
	// Analytics context comes from the request headers, like the other API emitters.
	contextDraftID, _ := newDraft("Context")
	ctxReq, _ := http.NewRequestWithContext(ctx, "POST", server.URL+"/v1/outline-drafts/"+contextDraftID+"/clarifications", strings.NewReader(`{"question_ids":["context-check"],"question_id":"context-check","skipped":true}`))
	ctxReq.Header.Set("Content-Type", "application/json")
	ctxReq.Header.Set("Authorization", "Bearer "+token)
	ctxReq.Header.Set("X-Platform", "desktop")
	ctxReq.Header.Set("X-App-Version", "2.3.4")
	if resp, err := server.Client().Do(ctxReq); err != nil || resp.StatusCode != 200 {
		t.Fatal("context answer", err, resp)
	} else {
		_ = resp.Body.Close()
	}
	// Server-side opt-out must suppress clarification events while preserving storage.
	optOutCode, optOutBrief := call("POST", "/v1/course-brief/confirm", map[string]any{"confirmed": true, "brief": map[string]string{"topic": "Space"}}, optedOutToken)
	if optOutCode != 201 {
		t.Fatal("opted-out brief", optOutCode, optOutBrief)
	}
	optOutOutline := []any{map[string]any{"id": "u1", "title": "Basics", "lessons": []any{map[string]string{"id": "l1", "title": "Stars", "goal": "Name a star"}}}}
	optOutCode, optOutDraft := call("POST", "/v1/outline-drafts", map[string]any{"brief_revision": optOutBrief["id"], "outline": optOutOutline}, optedOutToken)
	if optOutCode != 201 {
		t.Fatal("opted-out outline draft", optOutCode, optOutDraft)
	}
	optOutDraftID := optOutDraft["id"].(string)
	if c, saved := call("POST", "/v1/outline-drafts/"+optOutDraftID+"/clarifications", map[string]any{"question_ids": []string{"space-goal"}, "question_id": "space-goal", "question": "Which stars?", "answer": "Nearby stars"}, optedOutToken); c != 200 || len(saved["clarifications"].([]any)) != 1 {
		t.Fatal("opted-out clarification was not stored", c, saved)
	}

	// Re-preview with zero questions prunes even a previously stored answer.
	skipID, _ := newDraft("Rust")
	if _, err = db.Pool.Exec(ctx, `UPDATE outline_drafts SET clarifications=$2 WHERE id=$1::uuid`, skipID, clarifyJSON(want)); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"prior", "result"} {
		if c, _ := call("POST", "/v1/outline-drafts/"+skipID+"/clarifications", map[string]any{"question_ids": []string{"prior", "result"}, "question_id": id, "skipped": true}, token); c != 200 {
			t.Fatal("skip", c)
		}
	}
	if c, snapshot := confirm(skipID, []map[string]string{}); c != 200 {
		t.Fatal("confirm without questions", c, snapshot)
	}
	_, empty := call("GET", "/v1/outline-drafts/"+skipID, nil, token)
	if got := clarifyJSON(empty["clarifications"]); got != "[]" {
		t.Fatal("zero questions did not clear old answers", got)
	}
	if done := run(create(skipID)); done["state"] != "enrolled" {
		t.Fatal("skip-all must still create the Course", done)
	}
	fixture.mu.Lock()
	skippedRequest := fixture.last
	fixture.mu.Unlock()
	if len(skippedRequest.GetClarifications()) != 0 || skippedRequest.GetDraftId() != skipID {
		t.Fatal("planner received clarifications after skip-all", skippedRequest)
	}

	// Erasure cascade: the answers go with the draft and with the account.
	var stored int
	if err = db.Pool.QueryRow(ctx, `SELECT count(*) FROM outline_drafts WHERE learner_id=$1::uuid AND jsonb_array_length(clarifications)>0`, owner).Scan(&stored); err != nil || stored != 4 {
		t.Fatal("stored drafts", stored, err)
	}
	if c, _ := call("DELETE", "/v1/outline-drafts/"+draftID, nil, token); c != 204 {
		t.Fatal("delete draft", c)
	}
	if err = db.Pool.QueryRow(ctx, `SELECT count(*) FROM outline_drafts WHERE id=$1::uuid`, draftID).Scan(&stored); err != nil || stored != 0 {
		t.Fatal("draft deletion keeps answers", stored, err)
	}
	// Retention: an expired brief takes its drafts, and so the answers, out of every read.
	var expiredBrief, expiredID string
	if err = db.Pool.QueryRow(ctx, `INSERT INTO course_brief_revisions(learner_id,brief,content_hash,expires_at) VALUES($1::uuid,'{"topic":"Go"}',repeat('e',64),now()-interval '1 second') RETURNING id::text`, owner).Scan(&expiredBrief); err != nil {
		t.Fatal(err)
	}
	if err = db.Pool.QueryRow(ctx, `INSERT INTO outline_drafts(learner_id,brief_revision,outline,history,clarifications) VALUES($1::uuid,$2::uuid,'[]','[]','[{"question_id":"prior","question":"Q?","answer":"A"}]') RETURNING id::text`, owner, expiredBrief).Scan(&expiredID); err != nil {
		t.Fatal(err)
	}
	if c, _ := call("GET", "/v1/outline-drafts/"+expiredID, nil, token); c != 404 {
		t.Fatal("expired draft readable", c)
	}
	if c, _ := call("POST", "/v1/outline-drafts/"+expiredID+"/clarifications", map[string]any{"question_ids": []string{"prior"}, "question_id": "prior", "question": "Q?", "answer": "A"}, token); c != 404 {
		t.Fatal("expired draft accepts answers", c)
	}
	// Account erasure cascades through the draft to its answers.
	erased := login("clarify-erase@example.test")
	code, brief := call("POST", "/v1/course-brief/confirm", map[string]any{"confirmed": true, "brief": map[string]string{"topic": "Sky"}}, erased)
	if code != 201 {
		t.Fatal(code, brief)
	}
	outline := []any{map[string]any{"id": "u1", "title": "Moon", "lessons": []any{map[string]string{"id": "l1", "title": "Phases", "goal": "Explain phases"}}}}
	code, draft := call("POST", "/v1/outline-drafts", map[string]any{"brief_revision": brief["id"], "outline": outline}, erased)
	if code != 201 {
		t.Fatal(code, draft)
	}
	if c, _ := call("POST", "/v1/outline-drafts/"+draft["id"].(string)+"/clarifications", map[string]any{"question_ids": []string{"prior"}, "question_id": "prior", "question": "Q?", "answer": "A"}, erased); c != 200 {
		t.Fatal(c)
	}
	// The export carries the answers to their owner.
	if c, exported := call("GET", "/v1/me/data-export", nil, erased); c != 200 || !strings.Contains(clarifyJSON(exported), `"clarifications"`) {
		t.Fatal("export", c)
	}
	if c, _ := call("POST", "/v1/me/deletion-request", map[string]string{"confirmation": "DELETE"}, erased); c != 200 {
		t.Fatal("account deletion", c)
	}
	if err = db.Pool.QueryRow(ctx, `SELECT count(*) FROM outline_drafts WHERE id=$1::uuid`, draft["id"]).Scan(&stored); err != nil || stored != 0 {
		t.Fatal("account erasure keeps drafts", stored, err)
	}
	// Quotes issued without the optional budget cannot forward even freshly confirmed answers.
	legacyID, _ := newDraft("Legacy quote")
	if _, err = db.Pool.Exec(ctx, `UPDATE outline_drafts SET clarifications=$2 WHERE id=$1::uuid`, legacyID, clarifyJSON(want)); err != nil {
		t.Fatal(err)
	}
	if c, snapshot := confirm(legacyID, currentQuestions); c != 200 {
		t.Fatal("confirm for legacy quote", c, snapshot)
	}
	var legacyQuoteID string
	if err = db.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at)
		SELECT learner_id,owner_reference,pricing_version,snapshot #- '{bounds,outline_clarification_tokens}',created_at,expires_at
		FROM pricing_quotes WHERE id=$1::uuid RETURNING id::text`, quoteDraft(legacyID)).Scan(&legacyQuoteID); err != nil {
		t.Fatal(err)
	}
	legacyCreation := submit(legacyID, legacyQuoteID)
	if err = db.Pool.QueryRow(ctx, `SELECT request FROM course_creations WHERE draft_id=$1::uuid`, legacyID).Scan(&storedRequest); err != nil || strings.Contains(string(storedRequest), "clarifications") {
		t.Fatal("legacy quote enqueued optional answers", string(storedRequest), err)
	}
	// A pre-upgrade queue entry may already have answers in its request.
	if _, err = db.Pool.Exec(ctx, `UPDATE course_creations SET request=request || jsonb_build_object('clarifications',$2::jsonb) WHERE draft_id=$1::uuid`, legacyID, clarifyJSON(want)); err != nil {
		t.Fatal(err)
	}
	if done := run(legacyCreation); done["state"] != "enrolled" {
		t.Fatal("legacy queued course creation", done)
	}
	fixture.mu.Lock()
	legacyRequest := fixture.last
	fixture.mu.Unlock()
	if legacyRequest.GetDraftId() != legacyID || len(legacyRequest.GetClarifications()) != 0 {
		t.Fatal("legacy queued request reached planner with obsolete answers", legacyRequest)
	}

	// Analytics: counts and flags only; no model-generated id, question or answer text.
	if err = events.Close(); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	answered, skippedEvents, shownEvents := 0, 0, 0
	for _, event := range captured {
		name, _ := event["event"].(string)
		if name == "outline_clarify_shown" {
			if event["distinct_id"] == owner {
				shownEvents++
				props := event["properties"].(map[string]any)
				if props["source"] != "api" || props["question_count"] == nil {
					t.Fatal("shown properties", event)
				}
			}
			continue
		}
		if name != "outline_clarify_answered" {
			continue
		}
		raw, _ := json.Marshal(event)
		for _, private := range []string{"I already know variables", "Read code", "How much do you know", "Start from zero"} {
			if strings.Contains(string(raw), private) {
				t.Fatal("private text in analytics", string(raw))
			}
		}
		props := event["properties"].(map[string]any)
		if props["question_id"] != nil || props["skipped"] == nil || props["source"] != "api" {
			t.Fatal("answered properties", event)
		}
		if event["distinct_id"] == optedOutOwner {
			t.Fatal("opted-out learner emitted clarification analytics", event)
		}
		if event["distinct_id"] != owner {
			continue
		}
		if props["platform"] == "desktop" && props["app_version"] == "2.3.4" {
			if props["platform"] != "desktop" || props["app_version"] != "2.3.4" {
				t.Fatal("analytics context", props)
			}
			skippedEvents--
		} else if props["platform"] != "web" || props["app_version"] != "0.1.0" {
			t.Fatal("analytics default context", props)
		}
		if props["skipped"] == true {
			skippedEvents++
		} else {
			answered++
		}
	}
	if shownEvents != 4 {
		t.Fatalf("outline_clarify_shown count %d, want one per newly answered draft", shownEvents)
	}
	// 11 answers (including replacements, the new preview set and reload recovery); 3 skips.
	if answered != 11 || skippedEvents != 3 {
		t.Fatal("answered events", answered, skippedEvents)
	}
}

func clarifyJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(raw)
}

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
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store/db"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
	"github.com/jackc/pgx/v5/pgxpool"
)

// approvalHarness is a real API over Postgres with the credits ledger attached. Sessions reach
// preview_ready through the real plan, create and revise paths, so zero spend is observed end to end.
type approvalHarness struct {
	t            *testing.T
	pool         *pgxpool.Pool
	service      *courses.Service
	server       *httptest.Server
	catalog      *pricing.Catalogue
	lessons      *revisingLessons
	counting     *countingLessons
	requests     *buildRecorder
	events       *eventRecorder
	token        string
	other        string
	otherLearner string
	learner      string
	seq          int
}

type buildRecorder struct {
	mu   sync.Mutex
	seen []courses.BuilderBuildRequest
}

func (b *buildRecorder) BuilderBuildRequested(_ context.Context, r courses.BuilderBuildRequest) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.seen = append(b.seen, r)
	return nil
}

func (b *buildRecorder) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.seen)
}

func newApprovalHarness(t *testing.T) *approvalHarness {
	t.Helper()
	pool, _ := objectPurgeDB(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := worker.Migrate(t.Context(), pool, logger); err != nil {
		t.Fatal(err)
	}
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-approve", 3), mail)
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := pricing.Load(t.Context(), db.New(pool))
	if err != nil {
		t.Fatal(err)
	}
	h := &approvalHarness{t: t, pool: pool, catalog: catalog, lessons: &revisingLessons{scriptedLessons: &scriptedLessons{}}, requests: new(buildRecorder), events: &eventRecorder{}}
	h.counting = newCountingLessons(h.lessons)
	financial := credits.NewServiceWithCatalogue(pool, nil, catalog, nil)
	h.service = courses.New(courses.Options{Pool: pool, Objects: &previewObjects{values: map[string][]byte{}}, PlanEngine: &planEngine{}, LessonEngine: h.counting, Financial: financial, BuildRequester: h.requests, Events: analytics.WithConsent(h.events, analytics.DatabaseConsent(pool)), AssetOrigin: "https://assets.example.test", Environment: "test"})
	h.server = httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, CourseBrief: h.service}, logger))
	t.Cleanup(h.server.Close)
	login := func(email string) string {
		h.call("POST", "/v1/auth/code", "", nil, map[string]any{"email": email, "age_confirmed": true})
		_, raw := h.call("POST", "/v1/auth/verify", "", nil, map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
		var out struct {
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(raw, &out) != nil || out.AccessToken == "" {
			t.Fatal("login failed")
		}
		return out.AccessToken
	}
	h.token, h.other = login("approver@example.test"), login("other-approver@example.test")
	if err = pool.QueryRow(t.Context(), `SELECT learner_id::text FROM auth_identities WHERE email='approver@example.test'`).Scan(&h.learner); err != nil {
		t.Fatal(err)
	}
	if err = pool.QueryRow(t.Context(), `SELECT learner_id::text FROM auth_identities WHERE email='other-approver@example.test'`).Scan(&h.otherLearner); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *approvalHarness) call(method, path, token string, headers map[string]string, body any) (int, []byte) {
	h.t.Helper()
	raw, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(h.t.Context(), method, h.server.URL+path, bytes.NewReader(raw))
	if err != nil {
		h.t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	response, err := h.server.Client().Do(req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = response.Body.Close() }()
	out, _ := io.ReadAll(response.Body)
	return response.StatusCode, out
}

func (h *approvalHarness) count(query string, args ...any) int {
	h.t.Helper()
	var n int
	if err := h.pool.QueryRow(h.t.Context(), query, args...).Scan(&n); err != nil {
		h.t.Fatal(err)
	}
	return n
}

func (h *approvalHarness) session(id string) courses.BuilderSession {
	h.t.Helper()
	status, raw := h.call("GET", "/v1/builder-sessions/"+id, h.token, nil, nil)
	var out courses.BuilderSession
	if status != 200 || json.Unmarshal(raw, &out) != nil {
		h.t.Fatal("get session", status, string(raw))
	}
	return out
}

// money counts every learner-owned money record the free builder path must never write.
func (h *approvalHarness) money() (quotes, jobs, entries int) {
	return h.count(`SELECT count(*) FROM pricing_quotes WHERE learner_id=$1::uuid`, h.learner),
		h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid`, h.learner),
		h.count(`SELECT count(*) FROM credit_entries WHERE learner_id=$1::uuid`, h.learner)
}

func (h *approvalHarness) fund(amount int) {
	h.t.Helper()
	h.seq++
	if _, err := h.pool.Exec(h.t.Context(), `INSERT INTO credit_entries(learner_id,kind,amount,reference,pricing_version,provenance) VALUES($1::uuid,'purchase',$2,$3,$4,'{}')`, h.learner, amount, fmt.Sprintf("approval-fixture-%d", h.seq), h.catalog.Config().Version); err != nil {
		h.t.Fatal(err)
	}
}

// readySession drives the real plan, create and Lesson 1 preview path to preview_ready.
func (h *approvalHarness) readySession(name string) courses.BuilderSession {
	h.t.Helper()
	t := h.t
	status, raw := h.call("POST", "/v1/builder-sessions", h.token, map[string]string{"Idempotency-Key": name}, map[string]any{})
	var session courses.BuilderSession
	if status != 201 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("create session", status)
	}
	answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Moon phases", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "2w", "days_per_week": 1, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": true}
	if status, raw = h.call("PUT", "/v1/builder-sessions/"+session.SessionID, h.token, map[string]string{"Idempotency-Key": name + "-answers", "If-Match": `"1"`}, map[string]any{"answers": answers}); status != 200 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("answers", status, string(raw))
	}
	session.State = "details"
	var err error
	if session, err = h.service.CommitBuilderSession(t.Context(), h.learner, session, session.Revision, name+"-details", true); err != nil {
		t.Fatal(err)
	}
	if status, raw = h.call("POST", "/v1/builder-sessions/"+session.SessionID+"/plan", h.token, map[string]string{"Idempotency-Key": name + "-plan", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{}); status != 200 || json.Unmarshal(raw, &session) != nil || session.State != "plan_ready" {
		t.Fatal("plan", status, string(raw))
	}
	createAction := lastAction(t, session, "create_course")
	if status, raw = h.call("POST", "/v1/builder-sessions/"+session.SessionID+"/create", h.token, map[string]string{"Idempotency-Key": name + "-create", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"action_id": createAction.ActionID, "plan_id": *session.PlanID, "plan_revision": session.PlanRevision}); status != 200 {
		t.Fatal("create", status, string(raw))
	}
	var job string
	if err = h.pool.QueryRow(t.Context(), `SELECT id::text FROM builder_creations WHERE session_id=$1::uuid`, session.SessionID).Scan(&job); err != nil {
		t.Fatal(err)
	}
	if err = h.service.RunBuilderCreation(t.Context(), job, false); err != nil {
		t.Fatal(err)
	}
	ready := h.session(session.SessionID)
	if ready.State != "preview_ready" || ready.HeadPreviewVersionID == nil {
		t.Fatalf("v1 not ready: %+v", ready)
	}
	return ready
}

// revise runs one free revision to completion and returns the session with its new head version.
func (h *approvalHarness) revise(s courses.BuilderSession, key string) courses.BuilderSession {
	h.t.Helper()
	action := lastAction(h.t, s, "request_revision")
	status, raw := h.call("POST", "/v1/builder-sessions/"+s.SessionID+"/revisions", h.token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, s.Revision)},
		map[string]any{"action_id": action.ActionID, "base_version_id": *s.HeadPreviewVersionID, "feedback": map[string]any{"chips": []string{"short"}, "text": ""}})
	if status != 200 {
		h.t.Fatal("revise", status, string(raw))
	}
	var revision string
	if err := h.pool.QueryRow(h.t.Context(), `SELECT id::text FROM builder_revisions WHERE session_id=$1::uuid ORDER BY created_at DESC LIMIT 1`, s.SessionID).Scan(&revision); err != nil {
		h.t.Fatal(err)
	}
	if err := h.service.RunBuilderRevision(h.t.Context(), revision, false); err != nil {
		h.t.Fatal(err)
	}
	next := h.session(s.SessionID)
	if next.State != "preview_ready" || *next.HeadPreviewVersionID == *s.HeadPreviewVersionID {
		h.t.Fatalf("revision not ready: %+v", next)
	}
	return next
}

func (h *approvalHarness) approve(token, sessionID, key string, revision int32, actionID, planID, versionID string) (int, courses.BuilderSession) {
	h.t.Helper()
	status, raw := h.call("POST", "/v1/builder-sessions/"+sessionID+"/approve", token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, revision)},
		map[string]any{"action_id": actionID, "plan_id": planID, "version_id": versionID})
	var out courses.BuilderSession
	_ = json.Unmarshal(raw, &out)
	return status, out
}

func lastAction(t *testing.T, s courses.BuilderSession, kind string) courses.BuilderAction {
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

func (h *approvalHarness) configuredPrice() int64 {
	return int64(h.catalog.Config().Actions["outline"].Credits)
}

// Create and revise cost nothing; Approve holds exactly the configured creation price once, binds
// the explicitly selected (older) version and the plan, requests the build once, and cannot be
// repeated, replayed or raced into a second charge.
func TestBuilderApprovalReservesOnce(t *testing.T) {
	h := newApprovalHarness(t)
	ready := h.readySession("ap1")
	v1 := *ready.HeadPreviewVersionID
	revised := h.revise(ready, "ap1-revise")
	v2 := *revised.HeadPreviewVersionID
	h.fund(1000)
	baseEntries := h.count(`SELECT count(*) FROM credit_entries WHERE learner_id=$1::uuid`, h.learner)

	// Zero spend until Approve: no quote, reservation, allocation or ledger row beyond the funding.
	if quotes, jobs, entries := h.money(); quotes != 0 || jobs != 0 || entries != baseEntries {
		t.Fatalf("free builder path wrote money records: quotes=%d jobs=%d entries=%d", quotes, jobs, entries)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals`); n != 0 {
		t.Fatalf("approvals before Approve: %d", n)
	}

	// Bad requests change nothing: foreign owner, unknown version, stale revision, wrong plan.
	otherPlan := "00000000-0000-4000-8000-000000000001"
	for name, c := range map[string]struct {
		token, version, plan string
		revision             int32
		want                 int
	}{
		"foreign owner":    {h.other, v1, *revised.PlanID, revised.Revision, 404},
		"unknown version":  {h.token, otherPlan, *revised.PlanID, revised.Revision, 400},
		"stale revision":   {h.token, v1, *revised.PlanID, revised.Revision - 1, 409},
		"another plan":     {h.token, v1, otherPlan, revised.Revision, 409},
		"missing revision": {h.token, v1, *revised.PlanID, 0, 400},
	} {
		if status, _ := h.approve(c.token, revised.SessionID, "bad-"+name, c.revision, "action-bad", c.plan, c.version); status != c.want {
			t.Fatalf("%s: status %d, want %d", name, status, c.want)
		}
	}
	if _, jobs, _ := h.money(); jobs != 0 || h.count(`SELECT count(*) FROM builder_approvals`) != 0 {
		t.Fatal("refused approvals reserved or saved a snapshot")
	}

	// Approve the OLDER version v1 although v2 is the head.
	status, approved := h.approve(h.token, revised.SessionID, "approve-1", revised.Revision, "action-approve-1", *revised.PlanID, v1)
	if status != 200 || approved.State != "building" || approved.Stage != 4 || approved.ApprovedAt == nil || approved.ExpiresAt != nil {
		t.Fatalf("approve: %d %+v", status, approved)
	}
	if approved.SelectedPreviewVersionID == nil || *approved.SelectedPreviewVersionID != v1 || *approved.HeadPreviewVersionID != v2 {
		t.Fatalf("approval did not bind the explicit older version: selected=%v head=%v", approved.SelectedPreviewVersionID, approved.HeadPreviewVersionID)
	}
	receipt := approved.Turns[len(approved.Turns)-1].Blocks[0]
	if receipt.Type != "confirm.credits" || receipt.Payload["preview_version_id"] != v1 || int64(receipt.Payload["max_credits"].(float64)) != h.configuredPrice() || int(receipt.Payload["plan_revision"].(float64)) != int(revised.PlanRevision) {
		t.Fatalf("receipt: %+v", receipt)
	}

	// Exactly one reservation of the configured price, one snapshot, one build request.
	var held int64
	if err := h.pool.QueryRow(t.Context(), `SELECT COALESCE(sum(a.amount),0) FROM credit_allocations a JOIN credit_jobs j ON j.id=a.job_id WHERE j.learner_id=$1::uuid AND j.state='reserved'`, h.learner).Scan(&held); err != nil {
		t.Fatal(err)
	}
	if held != h.configuredPrice() || held != 55 {
		t.Fatalf("held %d credits, configured price %d", held, h.configuredPrice())
	}
	if quotes, jobs, _ := h.money(); quotes != 1 || jobs != 1 {
		t.Fatalf("quotes=%d jobs=%d, want 1 and 1", quotes, jobs)
	}
	var plan, version, state, pricingVersion string
	var planRevision, sessionRevision int32
	if err := h.pool.QueryRow(t.Context(), `SELECT plan_id::text, version_id::text, plan_revision, session_revision, state, pricing_version FROM builder_approvals WHERE session_id=$1::uuid`, revised.SessionID).Scan(&plan, &version, &planRevision, &sessionRevision, &state, &pricingVersion); err != nil {
		t.Fatal(err)
	}
	if plan != *revised.PlanID || version != v1 || planRevision != revised.PlanRevision || sessionRevision != revised.Revision || state != "reserved" || pricingVersion != h.catalog.Config().Version {
		t.Fatalf("snapshot: %s %s %d %d %s %s", plan, version, planRevision, sessionRevision, state, pricingVersion)
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE session_id=$1::uuid AND state='requested' AND version_id=$2::uuid`, revised.SessionID, v1); n != 1 {
		t.Fatalf("build requests: %d", n)
	}
	if h.requests.count() != 1 {
		t.Fatalf("requester notified %d times", h.requests.count())
	}
	// The quote is immutable and was priced from the config, binding plan and version.
	var quoteAction, quotePlan, quoteVersion string
	var quoteRevision int
	if err := h.pool.QueryRow(t.Context(), `SELECT q.snapshot->>'action', q.snapshot->'input'->'builder_approval'->>'plan_id', q.snapshot->'input'->'builder_approval'->>'version_id', (q.snapshot->'input'->'builder_approval'->>'plan_revision')::int FROM pricing_quotes q JOIN builder_approvals a ON a.quote_id=q.id WHERE a.session_id=$1::uuid`, revised.SessionID).Scan(&quoteAction, &quotePlan, &quoteVersion, &quoteRevision); err != nil {
		t.Fatal(err)
	}
	if quoteAction != "outline" || quotePlan != *revised.PlanID || quoteVersion != v1 || quoteRevision != int(revised.PlanRevision) {
		t.Fatalf("quote binding: %s %s %s %d", quoteAction, quotePlan, quoteVersion, quoteRevision)
	}

	// Replaying the exact request returns the stored approval even though the head moved on.
	status, replay := h.approve(h.token, revised.SessionID, "approve-1", revised.Revision, "action-approve-1", *revised.PlanID, v1)
	if status != 200 || replay.Revision != approved.Revision || len(replay.Turns) != len(approved.Turns) {
		t.Fatalf("replay: %d %+v", status, replay)
	}
	// A second approval (new key and action) conflicts with the canonical head and holds nothing.
	status, again := h.approve(h.token, revised.SessionID, "approve-2", approved.Revision, "action-approve-2", *revised.PlanID, v2)
	if status != 409 || again.State != "building" || again.Revision != approved.Revision {
		t.Fatalf("second approval: %d %+v", status, again)
	}
	status, _ = h.approve(h.token, revised.SessionID, "approve-3", revised.Revision, "action-approve-3", *revised.PlanID, v2)
	if status != 409 {
		t.Fatalf("stale second approval: %d", status)
	}
	if quotes, jobs, _ := h.money(); quotes != 1 || jobs != 1 || h.requests.count() != 1 {
		t.Fatalf("duplicate approval charged: quotes=%d jobs=%d notified=%d", quotes, jobs, h.requests.count())
	}
}

// Racing approvals (same key and distinct keys) of one session reserve exactly once.
func TestBuilderApprovalRaceCannotDoubleCharge(t *testing.T) {
	h := newApprovalHarness(t)
	ready := h.readySession("race")
	h.fund(1000)
	var wg sync.WaitGroup
	statuses := make([]int, 12)
	for i := range statuses {
		wg.Add(1)
		go func() {
			defer wg.Done()
			key := fmt.Sprintf("race-%d", i%3)
			action := fmt.Sprintf("action-race-%d", i%3)
			statuses[i], _ = h.approve(h.token, ready.SessionID, key, ready.Revision, action, *ready.PlanID, *ready.HeadPreviewVersionID)
		}()
	}
	wg.Wait()
	wins := 0
	for _, s := range statuses {
		if s == 200 {
			wins++
		} else if s != 409 && s != 503 {
			t.Fatalf("unexpected status %d in %v", s, statuses)
		}
	}
	if wins == 0 {
		t.Fatalf("no approval won: %v", statuses)
	}
	if quotes, jobs, _ := h.money(); jobs != 1 || quotes < 1 {
		t.Fatalf("race charged: quotes=%d jobs=%d statuses=%v", quotes, jobs, statuses)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE session_id=$1::uuid AND state='reserved'`, ready.SessionID); n != 1 {
		t.Fatalf("reserved approvals: %d", n)
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE session_id=$1::uuid`, ready.SessionID); n != 1 {
		t.Fatalf("build requests: %d", n)
	}
	var held int64
	if err := h.pool.QueryRow(t.Context(), `SELECT COALESCE(sum(a.amount),0) FROM credit_allocations a JOIN credit_jobs j ON j.id=a.job_id WHERE j.learner_id=$1::uuid`, h.learner).Scan(&held); err != nil {
		t.Fatal(err)
	}
	if held != h.configuredPrice() {
		t.Fatalf("held %d, want one price %d", held, h.configuredPrice())
	}
}

// Without funds Approve reserves nothing, starts no build and leaves the session approvable.
func TestBuilderInsufficientCreditsStartsNoBuild(t *testing.T) {
	h := newApprovalHarness(t)
	ready := h.readySession("poor")
	v1 := *ready.HeadPreviewVersionID
	status, refused := h.approve(h.token, ready.SessionID, "poor-1", ready.Revision, "action-poor-1", *ready.PlanID, v1)
	if status != 402 {
		t.Fatalf("status %d: %+v", status, refused)
	}
	if refused.State != "preview_ready" || refused.ApprovedAt != nil || refused.ExpiresAt == nil {
		t.Fatalf("session left preview_ready: %+v", refused)
	}
	last := refused.Turns[len(refused.Turns)-1].Blocks[0]
	if last.Type != "status.error" || last.Payload["reason_code"] != "insufficient_credits" {
		t.Fatalf("no insufficient_credits status.error: %+v", last)
	}
	if _, jobs, _ := h.money(); jobs != 0 {
		t.Fatalf("reserved without funds: %d", jobs)
	}
	if n := h.count(`SELECT count(*) FROM credit_allocations a JOIN credit_jobs j ON j.id=a.job_id WHERE j.learner_id=$1::uuid`, h.learner); n != 0 {
		t.Fatalf("allocations: %d", n)
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests`); n != 0 || h.requests.count() != 0 {
		t.Fatalf("build requested without funds: %d", n)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE state='declined' AND reason_code='insufficient_credits'`); n != 1 {
		t.Fatalf("declined snapshots: %d", n)
	}
	if n := h.count(`SELECT count(*) FROM course_lesson_stubs WHERE status <> 'locked' AND learner_id=$1::uuid`, h.learner); n != 0 {
		t.Fatalf("lessons unlocked: %d", n)
	}
	// After funding, the Learner retries from the returned head with a fresh action and succeeds.
	h.fund(1000)
	status, approved := h.approve(h.token, ready.SessionID, "poor-2", refused.Revision, "action-poor-2", *ready.PlanID, v1)
	if status != 200 || approved.State != "building" {
		t.Fatalf("retry after funding: %d %+v", status, approved)
	}
	if _, jobs, _ := h.money(); jobs != 1 {
		t.Fatalf("jobs after retry: %d", jobs)
	}
}

// Release returns the hold when the build cannot start; expiry lapses unreserved snapshots;
// settlement captures once. All are idempotent.
func TestBuilderApprovalReleaseExpiryAndSettlement(t *testing.T) {
	h := newApprovalHarness(t)
	h.fund(1000)
	ctx := t.Context()

	// Release: build cannot start.
	a := h.readySession("rel")
	if status, _ := h.approve(h.token, a.SessionID, "rel-1", a.Revision, "action-rel-1", *a.PlanID, *a.HeadPreviewVersionID); status != 200 {
		t.Fatal("approve", status)
	}
	var approval string
	if err := h.pool.QueryRow(ctx, `SELECT id::text FROM builder_approvals WHERE session_id=$1::uuid`, a.SessionID).Scan(&approval); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := h.service.ReleaseBuilderApproval(ctx, h.learner, approval, "build_unavailable"); err != nil {
			t.Fatal(err)
		}
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='released'`, h.learner); n != 1 {
		t.Fatalf("released jobs: %d", n)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE id=$1::uuid AND state='released' AND reason_code='build_unavailable'`, approval); n != 1 {
		t.Fatal("approval not released")
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE approval_id=$1::uuid AND state='cancelled'`, approval); n != 1 {
		t.Fatal("build request not cancelled")
	}
	if err := h.service.ReleaseBuilderApproval(ctx, h.otherLearner, approval, "x"); err == nil {
		t.Fatal("foreign release accepted")
	}

	// Settlement: a fully built approval captures its delivered component once.
	b := h.readySession("set")
	if status, _ := h.approve(h.token, b.SessionID, "set-1", b.Revision, "action-set-1", *b.PlanID, *b.HeadPreviewVersionID); status != 200 {
		t.Fatal("approve", status)
	}
	var second, quoteID string
	if err := h.pool.QueryRow(ctx, `SELECT id::text, quote_id::text FROM builder_approvals WHERE session_id=$1::uuid`, b.SessionID).Scan(&second, &quoteID); err != nil {
		t.Fatal(err)
	}
	if err := h.service.ReleaseBuilderApproval(ctx, h.learner, second, ""); err == nil {
		t.Fatal("release without a reason accepted")
	}
	quote, err := pricing.ReadQuote(ctx, h.pool, h.learner, quoteID)
	if err != nil {
		t.Fatal(err)
	}
	usage := []*enginev1.Usage{{Provider: quote.Rate.Provider, Model: quote.Rate.Model, Attempt: 1, Component: "content", Delivered: true, ArtifactId: "remaining-build", InputTokens: 10, OutputTokens: 10}}
	first, err := h.service.SettleBuilderApproval(ctx, h.learner, second, usage)
	if err != nil {
		t.Fatal(err)
	}
	again, err := h.service.SettleBuilderApproval(ctx, h.learner, second, usage)
	if err != nil || again.ID != first.ID || again.State != first.State {
		t.Fatalf("settle replay: %+v %v", again, err)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE id=$1::uuid AND state='settled'`, second); n != 1 {
		t.Fatal("approval not settled")
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE approval_id=$1::uuid AND state='completed'`, second); n != 1 {
		t.Fatal("build request not completed")
	}
	if err = h.service.ReleaseBuilderApproval(ctx, h.learner, second, "late"); err == nil {
		t.Fatal("settled approval released")
	}

	// Expiry. A pending snapshot whose quote lapsed is superseded by the next Approve, which prices a
	// fresh quote and reserves exactly once.
	c := h.readySession("exp")
	lapsedPending := func(s courses.BuilderSession, action string) string {
		t.Helper()
		quote, err := pricing.NewQuotes(h.pool).CreateBuilderApproval(ctx, h.learner, pricing.BuilderApprovalBinding{SessionID: s.SessionID, PlanID: *s.PlanID, PlanRevision: int64(s.PlanRevision), VersionID: *s.HeadPreviewVersionID})
		if err != nil {
			t.Fatal(err)
		}
		var id string
		if err = h.pool.QueryRow(ctx, `INSERT INTO builder_approvals(session_id, learner_id, action_id, plan_id, plan_revision, version_id, version_content_sha256, course_id, session_revision, quote_id, pricing_version, max_credits, quote_expires_at)
SELECT $1::uuid, $2::uuid, $3, $4::uuid, $5, v.id, v.content_sha256, v.course_id, $6, $7::uuid, $8, 55, now() - interval '1 minute' FROM builder_preview_versions v WHERE v.id=$9::uuid RETURNING id::text`,
			s.SessionID, h.learner, action, *s.PlanID, s.PlanRevision, s.Revision, quote.ID, quote.PricingVersion, *s.HeadPreviewVersionID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	stale := lapsedPending(c, "action-exp-0")
	if status, _ := h.approve(h.token, c.SessionID, "exp-1", c.Revision, "action-exp-1", *c.PlanID, *c.HeadPreviewVersionID); status != 200 {
		t.Fatal("approve over a lapsed pending snapshot", status)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE id=$1::uuid AND state='expired' AND reason_code='superseded'`, stale); n != 1 {
		t.Fatal("lapsed pending snapshot was not superseded")
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE session_id=$1::uuid AND state='reserved'`, c.SessionID); n != 1 {
		t.Fatal("approval after expiry did not reserve once")
	}
	// Maintenance expires pending snapshots whose quote lapsed.
	d := h.readySession("lapse")
	lapsed := lapsedPending(d, "action-lapse-0")
	if err = h.service.MaintainBuilderApprovals(ctx); err != nil {
		t.Fatal(err)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE id=$1::uuid AND state='expired' AND reason_code='quote_expired'`, lapsed); n != 1 {
		t.Fatal("maintenance did not expire the lapsed quote")
	}
	// The credits reaper releasing a hold (its own deadline) cancels the approval and its build.
	if _, err = h.pool.Exec(ctx, `UPDATE credit_jobs SET deadline_at=now()-interval '1 minute' WHERE id=(SELECT reservation_id FROM builder_approvals WHERE session_id=$1::uuid AND state='reserved')`, c.SessionID); err != nil {
		t.Fatal(err)
	}
	if err = credits.NewServiceWithCatalogue(h.pool, nil, h.catalog, nil).ReapExpired(ctx); err != nil {
		t.Fatal(err)
	}
	if err = h.service.MaintainBuilderApprovals(ctx); err != nil {
		t.Fatal(err)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE session_id=$1::uuid AND state='released' AND reason_code='reservation_expired'`, c.SessionID); n != 1 {
		t.Fatal("reaped hold left the approval reserved")
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE session_id=$1::uuid AND state='cancelled'`, c.SessionID); n != 1 {
		t.Fatal("reaped hold left the build requested")
	}
}

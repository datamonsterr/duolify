//go:build integration

package courses_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

func limitLearner(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(t.Context(), `INSERT INTO learners(display_name) VALUES('limits') RETURNING id::text`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// replica opens an independent connection pool and limiter, like a second API instance.
func replica(t *testing.T, pool *pgxpool.Pool, cfg pricing.BuilderFreeLimits, ns string) *courses.BuilderLimits {
	t.Helper()
	other, err := pgxpool.New(t.Context(), pool.Config().ConnString())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(other.Close)
	l, err := courses.NewBuilderLimits(other, cfg)
	if err != nil {
		t.Fatal(err)
	}
	return l.WithNamespace(ns)
}

func limitErr(t *testing.T, err error, scope string) *courses.LimitError {
	t.Helper()
	var limit *courses.LimitError
	if !errors.As(err, &limit) || limit.Scope != scope {
		t.Fatalf("want limit %q, got %v", scope, err)
	}
	return limit
}

func TestBuilderLimitsAcrossReplicas(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	ctx := t.Context()
	cfg := pricing.DefaultBuilderFreeLimits()
	cfg.PlatformConcurrency = 3
	cfg.PlanGenerationsPerDay = 100
	cfg.PlanGenerationsPerSession = 100
	cfg.RequestsPerWindow = 100
	a, b := replica(t, pool, cfg, "across"), replica(t, pool, cfg, "across")
	learners := make([]string, 12)
	for i := range learners {
		learners[i] = limitLearner(t, pool)
	}

	// Concurrent requests on two replicas never exceed the platform concurrency ceiling.
	var granted, rejected atomic.Int32
	var held sync.Map
	var wg sync.WaitGroup
	for i, learner := range learners {
		wg.Add(1)
		go func() {
			defer wg.Done()
			l := a
			if i%2 == 1 {
				l = b
			}
			r, err := l.Reserve(ctx, courses.BuilderWorkPlan, learner, uuid.NewString(), "key")
			var limit *courses.LimitError
			switch {
			case err == nil:
				granted.Add(1)
				held.Store(learner, r)
			case errors.As(err, &limit) && limit.Scope == "platform_concurrency" && limit.RetryAfterSeconds != nil && *limit.RetryAfterSeconds == cfg.ConcurrencyRetrySeconds:
				rejected.Add(1)
			default:
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if granted.Load() != 3 || rejected.Load() != 9 {
		t.Fatalf("granted=%d rejected=%d", granted.Load(), rejected.Load())
	}

	// Releasing a slot on one replica frees it for the other; a restart (fresh limiter) sees the same state.
	released := false
	held.Range(func(_, v any) bool {
		if err := v.(*courses.Reservation).Release(ctx); err != nil {
			t.Error(err)
		}
		released = true
		return false
	})
	if !released {
		t.Fatal("nothing held")
	}
	restarted := replica(t, pool, cfg, "across")
	if _, err := restarted.Reserve(ctx, courses.BuilderWorkPlan, learners[0], uuid.NewString(), "after-release"); err != nil {
		t.Fatal(err)
	}
	_, err := restarted.Reserve(ctx, courses.BuilderWorkPlan, learners[1], uuid.NewString(), "full-again")
	_ = limitErr(t, err, "platform_concurrency")
}

func TestBuilderLimitsPerLearnerSessionWindowAndSpend(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	ctx := t.Context()
	base := pricing.DefaultBuilderFreeLimits()
	base.PlatformConcurrency = 100

	t.Run("session lifetime limit has no retry time and counts across replicas", func(t *testing.T) {
		cfg := base
		cfg.PlanGenerationsPerSession = 2
		a, b := replica(t, pool, cfg, "session"), replica(t, pool, cfg, "session")
		learner, session := limitLearner(t, pool), uuid.NewString()
		for i, l := range []*courses.BuilderLimits{a, b} {
			if _, err := l.Reserve(ctx, courses.BuilderWorkPlan, learner, session, fmt.Sprintf("k%d", i)); err != nil {
				t.Fatal(err)
			}
		}
		_, err := a.Reserve(ctx, courses.BuilderWorkPlan, learner, session, "k3")
		if limit := limitErr(t, err, "session"); limit.RetryAfterSeconds != nil {
			t.Fatal("lifetime limit offered a retry time")
		}
		// Another session of the same learner, and other kinds, are unaffected.
		if _, err := a.Reserve(ctx, courses.BuilderWorkPlan, learner, uuid.NewString(), "k4"); err != nil {
			t.Fatal(err)
		}
		if _, err := a.Reserve(ctx, courses.BuilderWorkRevision, learner, session, "k5"); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("learner day and window limits give actionable retry times", func(t *testing.T) {
		cfg := base
		cfg.PlanGenerationsPerDay = 2
		cfg.RequestsPerWindow = 3
		l := replica(t, pool, cfg, "learner")
		learner := limitLearner(t, pool)
		for i := range 2 {
			if _, err := l.Reserve(ctx, courses.BuilderWorkPlan, learner, uuid.NewString(), fmt.Sprintf("p%d", i)); err != nil {
				t.Fatal(err)
			}
		}
		_, err := l.Reserve(ctx, courses.BuilderWorkPlan, learner, uuid.NewString(), "p2")
		if limit := limitErr(t, err, "learner_day"); limit.RetryAfterSeconds == nil || *limit.RetryAfterSeconds < 86390 || *limit.RetryAfterSeconds > 86400 {
			t.Fatalf("day retry %v", limit.RetryAfterSeconds)
		}
		if _, err := l.Reserve(ctx, courses.BuilderWorkPreview, learner, uuid.NewString(), "v0"); err != nil {
			t.Fatal(err)
		}
		_, err = l.Reserve(ctx, courses.BuilderWorkPreview, learner, uuid.NewString(), "v1")
		if limit := limitErr(t, err, "learner_window"); limit.RetryAfterSeconds == nil || *limit.RetryAfterSeconds < 50 || *limit.RetryAfterSeconds > 60 {
			t.Fatalf("window retry %v", limit.RetryAfterSeconds)
		}
		// Other learners are not affected.
		if _, err := l.Reserve(ctx, courses.BuilderWorkPlan, limitLearner(t, pool), uuid.NewString(), "p0"); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("platform spend and request ceilings", func(t *testing.T) {
		cfg := base
		cfg.PlatformUSDPerDay = 0.05 // exactly two 0.02 USD plans fit, a third does not
		l := replica(t, pool, cfg, "spend")
		for i := range 2 {
			if _, err := l.Reserve(ctx, courses.BuilderWorkPlan, limitLearner(t, pool), uuid.NewString(), fmt.Sprintf("s%d", i)); err != nil {
				t.Fatal(err)
			}
		}
		_, err := l.Reserve(ctx, courses.BuilderWorkPlan, limitLearner(t, pool), uuid.NewString(), "s3")
		if limit := limitErr(t, err, "platform_spend"); limit.RetryAfterSeconds == nil || *limit.RetryAfterSeconds < 1 {
			t.Fatal("spend retry missing")
		}
		cfg = base
		cfg.PlatformRequestsPerDay = 1
		l = replica(t, pool, cfg, "requests")
		if _, err := l.Reserve(ctx, courses.BuilderWorkPlan, limitLearner(t, pool), uuid.NewString(), "r0"); err != nil {
			t.Fatal(err)
		}
		_, err = l.Reserve(ctx, courses.BuilderWorkPlan, limitLearner(t, pool), uuid.NewString(), "r1")
		_ = limitErr(t, err, "platform_requests")
	})
}

func TestDuplicateRequestDoesNotConsumeAttemptTwice(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	ctx := t.Context()
	cfg := pricing.DefaultBuilderFreeLimits()
	cfg.PlanGenerationsPerSession = 1
	cfg.PlatformConcurrency = 1
	l := replica(t, pool, cfg, "dup")
	learner, session := limitLearner(t, pool), uuid.NewString()
	first, err := l.Reserve(ctx, courses.BuilderWorkPlan, learner, session, "same-key")
	if err != nil || first.Duplicate {
		t.Fatal(err, first)
	}
	// Replays, even from another replica and while the slot is held, return the original reservation.
	for _, r := range []*courses.BuilderLimits{l, replica(t, pool, cfg, "dup")} {
		again, err := r.Reserve(ctx, courses.BuilderWorkPlan, learner, session, "same-key")
		if err != nil || !again.Duplicate || again.ID != first.ID {
			t.Fatal("duplicate consumed or rejected", err, again)
		}
		if err := again.Release(ctx); err != nil { // a duplicate owns no slot
			t.Fatal(err)
		}
	}
	var rows, open int
	if err := pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE released_at IS NULL) FROM builder_limit_reservations WHERE namespace='dup' AND learner_id=$1::uuid`, learner).Scan(&rows, &open); err != nil || rows != 1 || open != 1 {
		t.Fatalf("rows=%d open=%d %v", rows, open, err)
	}
	// A different key is a new attempt and the session limit of one is spent.
	if err := first.Release(ctx); err != nil {
		t.Fatal(err)
	}
	_, err = l.Reserve(ctx, courses.BuilderWorkPlan, learner, session, "other-key")
	_ = limitErr(t, err, "session")
	// The replay still succeeds after the limit is exhausted.
	if again, err := l.Reserve(ctx, courses.BuilderWorkPlan, learner, session, "same-key"); err != nil || !again.Duplicate {
		t.Fatal("replay after exhaustion", err)
	}
}

func TestBuilderPlanLimitRejectsWithoutProviderCall(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-limit", 4), mail)
	if err != nil {
		t.Fatal(err)
	}
	cfg := pricing.DefaultBuilderFreeLimits()
	cfg.PlanGenerationsPerSession = 1
	engine := &planEngine{}
	service := courses.New(courses.Options{Pool: pool, PlanEngine: engine, Environment: "test", BuilderLimits: &cfg})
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
	call(http.MethodPost, "/v1/auth/code", "", nil, map[string]any{"email": "limit@example.test", "age_confirmed": true})
	_, raw := call(http.MethodPost, "/v1/auth/verify", "", nil, map[string]any{"email": "limit@example.test", "age_confirmed": true, "code": mail.Code("limit@example.test")})
	var login struct {
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(raw, &login) != nil || login.AccessToken == "" {
		t.Fatal("login failed")
	}
	token := login.AccessToken
	status, raw := call(http.MethodPost, "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": "limit-s"}, map[string]any{})
	var session courses.BuilderSession
	if status != 201 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("create", status)
	}
	answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Stars", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "1m", "days_per_week": 4, "character_id": nil, "lesson_styles": []string{"stories"}, "brief_confirmed": true}
	if status, raw = call(http.MethodPut, "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": "limit-a", "If-Match": `"1"`}, map[string]any{"answers": answers}); status != 200 || json.Unmarshal(raw, &session) != nil {
		t.Fatal("answers", status, string(raw))
	}
	var learner string
	if err := pool.QueryRow(t.Context(), `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&learner); err != nil {
		t.Fatal(err)
	}
	session.State = "details"
	session, err = service.CommitBuilderSession(t.Context(), learner, session, session.Revision, "limit-details", true)
	if err != nil {
		t.Fatal(err)
	}
	plan := func(s courses.BuilderSession, key string) courses.BuilderSession {
		t.Helper()
		status, raw := call(http.MethodPost, "/v1/builder-sessions/"+s.SessionID+"/plan", token, map[string]string{"Idempotency-Key": key, "If-Match": fmt.Sprintf(`"%d"`, s.Revision)}, map[string]any{})
		var out courses.BuilderSession
		if status != 200 || json.Unmarshal(raw, &out) != nil {
			t.Fatal("plan", status, string(raw))
		}
		return out
	}
	ready := plan(session, "plan-1")
	if ready.State != "plan_ready" || ready.PlanID == nil || engine.calls() != 1 {
		t.Fatalf("first plan: %+v calls=%d", ready, engine.calls())
	}
	firstPlan := *ready.PlanID
	// Change details, then plan again: over the per-session limit. No provider call, structured error.
	ready.State = "details"
	ready, err = service.CommitBuilderSession(t.Context(), learner, ready, ready.Revision, "limit-details-2", true)
	if err != nil {
		t.Fatal(err)
	}
	limited := plan(ready, "plan-2")
	block := limited.Turns[len(limited.Turns)-1].Blocks[0]
	if limited.State != "plan_failed" || engine.calls() != 1 || block.Type != "status.error" || block.Payload["reason_code"] != "limit_exceeded" {
		t.Fatalf("limited: %s calls=%d %+v", limited.State, engine.calls(), block)
	}
	if v, present := block.Payload["retry_after_seconds"]; !present || v != nil {
		t.Fatalf("session limit retry_after_seconds=%v", v)
	}
	// The earlier stored plan stays usable.
	if limited.PlanID == nil || *limited.PlanID != firstPlan {
		t.Fatalf("plan head after rejection: %v", limited.PlanID)
	}
	if status, raw = call(http.MethodGet, "/v1/builder-sessions/"+session.SessionID+"/plan", token, nil, nil); status != 200 {
		t.Fatal("stored plan unreadable", status, string(raw))
	}
	// Replaying the rejected key neither calls the provider nor changes the outcome.
	if again := plan(ready, "plan-2"); again.State != "plan_failed" || engine.calls() != 1 {
		t.Fatal("replay of a rejected request", again.State, engine.calls())
	}
	var rows int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM builder_limit_reservations WHERE learner_id=$1::uuid`, learner).Scan(&rows); err != nil || rows != 1 {
		t.Fatal("a rejection consumed capacity", rows, err)
	}
}

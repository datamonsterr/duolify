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
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestCourseLessonLengthAndEstimateIntegration(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("courses_lq3"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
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
	cat, err := pricing.Load(ctx, db.Queries)
	if err != nil {
		t.Fatal(err)
	}
	cfg := cat.Config()
	financial := credits.NewServiceWithCatalogue(db.Pool, nil, cat, nil)
	events := &testEventsDouble{}
	service := courses.New(courses.Options{Pool: db.Pool, Financial: financial, Events: events})
	server := httptest.NewServer(httpapi.New(httpapi.Dependencies{
		Accounts: auth, CourseBrief: service, Credits: financial, Quotes: pricing.NewQuotes(db.Pool),
		Postgres: func(context.Context) error { return nil },
	}, slog.New(slog.NewTextHandler(io.Discard, nil))))
	defer server.Close()
	call := func(method, path string, body any, token string) (int, map[string]any) {
		var rdr io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			rdr = bytes.NewReader(raw)
		}
		req, _ := http.NewRequestWithContext(ctx, method, server.URL+path, rdr)
		req.Header.Set("Authorization", "Bearer "+token)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		var out map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out
	}
	login := func(email string) (string, string) {
		call2 := func(path string, body any) (int, map[string]any) {
			raw, _ := json.Marshal(body)
			req, _ := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+path, bytes.NewReader(raw))
			req.Header.Set("Content-Type", "application/json")
			resp, err := server.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = resp.Body.Close() }()
			var out map[string]any
			_ = json.NewDecoder(resp.Body).Decode(&out)
			return resp.StatusCode, out
		}
		if code, out := call2("/v1/auth/code", map[string]any{"email": email, "age_confirmed": true, "locale": "en", "time_zone": "UTC"}); code != 202 {
			t.Fatalf("auth/code: %d %v", code, out)
		}
		code, out := call2("/v1/auth/verify", map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
		if code != 200 {
			t.Fatalf("auth/verify: %d %v", code, out)
		}
		var id string
		if err := db.Pool.QueryRow(ctx, "SELECT learner_id::text FROM auth_identities WHERE email=$1", email).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id, out["access_token"].(string)
	}
	learner, token := login("lq3a@example.test")
	_, other := login("lq3b@example.test")

	// A Course created without a brief length stores the medium default.
	var quoteID, creationID, courseID, unitID string
	if err = db.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id, owner_reference, pricing_version, snapshot, created_at, expires_at) VALUES($1::uuid, 'lq3', $2, '{}', now(), now()+interval '10 minutes') RETURNING id::text`, learner, cfg.Version).Scan(&quoteID); err != nil {
		t.Fatal(err)
	}
	if err = db.Pool.QueryRow(ctx, `INSERT INTO course_creations(learner_id, draft_id, revision, quote_id, request, state) VALUES($1::uuid, gen_random_uuid(), 1, $2::uuid, '{}', 'enrolled') RETURNING id::text`, learner, quoteID).Scan(&creationID); err != nil {
		t.Fatal(err)
	}
	if err = db.Pool.QueryRow(ctx, `INSERT INTO courses(learner_id, creation_id, title, description) VALUES($1::uuid, $2::uuid, 'Sky', '') RETURNING id::text`, learner, creationID).Scan(&courseID); err != nil {
		t.Fatal(err)
	}
	if err = db.Pool.QueryRow(ctx, `INSERT INTO course_units(learner_id, course_id, authored_id, position, title) VALUES($1::uuid, $2::uuid, 'u1', 0, 'Basics') RETURNING id::text`, learner, courseID).Scan(&unitID); err != nil {
		t.Fatal(err)
	}
	var generatedID string
	if err = db.Pool.QueryRow(ctx, `INSERT INTO course_lesson_stubs(learner_id, unit_id, authored_id, position, title, goal, status) VALUES($1::uuid, $2::uuid, 'l1', 0, 'Stars', 'g', 'ready_to_generate') RETURNING id::text`, learner, unitID).Scan(&generatedID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO course_enrollments(learner_id, course_id) VALUES($1::uuid, $2::uuid)`, learner, courseID); err != nil {
		t.Fatal(err)
	}
	var length string
	if err = db.Pool.QueryRow(ctx, `SELECT lesson_length FROM courses WHERE id=$1::uuid`, courseID).Scan(&length); err != nil || length != "medium" {
		t.Fatalf("default length %q (%v)", length, err)
	}
	if _, err = db.Pool.Exec(ctx, `UPDATE courses SET lesson_length='epic' WHERE id=$1::uuid`, courseID); err == nil {
		t.Fatal("database accepted an unknown lesson length")
	}

	// The estimate is the active version's price plus narration, and reserves nothing.
	var before [3]int
	count := func() [3]int {
		var n [3]int
		if err := db.Pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM credit_jobs), (SELECT count(*) FROM pricing_quotes), (SELECT count(*) FROM credit_entries)`).Scan(&n[0], &n[1], &n[2]); err != nil {
			t.Fatal(err)
		}
		return n
	}
	before = count()
	estimate := func(path string) map[string]any {
		t.Helper()
		code, out := call("GET", path, nil, token)
		if code != 200 {
			t.Fatalf("%s: %d %v", path, code, out)
		}
		return out
	}
	path := "/v1/courses/" + courseID + "/lesson-estimate"
	withNarration := estimate(path)
	content := float64(cfg.LessonContentCredits("medium"))
	if withNarration["lesson_length"] != "medium" || withNarration["pricing_version"] != cfg.Version || withNarration["content_credits"] != content ||
		withNarration["narration"] != true || withNarration["narration_credits"].(float64) <= 0 || withNarration["credits"] != content+withNarration["narration_credits"].(float64) {
		t.Fatalf("estimate: %v", withNarration)
	}
	if _, err = db.Pool.Exec(ctx, `UPDATE learner_profiles SET narration=false WHERE learner_id=$1::uuid`, learner); err != nil {
		t.Fatal(err)
	}
	silent := estimate(path)
	if silent["narration"] != false || silent["narration_credits"] != float64(0) || silent["credits"] != content {
		t.Fatalf("narration off: %v", silent)
	}
	if forced := estimate(path + "?narration=true"); forced["credits"] != withNarration["credits"] {
		t.Fatalf("narration override: %v", forced)
	}
	if free := estimate("/v1/lesson-estimate?lesson_length=short&narration=false"); free["lesson_length"] != "short" || free["credits"] != float64(cfg.LessonContentCredits("short")) || free["course_id"] != nil {
		t.Fatalf("course-less estimate: %v", free)
	}
	if code, _ := call("GET", path, nil, other); code != 404 {
		t.Fatalf("another learner's estimate: %d", code)
	}
	if code, _ := call("GET", "/v1/lesson-estimate?lesson_length=epic", nil, token); code != 404 {
		t.Fatalf("unknown length estimate: %d", code)
	}

	// Changing the length: validated, owner only, event emitted once, estimate follows.
	lengthPath := "/v1/courses/" + courseID + "/lesson-length"
	for _, bad := range []any{map[string]string{"lesson_length": "epic"}, map[string]any{}, map[string]any{"lesson_length": "long", "x": 1}} {
		if code, out := call("PUT", lengthPath, bad, token); code != 400 || strings.Contains(fmt.Sprint(out["error"]), "Outline") {
			t.Fatalf("bad body %v: %d %v", bad, code, out)
		}
	}
	if code, out := call("PUT", lengthPath, map[string]string{"lesson_length": "long"}, other); code != 404 || strings.Contains(fmt.Sprint(out["error"]), "Outline") {
		t.Fatalf("another learner's change: %d %v", code, out)
	}
	if code, out := call("PUT", lengthPath, map[string]string{"lesson_length": "long"}, token); code != 200 || out["lesson_length"] != "long" {
		t.Fatalf("change: %d %v", code, out)
	}
	if code, _ := call("PUT", lengthPath, map[string]string{"lesson_length": "long"}, token); code != 200 {
		t.Fatal("repeat change failed")
	}
	events.mu.Lock()
	changed := 0
	for _, e := range events.events {
		if e.Event == "lesson_length_changed" {
			changed++
			if e.Properties["course_id"] != courseID || e.Properties["from"] != "medium" || e.Properties["to"] != "long" {
				t.Fatalf("event: %v", e.Properties)
			}
		}
	}
	events.mu.Unlock()
	if changed != 1 {
		t.Fatalf("lesson_length_changed events: %d", changed)
	}
	if long := estimate(path); long["lesson_length"] != "long" || long["content_credits"] != float64(cfg.LessonContentCredits("long")) {
		t.Fatalf("estimate after change: %v", long)
	}
	if code, out := call("GET", "/v1/courses/"+courseID, nil, token); code != 200 || out["lesson_length"] != "long" {
		t.Fatalf("course payload: %d %v", code, out)
	}
	if after := count(); after != before {
		t.Fatalf("estimates or length change wrote credit state: %v -> %v", before, after)
	}

	// A lesson_content quote for the Course carries the Course length; clients cannot choose one.
	if code, out := call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "course_id": courseID}, token); code != 200 {
		t.Fatalf("course quote: %d %v", code, out)
	} else if input, _ := out["input"].(map[string]any); input["lesson_length"] != "long" || out["content_ceiling"] != float64(cfg.LessonContentCredits("long")) {
		t.Fatalf("quote: %v", out)
	}
	if code, _ := call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "lesson_length": "short"}, token); code != 409 {
		t.Fatalf("client-chosen length: %d", code)
	}
	if code, _ := call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "course_id": courseID}, other); code != 409 {
		t.Fatalf("another learner's course quote: %d", code)
	}
	if code, _ := call("POST", "/v1/quotes", map[string]any{"action": "tutor_short", "course_id": courseID}, token); code != 409 {
		t.Fatalf("course id on another action: %d", code)
	}
	const noVoicesVersion = "test-lq3-no-lesson-voices"
	if _, err = db.Pool.Exec(ctx, `WITH stamp AS (SELECT now() AS at), source AS (SELECT config FROM pricing_versions WHERE version=$1) INSERT INTO pricing_versions(version,effective_from,approved,config) SELECT $2,stamp.at,true,jsonb_set(jsonb_set(source.config,'{version}',to_jsonb($2::text)),'{effective_from}',to_jsonb(stamp.at)) FROM source CROSS JOIN stamp`, cfg.Version, noVoicesVersion); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO pricing_quote_policies(version,policy) SELECT $2,jsonb_set(policy,'{voices}','[]'::jsonb) FROM pricing_quote_policies WHERE version=$1`, cfg.Version, noVoicesVersion); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO pricing_activation_events(version) VALUES($1)`, noVoicesVersion); err != nil {
		t.Fatal(err)
	}
	if code, _ := call("GET", path+"?narration=true", nil, token); code != 404 {
		t.Fatalf("estimate with no allowed narration voice: %d, want quote-policy rejection", code)
	}
	_ = generatedID
}

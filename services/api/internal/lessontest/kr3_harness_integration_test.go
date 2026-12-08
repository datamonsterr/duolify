//go:build integration

package lessontest_test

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
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/gamification"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/lessontest"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

type kr3Env struct {
	ctx              context.Context
	db               *store.Store
	cat              *pricing.Catalogue
	sink             *kr3EventSink
	call             func(method, path string, body any, token string) (int, map[string]any, string)
	token, owner     string
	currentTime      func() time.Time
	advanceTime      func(time.Duration)
	seedCourseLesson func(title, lessonTitle string, topics []string) (courseID, lessonID string)
}

func setupKR3(t *testing.T) *kr3Env {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Minute)
	t.Cleanup(cancel)

	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("kr3_review"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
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
	t.Cleanup(db.Close)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err = worker.Migrate(ctx, db.Pool, logger); err != nil {
		t.Fatal(err)
	}

	mail := new(accounts.MailSink)
	auth, err := accounts.New(db.Pool, strings.Repeat("test-key", 5), mail)
	if err != nil {
		t.Fatal(err)
	}
	cat, err := pricing.Load(ctx, db.Queries)
	if err != nil {
		t.Fatal(err)
	}
	sink := new(kr3EventSink)
	financial := credits.NewServiceWithCatalogue(db.Pool, nil, cat, sink)

	now := time.Date(2026, 12, 7, 15, 0, 0, 0, time.UTC)
	var clockMu sync.Mutex
	currentTime := func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	advanceTime := func(d time.Duration) {
		clockMu.Lock()
		defer clockMu.Unlock()
		now = now.Add(d)
	}

	xpSvc := gamification.NewWithClock(db.Pool, sink, currentTime)
	lessonSvc := lessontest.New(lessontest.Options{
		Pool:      db.Pool,
		Financial: financial,
		Events:    sink,
		Now:       currentTime,
	})
	router := httpapi.New(httpapi.Dependencies{
		Accounts:                auth,
		Credits:                 financial,
		Gamification:            xpSvc,
		LessonTest:              lessonSvc,
		Review:                  http.HandlerFunc(lessonSvc.ServeReviewHTTP),
		LessonTestTracerEnabled: true,
		RetentionReviewEnabled:  true,
		ConfidenceTapEnabled:    true,
	}, logger)

	call := func(method, path string, body any, token string) (int, map[string]any, string) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			reader = bytes.NewReader(raw)
		}
		req := httptest.NewRequestWithContext(ctx, method, path, reader)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		var parsed map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &parsed)
		return rec.Code, parsed, rec.Body.String()
	}

	const email = "kr3-learner@example.com"
	if code, _, raw := call("POST", "/v1/auth/code", map[string]any{"email": email, "age_confirmed": true, "locale": "en", "time_zone": "UTC"}, ""); code != 202 {
		t.Fatalf("auth code: %d %s", code, raw)
	}
	code, verifyOut, verifyRaw := call("POST", "/v1/auth/verify", map[string]any{"email": email, "code": mail.Code(email), "age_confirmed": true, "locale": "en", "time_zone": "UTC"}, "")
	if code != 200 {
		t.Fatalf("verify: %d %s", code, verifyRaw)
	}
	token := verifyOut["access_token"].(string)
	var owner string
	if err := db.Pool.QueryRow(ctx, `SELECT id::text FROM learners LIMIT 1`).Scan(&owner); err != nil {
		t.Fatal(err)
	}

	// Verify /v1/features exposes retention_review and confidence_tap
	fCode, fOut, fRaw := call("GET", "/v1/features", nil, "")
	if fCode != 200 || fOut["retention_review"] != true || fOut["confidence_tap"] != true {
		t.Fatalf("features: %d %s", fCode, fRaw)
	}

	seedCourseLesson := func(title, lessonTitle string, topics []string) (courseID, lessonID string) {
		var quoteID, creationID string
		if err := db.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at) VALUES($1::uuid,'seed-ref',$2,'{}',now(),now()+interval '10 minutes') RETURNING id::text`, owner, cat.Config().Version).Scan(&quoteID); err != nil {
			t.Fatal(err)
		}
		if err := db.Pool.QueryRow(ctx, `INSERT INTO course_creations(learner_id,draft_id,revision,quote_id,request,state) VALUES($1::uuid,gen_random_uuid(),1,$2::uuid,'{}','enrolled') RETURNING id::text`, owner, quoteID).Scan(&creationID); err != nil {
			t.Fatal(err)
		}
		if err := db.Pool.QueryRow(ctx, `INSERT INTO courses(learner_id,creation_id,title,description) VALUES($1::uuid,$2::uuid,$3,'desc') RETURNING id::text`, owner, creationID, title).Scan(&courseID); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Pool.Exec(ctx, `INSERT INTO course_enrollments(learner_id,course_id) VALUES($1::uuid,$2::uuid)`, owner, courseID); err != nil {
			t.Fatal(err)
		}
		var unitID string
		if err := db.Pool.QueryRow(ctx, `INSERT INTO course_units(learner_id,course_id,authored_id,position,title) VALUES($1::uuid,$2::uuid,'u1',0,'Unit 1') RETURNING id::text`, owner, courseID).Scan(&unitID); err != nil {
			t.Fatal(err)
		}
		if err := db.Pool.QueryRow(ctx, `INSERT INTO course_lesson_stubs(learner_id,unit_id,authored_id,position,title,goal,status) VALUES($1::uuid,$2::uuid,'l1',0,$3,'Goal','current') RETURNING id::text`, owner, unitID, lessonTitle).Scan(&lessonID); err != nil {
			t.Fatal(err)
		}
		for i, topic := range topics {
			if _, err := db.Pool.Exec(ctx, `INSERT INTO lesson_slides(lesson_stub_id,learner_id,position,slide_id,html,duration_ms,narration,topic_ids) VALUES($1::uuid,$2::uuid,$3,$4,'<div id="root">Slide</div>',3000,'Narration',ARRAY[$5])`, lessonID, owner, i, fmt.Sprintf("s%d", i), topic); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Pool.Exec(ctx, `INSERT INTO lesson_questions(lesson_stub_id,learner_id,topic_id,position,prompt,choices,answer_index,explanation) VALUES($1::uuid,$2::uuid,$3,$4,$5,'["Correct Choice","Wrong Choice"]'::jsonb,0,'Because of physics.')`, lessonID, owner, topic, i, "Base question for "+topic); err != nil {
				t.Fatal(err)
			}
			variants := []map[string]any{
				{"question_id": topic + "-v1", "topic_id": topic, "variant_of": "q", "prompt": "Variant 1 for " + topic, "choices": []string{"Variant Right", "Variant Wrong"}, "answer_index": 0, "explanation": "Variant 1 explanation."},
				{"question_id": topic + "-v2", "topic_id": topic, "variant_of": "q", "prompt": "Variant 2 for " + topic, "choices": []string{"Variant Wrong 2", "Variant Right 2"}, "answer_index": 1, "explanation": "Variant 2 explanation."},
			}
			vRaw, _ := json.Marshal(variants)
			if _, err := db.Pool.Exec(ctx, `INSERT INTO lesson_retry_pools(lesson_stub_id,learner_id,topic_id,variants) VALUES($1::uuid,$2::uuid,$3,$4)`, lessonID, owner, topic, vRaw); err != nil {
				t.Fatal(err)
			}
		}
		return courseID, lessonID
	}
	return &kr3Env{ctx: ctx, db: db, cat: cat, sink: sink, call: call, token: token, owner: owner, currentTime: currentTime, advanceTime: advanceTime, seedCourseLesson: seedCourseLesson}
}

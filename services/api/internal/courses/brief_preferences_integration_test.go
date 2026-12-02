//go:build integration

package courses_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http/httptest"
	"testing"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/backup"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	backend "github.com/datamonsterr/duolify/services/api/internal/engine"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
	"google.golang.org/grpc"
)

func TestBuilderBriefRoundTripAndLegacyHash(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("brief"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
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
	database, err := store.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	const owner = "cb020000-0000-4000-8000-000000000001"
	if _, err = database.Pool.Exec(ctx, `INSERT INTO learners(id,display_name) VALUES($1::uuid,'Brief learner')`, owner); err != nil {
		t.Fatal(err)
	}
	if _, err = database.Pool.Exec(ctx, `INSERT INTO learners(id,display_name) VALUES('cb020000-0000-4000-8000-000000000003','Other learner')`); err != nil {
		t.Fatal(err)
	}
	if _, err = database.Pool.Exec(ctx, `INSERT INTO characters(id,learner_id) VALUES('cb020000-0000-4000-8000-000000000099','cb020000-0000-4000-8000-000000000003')`); err != nil {
		t.Fatal(err)
	}
	lis, err := new(net.ListenConfig).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	rpc := grpc.NewServer()
	enginev1.RegisterEngineServiceServer(rpc, briefEngine{})
	go func() { _ = rpc.Serve(lis) }()
	defer rpc.Stop()
	engine, err := backend.New("http://"+lis.Addr().String(), 15*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = engine.Close() }()
	cat, err := pricing.LoadDevelopment(ctx, database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	svc := courses.New(courses.Options{Pool: database.Pool, Engine: engine, Pricing: cat, Environment: "test"})
	call := func(method, path string, body any) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(accounts.WithLearnerID(ctx, owner), method, path, bytes.NewReader(mustJSON(body)))
		w := httptest.NewRecorder()
		svc.ServeHTTP(w, r)
		return w
	}
	var legacyID string
	const legacy = `{"topic":"Sky","goal":"","include_topics":"","skip_topics":"","level":"","maths":"","viewing_conditions":"","lesson_length":"6 minutes","language":""}`
	var old courses.Brief
	if err = json.Unmarshal([]byte(legacy), &old); err != nil {
		t.Fatal(err)
	}
	oldHash := old.Hash()
	if err = database.Pool.QueryRow(ctx, `INSERT INTO course_brief_revisions(learner_id,brief,content_hash) VALUES($1::uuid,$2::jsonb,$3) RETURNING id::text`, owner, legacy, oldHash).Scan(&legacyID); err != nil {
		t.Fatal(err)
	}
	var legacyVersion int
	if err = database.Pool.QueryRow(ctx, `SELECT brief_schema_version FROM course_brief_revisions WHERE id=$1::uuid`, legacyID).Scan(&legacyVersion); err != nil || legacyVersion != 1 {
		t.Fatalf("legacy schema version %d %v", legacyVersion, err)
	}
	for _, character := range []any{nil, "cb020000-0000-4000-8000-000000000002"} {
		if character != nil {
			if _, err = database.Pool.Exec(ctx, `INSERT INTO characters(id,learner_id) VALUES($1::uuid,$2::uuid)`, character, owner); err != nil {
				t.Fatal(err)
			}
		}
		b := map[string]any{"brief_schema_version": 2, "topic": "Sky", "duration": "3m", "days_per_week": 7, "lesson_length": "10", "character_id": character, "lesson_styles": []string{"visual", "hands"}}
		chat := call("POST", "/v1/course-brief/chat", map[string]any{"brief": b, "current_step": "topic", "answer": "Sky"})
		if chat.Code != 200 {
			t.Fatalf("gRPC round trip %d %s", chat.Code, chat.Body)
		}
		var turn struct {
			Brief courses.Brief `json:"brief"`
		}
		if err = json.Unmarshal(chat.Body.Bytes(), &turn); err != nil {
			t.Fatal(err)
		}
		w := call("POST", "/v1/course-brief/confirm", map[string]any{"confirmed": true, "brief": b})
		if w.Code != 201 {
			t.Fatalf("confirm %d %s", w.Code, w.Body)
		}
		var revision struct {
			ID    string        `json:"id"`
			Brief courses.Brief `json:"brief"`
			Hash  string        `json:"content_hash"`
		}
		if err = json.Unmarshal(w.Body.Bytes(), &revision); err != nil {
			t.Fatal(err)
		}
		if revision.Hash != revision.Brief.Hash() {
			t.Fatal("stored v2 hash differs")
		}
		if turn.Brief.Hash() != revision.Hash {
			t.Fatal("gRPC dropped brief preferences")
		}
		read := call("GET", "/v1/course-brief/revisions/"+revision.ID, nil)
		if read.Code != 200 {
			t.Fatalf("read %d %s", read.Code, read.Body)
		}
		var saved map[string]any
		if err = json.Unmarshal(read.Body.Bytes(), &saved); err != nil {
			t.Fatal(err)
		}
		prefs := saved["brief"].(map[string]any)
		if prefs["character_id"] != character || prefs["duration"] != "3m" || prefs["days_per_week"] != float64(7) || prefs["brief_schema_version"] != float64(2) {
			t.Fatalf("lost preferences %v", prefs)
		}
		var version int
		if err = database.Pool.QueryRow(ctx, `SELECT brief_schema_version FROM course_brief_revisions WHERE id=$1::uuid`, revision.ID).Scan(&version); err != nil || version != 2 {
			t.Fatalf("schema version %d %v", version, err)
		}
	}
	// Missing selection and foreign/nonexistent Characters must fail before saving.
	for _, b := range []map[string]any{
		{"brief_schema_version": 2, "topic": "Sky", "duration": "1m", "days_per_week": 4, "lesson_length": "5", "lesson_styles": []string{}},
		{"brief_schema_version": 2, "topic": "Sky", "duration": "1m", "days_per_week": 4, "lesson_length": "5", "character_id": "cb020000-0000-4000-8000-000000000099", "lesson_styles": []string{}},
		{"brief_schema_version": 2, "topic": "Sky", "duration": "1m", "days_per_week": 4, "lesson_length": "5", "character_id": "cb020000-0000-4000-8000-000000000098", "lesson_styles": []string{}},
	} {
		if w := call("POST", "/v1/course-brief/confirm", map[string]any{"confirmed": true, "brief": b}); w.Code != 400 {
			t.Fatalf("invalid selection %d %s", w.Code, w.Body)
		}
	}
	read := call("GET", "/v1/course-brief/revisions/"+legacyID, nil)
	var saved struct {
		Brief courses.Brief `json:"brief"`
		Hash  string        `json:"content_hash"`
	}
	if err = json.Unmarshal(read.Body.Bytes(), &saved); err != nil || read.Code != 200 || saved.Hash != oldHash || saved.Brief.Hash() != oldHash {
		t.Fatalf("legacy changed: %s %v", read.Body, err)
	}
	if _, err = database.Pool.Exec(ctx, `UPDATE course_brief_revisions SET brief_schema_version=2 WHERE id=$1::uuid`, legacyID); err == nil {
		t.Fatal("immutable legacy version changed")
	}
	if err = backup.Anonymize(ctx, database.Pool); err != nil {
		t.Fatal(err)
	}
	var remaining int
	if err = database.Pool.QueryRow(ctx, `SELECT count(*) FROM course_brief_revisions WHERE brief <> '{}'::jsonb`).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("preferences survived anonymization %d %v", remaining, err)
	}
}

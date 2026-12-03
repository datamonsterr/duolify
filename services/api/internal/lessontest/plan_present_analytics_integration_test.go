//go:build integration

package lessontest_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestLessonGenerationEmitsPlanPresentOnAIGeneration(t *testing.T) {
	f := newReviewFixture(t)
	ctx := t.Context()

	// Opt the learner in so DispatchOutbox delivers events to the analytics sink.
	if _, err := f.db.Pool.Exec(ctx, `
		INSERT INTO learner_profiles(learner_id, analytics_opt_out, time_zone)
		VALUES($1::uuid, false, 'UTC')
		ON CONFLICT (learner_id) DO UPDATE SET analytics_opt_out=false`, f.owner); err != nil {
		t.Fatal(err)
	}

	// Ensure enough credits for multiple generations + quick_note check.
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO credit_entries(learner_id, amount, kind, reference) VALUES($1::uuid, 1000, 'purchase', 'plan-present-test')`, f.owner); err != nil {
		t.Fatal(err)
	}

	// 1. Lesson without stored plan -> plan_present=false.
	jobWithoutPlan := f.prepare(t)
	if err := f.service.RunLessonGeneration(ctx, jobWithoutPlan); err != nil {
		t.Fatalf("RunLessonGeneration without plan failed: %v", err)
	}
	if f.engine.request == nil || f.engine.request.GetLesson().GetPlan() != nil {
		t.Fatalf("expected nil Plan on request without stored plan, got %+v", f.engine.request.GetLesson().GetPlan())
	}

	// 2. Lesson with stored plan -> plan_present=true.
	plan := &enginev1.LessonPlan{
		Objective:      "Explain solar eclipses",
		KeyPoints:      []string{"Moon blocks the Sun", "Umbra creates totality"},
		Misconceptions: []string{"Eclipses happen every month"},
		ExampleHint:    "Compare shadows with a lamp and coin",
	}
	planRaw, err := (protojson.MarshalOptions{UseProtoNames: true, EmitUnpopulated: true}).Marshal(plan)
	if err != nil {
		t.Fatal(err)
	}
	plannedLessonID := insertLessonStubWithPlan(t, f, "Eclipses", planRaw)
	f.lesson = plannedLessonID
	jobWithPlan := f.prepare(t)
	if err := f.service.RunLessonGeneration(ctx, jobWithPlan); err != nil {
		t.Fatalf("RunLessonGeneration with plan failed: %v", err)
	}
	if f.engine.request == nil || f.engine.request.GetLesson().GetPlan() == nil {
		t.Fatal("expected non-nil Plan on request with stored plan")
	}

	// 3. Failed lesson generation with stored plan -> plan_present=true.
	failedPlannedLessonID := insertLessonStubWithPlan(t, f, "Tides", planRaw)
	f.lesson = failedPlannedLessonID
	jobFailedWithPlan := f.prepare(t)
	f.engine.err = errors.New("provider unavailable")
	if err := f.service.RunLessonGeneration(ctx, jobFailedWithPlan); err == nil {
		t.Fatal("expected failed generation error")
	}
	f.engine.err = nil

	// 4. Non-lesson feature ($ai_generation for quick_note) -> omits plan_present.
	quotes := pricing.NewQuotes(f.db.Pool)
	noteQuote, err := quotes.Create(ctx, f.owner, pricing.QuoteInput{Action: "quick_note"})
	if err != nil {
		t.Fatal(err)
	}
	if err := quotes.Accept(ctx, f.owner, noteQuote.ID); err != nil {
		t.Fatal(err)
	}
	noteJob, err := f.financial.Reserve(ctx, f.owner, noteQuote.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.financial.Settle(ctx, f.owner, noteJob.ID, []*enginev1.Usage{{
		Provider:     noteQuote.Rate.Provider,
		Model:        noteQuote.Rate.Model,
		Attempt:      1,
		Component:    "content",
		InputTokens:  50,
		OutputTokens: 20,
		Delivered:    true,
	}}); err != nil {
		t.Fatal(err)
	}

	// Dispatch outbox through the analytics sanitizer and verify delivered $ai_generation payloads.
	type captured struct {
		Event      string         `json:"event"`
		Properties map[string]any `json:"properties"`
	}
	var mu sync.Mutex
	var delivered []captured
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var batch struct {
			Batch []captured `json:"batch"`
		}
		if err := json.NewDecoder(r.Body).Decode(&batch); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		mu.Lock()
		delivered = append(delivered, batch.Batch...)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"status":"Ok"}`))
	}))
	defer sink.Close()

	wrapper, err := analytics.New("synthetic-plan-present-key", sink.URL, func(context.Context, string) (bool, error) {
		return true, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	cat, err := pricing.Load(ctx, f.db.Queries)
	if err != nil {
		t.Fatal(err)
	}
	dispatcher := credits.NewServiceWithCatalogue(f.db.Pool, nil, cat, wrapper)
	if err := dispatcher.DispatchOutbox(ctx); err != nil {
		t.Fatal(err)
	}
	if err := wrapper.Close(); err != nil {
		t.Fatal(err)
	}

	mu.Lock()
	defer mu.Unlock()

	var lessonGens []map[string]any
	var noteGens []map[string]any
	for _, ev := range delivered {
		if ev.Event != "$ai_generation" {
			continue
		}
		switch ev.Properties["feature"] {
		case "lesson_content":
			lessonGens = append(lessonGens, ev.Properties)
		case "quick_note":
			noteGens = append(noteGens, ev.Properties)
		}
	}

	if len(lessonGens) != 3 {
		t.Fatalf("expected 3 lesson_content $ai_generation events, got %d (%+v)", len(lessonGens), lessonGens)
	}
	wantPlanPresent := []bool{false, true, true}
	for i, want := range wantPlanPresent {
		got, ok := lessonGens[i]["plan_present"].(bool)
		if !ok || got != want {
			t.Fatalf("lesson_content $ai_generation[%d] plan_present=%v (ok=%v), want %v; props=%+v", i, lessonGens[i]["plan_present"], ok, want, lessonGens[i])
		}
	}
	if len(noteGens) != 1 {
		t.Fatalf("expected 1 quick_note $ai_generation event, got %d", len(noteGens))
	}
	if _, exists := noteGens[0]["plan_present"]; exists {
		t.Fatalf("quick_note $ai_generation must omit plan_present, got %+v", noteGens[0])
	}
}

func insertLessonStubWithPlan(t *testing.T, f *reviewFixture, title string, planRaw []byte) string {
	t.Helper()
	var lessonID string
	err := f.db.Pool.QueryRow(t.Context(), `
		WITH q AS (
			INSERT INTO pricing_quotes(learner_id, owner_reference, pricing_version, snapshot, created_at, expires_at)
			SELECT $1::uuid, 'seed-ref', pricing_version, '{}', now(), now()+interval '10 minutes'
			FROM pricing_quotes WHERE learner_id=$1::uuid LIMIT 1
			RETURNING id
		),
		cr AS (
			INSERT INTO course_creations(learner_id, draft_id, revision, quote_id, request, state)
			SELECT $1::uuid, gen_random_uuid(), 1, q.id, '{}', 'enrolled' FROM q
			RETURNING id
		),
		c AS (
			INSERT INTO courses(learner_id, creation_id, title)
			SELECT $1::uuid, cr.id, $2 FROM cr
			RETURNING id
		),
		u AS (
			INSERT INTO course_units(learner_id, course_id, authored_id, position, title)
			SELECT $1::uuid, c.id, 'u1', 0, $2 FROM c
			RETURNING id, course_id
		),
		e AS (
			INSERT INTO course_enrollments(learner_id, course_id)
			SELECT $1::uuid, c.id FROM c
		)
		INSERT INTO course_lesson_stubs(learner_id, unit_id, authored_id, position, title, goal, status, plan)
		SELECT $1::uuid, u.id, 'l1', 0, $2, 'Learn ' || $2, 'ready_to_generate', $3::jsonb FROM u
		RETURNING id::text
	`, f.owner, title, planRaw).Scan(&lessonID)
	if err != nil {
		t.Fatal(err)
	}
	return lessonID
}

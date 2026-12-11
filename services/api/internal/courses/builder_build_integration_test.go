//go:build integration

package courses_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
)

// countingLessons is the Lesson engine for builds: a valid Lesson whose slide names its requested
// Lesson, with scripted failures and a shutdown hook.
type countingLessons struct {
	*revisingLessons
	mu       sync.Mutex
	byLesson map[string]int
	failFor  map[string]int // lesson ID -> remaining failures
	onLesson func(lessonID string, n int)
	building bool // set once Approve ran: only then do Lessons carry their title
}

func newCountingLessons(base *revisingLessons) *countingLessons {
	return &countingLessons{revisingLessons: base, byLesson: map[string]int{}, failFor: map[string]int{}}
}

func (e *countingLessons) GenerateLesson(ctx context.Context, r *enginev1.GenerateLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	id := r.GetLesson().GetLessonId()
	e.mu.Lock()
	e.byLesson[id]++
	n := e.byLesson[id]
	failing := e.failFor[id] > 0
	if failing {
		e.failFor[id]--
	}
	hook := e.onLesson
	e.mu.Unlock()
	if hook != nil {
		hook(id, n)
	}
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	if failing {
		return nil, nil, errors.New("all providers failed")
	}
	lesson, usage, err := e.scriptedLessons.GenerateLesson(ctx, r)
	if err != nil {
		return nil, nil, err
	}
	e.mu.Lock()
	building := e.building
	e.mu.Unlock()
	if building {
		lesson.Slides[0].Html = fmt.Sprintf(`<div id="root"><h1>%s</h1></div>`, r.GetLesson().GetTitle())
		usage = append(usage, &enginev1.Usage{Provider: "mock", Model: "mock-lesson", Attempt: 1, Component: "content", Delivered: true, InputTokens: 5, OutputTokens: 5})
	}
	return lesson, usage, nil
}

// startBuild forgets the Lesson 1 preview call and counts only the approved build's calls.
func (e *countingLessons) startBuild() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.byLesson, e.failFor, e.onLesson, e.building = map[string]int{}, map[string]int{}, nil, true
}

func (e *countingLessons) calls(id string) int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.byLesson[id]
}

func (e *countingLessons) total() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	n := 0
	for _, c := range e.byLesson {
		n += c
	}
	return n
}

type approvedBuild struct {
	h        *approvalHarness
	engine   *countingLessons
	session  courses.BuilderSession
	approval string
	version  string
	lessons  int
}

func (h *approvalHarness) approvedBuild(name string) approvedBuild {
	h.t.Helper()
	engine := h.counting
	ready := h.readySession(name)
	engine.startBuild()
	h.fund(1000)
	version := *ready.HeadPreviewVersionID
	status, approved := h.approve(h.token, ready.SessionID, name+"-approve", ready.Revision, "action-"+name, *ready.PlanID, version)
	if status != 200 || approved.State != "building" || approved.JobID == nil {
		h.t.Fatalf("approve: %d %+v", status, approved)
	}
	var approval string
	if err := h.pool.QueryRow(h.t.Context(), `SELECT id::text FROM builder_approvals WHERE session_id=$1::uuid`, ready.SessionID).Scan(&approval); err != nil {
		h.t.Fatal(err)
	}
	if *approved.JobID != approval {
		h.t.Fatalf("session job %s is not the approval %s", *approved.JobID, approval)
	}
	var lessons int
	if err := h.pool.QueryRow(h.t.Context(), `SELECT lesson_count FROM builder_plans WHERE id=$1::uuid`, *ready.PlanID).Scan(&lessons); err != nil {
		h.t.Fatal(err)
	}
	if lessons < 3 {
		h.t.Fatalf("plan too small for build tests: %d", lessons)
	}
	return approvedBuild{h: h, engine: engine, session: approved, approval: approval, version: version, lessons: lessons}
}

// planOrder lists the saved plan's Lesson IDs in outline order.
func (b approvedBuild) planOrder() []string {
	b.h.t.Helper()
	plan, err := b.h.service.LoadBuilderPlan(b.h.t.Context(), b.h.learner, b.session.SessionID, *b.session.PlanID)
	if err != nil {
		b.h.t.Fatal(err)
	}
	var ids []string
	for _, unit := range plan.Units {
		for _, lesson := range unit.Lessons {
			ids = append(ids, lesson.ID)
		}
	}
	return ids
}

func (b approvedBuild) run(ctx context.Context) error {
	return b.h.service.RunBuilderBuild(ctx, b.approval, false)
}

func (b approvedBuild) installed() int {
	return b.h.count(`SELECT count(*) FROM builder_build_lessons WHERE approval_id=$1::uuid AND state='installed'`, b.approval)
}

// The approved build installs the selected version as Lesson 1, generates each remaining Lesson
// exactly once in outline order, settles once and closes the session. Prebuilt Lessons stay locked.
func TestBuilderBuildInstallsRemainingOnce(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb1")
	var before string
	if err := h.pool.QueryRow(t.Context(), `SELECT md5(lesson::text) FROM builder_preview_versions WHERE id=$1::uuid`, b.version).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if n := b.engine.total(); n != 0 {
		t.Fatalf("provider call before the build ran: %d", n)
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := b.installed(); got != b.lessons {
		t.Fatalf("installed %d of %d lessons", got, b.lessons)
	}
	if got := b.engine.total(); got != b.lessons-1 {
		t.Fatalf("provider calls %d, want one per remaining lesson (%d)", got, b.lessons-1)
	}
	// Outline order: ordinals follow the saved plan, unit by unit.
	for i, want := range b.planOrder() {
		var got string
		if err := h.pool.QueryRow(t.Context(), `SELECT authored_id FROM builder_build_lessons WHERE approval_id=$1::uuid AND ordinal=$2`, b.approval, i).Scan(&got); err != nil || got != want {
			t.Fatalf("ordinal %d is %q, want %q (%v)", i, got, want, err)
		}
	}
	// Lesson 1 is the selected version, copied; the preview row is untouched.
	var html, previewHTML string
	if err := h.pool.QueryRow(t.Context(), `SELECT s.html FROM lesson_slides s JOIN builder_build_lessons l ON l.lesson_stub_id=s.lesson_stub_id WHERE l.approval_id=$1::uuid AND l.ordinal=0 AND s.position=0`, b.approval).Scan(&html); err != nil {
		t.Fatal(err)
	}
	if err := h.pool.QueryRow(t.Context(), `SELECT lesson->'slides'->0->>'html' FROM builder_preview_versions WHERE id=$1::uuid`, b.version).Scan(&previewHTML); err != nil {
		t.Fatal(err)
	}
	if html != previewHTML {
		t.Fatalf("lesson 1 is not the selected version: %q vs %q", html, previewHTML)
	}
	var after string
	if err := h.pool.QueryRow(t.Context(), `SELECT md5(lesson::text) FROM builder_preview_versions WHERE id=$1::uuid`, b.version).Scan(&after); err != nil || after != before {
		t.Fatalf("preview version mutated: %v", err)
	}
	// One settlement, session built with a receipt, request completed.
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='settled'`, h.learner); n != 1 {
		t.Fatalf("settled jobs: %d", n)
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE id=$1::uuid AND state='settled'`, b.approval); n != 1 {
		t.Fatal("approval not settled")
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE approval_id=$1::uuid AND state='completed'`, b.approval); n != 1 {
		t.Fatal("request not completed")
	}
	done := h.session(b.session.SessionID)
	if done.State != "built" {
		t.Fatalf("session state %s", done.State)
	}
	last := done.Turns[len(done.Turns)-1]
	if last.Blocks[0].Type != "progress.live" || last.Blocks[0].Payload["completed_count"] != last.Blocks[0].Payload["total_count"] {
		t.Fatalf("closing turn is not a receipt: %+v", last.Blocks[0])
	}
	// Re-running a finished build changes nothing: no provider call, no second settlement.
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if b.engine.total() != b.lessons-1 || h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='settled'`, h.learner) != 1 {
		t.Fatal("a finished build did work again")
	}
}

// Generation never unlocks, completes or rewards: only Lesson 1 opens; every other prebuilt Lesson
// stays locked and no pass, completion or progress row exists.
func TestBuilderPrebuiltLessonsRemainProgressionLocked(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb2")
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if n := h.count(`SELECT count(*) FROM builder_build_lessons l JOIN course_lesson_stubs s ON s.id=l.lesson_stub_id WHERE l.approval_id=$1::uuid AND l.ordinal=0 AND s.status='current'`, b.approval); n != 1 {
		t.Fatal("lesson 1 did not open")
	}
	if n := h.count(`SELECT count(*) FROM builder_build_lessons l JOIN course_lesson_stubs s ON s.id=l.lesson_stub_id WHERE l.approval_id=$1::uuid AND l.ordinal>0 AND s.status='locked'`, b.approval); n != b.lessons-1 {
		t.Fatalf("prebuilt lessons not locked: %d of %d", n, b.lessons-1)
	}
	if n := h.count(`SELECT count(*) FROM generated_lessons WHERE learner_id=$1::uuid`, h.learner); n != b.lessons {
		t.Fatalf("generated content rows: %d", n)
	}
	for _, table := range []string{"lesson_completion_outbox", "lesson_test_sessions", "lesson_generations"} {
		if n := h.count(`SELECT count(*) FROM `+table+` WHERE learner_id=$1::uuid`, h.learner); n != 0 {
			t.Fatalf("%s has %d rows: building must not complete, pass or generate through the learner flow", table, n)
		}
	}
	// The built Lesson 2 has a test and a retry pool ready for when the previous test is passed.
	if n := h.count(`SELECT count(*) FROM lesson_retry_pools p JOIN builder_build_lessons l ON l.lesson_stub_id=p.lesson_stub_id WHERE l.approval_id=$1::uuid AND l.ordinal=1`, b.approval); n < 1 {
		t.Fatal("lesson 2 has no retry pool")
	}
}

// A worker that dies mid-build resumes at the first unfinished Lesson: installed Lessons are never
// generated again and the hold is settled once.
func TestBuilderBuildResumesAfterWorkerRestart(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb3")
	killed, kill := context.WithCancel(t.Context())
	var plan []string
	b.engine.onLesson = func(id string, _ int) {
		plan = append(plan, id)
		if len(plan) == 2 { // the second remaining Lesson is interrupted mid-provider-call
			kill()
		}
	}
	if err := b.run(killed); err == nil {
		t.Fatal("interrupted build reported success")
	}
	if got := b.installed(); got != 2 {
		t.Fatalf("after the restart point: %d installed (lesson 1 and one generated lesson)", got)
	}
	if n := h.count(`SELECT count(*) FROM builder_build_requests WHERE approval_id=$1::uuid AND state='started'`, b.approval); n != 1 {
		t.Fatal("interrupted build lost its request")
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='settled'`, h.learner); n != 0 {
		t.Fatal("an unfinished build settled")
	}
	b.engine.onLesson = nil
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := b.installed(); got != b.lessons {
		t.Fatalf("installed %d of %d after restart", got, b.lessons)
	}
	// The first generated Lesson was installed once and is never regenerated; only the interrupted
	// Lesson was called twice.
	repeats := 0
	for id, n := range b.engine.byLesson {
		if n > 2 {
			t.Fatalf("lesson %s generated %d times", id, n)
		}
		if n == 2 {
			repeats++
		}
	}
	if repeats != 1 || b.engine.total() != b.lessons {
		t.Fatalf("calls: total %d (lessons %d), repeated lessons %d", b.engine.total(), b.lessons, repeats)
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='settled'`, h.learner); n != 1 {
		t.Fatalf("settled jobs: %d", n)
	}
}

// A Lesson that keeps failing ends the round with a retryable error; the hold stays reserved and
// the retry runs only the unfinished Lessons, then settles once.
func TestBuilderBuildRetriesOnlyUnfinishedWork(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb4")
	target := b.planOrder()[2]
	b.engine.failFor[target] = 3
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	failed := h.session(b.session.SessionID)
	if failed.State != "build_failed" {
		t.Fatalf("state %s", failed.State)
	}
	errBlock := failed.Turns[len(failed.Turns)-1].Blocks[0]
	if errBlock.Type != "status.error" || errBlock.Payload["reason_code"] != "unavailable" || errBlock.Payload["retry_action_id"] == nil {
		t.Fatalf("failure turn: %+v", errBlock)
	}
	if got := b.installed(); got != 2 {
		t.Fatalf("installed %d", got)
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='reserved'`, h.learner); n != 1 {
		t.Fatal("failure released or settled the hold")
	}
	retry := lastAction(t, failed, "retry_job")
	status, _ := h.call("POST", "/v1/builder-sessions/"+failed.SessionID+"/retry", h.token, map[string]string{"Idempotency-Key": "bb4-retry", "If-Match": fmt.Sprintf(`"%d"`, failed.Revision)}, map[string]any{"action_id": retry.ActionID, "job_id": b.approval})
	if status != 200 {
		t.Fatalf("retry: %d", status)
	}
	if got := h.session(failed.SessionID).State; got != "building" {
		t.Fatalf("retried state %s", got)
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := b.installed(); got != b.lessons {
		t.Fatalf("installed %d of %d", got, b.lessons)
	}
	for id, n := range b.engine.byLesson {
		if id != target && n != 1 {
			t.Fatalf("finished lesson %s generated %d times", id, n)
		}
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='settled'`, h.learner); n != 1 {
		t.Fatalf("settled jobs: %d", n)
	}
}

// Stop ends the round at a Lesson boundary and keeps finished work and the hold.
func TestBuilderBuildStopKeepsFinishedWork(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb5")
	b.engine.onLesson = func(string, int) {
		// The Learner presses Stop while the first remaining Lesson is generating.
		if _, err := h.pool.Exec(context.Background(), `UPDATE builder_build_requests SET stop_requested=true WHERE approval_id=$1::uuid`, b.approval); err != nil {
			t.Error(err)
		}
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	stopped := h.session(b.session.SessionID)
	block := stopped.Turns[len(stopped.Turns)-1].Blocks[0]
	if stopped.State != "build_failed" || block.Payload["reason_code"] != "stopped" {
		t.Fatalf("stop: %s %+v", stopped.State, block.Payload)
	}
	if got := b.installed(); got != 2 {
		t.Fatalf("stopped build installed %d, want lesson 1 and the lesson that was generating", got)
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='reserved'`, h.learner); n != 1 {
		t.Fatal("stop released the hold")
	}
}

// The approval hold's own deadline is short. Approve leases it and the build keeps it alive; once
// the lease lapses the build abandons: it releases the hold and delivers nothing more.
func TestBuilderBuildLeasesAndAbandonsTheHold(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb6")
	var left time.Duration
	var secs float64
	if err := h.pool.QueryRow(t.Context(), `SELECT extract(epoch FROM deadline_at-clock_timestamp()) FROM credit_jobs WHERE learner_id=$1::uuid AND state='reserved'`, h.learner).Scan(&secs); err != nil {
		t.Fatal(err)
	}
	left = time.Duration(secs * float64(time.Second))
	if left < 5*time.Minute {
		t.Fatalf("approval hold lease is only %s", left)
	}
	// The lease lapses (a worker that never heartbeated): the build abandons the hold.
	if _, err := h.pool.Exec(t.Context(), `UPDATE credit_jobs SET deadline_at=clock_timestamp()-interval '1 second' WHERE learner_id=$1::uuid AND state='reserved'`, h.learner); err != nil {
		t.Fatal(err)
	}
	if err := b.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	if b.engine.total() != 0 || b.installed() != 0 {
		t.Fatal("a lapsed hold still built lessons")
	}
	if n := h.count(`SELECT count(*) FROM builder_approvals WHERE id=$1::uuid AND state='released'`, b.approval); n != 1 {
		t.Fatal("approval not released")
	}
	if n := h.count(`SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid AND state='settled'`, h.learner); n != 0 {
		t.Fatal("abandoned hold was captured")
	}
	gone := h.session(b.session.SessionID)
	if gone.State != "build_failed" || strings.Contains(fmt.Sprint(gone.Turns[len(gone.Turns)-1].Blocks[0].Payload["retry_action_id"]), "action") {
		t.Fatalf("abandoned session: %s", gone.State)
	}
}

// A quiet build (restart, crash) is queued again by maintenance, and queued only once.
func TestBuilderMaintenanceWakesQuietBuilds(t *testing.T) {
	h := newApprovalHarness(t)
	b := h.approvedBuild("bb7")
	if _, err := h.pool.Exec(t.Context(), `UPDATE builder_build_requests SET state='started', updated_at=now()-interval '10 minutes' WHERE approval_id=$1::uuid`, b.approval); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := h.service.RecoverBuilderBuilds(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if n := h.count(`SELECT count(*) FROM river_job WHERE kind='builder_build' AND args->>'approval_id'=$1 AND state IN ('available','scheduled','retryable','running')`, b.approval); n != 1 {
		t.Fatalf("queued builds: %d", n)
	}
	if err := h.service.MaintainBuilderApprovals(t.Context()); err != nil {
		t.Fatal(err)
	}
}

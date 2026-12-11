package courses

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync/atomic"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/lessoncontent"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"google.golang.org/protobuf/encoding/protojson"
)

// CB16: build the remaining Lessons of an approved builder Course.
//
// Approve (CB15) commits the credit hold, the session approval and a builder_build_requests row
// together with this job, so no build exists before a successful approval. The job:
//
//   - installs the explicitly approved immutable preview version as Lesson 1 by copying its content
//     into the Course (the preview row is never touched),
//   - generates every other Lesson of the approved plan one at a time in outline order, narrating with
//     the Course's pinned guide Cast (explicit none is plain narration),
//   - keeps each validated Lesson durably before installing it, so a restart, retry or River re-run
//     resumes at the first unfinished Lesson and never regenerates a validated or installed one,
//   - writes content only. A prebuilt Lesson stays `locked`: it opens through the existing test-pass
//     transition (which promotes a Lesson that already has generated content, at zero credits).
//     Nothing here writes a completion, XP, streak or pass,
//   - leases the approval hold while it works (HeartbeatBuilderApproval) because the credit job's own
//     deadline is the short `outline` timeout. A dead worker stops heartbeating and the credits reaper
//     releases the hold (never captures it); MaintainBuilderApprovals then cancels the request,
//   - settles once through SettleBuilderBuild when every remaining Lesson is installed. A failed or
//     stopped build keeps the hold and retries only unfinished work; partial settlement stays an OPEN
//     QUESTION (E12) and is never captured.
//
// The Lesson provider calls are platform-bounded by the configured preview limits (per-attempt token,
// cost and time bounds) and by this file's attempt caps; they are funded by the approval hold, so
// they do not draw on the free-preview counters.
//
// Money stays in builder_approval.go: this file never touches the credits package, quotes or ledger.

const builderBuildQueue = "builder-builds"

const (
	// buildLessonAttempts bounds provider calls for one Lesson per round.
	buildLessonAttempts = 3
	// buildMaxRounds bounds explicit Learner retries of one build.
	buildMaxRounds = 10
	// buildStaleAfter is how long a started build may go without a heartbeat before maintenance
	// queues it again.
	buildStaleAfter = 90 * time.Second
	// buildProgressTurns caps progress turns published for one round so the transcript stays small.
	buildProgressTurns = 20

	checkpointLessonInstalled = "lesson_installed"
	checkpointRemainingBuilt  = "remaining_lessons"
	buildStepID               = "build_lessons"
)

// buildHeartbeatEvery is how often a running build leases its hold; tests shorten it.
var buildHeartbeatEvery = 20 * time.Second

type builderBuildArgs struct {
	ApprovalID string `json:"approval_id"`
	Round      int    `json:"round"`
}

func (builderBuildArgs) Kind() string { return "builder_build" }

type builderBuildWorker struct {
	river.WorkerDefaults[builderBuildArgs]
	service *Service
}

func (w *builderBuildWorker) Work(ctx context.Context, j *river.Job[builderBuildArgs]) error {
	return w.service.RunBuilderBuild(ctx, j.Args.ApprovalID, j.Attempt >= j.MaxAttempts)
}

func (s *Service) enqueueBuilderBuild(ctx context.Context, tx pgx.Tx, approvalID string, round int) error {
	queue, err := s.CreationQueue(slog.Default())
	if err != nil {
		return err
	}
	_, err = queue.InsertTx(ctx, tx, builderBuildArgs{ApprovalID: approvalID, Round: round}, buildInsertOpts())
	return err
}

func buildInsertOpts() *river.InsertOpts {
	return &river.InsertOpts{Queue: builderBuildQueue, MaxAttempts: 8, UniqueOpts: river.UniqueOpts{ByArgs: true}}
}

// BuilderBuildRequested wakes the build for a committed request. The job already exists from the
// approval transaction, so this only covers a missed insert and is idempotent (unique by args).
func (s *Service) BuilderBuildRequested(ctx context.Context, request BuilderBuildRequest) error {
	queue, err := s.CreationQueue(slog.Default())
	if err != nil {
		return err
	}
	_, err = queue.Insert(ctx, builderBuildArgs{ApprovalID: request.ApprovalID, Round: 1}, buildInsertOpts())
	return err
}

// buildStep is one Lesson of the approved plan in build order.
type buildStep struct {
	Ordinal      int
	AuthoredID   string
	Title        string
	Unit, Lesson int
}

// approvedBuildOrder lists the plan's Lessons in outline order (unit order, then Lesson order).
// Ordinal 0 is Lesson 1, which the approved preview version fills.
func approvedBuildOrder(plan BuilderPlan) []buildStep {
	var steps []buildStep
	for u, unit := range plan.Units {
		for l, lesson := range unit.Lessons {
			steps = append(steps, buildStep{Ordinal: len(steps), AuthoredID: lesson.ID, Title: lesson.Title, Unit: u, Lesson: l})
		}
	}
	return steps
}

// nextUnfinished returns the first Lesson that is not installed. An installed Lesson is never
// returned again, so completed work is never regenerated; a validated one is installed without a
// new provider call.
func nextUnfinished(states []string) (int, bool) {
	for i, state := range states {
		if state != "installed" {
			return i, true
		}
	}
	return 0, false
}

type builderBuild struct {
	ApprovalID, SessionID, Owner, CourseID, PlanID, VersionID string
	PlanRevision, Round, Total                                int
	State, ApprovalState, ErrorCode                           string
	Stop                                                      bool
}

func (s *Service) loadBuilderBuild(ctx context.Context, approvalID string) (builderBuild, error) {
	var b builderBuild
	err := s.opts.Pool.QueryRow(ctx, `SELECT r.approval_id::text, r.session_id::text, r.learner_id::text, r.course_id::text, r.plan_id::text, r.version_id::text, r.plan_revision, r.round, r.total_lessons, r.state, a.state, COALESCE(r.error_code,''), r.stop_requested
FROM builder_build_requests r JOIN builder_approvals a ON a.id=r.approval_id WHERE r.approval_id=$1::uuid`, approvalID).
		Scan(&b.ApprovalID, &b.SessionID, &b.Owner, &b.CourseID, &b.PlanID, &b.VersionID, &b.PlanRevision, &b.Round, &b.Total, &b.State, &b.ApprovalState, &b.ErrorCode, &b.Stop)
	return b, err
}

type buildLessonRow struct {
	Ordinal    int
	AuthoredID string
	StubID     string
	State      string
	Attempts   int
	Checkpoint []byte
	Usage      []byte
}

func (s *Service) loadBuildLessons(ctx context.Context, approvalID string) ([]buildLessonRow, error) {
	rows, err := s.opts.Pool.Query(ctx, `SELECT ordinal, authored_id, lesson_stub_id::text, state, attempts, checkpoint, usage FROM builder_build_lessons WHERE approval_id=$1::uuid ORDER BY ordinal`, approvalID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []buildLessonRow
	for rows.Next() {
		var r buildLessonRow
		if err = rows.Scan(&r.Ordinal, &r.AuthoredID, &r.StubID, &r.State, &r.Attempts, &r.Checkpoint, &r.Usage); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// seedBuildLessons records every Lesson of the approved plan once, in outline order. Re-running it
// (restart, retry) changes nothing.
func (s *Service) seedBuildLessons(ctx context.Context, b builderBuild, steps []buildStep) error {
	rows, err := s.opts.Pool.Query(ctx, `SELECT st.authored_id, st.id::text FROM course_lesson_stubs st JOIN course_units u ON u.id=st.unit_id WHERE u.course_id=$1::uuid AND u.learner_id=$2::uuid`, b.CourseID, b.Owner)
	if err != nil {
		return err
	}
	stubs := map[string]string{}
	for rows.Next() {
		var authored, id string
		if err = rows.Scan(&authored, &id); err != nil {
			rows.Close()
			return err
		}
		stubs[authored] = id
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, step := range steps {
		stub, ok := stubs[step.AuthoredID]
		if !ok {
			return fmt.Errorf("plan lesson %q has no course lesson", step.AuthoredID)
		}
		if _, err = tx.Exec(ctx, `INSERT INTO builder_build_lessons(approval_id, learner_id, ordinal, authored_id, lesson_stub_id) VALUES($1::uuid,$2::uuid,$3,$4,$5::uuid) ON CONFLICT DO NOTHING`, b.ApprovalID, b.Owner, step.Ordinal, step.AuthoredID, stub); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_build_requests SET total_lessons=$2, updated_at=now() WHERE approval_id=$1::uuid`, b.ApprovalID, max(len(steps)-1, 0)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RunBuilderBuild executes (or resumes) one approved build. final marks the last River attempt.
func (s *Service) RunBuilderBuild(ctx context.Context, approvalID string, final bool) error {
	if s.opts.Pool == nil || !validIDs(approvalID) {
		return nil
	}
	conn, err := pgx.ConnectConfig(ctx, s.opts.Pool.Config().ConnConfig.Copy())
	if err != nil {
		return err
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_ = conn.Close(closeCtx)
	}()
	var locked bool
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1,216))`, approvalID).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return river.JobSnooze(time.Second)
	}
	b, err := s.loadBuilderBuild(ctx, approvalID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if _, err = s.LoadBuilderSession(ctx, b.Owner, b.SessionID); errors.Is(err, pgx.ErrNoRows) {
		return nil // erased: nothing may be published
	} else if err != nil {
		return err
	}
	if b.State == "completed" {
		// Settled earlier; only the closing turn may be missing after a crash.
		return s.publishBuildDone(ctx, b)
	}
	if (b.State != "requested" && b.State != "started") || b.ApprovalState != "reserved" {
		return nil
	}
	if _, err = s.opts.Pool.Exec(ctx, `UPDATE builder_build_requests SET state='started', updated_at=now() WHERE approval_id=$1::uuid AND state IN ('requested','started')`, approvalID); err != nil {
		return err
	}
	alive, err := s.HeartbeatBuilderApproval(ctx, b.Owner, b.ApprovalID)
	if err != nil {
		return err
	}
	if !alive {
		return s.abandonBuilderBuild(ctx, b, "hold_expired")
	}

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	var lapsed atomic.Bool
	done := make(chan struct{})
	defer close(done)
	go func() {
		tick := time.NewTicker(buildHeartbeatEvery)
		defer tick.Stop()
		for {
			select {
			case <-done:
				return
			case <-runCtx.Done():
				return
			case <-tick.C:
				ok, e := s.HeartbeatBuilderApproval(runCtx, b.Owner, b.ApprovalID)
				if e == nil && !ok {
					lapsed.Store(true)
					cancel()
					return
				}
				_, _ = s.opts.Pool.Exec(runCtx, `UPDATE builder_build_requests SET updated_at=now() WHERE approval_id=$1::uuid AND state='started'`, b.ApprovalID)
			}
		}
	}()

	reason, retryAfter, runErr := s.runBuilderBuild(runCtx, b)
	switch {
	case lapsed.Load():
		return s.abandonBuilderBuild(ctx, b, "hold_expired")
	case ctx.Err() != nil:
		return ctx.Err() // shutdown: River resumes the same job at the first unfinished Lesson
	case runErr != nil:
		if final {
			return s.failBuilderBuild(ctx, b, "unavailable", 0)
		}
		return runErr
	case reason != "":
		return s.failBuilderBuild(ctx, b, reason, retryAfter)
	}
	return nil
}

// runBuilderBuild builds every unfinished Lesson. It returns a terminal reason, or an error when the
// work should be retried by River.
func (s *Service) runBuilderBuild(ctx context.Context, b builderBuild) (reason string, retryAfter int, err error) {
	plan, err := s.LoadBuilderPlan(ctx, b.Owner, b.SessionID, b.PlanID)
	if err != nil {
		return "", 0, err
	}
	steps := approvedBuildOrder(plan)
	if len(steps) == 0 {
		return "conflict", 0, nil
	}
	if err = s.seedBuildLessons(ctx, b, steps); err != nil {
		return "", 0, err
	}
	rows, err := s.loadBuildLessons(ctx, b.ApprovalID)
	if err != nil {
		return "", 0, err
	}
	total := len(steps) - 1
	if _, err = s.publishBuildProgress(ctx, b, installedRemaining(rows), total, buildStride(total)); err != nil {
		return "", 0, err
	}
	// Remaining Lessons narrate with the guide pinned for this Course; resolve it before any provider call.
	cast, castReason, err := s.builderGuideCast(ctx, builderCreation{ID: b.ApprovalID, SessionID: b.SessionID, Owner: b.Owner, PlanID: b.PlanID, CourseID: b.CourseID})
	if err != nil {
		return "", 0, err
	}
	if castReason != "" {
		return castReason, 0, nil
	}
	for {
		states := make([]string, len(rows))
		for i, r := range rows {
			states[i] = r.State
		}
		next, ok := nextUnfinished(states)
		if !ok {
			break
		}
		if s.buildStopRequested(ctx, b.ApprovalID) {
			return "stopped", 0, nil
		}
		row, step := rows[next], steps[next]
		switch {
		case row.State == "pending" && step.Ordinal == 0:
			if err = s.installApprovedFirstLesson(ctx, b, row, step, cast); err != nil {
				if errors.Is(err, errBuilderSessionInput) {
					return "invalid_response", 0, nil
				}
				return "", 0, err
			}
		case row.State == "pending":
			reason, retryAfter, err = s.generateBuildLesson(ctx, b, plan, step, row, cast)
			if err != nil || reason != "" {
				return reason, retryAfter, err
			}
		case row.State == "validated":
			if err = s.installBuildLesson(ctx, b, row, step, nil, cast); err != nil {
				return "", 0, err
			}
		}
		if rows, err = s.loadBuildLessons(ctx, b.ApprovalID); err != nil {
			return "", 0, err
		}
		if _, err = s.publishBuildProgress(ctx, b, installedRemaining(rows), total, buildStride(total)); err != nil {
			return "", 0, err
		}
	}
	// Every Lesson is durable: capture the delivered build once, then close the session.
	var delivered []*enginev1.Usage
	for _, r := range rows {
		delivered = append(delivered, decodeBuildUsage(r.Usage)...)
	}
	if _, err = s.SettleBuilderBuild(ctx, b.Owner, b.ApprovalID, delivered); err != nil {
		return "", 0, err
	}
	return "", 0, s.publishBuildDone(ctx, b)
}

func installedRemaining(rows []buildLessonRow) int {
	n := 0
	for _, r := range rows {
		if r.Ordinal > 0 && r.State == "installed" {
			n++
		}
	}
	return n
}

// buildStride spaces progress turns so a long build publishes at most buildProgressTurns of them.
func buildStride(total int) int {
	return max(1, (total+buildProgressTurns-1)/buildProgressTurns)
}

func (s *Service) buildStopRequested(ctx context.Context, approvalID string) bool {
	var stop bool
	return s.opts.Pool.QueryRow(ctx, `SELECT stop_requested FROM builder_build_requests WHERE approval_id=$1::uuid`, approvalID).Scan(&stop) == nil && stop
}

// installApprovedFirstLesson copies the approved immutable version into the Course's Lesson 1. The
// preview row is read, never written.
func (s *Service) installApprovedFirstLesson(ctx context.Context, b builderBuild, row buildLessonRow, step buildStep, cast *characters.LessonCastSnapshot) error {
	var raw []byte
	err := s.opts.Pool.QueryRow(ctx, `SELECT lesson FROM builder_preview_versions WHERE id=$1::uuid AND session_id=$2::uuid AND learner_id=$3::uuid AND plan_id=$4::uuid`, b.VersionID, b.SessionID, b.Owner, b.PlanID).Scan(&raw)
	if err != nil {
		return err
	}
	lesson := new(enginev1.Lesson)
	if protojson.Unmarshal(raw, lesson) != nil || validatePreviewLesson(lesson) != nil {
		return errBuilderSessionInput
	}
	return s.installBuildLesson(ctx, b, row, step, lesson, cast)
}

// installBuildLesson writes one Lesson's content in a single transaction and marks it installed. A
// validated Lesson is read from its durable checkpoint when lesson is nil. Only Lesson 1 opens; every
// other Lesson stays locked until the previous one is passed.
func (s *Service) installBuildLesson(ctx context.Context, b builderBuild, row buildLessonRow, step buildStep, lesson *enginev1.Lesson, cast *characters.LessonCastSnapshot) error {
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var state string
	var checkpoint []byte
	if err = tx.QueryRow(ctx, `SELECT state, checkpoint FROM builder_build_lessons WHERE approval_id=$1::uuid AND ordinal=$2 FOR UPDATE`, b.ApprovalID, row.Ordinal).Scan(&state, &checkpoint); err != nil {
		return err
	}
	if state == "installed" {
		return nil // never rewritten
	}
	if lesson == nil {
		lesson = new(enginev1.Lesson)
		var saved previewCheckpoint
		if json.Unmarshal(checkpoint, &saved) != nil || protojson.Unmarshal(saved.Lesson, lesson) != nil || validatePreviewLesson(lesson) != nil {
			return errors.New("stored lesson unreadable")
		}
	}
	in := lessoncontent.InstallInput{Owner: b.Owner, CourseID: b.CourseID, StubID: row.StubID, Title: step.Title, Lesson: lesson, Cast: cast, Manifest: map[string]any{}}
	if cast != nil {
		in.Manifest["cast_key"] = characters.BuilderPreviewCastKey
	}
	// KR-2 interaction cards travel with the Lesson as in the learner-gated flow: the player wires
	// them in when it materializes the manifest and the grade endpoint reads them from here.
	deck := make([]player.GeneratedSlide, 0, len(lesson.Slides))
	for _, slide := range lesson.Slides {
		deck = append(deck, player.GeneratedSlide{ID: slide.SlideId, DurationMS: int(slide.DurationMs)})
	}
	if cards := player.UsableInteractions(deck, player.InteractionsFromEngine(lesson.Interactions)); len(cards) > 0 {
		in.Manifest["interactions"] = cards
	}
	if err = lessoncontent.InstallLessonContentTx(ctx, tx, in); err != nil {
		return err
	}
	if row.Ordinal == 0 {
		if _, err = tx.Exec(ctx, `UPDATE course_lesson_stubs SET status='current' WHERE id=$1::uuid AND status='locked'`, row.StubID); err != nil {
			return err
		}
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_build_lessons SET state='installed', checkpoint=NULL, updated_at=now() WHERE approval_id=$1::uuid AND ordinal=$2`, b.ApprovalID, row.Ordinal); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// generateBuildLesson writes one remaining Lesson and stores it validated. It returns a terminal
// failure reason, or an error when interrupted so River resumes.
func (s *Service) generateBuildLesson(ctx context.Context, b builderBuild, plan BuilderPlan, step buildStep, row buildLessonRow, cast *characters.LessonCastSnapshot) (reason string, retryAfter int, err error) {
	limits, ok := s.builderLimits()
	if !ok || s.opts.LessonEngine == nil {
		return "unavailable", 0, nil
	}
	creation := builderCreation{ID: b.ApprovalID, SessionID: b.SessionID, Owner: b.Owner, PlanID: b.PlanID, PlanRevision: b.PlanRevision, CourseID: b.CourseID}
	attempts := row.Attempts
	last := "unavailable"
	for attempts < buildLessonAttempts {
		request, e := s.lessonRequest(ctx, creation, plan, limits.PreviewLimits(time.Now()), step.Unit, step.Lesson)
		if e != nil {
			if ctx.Err() != nil {
				return "", 0, ctx.Err()
			}
			return "unavailable", 0, nil
		}
		if cast != nil {
			if request.CharacterPersonasJson, e = characters.PersonasJSON(*cast); e != nil {
				return "unavailable", 0, nil
			}
		}
		callCtx, cancel := context.WithTimeout(ctx, limits.PreviewDeadline())
		lesson, used, genErr := s.opts.LessonEngine.GenerateLesson(callCtx, request)
		timedOut := errors.Is(callCtx.Err(), context.DeadlineExceeded) || errors.Is(genErr, context.DeadlineExceeded)
		cancel()
		s.usageEventsFor(context.WithoutCancel(ctx), b.Owner, "builder_build", b.ApprovalID, used)
		if ctx.Err() != nil {
			return "", 0, ctx.Err() // shutdown or lost hold: the unfinished Lesson is retried, not charged an attempt
		}
		attempts++
		if _, e = s.opts.Pool.Exec(ctx, `UPDATE builder_build_lessons SET attempts=$3, updated_at=now() WHERE approval_id=$1::uuid AND ordinal=$2 AND state='pending'`, b.ApprovalID, row.Ordinal, attempts); e != nil {
			return "", 0, e
		}
		switch {
		case timedOut:
			last = "timeout"
		case genErr != nil || lesson == nil:
			last = "unavailable"
		case validatePreviewLesson(lesson) != nil || validatePreviewCast(lesson, cast) != nil:
			last = "invalid_response"
		default:
			saved := previewCheckpoint{}
			if saved.Lesson, e = protojson.Marshal(lesson); e != nil {
				last = "invalid_response"
				continue
			}
			usage := make([]json.RawMessage, 0, len(used))
			for _, u := range used {
				if raw, me := protojson.Marshal(u); me == nil {
					usage = append(usage, raw)
				}
			}
			rawCheckpoint, _ := json.Marshal(saved)
			rawUsage, _ := json.Marshal(usage)
			wctx := context.WithoutCancel(ctx)
			if _, e = s.opts.Pool.Exec(wctx, `UPDATE builder_build_lessons SET state='validated', checkpoint=$3, usage=$4, updated_at=now() WHERE approval_id=$1::uuid AND ordinal=$2 AND state='pending'`, b.ApprovalID, row.Ordinal, rawCheckpoint, rawUsage); e != nil {
				return "", 0, e
			}
			return "", 0, s.installBuildLesson(ctx, b, buildLessonRow{Ordinal: row.Ordinal, StubID: row.StubID}, step, lesson, cast)
		}
		if s.buildStopRequested(ctx, b.ApprovalID) {
			return "stopped", 0, nil
		}
	}
	return last, 0, nil
}

func decodeBuildUsage(raw []byte) []*enginev1.Usage {
	var items []json.RawMessage
	if len(raw) == 0 || json.Unmarshal(raw, &items) != nil {
		return nil
	}
	var out []*enginev1.Usage
	for _, item := range items {
		u := new(enginev1.Usage)
		if protojson.Unmarshal(item, u) == nil {
			out = append(out, u)
		}
	}
	return out
}

// --- Session publication ------------------------------------------------------------------------

func buildOwns(sessionID, job string) BuilderOwns {
	return func(kind, id string) bool {
		switch kind {
		case "session_id":
			return id == sessionID
		case "job_id", "action_target":
			return id == job
		case "checkpoint_id":
			return id == checkpointLessonInstalled || id == checkpointRemainingBuilt
		}
		return false
	}
}

// publishBuildProgress appends the live "Building lessons N of M" turn with its Stop action. A step
// already published for this round is a no-op, and a long build publishes only every stride-th step.
func (s *Service) publishBuildProgress(ctx context.Context, b builderBuild, completed, total, stride int) (BuilderSession, error) {
	if completed != 0 && completed != total && completed%stride != 0 {
		return s.LoadBuilderSession(ctx, b.Owner, b.SessionID)
	}
	job := b.ApprovalID
	checkpoints := []string{checkpointLessonInstalled}
	return s.publishCreation(ctx, b.Owner, b.SessionID, creationPublication{
		key: fmt.Sprintf("build-step:%s:%d:%d", job, b.Round, completed), turnID: fmt.Sprintf("turn-build-%d-%d", b.Round, completed),
		state: "building", job: &job,
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{buildProgressBlock(job, b.Round, completed, total, checkpoints, rev, true)}
		},
		owns: buildOwns(b.SessionID, job),
	})
}

func buildProgressBlock(job string, round, completed, total int, checkpoints []string, revision uint32, canStop bool) BuilderBlock {
	ids := make([]any, 0, len(checkpoints))
	for _, c := range checkpoints {
		ids = append(ids, c)
	}
	block := BuilderBlock{BlockID: fmt.Sprintf("block-build-%d-%d", round, completed), Type: "progress.live", PayloadVersion: 1, Payload: map[string]any{
		"job_id": job, "sequence": revision, "step_id": buildStepID, "completed_count": completed, "total_count": total, "checkpoint_ids": ids, "can_stop": canStop,
	}, Actions: []BuilderAction{}}
	if canStop {
		block.Actions = []BuilderAction{{ActionID: fmt.Sprintf("action-build-stop-%d-%d", round, completed), Kind: "stop_job", ExpectedSessionRevision: revision, TargetIDs: []string{job}}}
	}
	return block
}

// publishBuildDone closes the session as built with a receipt turn. It is idempotent.
func (s *Service) publishBuildDone(ctx context.Context, b builderBuild) error {
	var total int
	if err := s.opts.Pool.QueryRow(ctx, `SELECT total_lessons FROM builder_build_requests WHERE approval_id=$1::uuid`, b.ApprovalID).Scan(&total); err != nil {
		return err
	}
	job := b.ApprovalID
	_, err := s.publishCreation(ctx, b.Owner, b.SessionID, creationPublication{
		key: "build-done:" + job, turnID: "turn-build-done", state: "built", job: &job,
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{
				buildProgressBlock(job, 0, total, total, []string{checkpointLessonInstalled, checkpointRemainingBuilt}, rev, false),
				{BlockID: "block-build-done", Type: "text.rich", PayloadVersion: 1, Payload: map[string]any{"markdown": fmt.Sprintf("Your course is ready: %d remaining lessons are built. Each opens after you pass the lesson before it.", total)}, Actions: []BuilderAction{}},
			}
		},
		owns: buildOwns(b.SessionID, job),
	})
	return err
}

// failBuilderBuild ends the round: the request is failed (the hold stays reserved), and the session
// shows a retryable status.error. Retrying resumes only unfinished Lessons.
func (s *Service) failBuilderBuild(ctx context.Context, b builderBuild, reason string, retryAfter int) error {
	fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if _, err := s.opts.Pool.Exec(fctx, `UPDATE builder_build_requests SET state='failed', error_code=$2, updated_at=now() WHERE approval_id=$1::uuid AND state IN ('requested','started')`, b.ApprovalID, reason); err != nil {
		return err
	}
	return s.publishBuildFailure(fctx, b, reason, retryAfter, true)
}

// abandonBuilderBuild gives the hold back when it can no longer be worked under (lapsed or released).
// Nothing is captured. The session shows a terminal status.error with no retry.
func (s *Service) abandonBuilderBuild(ctx context.Context, b builderBuild, why string) error {
	fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if err := s.ReleaseBuilderApproval(fctx, b.Owner, b.ApprovalID, why); err != nil {
		return err
	}
	_, _ = s.opts.Pool.Exec(fctx, `UPDATE builder_build_requests SET state='cancelled', error_code='unavailable', updated_at=now() WHERE approval_id=$1::uuid AND state IN ('requested','started','failed')`, b.ApprovalID)
	return s.publishBuildFailure(fctx, b, "unavailable", 0, false)
}

func (s *Service) publishBuildFailure(ctx context.Context, b builderBuild, reason string, retryAfter int, retryable bool) error {
	rows, err := s.loadBuildLessons(ctx, b.ApprovalID)
	if err != nil {
		return err
	}
	safe := []any{}
	if len(rows) > 0 && rows[0].State == "installed" {
		safe = append(safe, checkpointLessonInstalled)
	}
	var after any
	if retryAfter > 0 {
		after = retryAfter
	}
	job := b.ApprovalID
	_, err = s.publishCreation(ctx, b.Owner, b.SessionID, creationPublication{
		key: fmt.Sprintf("build-failed:%s:%d", job, b.Round), turnID: fmt.Sprintf("turn-build-%d-failed", b.Round), state: "build_failed", job: &job,
		blocks: func(rev uint32) []BuilderBlock {
			retry := fmt.Sprintf("action-build-retry-%d", b.Round)
			payload := map[string]any{"job_id": job, "reason_code": reason, "safe_checkpoint_ids": safe, "retry_action_id": nil, "retry_after_seconds": after}
			actions := []BuilderAction{{ActionID: fmt.Sprintf("action-build-change-%d", b.Round), Kind: "change_details", ExpectedSessionRevision: rev, TargetIDs: []string{}}}
			if retryable {
				payload["retry_action_id"] = retry
				actions = append([]BuilderAction{{ActionID: retry, Kind: "retry_job", ExpectedSessionRevision: rev, TargetIDs: []string{job}}}, actions...)
			}
			return []BuilderBlock{{BlockID: fmt.Sprintf("block-build-%d-failed", b.Round), Type: "status.error", PayloadVersion: 1, Payload: payload, Actions: actions}}
		},
		owns: buildOwns(b.SessionID, job),
	})
	return err
}

// --- Stop and retry -----------------------------------------------------------------------------

// stopBuilderBuild asks the running build to stop at its next Lesson boundary. Installed and
// validated Lessons are kept; the hold stays reserved and the retry resumes the rest.
func (s *Service) stopBuilderBuild(ctx context.Context, owner, approvalID string) error {
	_, err := s.opts.Pool.Exec(ctx, `UPDATE builder_build_requests SET stop_requested=true, updated_at=now() WHERE approval_id=$1::uuid AND learner_id=$2::uuid AND state IN ('requested','started')`, approvalID, owner)
	return err
}

// RetryBuilderBuild resumes a failed or stopped build with the same hold. Only unfinished Lessons
// run again, with a fresh attempt budget; installed and validated Lessons are untouched. No second
// charge exists: the approval is the one reservation.
func (s *Service) RetryBuilderBuild(ctx context.Context, owner, id string, expected int32, key string, in builderJobInput) (BuilderSession, error) {
	fingerprint := fmt.Sprintf("retry-build:%d:%s:%s", expected, in.ActionID, in.JobID)
	opKey := derivedPlanKey("retry", key)
	if replay, found, err := s.replayBuilderOperation(ctx, owner, id, opKey, fingerprint); found || err != nil {
		return replay, err
	}
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return head, err
	}
	if head.Revision != expected {
		return head, &BuilderSessionConflict{Head: head}
	}
	if head.JobID == nil || *head.JobID != in.JobID || head.State != "build_failed" {
		return head, errBuilderSessionInput
	}
	if action, ok := lastTurnAction(head, "retry_job", in.ActionID); !ok || !slices.Contains(action.TargetIDs, in.JobID) {
		return head, errBuilderSessionInput
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return head, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var round int
	err = tx.QueryRow(ctx, `SELECT r.round FROM builder_build_requests r JOIN builder_approvals a ON a.id=r.approval_id WHERE r.approval_id=$1::uuid AND r.learner_id=$2::uuid AND r.session_id=$3::uuid AND r.state='failed' AND a.state='reserved' FOR UPDATE OF r`, in.JobID, owner, id).Scan(&round)
	if errors.Is(err, pgx.ErrNoRows) {
		return head, &BuilderSessionConflict{Head: head}
	}
	if err != nil {
		return head, err
	}
	round++
	if round > buildMaxRounds {
		return head, errBuilderSessionInput
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_build_requests SET state='requested', round=$2, stop_requested=false, error_code=NULL, updated_at=now() WHERE approval_id=$1::uuid`, in.JobID, round); err != nil {
		return head, err
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_build_lessons SET attempts=0, updated_at=now() WHERE approval_id=$1::uuid AND state='pending'`, in.JobID); err != nil {
		return head, err
	}
	if err = s.enqueueBuilderBuild(ctx, tx, in.JobID, round); err != nil {
		return head, err
	}
	if err = tx.Commit(ctx); err != nil {
		return head, err
	}
	b, err := s.loadBuilderBuild(ctx, in.JobID)
	if err != nil {
		return head, err
	}
	rows, err := s.loadBuildLessons(ctx, in.JobID)
	if err != nil {
		return head, err
	}
	result, err := s.publishBuildProgress(ctx, b, installedRemaining(rows), b.Total, 1)
	if err != nil {
		return result, err
	}
	_ = s.saveBuilderOperation(ctx, owner, id, opKey, fingerprint, result)
	return result, nil
}

// --- Maintenance --------------------------------------------------------------------------------

// RecoverBuilderBuilds queues again any approved build whose worker went quiet (restart, crash),
// and closes the session of a build whose hold lapsed. Safe to run often; jobs are unique by args.
func (s *Service) RecoverBuilderBuilds(ctx context.Context) error {
	if s.opts.Pool == nil {
		return nil
	}
	rows, err := s.opts.Pool.Query(ctx, `SELECT r.approval_id::text, r.round FROM builder_build_requests r JOIN builder_approvals a ON a.id=r.approval_id
WHERE r.state IN ('requested','started') AND a.state='reserved' AND r.updated_at < now() - make_interval(secs => $1) LIMIT 50`, buildStaleAfter.Seconds())
	if err != nil {
		return err
	}
	type pending struct {
		id    string
		round int
	}
	var stalled []pending
	for rows.Next() {
		var p pending
		if err = rows.Scan(&p.id, &p.round); err != nil {
			rows.Close()
			return err
		}
		stalled = append(stalled, p)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	if len(stalled) > 0 {
		queue, qerr := s.CreationQueue(slog.Default())
		if qerr != nil {
			return qerr
		}
		for _, p := range stalled {
			if _, err = queue.Insert(ctx, builderBuildArgs{ApprovalID: p.id, Round: p.round}, buildInsertOpts()); err != nil {
				return err
			}
		}
	}
	// A hold the reaper released cancelled its request; show the Learner instead of "building" forever.
	rows, err = s.opts.Pool.Query(ctx, `SELECT r.approval_id::text FROM builder_build_requests r JOIN builder_sessions bs ON bs.id=r.session_id WHERE r.state='cancelled' AND bs.state='building' LIMIT 20`)
	if err != nil {
		return err
	}
	var lost []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		lost = append(lost, id)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, id := range lost {
		b, e := s.loadBuilderBuild(ctx, id)
		if e != nil {
			return e
		}
		if e = s.publishBuildFailure(ctx, b, "unavailable", 0, false); e != nil {
			return e
		}
	}
	return nil
}

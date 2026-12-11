package courses

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/lessoncontent"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"google.golang.org/protobuf/encoding/protojson"
)

// CB12: free Course creation and the Lesson 1 preview. Create saves the Course and enrollment once
// from the saved plan, then a durable job writes one complete Motion HTML Lesson (with its test and
// retry pools) as immutable preview version 1. No learner quote, reservation or ledger entry exists
// anywhere on this path: the platform funds it and every provider call is bounded by CB17 limits.

const builderPreviewQueue = "builder-previews"

// Creation job states. failed is terminal until the Learner retries; completed is final.
const (
	creationQueued      = "queued"
	creationCourseSaved = "course_saved"
	creationGenerating  = "generating"
	creationValidated   = "validated"
	creationCompleted   = "completed"
	creationFailed      = "failed"
)

// Checkpoint IDs the progress and error blocks report. They name durable work only.
const (
	checkpointCourseSaved     = "course_saved"
	checkpointLessonValidated = "lesson_validated"
)

// creationSteps is the number of durable steps progress is measured against.
const creationSteps = 3

type builderCreationArgs struct {
	ID    string `json:"id"`
	Round int    `json:"round"`
}

func (builderCreationArgs) Kind() string { return "builder_creation" }

type builderCreationWorker struct {
	river.WorkerDefaults[builderCreationArgs]
	service *Service
}

func (w *builderCreationWorker) Work(ctx context.Context, j *river.Job[builderCreationArgs]) error {
	return w.service.RunBuilderCreation(ctx, j.Args.ID, j.Attempt >= j.MaxAttempts)
}

// creationTransitionAllowed is the creation job's own state machine.
func creationTransitionAllowed(from, to string) bool {
	if from == to {
		return true
	}
	switch from {
	case creationQueued:
		return to == creationCourseSaved || to == creationFailed
	case creationCourseSaved:
		return to == creationGenerating || to == creationValidated || to == creationFailed
	case creationGenerating:
		return to == creationCourseSaved || to == creationValidated || to == creationFailed
	case creationValidated:
		return to == creationCompleted || to == creationFailed
	case creationFailed:
		// Retry resumes from the last validated work, never from scratch.
		return to == creationQueued || to == creationCourseSaved || to == creationValidated
	}
	return false
}

// creationResumeState is where a retried job continues: validated work is never regenerated and a
// saved Course is never saved again.
func creationResumeState(courseSaved, validated bool) string {
	switch {
	case validated:
		return creationValidated
	case courseSaved:
		return creationCourseSaved
	}
	return creationQueued
}

// creationSessionState projects a creation job onto the builder session state machine.
func creationSessionState(jobState string, courseSaved bool) string {
	switch {
	case jobState == creationCompleted:
		return "preview_ready"
	case jobState == creationFailed && courseSaved:
		return "preview_failed"
	case jobState == creationFailed:
		return "create_failed"
	case courseSaved:
		return "preview_generating"
	}
	return "creating"
}

// BuilderCasts pins and reads the guide Cast of a builder Course. The snapshot is stored once per
// Course, so Lesson 1 and every later preview revision narrate with the same pinned Character version.
type BuilderCasts interface {
	PinBuilderCast(ctx context.Context, owner, course, characterID string, version int) (characters.LessonCastSnapshot, bool, error)
	BuilderCast(ctx context.Context, owner, course string) (characters.LessonCastSnapshot, bool, error)
}

// BuilderCastFor returns the Course's pinned guide Cast, or nil for plain narration. Revisions call
// this and send the result with characters.PersonasJSON; they never resolve a current Character.
func (s *Service) BuilderCastFor(ctx context.Context, owner, course string) (*characters.LessonCastSnapshot, error) {
	if s.opts.Casts == nil {
		return nil, nil
	}
	cast, found, err := s.opts.Casts.BuilderCast(ctx, owner, course)
	if err != nil || !found {
		return nil, err
	}
	return &cast, nil
}

// builderGuideCast resolves the Cast Lesson 1 narrates with. A pinned snapshot wins; otherwise an
// explicit guide is re-checked for ownership now and pinned from the version the Learner confirmed.
// No guide (explicit none, or a legacy brief) is plain narration: the default Cast never applies.
// A guide deleted since confirm yields reason "conflict" (change details) before any limit is used.
func (s *Service) builderGuideCast(ctx context.Context, c builderCreation) (cast *characters.LessonCastSnapshot, reason string, err error) {
	if cast, err = s.BuilderCastFor(ctx, c.Owner, c.CourseID); err != nil || cast != nil {
		return cast, "", err
	}
	plan, err := s.LoadBuilderPlan(ctx, c.Owner, c.SessionID, c.PlanID)
	if err != nil {
		return nil, "", err
	}
	if plan.Brief.CharacterID == nil {
		return nil, "", nil
	}
	if s.opts.Casts == nil {
		return nil, "unavailable", nil
	}
	head, err := s.LoadBuilderSession(ctx, c.Owner, c.SessionID)
	if err != nil {
		return nil, "", err
	}
	version, ok := answerInt(head.Answers[builderCharacterVersion])
	if !ok || version < 1 {
		return nil, "conflict", nil
	}
	pinned, found, err := s.opts.Casts.PinBuilderCast(ctx, c.Owner, c.CourseID, *plan.Brief.CharacterID, version)
	if err != nil {
		return nil, "", err
	}
	if !found {
		return nil, "conflict", nil
	}
	return &pinned, "", nil
}

// validatePreviewCast keeps only segments of pinned speakers. Plain narration carries none.
func validatePreviewCast(lesson *enginev1.Lesson, cast *characters.LessonCastSnapshot) error {
	for _, slide := range lesson.Slides {
		if cast == nil {
			slide.Segments = nil
			continue
		}
		if err := characters.ValidateSegments(slide.Segments, *cast, slide.DurationMs); err != nil {
			return err
		}
	}
	return nil
}

// validatePreviewLesson accepts only a complete Lesson 1: valid slides and test, and a validated
// retry pool for every tested topic. Anything less is never published or approvable.
func validatePreviewLesson(lesson *enginev1.Lesson) error {
	if err := lessoncontent.Validate(lesson); err != nil {
		return err
	}
	return lessoncontent.RequireRetryPools(lesson)
}

type builderCreation struct {
	ID, SessionID, Owner, PlanID, ActionID, State, ErrorCode string
	PlanRevision, Attempt, Round, RetryAfter                 int
	Stop                                                     bool
	CourseID, LessonStubID                                   string
	Checkpoint                                               []byte
}

func (s *Service) loadBuilderCreation(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, where string, args ...any) (builderCreation, error) {
	var c builderCreation
	err := q.QueryRow(ctx, `SELECT id::text, session_id::text, learner_id::text, plan_id::text, plan_revision, action_id, state, attempt, round, stop_requested, COALESCE(error_code,''), COALESCE(retry_after_seconds,0), COALESCE(course_id::text,''), COALESCE(lesson_stub_id::text,''), checkpoint
FROM builder_creations WHERE `+where, args...).
		Scan(&c.ID, &c.SessionID, &c.Owner, &c.PlanID, &c.PlanRevision, &c.ActionID, &c.State, &c.Attempt, &c.Round, &c.Stop, &c.ErrorCode, &c.RetryAfter, &c.CourseID, &c.LessonStubID, &c.Checkpoint)
	return c, err
}

func (s *Service) enqueueBuilderCreation(ctx context.Context, tx pgx.Tx, id string, round int) error {
	queue, err := s.CreationQueue(slog.Default())
	if err != nil {
		return err
	}
	_, err = queue.InsertTx(ctx, tx, builderCreationArgs{ID: id, Round: round}, &river.InsertOpts{Queue: builderPreviewQueue, MaxAttempts: 5, UniqueOpts: river.UniqueOpts{ByArgs: true}})
	return err
}

// --- HTTP ---------------------------------------------------------------------------------------

type builderCreateInput struct {
	ActionID     string `json:"action_id"`
	PlanID       string `json:"plan_id"`
	PlanRevision int32  `json:"plan_revision"`
}

type builderJobInput struct {
	ActionID string `json:"action_id"`
	JobID    string `json:"job_id"`
}

func builderRequestKeys(w http.ResponseWriter, r *http.Request, id string) (owner, key string, expected int32, ok bool) {
	owner = accounts.LearnerID(r.Context())
	if owner == "" {
		w.WriteHeader(http.StatusUnauthorized)
		return "", "", 0, false
	}
	if !validIDs(id) {
		w.WriteHeader(http.StatusNotFound)
		return "", "", 0, false
	}
	key = r.Header.Get("Idempotency-Key")
	match := r.Header.Get("If-Match")
	parsed, err := strconv.ParseInt(strings.Trim(match, `"`), 10, 32)
	if key == "" || len(key) > 128 || err != nil || match != builderETag(int32(parsed)) || parsed < 1 { //nolint:gosec // parsed as 32-bit above
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return "", "", 0, false
	}
	return owner, key, int32(parsed), true //nolint:gosec // parsed as 32-bit above
}

// ServeBuilderCreateHTTP serves POST /v1/builder-sessions/{id}/create: free, idempotent Create
// course bound to the saved plan, its revision and a create_course action of the latest turn.
func (s *Service) ServeBuilderCreateHTTP(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	owner, key, expected, ok := builderRequestKeys(w, r, id)
	if !ok {
		return
	}
	if s.opts.Pool == nil {
		builderSessionError(w, BuilderSession{}, errors.New("unavailable"))
		return
	}
	var input builderCreateInput
	if !decodeBuilderSession(w, r, &input) || input.ActionID == "" || !validIDs(input.PlanID) || input.PlanRevision < 1 {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.CreateBuilderCourse(r.Context(), owner, id, expected, key, input)
	builderSessionError(w, result, err)
}

// ServeBuilderStopHTTP serves POST /v1/builder-sessions/{id}/stop.
func (s *Service) ServeBuilderStopHTTP(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	owner, key, expected, ok := builderRequestKeys(w, r, id)
	if !ok {
		return
	}
	var input builderJobInput
	if s.opts.Pool == nil || !decodeBuilderSession(w, r, &input) || input.ActionID == "" || !validIDs(input.JobID) {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.StopBuilderJob(r.Context(), owner, id, expected, key, input)
	builderSessionError(w, result, err)
}

// ServeBuilderRetryHTTP serves POST /v1/builder-sessions/{id}/retry.
func (s *Service) ServeBuilderRetryHTTP(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	owner, key, expected, ok := builderRequestKeys(w, r, id)
	if !ok {
		return
	}
	var input builderJobInput
	if s.opts.Pool == nil || !decodeBuilderSession(w, r, &input) || input.ActionID == "" || !validIDs(input.JobID) {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.RetryBuilderJob(r.Context(), owner, id, expected, key, input)
	builderSessionError(w, result, err)
}

// ServeBuilderPreviewHTTP serves GET /v1/builder-sessions/{id}/previews/{version_id}: the owner's
// immutable version as playable slides. Tests and retry pools never leave the server.
func (s *Service) ServeBuilderPreviewHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner := accounts.LearnerID(r.Context())
	id, version := r.PathValue("id"), r.PathValue("version_id")
	if owner == "" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if !validIDs(id, version) || s.opts.Pool == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	var out struct {
		VersionID     string          `json:"version_id"`
		VersionNumber int             `json:"version_number"`
		CourseID      string          `json:"course_id"`
		PlanRevision  int             `json:"plan_revision"`
		SlideCount    int             `json:"slide_count"`
		DurationMS    int             `json:"duration_ms"`
		ManifestRef   string          `json:"manifest_ref"`
		BaseVersionID *string         `json:"base_version_id"`
		Diff          json.RawMessage `json:"diff"`
		Stale         bool            `json:"stale"`
		Slides        []struct {
			SlideID    string                    `json:"slide_id"`
			HTML       string                    `json:"html"`
			DurationMS uint32                    `json:"duration_ms"`
			Narration  string                    `json:"narration"`
			Segments   []characters.SlideSegment `json:"segments,omitempty"`
		} `json:"slides"`
	}
	var lesson []byte
	var base string
	err := s.opts.Pool.QueryRow(r.Context(), `SELECT v.id::text, v.version_number, v.course_id::text, v.plan_revision, v.slide_count, v.duration_ms, v.lesson, COALESCE(v.base_version_id::text,''), COALESCE(v.diff,'null'::jsonb), v.plan_revision<>s.plan_revision
FROM builder_preview_versions v JOIN builder_sessions s ON s.id=v.session_id AND s.learner_id=v.learner_id
WHERE v.id=$1::uuid AND v.session_id=$2::uuid AND v.learner_id=$3::uuid AND (s.expires_at IS NULL OR s.expires_at>now())`, version, id, owner).
		Scan(&out.VersionID, &out.VersionNumber, &out.CourseID, &out.PlanRevision, &out.SlideCount, &out.DurationMS, &lesson, &base, &out.Diff, &out.Stale)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			respond(w, http.StatusNotFound, map[string]string{"error": "Preview not found."})
		} else {
			respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Preview unavailable. Retry."})
		}
		return
	}
	var parsed enginev1.Lesson
	if protojson.Unmarshal(lesson, &parsed) != nil {
		respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Preview unavailable. Retry."})
		return
	}
	out.ManifestRef = "previews/" + out.VersionID
	cast, castErr := s.BuilderCastFor(r.Context(), owner, out.CourseID)
	if castErr != nil {
		respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Preview unavailable. Retry."})
		return
	}
	if base != "" {
		out.BaseVersionID = &base
	}
	for _, slide := range parsed.Slides {
		var segments []characters.SlideSegment
		if cast != nil {
			segments = characters.ProjectSegments(slide.Segments, *cast)
		}
		out.Slides = append(out.Slides, struct {
			SlideID    string                    `json:"slide_id"`
			HTML       string                    `json:"html"`
			DurationMS uint32                    `json:"duration_ms"`
			Narration  string                    `json:"narration"`
			Segments   []characters.SlideSegment `json:"segments,omitempty"`
		}{slide.SlideId, slide.Html, slide.DurationMs, slide.Narration, segments})
	}
	respond(w, http.StatusOK, out)
}

// --- Lifecycle ----------------------------------------------------------------------------------

func builderOperationHash(fingerprint string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fingerprint)))
}

// replayBuilderOperation returns the stored result of a request key. found is false for a new key;
// the same key with a different request conflicts.
func (s *Service) replayBuilderOperation(ctx context.Context, owner, id, key, fingerprint string) (result BuilderSession, found bool, err error) {
	var hash string
	var raw []byte
	err = s.opts.Pool.QueryRow(ctx, `SELECT request_hash, response FROM builder_session_operations WHERE session_id=$1::uuid AND learner_id=$2::uuid AND idempotency_key=$3`, id, owner, key).Scan(&hash, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return result, false, nil
	}
	if err != nil {
		return result, false, err
	}
	if hash != builderOperationHash(fingerprint) {
		head, loadErr := s.LoadBuilderSession(ctx, owner, id)
		if loadErr != nil {
			return result, true, loadErr
		}
		return result, true, &BuilderSessionConflict{Head: head}
	}
	return result, true, json.Unmarshal(raw, &result)
}

func (s *Service) saveBuilderOperation(ctx context.Context, owner, id, key, fingerprint string, result BuilderSession) error {
	raw, _ := json.Marshal(result)
	_, err := s.opts.Pool.Exec(ctx, `INSERT INTO builder_session_operations(session_id, learner_id, idempotency_key, request_hash, response) VALUES($1::uuid,$2::uuid,$3,$4,$5) ON CONFLICT DO NOTHING`, id, owner, key, builderOperationHash(fingerprint), raw)
	return err
}

func lastTurnAction(head BuilderSession, kind, actionID string) (BuilderAction, bool) {
	if len(head.Turns) == 0 {
		return BuilderAction{}, false
	}
	for _, b := range head.Turns[len(head.Turns)-1].Blocks {
		for _, a := range b.Actions {
			if a.Kind == kind && a.ActionID == actionID {
				return a, true
			}
		}
	}
	return BuilderAction{}, false
}

func anyTurnAction(head BuilderSession, kind, actionID string) (BuilderAction, bool) {
	for i := len(head.Turns) - 1; i >= 0; i-- {
		for _, b := range head.Turns[i].Blocks {
			for _, a := range b.Actions {
				if a.Kind == kind && a.ActionID == actionID {
					return a, true
				}
			}
		}
	}
	return BuilderAction{}, false
}

// CreateBuilderCourse saves the Course once from the saved plan and starts Lesson 1. Replaying the
// key, or sending the same action again, returns the session without a second Course or job; a
// stale revision conflicts before any work. It never reserves or spends Learner credits.
func (s *Service) CreateBuilderCourse(ctx context.Context, owner, id string, expected int32, key string, in builderCreateInput) (BuilderSession, error) {
	fingerprint := fmt.Sprintf("create:%d:%s:%s:%d", expected, in.ActionID, in.PlanID, in.PlanRevision)
	opKey := derivedPlanKey("create", key)
	if replay, found, err := s.replayBuilderOperation(ctx, owner, id, opKey, fingerprint); found || err != nil {
		return replay, err
	}
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return head, err
	}
	// The same action again (another key) is an idempotent duplicate, never a second Course.
	if existing, e := s.loadBuilderCreation(ctx, s.opts.Pool, `session_id=$1::uuid AND learner_id=$2::uuid`, id, owner); e == nil {
		if existing.ActionID != in.ActionID || existing.PlanID != in.PlanID {
			return head, &BuilderSessionConflict{Head: head}
		}
		return head, nil
	} else if !errors.Is(e, pgx.ErrNoRows) {
		return head, e
	}
	if head.Revision != expected {
		return head, &BuilderSessionConflict{Head: head}
	}
	if head.State != "plan_ready" || head.PlanID == nil || *head.PlanID != in.PlanID || head.PlanRevision != in.PlanRevision || head.CourseID != nil {
		return head, errBuilderSessionInput
	}
	action, ok := lastTurnAction(head, "create_course", in.ActionID)
	if !ok || !slices.Contains(action.TargetIDs, in.PlanID) {
		return head, errBuilderSessionInput
	}
	if _, loadErr := s.LoadBuilderPlan(ctx, owner, id, in.PlanID); loadErr != nil {
		return head, errBuilderSessionInput
	}
	if _, ready := s.builderLimits(); !ready || s.opts.LessonEngine == nil {
		// Without configured limits no provider work may start; nothing is saved.
		return head, errors.New("unavailable")
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return head, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var creationID string
	err = tx.QueryRow(ctx, `INSERT INTO builder_creations(session_id, learner_id, plan_id, plan_revision, action_id) VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5)
ON CONFLICT (session_id) DO NOTHING RETURNING id::text`, id, owner, in.PlanID, in.PlanRevision, in.ActionID).Scan(&creationID)
	if errors.Is(err, pgx.ErrNoRows) {
		// A concurrent request of the same action won; this one is the idempotent duplicate.
		winner, e := s.loadBuilderCreation(ctx, s.opts.Pool, `session_id=$1::uuid AND learner_id=$2::uuid`, id, owner)
		if e != nil || winner.ActionID != in.ActionID || winner.PlanID != in.PlanID {
			return head, &BuilderSessionConflict{Head: head}
		}
		return s.LoadBuilderSession(ctx, owner, id)
	}
	if err != nil {
		return head, err
	}
	if err = s.enqueueBuilderCreation(ctx, tx, creationID, 1); err != nil {
		return head, err
	}
	if err = tx.Commit(ctx); err != nil {
		return head, err
	}
	// The durable job exists; publish "creating" now. The worker publishes the same turn if this
	// request dies here, and the shared turn ID makes the second publication a no-op.
	result, err := s.startBuilderCreation(ctx, owner, id, creationID, 1)
	if err != nil {
		return result, err
	}
	s.touchBuilderSession(ctx, owner, id)
	_ = s.saveBuilderOperation(ctx, owner, id, opKey, fingerprint, result)
	return result, nil
}

// touchBuilderSession records Learner activity for a request the worker's turns cannot count.
func (s *Service) touchBuilderSession(ctx context.Context, owner, id string) {
	_, _ = s.opts.Pool.Exec(ctx, `UPDATE builder_sessions SET expires_at=clock_timestamp()+interval '30 days' WHERE id=$1::uuid AND learner_id=$2::uuid AND approved_at IS NULL AND expires_at>clock_timestamp()`, id, owner)
}

// StopBuilderJob asks the running creation job to stop at its next checkpoint. Validated work is
// kept; the job ends with a stopped status.error whose retry resumes from that work.
func (s *Service) StopBuilderJob(ctx context.Context, owner, id string, _ int32, key string, in builderJobInput) (BuilderSession, error) {
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return head, err
	}
	_ = key
	if head.JobID == nil || *head.JobID != in.JobID {
		return head, errBuilderSessionInput
	}
	if action, ok := anyTurnAction(head, "stop_job", in.ActionID); !ok || !slices.Contains(action.TargetIDs, in.JobID) {
		return head, errBuilderSessionInput
	}
	if head.State == "building" {
		// CB16: the approved build stops at its next Lesson boundary; finished Lessons are kept.
		return head, s.stopBuilderBuild(ctx, owner, in.JobID)
	}
	if head.State != "creating" && head.State != "preview_generating" && head.State != "revising" {
		// Already ended or stopped: stopping again changes nothing.
		return head, nil
	}
	if _, err = s.opts.Pool.Exec(ctx, `UPDATE builder_creations SET stop_requested=true, updated_at=now() WHERE id=$1::uuid AND learner_id=$2::uuid AND state NOT IN ('completed','failed')`, in.JobID, owner); err != nil {
		return head, err
	}
	_, err = s.opts.Pool.Exec(ctx, `UPDATE builder_revisions SET stop_requested=true, updated_at=now() WHERE id=$1::uuid AND learner_id=$2::uuid AND state NOT IN ('completed','failed')`, in.JobID, owner)
	return head, err
}

// RetryBuilderJob resumes a failed or stopped creation. Validated work and a saved Course are
// kept. No Learner funds are involved; a new provider call needs a fresh free-limit reservation.
func (s *Service) RetryBuilderJob(ctx context.Context, owner, id string, expected int32, key string, in builderJobInput) (BuilderSession, error) {
	fingerprint := fmt.Sprintf("retry:%d:%s:%s", expected, in.ActionID, in.JobID)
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
	if head.State == "build_failed" {
		return s.RetryBuilderBuild(ctx, owner, id, expected, key, in)
	}
	if head.State == "preview_ready" {
		// A failed revision leaves the session on its head; its retry belongs to the revision job.
		return s.RetryBuilderRevision(ctx, owner, id, expected, key, in)
	}
	if head.JobID == nil || *head.JobID != in.JobID || (head.State != "create_failed" && head.State != "preview_failed") {
		return head, errBuilderSessionInput
	}
	if action, ok := lastTurnAction(head, "retry_job", in.ActionID); !ok || !slices.Contains(action.TargetIDs, in.JobID) {
		return head, errBuilderSessionInput
	}
	if _, ready := s.builderLimits(); !ready || s.opts.LessonEngine == nil {
		return head, errors.New("unavailable")
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return head, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	c, err := s.loadBuilderCreation(ctx, tx, `id=$1::uuid AND learner_id=$2::uuid AND session_id=$3::uuid AND state='failed' FOR UPDATE`, in.JobID, owner, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return head, &BuilderSessionConflict{Head: head}
		}
		return head, err
	}
	next := creationResumeState(c.CourseID != "", len(c.Checkpoint) > 0)
	attempt := c.Attempt
	if len(c.Checkpoint) == 0 {
		attempt++
	}
	if attempt > 20 {
		return head, errBuilderSessionInput
	}
	round := c.Round + 1
	if round > 40 {
		return head, errBuilderSessionInput
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_creations SET state=$2, attempt=$3, round=$4, stop_requested=false, error_code=NULL, retry_after_seconds=NULL, updated_at=now() WHERE id=$1::uuid`, c.ID, next, attempt, round); err != nil {
		return head, err
	}
	if err = s.enqueueBuilderCreation(ctx, tx, c.ID, round); err != nil {
		return head, err
	}
	if err = tx.Commit(ctx); err != nil {
		return head, err
	}
	result, err := s.startBuilderCreation(ctx, owner, id, c.ID, round)
	if err != nil {
		return result, err
	}
	s.touchBuilderSession(ctx, owner, id)
	_ = s.saveBuilderOperation(ctx, owner, id, opKey, fingerprint, result)
	return result, nil
}

// --- Session publication ------------------------------------------------------------------------

type creationPublication struct {
	key, turnID, state string
	job, course        *string
	version            *string
	blocks             func(revision uint32) []BuilderBlock
	owns               BuilderOwns
}

// publishCreation appends one server-built turn and moves the session, retrying over concurrent
// writes. A turn ID already in the transcript is a completed publication and changes nothing, so
// the request and the worker can both publish a step safely.
func (s *Service) publishCreation(ctx context.Context, owner, sessionID string, e creationPublication) (BuilderSession, error) {
	var head BuilderSession
	for range 6 {
		var err error
		head, err = s.LoadBuilderSession(ctx, owner, sessionID)
		if err != nil {
			return head, err
		}
		for _, t := range head.Turns {
			if t.TurnID == e.turnID {
				return head, nil
			}
		}
		revision := uint32(head.Revision) + 1 //nolint:gosec // positive revision
		turn, err := NewBuilderTurn(sessionID, revision, e.turnID, e.blocks(revision), e.owns)
		if err != nil {
			return head, errBuilderSessionInput
		}
		next := head
		next.State = e.state
		if e.job != nil {
			next.JobID = e.job
		}
		if e.course != nil {
			next.CourseID = e.course
		}
		if e.version != nil {
			next.SelectedPreviewVersionID = e.version
		}
		next.Turns = append(append([]BuilderTurn{}, head.Turns...), *turn)
		result, err := s.mutateBuilderSession(ctx, owner, sessionID, head.Revision, e.key, "creation:"+e.key, false, func(BuilderSession) (BuilderSession, error) { return next, nil })
		var conflict *BuilderSessionConflict
		if errors.As(err, &conflict) {
			continue
		}
		return result, err
	}
	return head, &BuilderSessionConflict{Head: head}
}

func creationOwns(sessionID, job, course, version string) BuilderOwns {
	return func(kind, id string) bool {
		switch kind {
		case "session_id":
			return id == sessionID
		case "job_id":
			return id == job
		case "course_id":
			return course != "" && id == course
		case "version_id", "preview_version_id":
			return version != "" && id == version
		case "manifest_ref":
			return version != "" && id == "previews/"+version
		case "checkpoint_id":
			return id == checkpointCourseSaved || id == checkpointLessonValidated
		case "action_target":
			return id == job || (version != "" && id == version)
		}
		return false
	}
}

func progressBlock(job string, round, completed int, step string, checkpoints []string, revision uint32) BuilderBlock {
	tag := fmt.Sprintf("%d-%d", round, completed)
	ids := make([]any, 0, len(checkpoints))
	for _, c := range checkpoints {
		ids = append(ids, c)
	}
	return BuilderBlock{BlockID: "block-create-" + tag, Type: "progress.live", PayloadVersion: 1, Payload: map[string]any{
		"job_id": job, "sequence": revision, "step_id": step, "completed_count": completed, "total_count": creationSteps, "checkpoint_ids": ids, "can_stop": true,
	}, Actions: []BuilderAction{{ActionID: "action-stop-" + tag, Kind: "stop_job", ExpectedSessionRevision: revision, TargetIDs: []string{job}}}}
}

// startBuilderCreation publishes the "creating" step (or resumes the right one after a retry).
func (s *Service) startBuilderCreation(ctx context.Context, owner, sessionID, job string, round int) (BuilderSession, error) {
	c, err := s.loadBuilderCreation(ctx, s.opts.Pool, `id=$1::uuid AND learner_id=$2::uuid`, job, owner)
	if err != nil {
		return BuilderSession{}, err
	}
	if c.CourseID != "" {
		return s.publishCourseSaved(ctx, owner, c, round)
	}
	completed := 0
	return s.publishCreation(ctx, owner, sessionID, creationPublication{
		key: fmt.Sprintf("creation-step:%s:%d:%d", job, round, completed), turnID: fmt.Sprintf("turn-create-%d-%d", round, completed),
		state: "creating", job: &job,
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{progressBlock(job, round, completed, "create_course", nil, rev)}
		},
		owns: creationOwns(sessionID, job, "", ""),
	})
}

func (s *Service) publishCourseSaved(ctx context.Context, owner string, c builderCreation, round int) (BuilderSession, error) {
	completed := 1
	course := c.CourseID
	checkpoints := []string{checkpointCourseSaved}
	step := "write_preview"
	if len(c.Checkpoint) > 0 {
		completed, step = 2, "publish_preview"
		checkpoints = append(checkpoints, checkpointLessonValidated)
	}
	return s.publishCreation(ctx, owner, c.SessionID, creationPublication{
		key: fmt.Sprintf("creation-step:%s:%d:%d", c.ID, round, completed), turnID: fmt.Sprintf("turn-create-%d-%d", round, completed),
		state: "preview_generating", job: &c.ID, course: &course,
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{progressBlock(c.ID, round, completed, step, checkpoints, rev)}
		},
		owns: creationOwns(c.SessionID, c.ID, course, ""),
	})
}

func (s *Service) publishCreationFailure(ctx context.Context, owner string, c builderCreation, reason string, retryAfter int) error {
	head, err := s.LoadBuilderSession(ctx, owner, c.SessionID)
	if err != nil {
		return err
	}
	// A saved Course whose progress was never published first moves the session out of creating.
	if c.CourseID != "" && head.State == "creating" {
		if _, err = s.publishCourseSaved(ctx, owner, c, c.Round); err != nil {
			return err
		}
	}
	var safe []any
	if c.CourseID != "" {
		safe = append(safe, checkpointCourseSaved)
	}
	if len(c.Checkpoint) > 0 {
		safe = append(safe, checkpointLessonValidated)
	}
	if safe == nil {
		safe = []any{}
	}
	var after any
	if retryAfter > 0 {
		after = retryAfter
	}
	state := creationSessionState(creationFailed, c.CourseID != "")
	course := c.CourseID
	_, err = s.publishCreation(ctx, owner, c.SessionID, creationPublication{
		key: fmt.Sprintf("creation-failed:%s:%d", c.ID, c.Round), turnID: fmt.Sprintf("turn-create-%d-failed", c.Round), state: state, job: &c.ID,
		blocks: func(rev uint32) []BuilderBlock {
			retry := fmt.Sprintf("action-retry-%d", c.Round)
			return []BuilderBlock{{BlockID: fmt.Sprintf("block-create-%d-failed", c.Round), Type: "status.error", PayloadVersion: 1, Payload: map[string]any{
				"job_id": c.ID, "reason_code": reason, "safe_checkpoint_ids": safe, "retry_action_id": retry, "retry_after_seconds": after,
			}, Actions: []BuilderAction{
				{ActionID: retry, Kind: "retry_job", ExpectedSessionRevision: rev, TargetIDs: []string{c.ID}},
				{ActionID: fmt.Sprintf("action-change-%d", c.Round), Kind: "change_details", ExpectedSessionRevision: rev, TargetIDs: []string{}},
			}}}
		},
		owns: creationOwns(c.SessionID, c.ID, course, ""),
	})
	return err
}

// --- Worker -------------------------------------------------------------------------------------

type previewCheckpoint struct {
	Lesson   json.RawMessage   `json:"lesson"`
	Attempts []json.RawMessage `json:"attempts"`
}

// RunBuilderCreation executes (or resumes) one creation job. Every step is durable: a saved Course
// and a validated Lesson survive restarts, so a resumed job never repeats a completed step and
// never calls the provider again once a valid Lesson is stored. final marks the last River attempt.
func (s *Service) RunBuilderCreation(ctx context.Context, id string, final bool) error {
	if s.opts.Pool == nil || !validIDs(id) {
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
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1,212))`, id).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return river.JobSnooze(time.Second)
	}
	c, err := s.loadBuilderCreation(ctx, s.opts.Pool, `id=$1::uuid`, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if c.State == creationCompleted || c.State == creationFailed {
		return nil
	}
	if _, err = s.LoadBuilderSession(ctx, c.Owner, c.SessionID); errors.Is(err, pgx.ErrNoRows) {
		return nil // expired or erased: nothing may be published
	} else if err != nil {
		return err
	}
	finish := func(reason string, retryAfter int) error {
		fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		return s.failBuilderCreation(fctx, c.ID, reason, retryAfter)
	}
	stopped := func() bool {
		var stop bool
		return s.opts.Pool.QueryRow(ctx, `SELECT stop_requested FROM builder_creations WHERE id=$1::uuid`, id).Scan(&stop) == nil && stop
	}
	if _, err = s.startBuilderCreation(ctx, c.Owner, c.SessionID, c.ID, c.Round); err != nil {
		if final {
			return finish("unavailable", 0)
		}
		return err
	}
	if c.CourseID == "" {
		if stopped() {
			return finish("stopped", 0)
		}
		if c, err = s.saveBuilderCourse(ctx, c); err != nil {
			if final {
				return finish("unavailable", 0)
			}
			return err
		}
		if _, err = s.publishCourseSaved(ctx, c.Owner, c, c.Round); err != nil {
			if final {
				return finish("unavailable", 0)
			}
			return err
		}
	}
	if len(c.Checkpoint) == 0 {
		if stopped() {
			return finish("stopped", 0)
		}
		reason, retryAfter, genErr := s.generateBuilderLesson(ctx, &c)
		if genErr != nil {
			return genErr // interrupted: River resumes the same job
		}
		if reason != "" {
			return finish(reason, retryAfter)
		}
	}
	if stopped() {
		return finish("stopped", 0) // the validated Lesson is kept for the retry
	}
	if err = s.publishBuilderVersion(ctx, c); err != nil {
		if ctx.Err() == nil && final {
			return finish("unavailable", 0)
		}
		return err
	}
	return nil
}

func (s *Service) failBuilderCreation(ctx context.Context, id, reason string, retryAfter int) error {
	var after any
	if retryAfter > 0 {
		after = retryAfter
	}
	if _, err := s.opts.Pool.Exec(ctx, `UPDATE builder_creations SET state='failed', error_code=$2, retry_after_seconds=$3, updated_at=now() WHERE id=$1::uuid AND state NOT IN ('completed','failed')`, id, reason, after); err != nil {
		return err
	}
	c, err := s.loadBuilderCreation(ctx, s.opts.Pool, `id=$1::uuid`, id)
	if err != nil {
		return err
	}
	return s.publishCreationFailure(ctx, c.Owner, c, reason, retryAfter)
}

// saveBuilderCourse saves the Course, its units, Lesson stubs and the enrollment from the saved plan
// in one transaction. Every stub stays locked: Lesson content reaches the Course only on approval.
func (s *Service) saveBuilderCourse(ctx context.Context, c builderCreation) (builderCreation, error) {
	plan, err := s.LoadBuilderPlan(ctx, c.Owner, c.SessionID, c.PlanID)
	if err != nil {
		return c, err
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return c, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	locked, err := s.loadBuilderCreation(ctx, tx, `id=$1::uuid AND state='queued' AND course_id IS NULL FOR UPDATE`, c.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return s.loadBuilderCreation(ctx, s.opts.Pool, `id=$1::uuid`, c.ID)
	}
	if err != nil {
		return c, err
	}
	title := strings.TrimSpace(plan.Brief.Topic)
	if title == "" {
		return c, errors.New("plan has no topic")
	}
	var courseID, firstStub string
	if err = tx.QueryRow(ctx, `INSERT INTO courses(learner_id, title, description, lesson_length) VALUES($1::uuid,$2,'',$3) RETURNING id::text`, c.Owner, title, s.lessonLengthFromBrief(plan.Brief.LessonLength)).Scan(&courseID); err != nil {
		return c, err
	}
	for i, u := range plan.Units {
		var unitID string
		if err = tx.QueryRow(ctx, `INSERT INTO course_units(learner_id,course_id,authored_id,position,title) VALUES($1::uuid,$2::uuid,$3,$4,$5) RETURNING id::text`, c.Owner, courseID, u.ID, i, u.Title).Scan(&unitID); err != nil {
			return c, err
		}
		for j, l := range u.Lessons {
			var stub string
			if err = tx.QueryRow(ctx, `INSERT INTO course_lesson_stubs(learner_id,unit_id,authored_id,position,title,goal,status) VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,'locked') RETURNING id::text`, c.Owner, unitID, l.ID, j, l.Title, l.Goal).Scan(&stub); err != nil {
				return c, err
			}
			if i == 0 && j == 0 {
				firstStub = stub
			}
		}
	}
	if _, err = tx.Exec(ctx, `INSERT INTO course_enrollments(learner_id, course_id) VALUES($1::uuid,$2::uuid)`, c.Owner, courseID); err != nil {
		return c, err
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_creations SET state='course_saved', course_id=$2::uuid, lesson_stub_id=$3::uuid, updated_at=now() WHERE id=$1::uuid`, locked.ID, courseID, firstStub); err != nil {
		return c, err
	}
	if err = tx.Commit(ctx); err != nil {
		return c, err
	}
	return s.loadBuilderCreation(ctx, s.opts.Pool, `id=$1::uuid`, c.ID)
}

// generateBuilderLesson writes Lesson 1 once and stores it validated. It returns a terminal
// failure reason, or an error when interrupted (context cancelled) so the job can resume.
func (s *Service) generateBuilderLesson(ctx context.Context, c *builderCreation) (reason string, retryAfter int, interrupted error) {
	limits, ok := s.builderLimits()
	if !ok || s.opts.LessonEngine == nil {
		return "unavailable", 0, nil
	}
	// The guide is checked and pinned before any free-limit capacity is reserved or provider call made.
	cast, castReason, err := s.builderGuideCast(ctx, *c)
	if err != nil {
		if ctx.Err() != nil {
			return "", 0, ctx.Err()
		}
		return "unavailable", 0, nil
	}
	if castReason != "" {
		return castReason, 0, nil
	}
	reservation, err := limits.Reserve(ctx, BuilderWorkPreview, c.Owner, c.SessionID, fmt.Sprintf("%s:%d", c.ID, c.Attempt))
	if err != nil {
		var limit *LimitError
		if errors.As(err, &limit) {
			after := 0
			if limit.RetryAfterSeconds != nil {
				after = *limit.RetryAfterSeconds
			}
			return "limit_exceeded", after, nil
		}
		if ctx.Err() != nil {
			return "", 0, ctx.Err()
		}
		return "unavailable", 0, nil
	}
	defer func() { _ = reservation.Release(context.WithoutCancel(ctx)) }()
	request, err := s.previewRequest(ctx, *c, limits)
	if err != nil {
		if ctx.Err() != nil {
			return "", 0, ctx.Err()
		}
		return "unavailable", 0, nil
	}
	if cast != nil {
		if request.CharacterPersonasJson, err = characters.PersonasJSON(*cast); err != nil {
			return "unavailable", 0, nil
		}
	}
	if _, err = s.opts.Pool.Exec(ctx, `UPDATE builder_creations SET state='generating', updated_at=now() WHERE id=$1::uuid AND state IN ('course_saved','generating')`, c.ID); err != nil {
		return "", 0, err
	}
	callCtx, cancel := context.WithTimeout(ctx, limits.PreviewDeadline())
	defer cancel()
	// A Stop request cancels the provider call; nothing unvalidated is kept.
	watched := make(chan struct{})
	defer close(watched)
	go func() {
		tick := time.NewTicker(500 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-watched:
				return
			case <-callCtx.Done():
				return
			case <-tick.C:
				var stop bool
				if s.opts.Pool.QueryRow(callCtx, `SELECT stop_requested FROM builder_creations WHERE id=$1::uuid`, c.ID).Scan(&stop) == nil && stop {
					cancel()
					return
				}
			}
		}
	}()
	lesson, attempts, genErr := s.opts.LessonEngine.GenerateLesson(callCtx, request)
	s.usageEvents(context.WithoutCancel(ctx), c.Owner, c.ID, attempts)
	if ctx.Err() != nil {
		return "", 0, ctx.Err() // shutdown: resume later, under the same reservation key
	}
	var stop bool
	if s.opts.Pool.QueryRow(context.WithoutCancel(ctx), `SELECT stop_requested FROM builder_creations WHERE id=$1::uuid`, c.ID).Scan(&stop) == nil && stop {
		return "stopped", 0, nil
	}
	switch {
	case errors.Is(callCtx.Err(), context.DeadlineExceeded) || errors.Is(genErr, context.DeadlineExceeded):
		return "timeout", 0, nil
	case genErr != nil || lesson == nil:
		return "unavailable", 0, nil
	case validatePreviewLesson(lesson) != nil || validatePreviewCast(lesson, cast) != nil:
		return "invalid_response", 0, nil
	}
	rawLesson, err := protojson.Marshal(lesson)
	if err != nil {
		return "invalid_response", 0, nil
	}
	saved := previewCheckpoint{Lesson: rawLesson}
	for _, a := range attempts {
		raw, e := protojson.Marshal(a)
		if e == nil {
			saved.Attempts = append(saved.Attempts, raw)
		}
	}
	raw, _ := json.Marshal(saved)
	wctx := context.WithoutCancel(ctx)
	if _, err = s.opts.Pool.Exec(wctx, `UPDATE builder_creations SET state='validated', checkpoint=$2, updated_at=now() WHERE id=$1::uuid AND state IN ('course_saved','generating')`, c.ID, raw); err != nil {
		return "", 0, err
	}
	c.Checkpoint, c.State = raw, creationValidated
	return "", 0, nil
}

func (s *Service) previewRequest(ctx context.Context, c builderCreation, limits *BuilderLimits) (*enginev1.GenerateLessonRequest, error) {
	plan, err := s.LoadBuilderPlan(ctx, c.Owner, c.SessionID, c.PlanID)
	if err != nil {
		return nil, err
	}
	return s.lessonRequest(ctx, c, plan, limits.PreviewLimits(time.Now()), 0, 0)
}

// lessonRequest builds the Engine request for one Lesson of the saved plan. Lesson 1 (preview) and
// every remaining Lesson of the approved build use the same outline, brief and learner context.
func (s *Service) lessonRequest(ctx context.Context, c builderCreation, plan BuilderPlan, limits *enginev1.UsageLimits, unitIndex, lessonIndex int) (*enginev1.GenerateLessonRequest, error) {
	var err error
	outline := &enginev1.CourseOutline{CourseId: c.CourseID, Title: plan.Brief.Topic}
	for _, u := range plan.Units {
		unit := &enginev1.Unit{UnitId: u.ID, Title: u.Title}
		for _, l := range u.Lessons {
			unit.Lessons = append(unit.Lessons, &enginev1.LessonRef{LessonId: l.ID, Title: l.Title, Goal: l.Goal})
		}
		outline.Units = append(outline.Units, unit)
	}
	if unitIndex >= len(plan.Units) || lessonIndex >= len(plan.Units[unitIndex].Lessons) {
		return nil, errors.New("plan has no lessons")
	}
	first := plan.Units[unitIndex].Lessons[lessonIndex]
	learner := &enginev1.LearnerProfile{LearnerId: c.Owner}
	err = s.opts.Pool.QueryRow(ctx, `SELECT locale, background, goal, level, topic, time_zone FROM learner_profiles WHERE learner_id=$1::uuid`, c.Owner).
		Scan(&learner.Locale, &learner.Background, &learner.Goals, &learner.Level, &learner.Topic, &learner.TimeZone)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	// The confirmed brief outranks the profile for this Course.
	if plan.Brief.Level != "" {
		learner.Level = plan.Brief.Level
	}
	if plan.Brief.Language != "" {
		learner.Locale = plan.Brief.Language
	}
	learner.Topic = plan.Brief.Topic
	// LQ-3: the Course lesson length (seeded from the brief at Create, changeable later) sizes the Lesson.
	lessonLength := s.lessonLengthFromBrief(plan.Brief.LessonLength)
	if c.CourseID != "" {
		var stored string
		err = s.opts.Pool.QueryRow(ctx, `SELECT lesson_length FROM courses WHERE id=$1::uuid AND learner_id=$2::uuid`, c.CourseID, c.Owner).Scan(&stored)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		if stored != "" {
			lessonLength = stored
		}
	}
	return &enginev1.GenerateLessonRequest{Outline: outline, Lesson: &enginev1.LessonRef{LessonId: first.ID, Title: first.Title, Goal: first.Goal}, Learner: learner, Limits: limits, LessonLength: lessonLength}, nil
}

func (s *Service) usageEvents(ctx context.Context, owner, requestID string, attempts []*enginev1.Usage) {
	s.usageEventsFor(ctx, owner, "builder_preview", requestID, attempts)
}

// usageEventsFor records provider usage for one free builder task with the existing $ai_generation event.
func (s *Service) usageEventsFor(ctx context.Context, owner, task, requestID string, attempts []*enginev1.Usage) {
	if s.opts.Events == nil || len(attempts) == 0 {
		return
	}
	var optOut bool
	if s.opts.Pool.QueryRow(ctx, "SELECT analytics_opt_out FROM learner_profiles WHERE learner_id=$1::uuid", owner).Scan(&optOut) != nil || optOut {
		return
	}
	for i, a := range attempts {
		if a == nil {
			continue
		}
		props := map[string]any{"source": "api", "platform": "web", "app_version": "0.1.0", "task": task, "pricing_version": "none", "attempt": i + 1, "provider": a.GetProvider(), "model": a.GetModel(), "input_tokens": a.GetInputTokens(), "output_tokens": a.GetOutputTokens(), "latency_ms": a.GetLatencyMs(), "succeeded": a.GetDelivered(), "usage_available": true, "fallback_used": a.GetFallbackUsed(), "cache_read_tokens": a.GetCacheReadTokens(), "cache_write_tokens": a.GetCacheWriteTokens(), "usage_estimated": a.GetEstimated(), "funding_mode": builderFundingMode(task), "request_id": requestID}
		if a.GetErrorCode() != "" {
			props["error_code"] = a.GetErrorCode()
		}
		_ = s.opts.Events.Capture(owner, "$ai_generation", props)
	}
}

// publishBuilderVersion writes the validated Lesson as immutable preview version 1: content
// addressed objects first, then the version row and job completion in one transaction, then the
// session turn. Every step is idempotent, so a restart anywhere resumes without a second version.
func (s *Service) publishBuilderVersion(ctx context.Context, c builderCreation) error {
	var saved previewCheckpoint
	if json.Unmarshal(c.Checkpoint, &saved) != nil {
		return errors.New("stored preview unreadable")
	}
	lesson := new(enginev1.Lesson)
	if err := protojson.Unmarshal(saved.Lesson, lesson); err != nil || validatePreviewLesson(lesson) != nil {
		return s.failBuilderCreation(ctx, c.ID, "invalid_response", 0)
	}
	var versionID string
	err := s.opts.Pool.QueryRow(ctx, `SELECT id::text FROM builder_preview_versions WHERE session_id=$1::uuid AND version_number=1`, c.SessionID).Scan(&versionID)
	if errors.Is(err, pgx.ErrNoRows) {
		if versionID, err = s.storeBuilderVersion(ctx, c, lesson); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	var slides, duration int
	if err = s.opts.Pool.QueryRow(ctx, `SELECT slide_count, duration_ms FROM builder_preview_versions WHERE id=$1::uuid`, versionID).Scan(&slides, &duration); err != nil {
		return err
	}
	course := c.CourseID
	_, err = s.publishCreation(ctx, c.Owner, c.SessionID, creationPublication{
		key: fmt.Sprintf("creation-ready:%s", c.ID), turnID: "turn-create-preview-v1", state: "preview_ready", job: &c.ID, course: &course, version: &versionID,
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{{BlockID: "block-preview-v1", Type: "preview.lesson", PayloadVersion: 1, Payload: map[string]any{
				"course_id": course, "plan_revision": c.PlanRevision, "version_id": versionID, "version_number": 1, "manifest_ref": "previews/" + versionID,
				"slide_count": slides, "duration_ms": duration, "stale": false,
			}, Actions: []BuilderAction{
				{ActionID: "action-open-v1", Kind: "open_preview", ExpectedSessionRevision: rev, TargetIDs: []string{versionID}},
				{ActionID: "action-revise-v1", Kind: "request_revision", ExpectedSessionRevision: rev, TargetIDs: []string{versionID}},
				{ActionID: "action-change-v1", Kind: "change_details", ExpectedSessionRevision: rev, TargetIDs: []string{}},
			}}}
		},
		owns: creationOwns(c.SessionID, c.ID, course, versionID),
	})
	return err
}

func (s *Service) storeBuilderVersion(ctx context.Context, c builderCreation, lesson *enginev1.Lesson) (string, error) {
	writer, ok := s.opts.Objects.(player.GeneratedWriter)
	if !ok {
		return "", errors.New("preview object writer unavailable")
	}
	slides := make([]player.GeneratedSlide, 0, len(lesson.Slides))
	duration := 0
	for _, slide := range lesson.Slides {
		slides = append(slides, player.GeneratedSlide{ID: slide.SlideId, HTML: slide.Html, DurationMS: int(slide.DurationMs), Narration: slide.Narration, Regions: lessoncontent.Regions(slide), Timeline: lessoncontent.Timeline(slide)})
		duration += int(slide.DurationMs)
	}
	key, err := player.PublishGenerated(ctx, writer, "lessons/generated/"+c.SessionID, slides, s.opts.AssetOrigin)
	if err != nil {
		return "", err
	}
	prefix := strings.TrimSuffix(key, "/manifest.json")
	_, docs, err := player.GeneratedObjects(prefix, slides, s.opts.AssetOrigin)
	if err != nil {
		return "", err
	}
	manifestSum := sha256.Sum256(docs[key])
	raw, err := protojson.Marshal(lesson)
	if err != nil {
		return "", err
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var versionID string
	err = tx.QueryRow(ctx, `INSERT INTO builder_preview_versions(session_id, learner_id, creation_id, course_id, plan_id, plan_revision, version_number, lesson_stub_id, lesson, manifest_key, manifest_sha256, content_sha256, slide_count, duration_ms)
VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,1,NULLIF($7,'')::uuid,$8,$9,$10,$11,$12,$13)
ON CONFLICT (session_id, version_number) DO NOTHING RETURNING id::text`,
		c.SessionID, c.Owner, c.ID, c.CourseID, c.PlanID, c.PlanRevision, c.LessonStubID, raw, key, hex.EncodeToString(manifestSum[:]), path.Base(prefix), len(slides), duration).Scan(&versionID)
	if errors.Is(err, pgx.ErrNoRows) {
		// Lost a race with another executor of the same job: the stored version wins.
		if err = tx.QueryRow(ctx, `SELECT id::text FROM builder_preview_versions WHERE session_id=$1::uuid AND version_number=1`, c.SessionID).Scan(&versionID); err != nil {
			return "", err
		}
	} else if err != nil {
		// The session (or Course) vanished mid-job: leave nothing readable behind.
		_ = s.queuePreviewPurge(context.WithoutCancel(ctx), c.SessionID)
		return "", err
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_creations SET state='completed', checkpoint=NULL, error_code=NULL, updated_at=now() WHERE id=$1::uuid`, c.ID); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	return versionID, nil
}

// queuePreviewPurge records a durable intent to delete a session's preview objects.
func (s *Service) queuePreviewPurge(ctx context.Context, sessionID string) error {
	_, err := s.opts.Pool.Exec(ctx, `INSERT INTO course_object_purges(prefix, purge_after) VALUES($1, now()) ON CONFLICT (prefix) DO UPDATE SET purge_after=LEAST(course_object_purges.purge_after, EXCLUDED.purge_after)`, "lessons/generated/"+sessionID+"/")
	return err
}

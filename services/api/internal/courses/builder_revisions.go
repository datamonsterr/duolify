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
	"strings"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/chat"
	"github.com/datamonsterr/duolify/services/api/internal/engine"
	"github.com/datamonsterr/duolify/services/api/internal/lessoncontent"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/riverqueue/river"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

// CB13: free (platform-funded) revisions of the lesson preview. A revision names its base version
// (it must be the head), allowlisted chips and bounded text, and is one durable job that appends an
// immutable version v2..vN with a structured diff. Earlier versions, objects, tests and retry pools
// are never touched. No learner quote, reservation or ledger entry exists on this path; every
// provider ask first takes a CB17 `revision` reservation.

// Revision job states. failed is terminal until the Learner retries; completed is final.
const (
	revisionQueued     = "queued"
	revisionGenerating = "generating"
	revisionValidated  = "validated"
	revisionCompleted  = "completed"
	revisionFailed     = "failed"
)

// revisionSteps is the number of durable steps a revision's progress is measured against.
const revisionSteps = 2

type builderRevisionArgs struct {
	ID    string `json:"id"`
	Round int    `json:"round"`
}

func (builderRevisionArgs) Kind() string { return "builder_revision" }

type builderRevisionWorker struct {
	river.WorkerDefaults[builderRevisionArgs]
	service *Service
}

func (w *builderRevisionWorker) Work(ctx context.Context, j *river.Job[builderRevisionArgs]) error {
	return w.service.RunBuilderRevision(ctx, j.Args.ID, j.Attempt >= j.MaxAttempts)
}

type builderRevision struct {
	ID, SessionID, Owner, BaseVersionID, RequestKey, ActionID, State, ErrorCode string
	PlanRevision, Attempt, Round, RetryAfter                                    int
	Stop                                                                        bool
	Chips                                                                       []string
	Feedback                                                                    string
	Checkpoint                                                                  []byte
	VersionID                                                                   string
}

const revisionColumns = `id::text, session_id::text, learner_id::text, base_version_id::text, request_key, action_id, state, plan_revision, attempt, round, stop_requested, COALESCE(error_code,''), COALESCE(retry_after_seconds,0), chips, feedback, checkpoint, COALESCE(version_id::text,'')`

func (s *Service) loadBuilderRevision(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, where string, args ...any) (builderRevision, error) {
	var r builderRevision
	err := q.QueryRow(ctx, `SELECT `+revisionColumns+` FROM builder_revisions WHERE `+where, args...).
		Scan(&r.ID, &r.SessionID, &r.Owner, &r.BaseVersionID, &r.RequestKey, &r.ActionID, &r.State, &r.PlanRevision, &r.Attempt, &r.Round, &r.Stop, &r.ErrorCode, &r.RetryAfter, &r.Chips, &r.Feedback, &r.Checkpoint, &r.VersionID)
	return r, err
}

func (s *Service) enqueueBuilderRevision(ctx context.Context, tx pgx.Tx, id string, round int) error {
	queue, err := s.CreationQueue(slog.Default())
	if err != nil {
		return err
	}
	_, err = queue.InsertTx(ctx, tx, builderRevisionArgs{ID: id, Round: round}, &river.InsertOpts{Queue: builderPreviewQueue, MaxAttempts: 5, UniqueOpts: river.UniqueOpts{ByArgs: true}})
	return err
}

// --- Versions -----------------------------------------------------------------------------------

type previewVersion struct {
	ID, CourseID, PlanID, CreationID, LessonStubID, BaseID string
	Number, PlanRevision, SlideCount, DurationMS           int
	Lesson                                                 []byte
	Diff                                                   []byte
}

func (s *Service) loadPreviewVersion(ctx context.Context, owner, sessionID, versionID string) (previewVersion, error) {
	var v previewVersion
	err := s.opts.Pool.QueryRow(ctx, `SELECT id::text, course_id::text, plan_id::text, creation_id::text, COALESCE(lesson_stub_id::text,''), COALESCE(base_version_id::text,''), version_number, plan_revision, slide_count, duration_ms, lesson, COALESCE(diff,'null'::jsonb)
FROM builder_preview_versions WHERE id=$1::uuid AND session_id=$2::uuid AND learner_id=$3::uuid`, versionID, sessionID, owner).
		Scan(&v.ID, &v.CourseID, &v.PlanID, &v.CreationID, &v.LessonStubID, &v.BaseID, &v.Number, &v.PlanRevision, &v.SlideCount, &v.DurationMS, &v.Lesson, &v.Diff)
	return v, err
}

func parsePreviewLesson(raw []byte) (*enginev1.Lesson, error) {
	lesson := new(enginev1.Lesson)
	if err := protojson.Unmarshal(raw, lesson); err != nil {
		return nil, err
	}
	return lesson, nil
}

// --- HTTP ---------------------------------------------------------------------------------------

type builderRevisionInput struct {
	ActionID      string `json:"action_id"`
	BaseVersionID string `json:"base_version_id"`
	Feedback      struct {
		Chips []string `json:"chips"`
		Text  string   `json:"text"`
	} `json:"feedback"`
}

// ServeBuilderRevisionHTTP serves POST /v1/builder-sessions/{id}/revisions.
func (s *Service) ServeBuilderRevisionHTTP(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	owner, key, expected, ok := builderRequestKeys(w, r, id)
	if !ok {
		return
	}
	var input builderRevisionInput
	if s.opts.Pool == nil || !decodeBuilderSession(w, r, &input) || input.ActionID == "" || !validIDs(input.BaseVersionID) {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.CreateBuilderRevision(r.Context(), owner, id, expected, key, input)
	var blocked *BuilderInputBlocked
	if errors.As(err, &blocked) {
		body := map[string]any{"error": "input_blocked", "reason_code": blocked.ReasonCode}
		if blocked.SafeResponse {
			body["safe_response"] = chat.SafeResponseCopy(r.Header.Get("Accept-Language"))
		}
		respond(w, http.StatusUnprocessableEntity, body)
		return
	}
	builderSessionError(w, result, err)
}

// BuilderInputBlocked is the input guard's refusal of revision feedback. Nothing was created: no
// job, reservation, provider call or charge. SafeResponse asks for the owner-approved self-harm copy.
type BuilderInputBlocked struct {
	ReasonCode   string
	SafeResponse bool
}

func (e *BuilderInputBlocked) Error() string { return "input_blocked: " + e.ReasonCode }

type builderSelectionInput struct {
	VersionID string `json:"version_id"`
}

// ServeBuilderSelectionHTTP serves PUT /v1/builder-sessions/{id}/selection: the Learner picks any
// ready version of the current plan, not only the newest.
func (s *Service) ServeBuilderSelectionHTTP(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	owner, key, expected, ok := builderRequestKeys(w, r, id)
	if !ok {
		return
	}
	var input builderSelectionInput
	if s.opts.Pool == nil || !decodeBuilderSession(w, r, &input) || !validIDs(input.VersionID) {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.SelectBuilderVersion(r.Context(), owner, id, expected, key, input.VersionID)
	builderSessionError(w, result, err)
}

// ServeBuilderPreviewsHTTP serves GET /v1/builder-sessions/{id}/previews: every version of the
// session in order with its base, staleness and diff (never slides, tests or retry pools).
func (s *Service) ServeBuilderPreviewsHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner := accounts.LearnerID(r.Context())
	id := r.PathValue("id")
	if owner == "" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if !validIDs(id) || s.opts.Pool == nil {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	head, err := s.LoadBuilderSession(r.Context(), owner, id)
	if err != nil {
		builderSessionError(w, head, err)
		return
	}
	rows, err := s.opts.Pool.Query(r.Context(), `SELECT id::text, version_number, COALESCE(base_version_id::text,''), plan_revision, slide_count, duration_ms, created_at, COALESCE(diff,'null'::jsonb)
FROM builder_preview_versions WHERE session_id=$1::uuid AND learner_id=$2::uuid ORDER BY version_number`, id, owner)
	if err != nil {
		respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Previews unavailable. Retry."})
		return
	}
	defer rows.Close()
	type version struct {
		VersionID     string          `json:"version_id"`
		VersionNumber int             `json:"version_number"`
		BaseVersionID *string         `json:"base_version_id"`
		PlanRevision  int             `json:"plan_revision"`
		Stale         bool            `json:"stale"`
		SlideCount    int             `json:"slide_count"`
		DurationMS    int             `json:"duration_ms"`
		CreatedAt     time.Time       `json:"created_at"`
		Diff          json.RawMessage `json:"diff"`
	}
	out := struct {
		SessionID         string    `json:"session_id"`
		HeadVersionID     *string   `json:"head_version_id"`
		SelectedVersionID *string   `json:"selected_version_id"`
		Versions          []version `json:"versions"`
	}{SessionID: id, HeadVersionID: head.HeadPreviewVersionID, SelectedVersionID: head.SelectedPreviewVersionID, Versions: []version{}}
	for rows.Next() {
		var v version
		var base string
		if err = rows.Scan(&v.VersionID, &v.VersionNumber, &base, &v.PlanRevision, &v.SlideCount, &v.DurationMS, &v.CreatedAt, &v.Diff); err != nil {
			respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Previews unavailable. Retry."})
			return
		}
		if base != "" {
			v.BaseVersionID = &base
		}
		v.Stale = int32(v.PlanRevision) != head.PlanRevision //nolint:gosec // bounded by schema
		out.Versions = append(out.Versions, v)
	}
	if rows.Err() != nil {
		respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Previews unavailable. Retry."})
		return
	}
	respond(w, http.StatusOK, out)
}

// --- Lifecycle ----------------------------------------------------------------------------------

func feedbackHash(chips []string, text string) string {
	sum := sha256.Sum256([]byte(strings.Join(chips, ",") + "\x00" + text))
	return hex.EncodeToString(sum[:])
}

// CreateBuilderRevision accepts one revision of the head version. Replaying the key, or delivering
// the same request again, returns the session without a second job or version. A stale base, plan
// or session revision conflicts before any work or reservation. It never spends Learner credits.
func (s *Service) CreateBuilderRevision(ctx context.Context, owner, id string, expected int32, key string, in builderRevisionInput) (BuilderSession, error) {
	chips, text, err := normalizeRevisionFeedback(in.Feedback.Chips, in.Feedback.Text)
	if err != nil {
		return BuilderSession{}, errBuilderSessionInput
	}
	fingerprint := fmt.Sprintf("revise:%d:%s:%s:%s", expected, in.ActionID, in.BaseVersionID, feedbackHash(chips, text))
	opKey := derivedPlanKey("revise", key)
	if replay, found, e := s.replayBuilderOperation(ctx, owner, id, opKey, fingerprint); found || e != nil {
		return replay, e
	}
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return head, err
	}
	// The same request again (a concurrent delivery of this key) is an idempotent duplicate.
	if existing, e := s.loadBuilderRevision(ctx, s.opts.Pool, `session_id=$1::uuid AND learner_id=$2::uuid AND request_key=$3`, id, owner, opKey); e == nil {
		if existing.ActionID != in.ActionID || existing.BaseVersionID != in.BaseVersionID || feedbackHash(existing.Chips, existing.Feedback) != feedbackHash(chips, text) {
			return head, &BuilderSessionConflict{Head: head}
		}
		return head, nil
	} else if !errors.Is(e, pgx.ErrNoRows) {
		return head, e
	}
	if head.Revision != expected {
		return head, &BuilderSessionConflict{Head: head}
	}
	if head.State == "revising" {
		return head, &BuilderSessionConflict{Head: head} // one revision at a time
	}
	if head.State != "preview_ready" || head.CourseID == nil || head.HeadPreviewVersionID == nil {
		return head, errBuilderSessionInput
	}
	base, err := s.loadPreviewVersion(ctx, owner, id, in.BaseVersionID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return head, errBuilderSessionInput
		}
		return head, err
	}
	// A base that is not the head, or belongs to an older plan, is stale: nothing is created.
	if base.ID != *head.HeadPreviewVersionID || int32(base.PlanRevision) != head.PlanRevision { //nolint:gosec // bounded by schema
		return head, &BuilderSessionConflict{Head: head}
	}
	action, ok := anyTurnAction(head, "request_revision", in.ActionID)
	if !ok || !slices.Contains(action.TargetIDs, base.ID) {
		return head, errBuilderSessionInput
	}
	if _, ready := s.builderLimits(); !ready || s.opts.LessonEngine == nil {
		return head, errors.New("unavailable") // without configured limits no provider work may start
	}
	// Free text passes the input guard before any row, job or reservation exists. A refusal leaves
	// the session untouched and spends nothing.
	if text != "" && s.opts.InputGuard != nil {
		if guardErr := s.opts.InputGuard.CheckInput(ctx, engine.SurfaceCourseTopic, text, ""); guardErr != nil {
			if blocked, ok := engine.Blocked(guardErr); ok {
				s.builderEmit(ctx, owner, "builder_revision_blocked", id+":"+opKey, map[string]any{"base_version_id": in.BaseVersionID, "reason_id": "input_blocked"})
				return head, &BuilderInputBlocked{ReasonCode: blocked.ReasonCode, SafeResponse: blocked.SafeResponse()}
			}
			return head, guardErr
		}
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return head, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var revisionID string
	err = tx.QueryRow(ctx, `INSERT INTO builder_revisions(session_id, learner_id, base_version_id, plan_revision, request_key, action_id, chips, feedback)
VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8) ON CONFLICT (session_id, request_key) DO NOTHING RETURNING id::text`,
		id, owner, base.ID, base.PlanRevision, opKey, in.ActionID, chips, text).Scan(&revisionID)
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return s.LoadBuilderSession(ctx, owner, id) // a concurrent delivery of this key won
	case errors.As(err, &pgErr) && pgErr.Code == "23505":
		return head, &BuilderSessionConflict{Head: head} // another revision is already open
	case err != nil:
		return head, err
	}
	if err = s.enqueueBuilderRevision(ctx, tx, revisionID, 1); err != nil {
		return head, err
	}
	if err = tx.Commit(ctx); err != nil {
		return head, err
	}
	result, err := s.startBuilderRevision(ctx, owner, id, revisionID, 1)
	if err != nil {
		return result, err
	}
	s.touchBuilderSession(ctx, owner, id)
	_ = s.saveBuilderOperation(ctx, owner, id, opKey, fingerprint, result)
	return result, nil
}

// SelectBuilderVersion selects any ready version of the current plan. Earlier versions stay
// selectable after newer ones exist; stale-plan versions are inspectable but never selectable.
func (s *Service) SelectBuilderVersion(ctx context.Context, owner, id string, expected int32, key, versionID string) (BuilderSession, error) {
	fingerprint := fmt.Sprintf("select:%d:%s", expected, versionID)
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return head, err
	}
	if head.State != "preview_ready" {
		if head.Revision != expected {
			return head, &BuilderSessionConflict{Head: head}
		}
		return head, errBuilderSessionInput
	}
	version, err := s.loadPreviewVersion(ctx, owner, id, versionID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return head, errBuilderSessionInput
		}
		return head, err
	}
	if int32(version.PlanRevision) != head.PlanRevision { //nolint:gosec // bounded by schema
		return head, errBuilderSessionInput
	}
	return s.mutateBuilderSession(ctx, owner, id, expected, derivedPlanKey("select", key), fingerprint, true, func(h BuilderSession) (BuilderSession, error) {
		if h.State != "preview_ready" {
			return h, errBuilderSessionInput
		}
		h.SelectedPreviewVersionID = &versionID
		return h, nil
	})
}

// RetryBuilderRevision resumes a failed or stopped revision from its last validated work. Retrying
// is allowed only while its base is still the head and the session shows it as the latest job.
func (s *Service) RetryBuilderRevision(ctx context.Context, owner, id string, expected int32, key string, in builderJobInput) (BuilderSession, error) {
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
	if head.JobID == nil || *head.JobID != in.JobID || head.State != "preview_ready" {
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
	r, err := s.loadBuilderRevision(ctx, tx, `id=$1::uuid AND learner_id=$2::uuid AND session_id=$3::uuid AND state='failed' FOR UPDATE`, in.JobID, owner, id)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return head, &BuilderSessionConflict{Head: head}
		}
		return head, err
	}
	if head.HeadPreviewVersionID == nil || *head.HeadPreviewVersionID != r.BaseVersionID || int32(r.PlanRevision) != head.PlanRevision { //nolint:gosec // bounded by schema
		return head, &BuilderSessionConflict{Head: head}
	}
	next, attempt := revisionQueued, r.Attempt
	if len(r.Checkpoint) > 0 {
		next = revisionValidated
	} else {
		attempt++
	}
	round := r.Round + 1
	if attempt > 20 || round > 40 {
		return head, errBuilderSessionInput
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_revisions SET state=$2, attempt=$3, round=$4, stop_requested=false, error_code=NULL, retry_after_seconds=NULL, updated_at=now() WHERE id=$1::uuid`, r.ID, next, attempt, round); err != nil {
		return head, err
	}
	if err = s.enqueueBuilderRevision(ctx, tx, r.ID, round); err != nil {
		return head, err
	}
	if err = tx.Commit(ctx); err != nil {
		return head, err
	}
	result, err := s.startBuilderRevision(ctx, owner, id, r.ID, round)
	if err != nil {
		return result, err
	}
	s.touchBuilderSession(ctx, owner, id)
	_ = s.saveBuilderOperation(ctx, owner, id, opKey, fingerprint, result)
	return result, nil
}

// --- Session publication ------------------------------------------------------------------------

// revisionOwns resolves the references a revision turn may carry. Slide IDs resolve against the
// decks of the base and the new version.
func revisionOwns(sessionID, job, course, version, base string, slides map[string]bool) BuilderOwns {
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
		case "base_version_id":
			return base != "" && id == base
		case "manifest_ref":
			return version != "" && id == "previews/"+version
		case "checkpoint_id":
			return id == checkpointLessonValidated
		case "slide_id":
			return slides[id]
		case "action_target":
			return id == job || (version != "" && id == version)
		}
		return false
	}
}

func revisionTag(id string, round, n int) string { return fmt.Sprintf("%s-%d-%d", id, round, n) }

func revisionProgressBlock(job string, round, completed int, step string, checkpoints []string, revision uint32) BuilderBlock {
	tag := revisionTag(job, round, completed)
	ids := make([]any, 0, len(checkpoints))
	for _, c := range checkpoints {
		ids = append(ids, c)
	}
	return BuilderBlock{BlockID: "block-revise-" + tag, Type: "progress.live", PayloadVersion: 1, Payload: map[string]any{
		"job_id": job, "sequence": revision, "step_id": step, "completed_count": completed, "total_count": revisionSteps, "checkpoint_ids": ids, "can_stop": true,
	}, Actions: []BuilderAction{{ActionID: "action-stop-" + tag, Kind: "stop_job", ExpectedSessionRevision: revision, TargetIDs: []string{job}}}}
}

// startBuilderRevision publishes the "revising" step of a round: the session leaves preview_ready
// while the job runs, its head and selection unchanged.
func (s *Service) startBuilderRevision(ctx context.Context, owner, sessionID, job string, round int) (BuilderSession, error) {
	r, err := s.loadBuilderRevision(ctx, s.opts.Pool, `id=$1::uuid AND learner_id=$2::uuid`, job, owner)
	if err != nil {
		return BuilderSession{}, err
	}
	completed, step, checkpoints := 0, "revise_lesson", []string(nil)
	if len(r.Checkpoint) > 0 {
		completed, step, checkpoints = 1, "publish_version", []string{checkpointLessonValidated}
	}
	return s.publishCreation(ctx, owner, sessionID, creationPublication{
		key:    fmt.Sprintf("revision-step:%s:%d:%d", job, round, completed),
		turnID: fmt.Sprintf("turn-revise-%s-%d-%d", job, round, completed),
		state:  "revising", job: &job,
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{revisionProgressBlock(job, round, completed, step, checkpoints, rev)}
		},
		owns: revisionOwns(sessionID, job, "", "", "", nil),
	})
}

// revisionFailurePublication is the status.error turn of a failed or stopped revision. The session
// returns to preview_ready with the previous head and selection untouched: it names no version.
func revisionFailurePublication(r builderRevision, reason string, retryAfter int) creationPublication {
	safe := []any{}
	if len(r.Checkpoint) > 0 {
		safe = append(safe, checkpointLessonValidated)
	}
	var after any
	if retryAfter > 0 {
		after = retryAfter
	}
	job := r.ID
	return creationPublication{
		key:    fmt.Sprintf("revision-failed:%s:%d", r.ID, r.Round),
		turnID: fmt.Sprintf("turn-revise-%s-%d-failed", r.ID, r.Round),
		state:  "preview_ready", job: &job,
		blocks: func(rev uint32) []BuilderBlock {
			tag := fmt.Sprintf("%s-%d", r.ID, r.Round)
			actions := []BuilderAction{{ActionID: "action-change-" + tag, Kind: "change_details", ExpectedSessionRevision: rev, TargetIDs: []string{}}}
			var retry any
			if reason != "conflict" {
				retry = "action-retry-" + tag
				actions = append([]BuilderAction{{ActionID: "action-retry-" + tag, Kind: "retry_job", ExpectedSessionRevision: rev, TargetIDs: []string{r.ID}}}, actions...)
			}
			return []BuilderBlock{{BlockID: "block-revise-" + tag + "-failed", Type: "status.error", PayloadVersion: 1, Payload: map[string]any{
				"job_id": r.ID, "reason_code": reason, "safe_checkpoint_ids": safe, "retry_action_id": retry, "retry_after_seconds": after,
			}, Actions: actions}}
		},
		owns: revisionOwns(r.SessionID, r.ID, "", "", "", nil),
	}
}

func (s *Service) failBuilderRevision(ctx context.Context, id, reason string, retryAfter int) error {
	var after any
	if retryAfter > 0 {
		after = retryAfter
	}
	if _, err := s.opts.Pool.Exec(ctx, `UPDATE builder_revisions SET state='failed', error_code=$2, retry_after_seconds=$3, updated_at=now() WHERE id=$1::uuid AND state NOT IN ('completed','failed')`, id, reason, after); err != nil {
		return err
	}
	r, err := s.loadBuilderRevision(ctx, s.opts.Pool, `id=$1::uuid`, id)
	if err != nil {
		return err
	}
	// A failure turn is only published while the session still shows this job as running.
	head, err := s.LoadBuilderSession(ctx, r.Owner, r.SessionID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		return err
	}
	if head.State == "revising" && head.JobID != nil && *head.JobID == r.ID {
		_, err = s.publishCreation(ctx, r.Owner, r.SessionID, revisionFailurePublication(r, reason, retryAfter))
		return err
	}
	return nil
}

// --- Worker -------------------------------------------------------------------------------------

type revisionCheckpoint struct {
	Lesson   json.RawMessage     `json:"lesson"`
	Diff     []BuilderDiffChange `json:"diff"`
	Attempts []json.RawMessage   `json:"attempts"`
}

// RunBuilderRevision executes (or resumes) one revision job. Every step is durable: a validated
// Lesson survives restarts, so a resumed job never calls the provider again once a valid revision is
// stored, and never publishes a second version. final marks the last River attempt.
func (s *Service) RunBuilderRevision(ctx context.Context, id string, final bool) error {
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
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1,213))`, id).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return river.JobSnooze(time.Second)
	}
	r, err := s.loadBuilderRevision(ctx, s.opts.Pool, `id=$1::uuid`, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if r.State == revisionCompleted || r.State == revisionFailed {
		return nil
	}
	if _, err = s.LoadBuilderSession(ctx, r.Owner, r.SessionID); errors.Is(err, pgx.ErrNoRows) {
		return nil // expired or erased: nothing may be published
	} else if err != nil {
		return err
	}
	finish := func(reason string, retryAfter int) error {
		fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		return s.failBuilderRevision(fctx, r.ID, reason, retryAfter)
	}
	stopped := func() bool {
		var stop bool
		return s.opts.Pool.QueryRow(ctx, `SELECT stop_requested FROM builder_revisions WHERE id=$1::uuid`, id).Scan(&stop) == nil && stop
	}
	if _, err = s.startBuilderRevision(ctx, r.Owner, r.SessionID, r.ID, r.Round); err != nil {
		if final {
			return finish("unavailable", 0)
		}
		return err
	}
	if len(r.Checkpoint) == 0 {
		if stopped() {
			return finish("stopped", 0)
		}
		reason, retryAfter, genErr := s.generateBuilderRevision(ctx, &r)
		if genErr != nil {
			return genErr // interrupted: River resumes the same job
		}
		if reason != "" {
			return finish(reason, retryAfter)
		}
	}
	if stopped() {
		return finish("stopped", 0) // the validated revision is kept for the retry
	}
	if reason, err := s.publishBuilderRevision(ctx, r); err != nil {
		if ctx.Err() == nil && final {
			return finish("unavailable", 0)
		}
		return err
	} else if reason != "" {
		return finish(reason, 0)
	}
	return nil
}

// revisionRequest builds the Engine request from the saved plan and the explicit base version.
func (s *Service) revisionRequest(ctx context.Context, r builderRevision, base previewVersion, baseLesson *enginev1.Lesson, limits *BuilderLimits) (*enginev1.ReviseLessonRequest, error) {
	req, err := s.previewRequest(ctx, builderCreation{Owner: r.Owner, SessionID: r.SessionID, PlanID: base.PlanID, CourseID: base.CourseID}, limits)
	if err != nil {
		return nil, err
	}
	// The retry pool stays server-side: the Engine needs only slides and test to revise.
	trimmed := proto.Clone(baseLesson).(*enginev1.Lesson)
	trimmed.VariantPool = nil
	return &enginev1.ReviseLessonRequest{Outline: req.Outline, Lesson: req.Lesson, Learner: req.Learner, Limits: limits.RevisionLimits(time.Now()), Base: trimmed, Chips: r.Chips, Feedback: r.Feedback, LessonLength: req.LessonLength}, nil
}

// generateBuilderRevision asks the Engine for the revised Lesson once and stores it validated with
// its diff. It returns a terminal failure reason, or an error when interrupted so the job resumes.
func (s *Service) generateBuilderRevision(ctx context.Context, r *builderRevision) (reason string, retryAfter int, interrupted error) {
	limits, ok := s.builderLimits()
	if !ok || s.opts.LessonEngine == nil {
		return "unavailable", 0, nil
	}
	reservation, err := limits.Reserve(ctx, BuilderWorkRevision, r.Owner, r.SessionID, fmt.Sprintf("%s:%d", r.ID, r.Attempt))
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
	base, err := s.loadPreviewVersion(ctx, r.Owner, r.SessionID, r.BaseVersionID)
	if err != nil {
		if ctx.Err() != nil {
			return "", 0, ctx.Err()
		}
		return "unavailable", 0, nil
	}
	baseLesson, err := parsePreviewLesson(base.Lesson)
	if err != nil {
		return "unavailable", 0, nil
	}
	request, err := s.revisionRequest(ctx, *r, base, baseLesson, limits)
	if err != nil {
		if ctx.Err() != nil {
			return "", 0, ctx.Err()
		}
		return "unavailable", 0, nil
	}
	// The Course's pinned guide narrates every revision; plain narration sends and keeps no segments.
	cast, err := s.BuilderCastFor(ctx, r.Owner, base.CourseID)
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
	if _, err = s.opts.Pool.Exec(ctx, `UPDATE builder_revisions SET state='generating', updated_at=now() WHERE id=$1::uuid AND state IN ('queued','generating')`, r.ID); err != nil {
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
				if s.opts.Pool.QueryRow(callCtx, `SELECT stop_requested FROM builder_revisions WHERE id=$1::uuid`, r.ID).Scan(&stop) == nil && stop {
					cancel()
					return
				}
			}
		}
	}()
	lesson, attempts, genErr := s.opts.LessonEngine.ReviseLesson(callCtx, request)
	s.usageEventsFor(context.WithoutCancel(ctx), r.Owner, "builder_revision", r.ID, attempts)
	if ctx.Err() != nil {
		return "", 0, ctx.Err() // shutdown: resume later, under the same reservation key
	}
	var stop bool
	if s.opts.Pool.QueryRow(context.WithoutCancel(ctx), `SELECT stop_requested FROM builder_revisions WHERE id=$1::uuid`, r.ID).Scan(&stop) == nil && stop {
		return "stopped", 0, nil
	}
	switch {
	case errors.Is(callCtx.Err(), context.DeadlineExceeded) || errors.Is(genErr, context.DeadlineExceeded):
		return "timeout", 0, nil
	case genErr != nil || lesson == nil:
		return "unavailable", 0, nil
	}
	if validatePreviewCast(lesson, cast) != nil {
		return "invalid_response", 0, nil
	}
	diff, err := revisionDiffFor(baseLesson, lesson, r.Chips, r.Feedback)
	if err != nil {
		return "invalid_response", 0, nil
	}
	rawLesson, err := protojson.Marshal(lesson)
	if err != nil {
		return "invalid_response", 0, nil
	}
	saved := revisionCheckpoint{Lesson: rawLesson, Diff: diff}
	for _, a := range attempts {
		if raw, e := protojson.Marshal(a); e == nil {
			saved.Attempts = append(saved.Attempts, raw)
		}
	}
	raw, _ := json.Marshal(saved)
	if _, err = s.opts.Pool.Exec(context.WithoutCancel(ctx), `UPDATE builder_revisions SET state='validated', checkpoint=$2, updated_at=now() WHERE id=$1::uuid AND state IN ('queued','generating')`, r.ID, raw); err != nil {
		return "", 0, err
	}
	r.Checkpoint, r.State = raw, revisionValidated
	return "", 0, nil
}

// revisionDiffFor validates a revised Lesson against its base and returns its checked diff.
func revisionDiffFor(base, next *enginev1.Lesson, chips []string, text string) ([]BuilderDiffChange, error) {
	if err := validateRevisedLesson(base, next, chips, text); err != nil {
		return nil, err
	}
	diff := computeRevisionDiff(base, next)
	if err := validateRevisionDiff(base, next, diff); err != nil {
		return nil, err
	}
	return diff, nil
}

// publishBuilderRevision writes the validated revision as the next immutable version: content
// addressed objects first, then the version row and job completion in one transaction, then the
// session turn. Every step is idempotent, so a restart anywhere resumes without a second version.
// A non-empty reason is a terminal failure of this job.
func (s *Service) publishBuilderRevision(ctx context.Context, r builderRevision) (string, error) {
	var saved revisionCheckpoint
	if json.Unmarshal(r.Checkpoint, &saved) != nil {
		return "", errors.New("stored revision unreadable")
	}
	base, err := s.loadPreviewVersion(ctx, r.Owner, r.SessionID, r.BaseVersionID)
	if err != nil {
		return "", err
	}
	baseLesson, err := parsePreviewLesson(base.Lesson)
	if err != nil {
		return "", err
	}
	lesson, err := parsePreviewLesson(saved.Lesson)
	if err != nil {
		return "invalid_response", nil //nolint:nilerr // an unreadable stored Lesson never publishes
	}
	// The stored diff is re-checked against the two artifacts before anything is published.
	if _, err = revisionDiffFor(baseLesson, lesson, r.Chips, r.Feedback); err != nil || validateRevisionDiff(baseLesson, lesson, saved.Diff) != nil {
		return "invalid_response", nil //nolint:nilerr // a mismatching revision never publishes
	}
	var versionID string
	err = s.opts.Pool.QueryRow(ctx, `SELECT id::text FROM builder_preview_versions WHERE revision_id=$1::uuid`, r.ID).Scan(&versionID)
	if errors.Is(err, pgx.ErrNoRows) {
		reason := ""
		if versionID, reason, err = s.storeRevisionVersion(ctx, r, base, lesson, saved.Diff); err != nil || reason != "" {
			return reason, err
		}
	} else if err != nil {
		return "", err
	}
	next, err := s.loadPreviewVersion(ctx, r.Owner, r.SessionID, versionID)
	if err != nil {
		return "", err
	}
	slides := map[string]bool{}
	for _, l := range []*enginev1.Lesson{baseLesson, lesson} {
		for _, slide := range l.Slides {
			slides[slide.SlideId] = true
		}
	}
	changes := make([]any, 0, len(saved.Diff))
	for _, c := range saved.Diff {
		ids := make([]any, 0, len(c.SlideIDs))
		for _, id := range c.SlideIDs {
			ids = append(ids, id)
		}
		changes = append(changes, map[string]any{"kind": c.Kind, "slide_ids": ids, "summary": c.Summary})
	}
	course, job := base.CourseID, r.ID
	_, err = s.publishCreation(ctx, r.Owner, r.SessionID, creationPublication{
		key: fmt.Sprintf("revision-ready:%s", r.ID), turnID: fmt.Sprintf("turn-revise-%s-ready", r.ID), state: "preview_ready", job: &job, course: &course, version: &versionID,
		blocks: func(rev uint32) []BuilderBlock {
			tag := fmt.Sprintf("v%d", next.Number)
			return []BuilderBlock{
				{BlockID: "block-diff-" + tag, Type: "preview.diff", PayloadVersion: 1, Payload: map[string]any{
					"base_version_id": base.ID, "version_id": versionID, "changes": changes,
				}, Actions: []BuilderAction{{ActionID: "action-open-diff-" + tag, Kind: "open_preview", ExpectedSessionRevision: rev, TargetIDs: []string{versionID}}}},
				{BlockID: "block-preview-" + tag, Type: "preview.lesson", PayloadVersion: 1, Payload: map[string]any{
					"course_id": course, "plan_revision": r.PlanRevision, "version_id": versionID, "version_number": next.Number, "manifest_ref": "previews/" + versionID,
					"slide_count": next.SlideCount, "duration_ms": next.DurationMS, "stale": false,
				}, Actions: []BuilderAction{
					{ActionID: "action-open-" + tag, Kind: "open_preview", ExpectedSessionRevision: rev, TargetIDs: []string{versionID}},
					{ActionID: "action-revise-" + tag, Kind: "request_revision", ExpectedSessionRevision: rev, TargetIDs: []string{versionID}},
					{ActionID: "action-change-" + tag, Kind: "change_details", ExpectedSessionRevision: rev, TargetIDs: []string{}},
				}},
			}
		},
		owns: revisionOwns(r.SessionID, r.ID, course, versionID, base.ID, slides),
	})
	if err != nil {
		return "", err
	}
	// The job is complete only once its turn is published, so a restart between the two steps
	// resumes here, finds the stored version and republishes the same turn as a no-op.
	_, err = s.opts.Pool.Exec(ctx, `UPDATE builder_revisions SET state='completed', checkpoint=NULL, error_code=NULL, version_id=$2::uuid, updated_at=now() WHERE id=$1::uuid`, r.ID, versionID)
	return "", err
}

// storeRevisionVersion appends the version row. It locks the session so the head cannot move, and
// refuses (conflict) when the base is no longer the head or the plan changed under the job.
func (s *Service) storeRevisionVersion(ctx context.Context, r builderRevision, base previewVersion, lesson *enginev1.Lesson, diff []BuilderDiffChange) (versionID, reason string, err error) {
	writer, ok := s.opts.Objects.(player.GeneratedWriter)
	if !ok {
		return "", "", errors.New("preview object writer unavailable")
	}
	slides := make([]player.GeneratedSlide, 0, len(lesson.Slides))
	duration := 0
	for _, slide := range lesson.Slides {
		slides = append(slides, player.GeneratedSlide{ID: slide.SlideId, HTML: slide.Html, DurationMS: int(slide.DurationMs), Narration: slide.Narration, Regions: lessoncontent.Regions(slide), Timeline: lessoncontent.Timeline(slide)})
		duration += int(slide.DurationMs)
	}
	key, err := player.PublishGenerated(ctx, writer, "lessons/generated/"+r.SessionID, slides, s.opts.AssetOrigin)
	if err != nil {
		return "", "", err
	}
	prefix := strings.TrimSuffix(key, "/manifest.json")
	_, docs, err := player.GeneratedObjects(prefix, slides, s.opts.AssetOrigin)
	if err != nil {
		return "", "", err
	}
	manifestSum := sha256.Sum256(docs[key])
	raw, err := protojson.Marshal(lesson)
	if err != nil {
		return "", "", err
	}
	diffRaw, _ := json.Marshal(diff)
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var state, headID string
	var planRevision int
	var jobID *string
	err = tx.QueryRow(ctx, `SELECT s.state, s.plan_revision, s.job_id::text FROM builder_sessions s WHERE s.id=$1::uuid AND s.learner_id=$2::uuid FOR UPDATE`, r.SessionID, r.Owner).Scan(&state, &planRevision, &jobID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// The session vanished mid-job: leave nothing readable behind.
			_ = s.queuePreviewPurge(context.WithoutCancel(ctx), r.SessionID)
		}
		return "", "", err
	}
	if err = tx.QueryRow(ctx, `SELECT id::text FROM builder_preview_versions WHERE session_id=$1::uuid ORDER BY version_number DESC LIMIT 1`, r.SessionID).Scan(&headID); err != nil {
		return "", "", err
	}
	if state != "revising" || jobID == nil || *jobID != r.ID || planRevision != r.PlanRevision || headID != base.ID {
		return "", "conflict", nil
	}
	err = tx.QueryRow(ctx, `INSERT INTO builder_preview_versions(session_id, learner_id, creation_id, course_id, plan_id, plan_revision, version_number, base_version_id, revision_id, lesson_stub_id, lesson, manifest_key, manifest_sha256, content_sha256, slide_count, duration_ms, diff)
VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,(SELECT COALESCE(MAX(version_number),0)+1 FROM builder_preview_versions WHERE session_id=$1::uuid),$7::uuid,$8::uuid,NULLIF($9,'')::uuid,$10,$11,$12,$13,$14,$15,$16)
ON CONFLICT (revision_id) WHERE revision_id IS NOT NULL DO NOTHING RETURNING id::text`,
		r.SessionID, r.Owner, base.CreationID, base.CourseID, base.PlanID, r.PlanRevision, base.ID, r.ID, base.LessonStubID, raw, key, hex.EncodeToString(manifestSum[:]), path.Base(prefix), len(slides), duration, diffRaw).Scan(&versionID)
	if errors.Is(err, pgx.ErrNoRows) {
		// Lost a race with another executor of the same job: the stored version wins.
		if err = tx.QueryRow(ctx, `SELECT id::text FROM builder_preview_versions WHERE revision_id=$1::uuid`, r.ID).Scan(&versionID); err != nil {
			return "", "", err
		}
	} else if err != nil {
		return "", "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", "", err
	}
	return versionID, "", nil
}

package courses

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/store/db"
	"github.com/jackc/pgx/v5"
)

// BuilderSession is the authoritative resume snapshot. Artifact content is held
// by separate plan/job/course/version stores; the transcript contains references.
type BuilderSession struct {
	SchemaVersion            int                        `json:"schema_version"`
	SessionID                string                     `json:"session_id"`
	Revision                 int32                      `json:"revision"`
	State                    string                     `json:"state"`
	Stage                    int                        `json:"stage"`
	Answers                  map[string]json.RawMessage `json:"answers"`
	CheckpointRevisions      map[string]int32           `json:"checkpoint_revisions"`
	Turns                    []BuilderTurn              `json:"turns"`
	PlanRevision             int32                      `json:"plan_revision"`
	PlanID                   *string                    `json:"plan_id"`
	JobID                    *string                    `json:"job_id"`
	CourseID                 *string                    `json:"course_id"`
	SelectedPreviewVersionID *string                    `json:"selected_preview_version_id"`
	HeadPreviewVersionID     *string                    `json:"head_preview_version_id"`
	ApprovedAt               *time.Time                 `json:"approved_at"`
	ExpiresAt                *time.Time                 `json:"expires_at"`
	UpdatedAt                time.Time                  `json:"updated_at"`
}

// BuilderSessionConflict carries the canonical head, never an automatically merged edit.
type BuilderSessionConflict struct{ Head BuilderSession }

func (e *BuilderSessionConflict) Error() string { return "builder session changed" }

var errBuilderSessionInput = errors.New("invalid builder session update")

func builderETag(revision int32) string { return `"` + strconv.FormatInt(int64(revision), 10) + `"` }

// LoadBuilderSession reads only live owned state. Reads do not extend inactivity.
func (s *Service) LoadBuilderSession(ctx context.Context, owner, id string) (BuilderSession, error) {
	return loadBuilderSession(ctx, db.New(s.opts.Pool), owner, id)
}
func loadBuilderSession(ctx context.Context, q *db.Queries, owner, id string) (BuilderSession, error) {
	var result BuilderSession
	raw, err := q.GetBuilderSession(ctx, db.GetBuilderSessionParams{ID: id, LearnerID: owner})
	if err == nil {
		err = json.Unmarshal(raw, &result)
	}
	return result, err
}

// CommitBuilderSession is a server-only publication boundary. Callers authorize
// lifecycle work and artifact references before passing the next snapshot. A
// worker checkpoint sets learnerActivity=false so it cannot keep an abandoned
// session alive. Existing transcript rows are immutable.
func (s *Service) CommitBuilderSession(ctx context.Context, owner string, next BuilderSession, expected int32, key string, learnerActivity bool) (BuilderSession, error) {
	raw, _ := json.Marshal(next)
	return s.mutateBuilderSession(ctx, owner, next.SessionID, expected, key, fmt.Sprintf("server:%d:%s", expected, raw), learnerActivity, func(_ BuilderSession) (BuilderSession, error) { return next, nil })
}

func (s *Service) mutateBuilderSession(ctx context.Context, owner, id string, expected int32, key, fingerprint string, activity bool, apply func(BuilderSession) (BuilderSession, error)) (BuilderSession, error) {
	return s.mutateBuilderSessionTx(ctx, owner, id, expected, key, fingerprint, activity, apply, nil)
}

// mutateBuilderSessionTx is mutateBuilderSession plus an optional step that runs in the same
// transaction after the new snapshot is saved (CB15: the approval row and build request commit
// with the approved session or not at all). A failing step rolls the whole mutation back.
func (s *Service) mutateBuilderSessionTx(ctx context.Context, owner, id string, expected int32, key, fingerprint string, activity bool, apply func(BuilderSession) (BuilderSession, error), inTx func(context.Context, pgx.Tx, BuilderSession) error) (BuilderSession, error) {
	var zero BuilderSession
	if key == "" || len(key) > 128 || expected < 1 {
		return zero, errBuilderSessionInput
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return zero, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	q := db.New(tx)
	if _, err = q.LockBuilderSession(ctx, db.LockBuilderSessionParams{ID: id, LearnerID: owner}); err != nil {
		return zero, err
	}
	head, err := loadBuilderSession(ctx, q, owner, id)
	if err != nil {
		return zero, err
	}
	hash := fmt.Sprintf("%x", sha256.Sum256([]byte(fingerprint)))
	op, err := q.GetBuilderOperation(ctx, db.GetBuilderOperationParams{SessionID: id, LearnerID: owner, IdempotencyKey: key})
	if err == nil {
		if op.RequestHash != hash {
			return zero, &BuilderSessionConflict{Head: head}
		}
		var replay BuilderSession
		err = json.Unmarshal(op.Response, &replay)
		return replay, err
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return zero, err
	}
	if head.Revision != expected {
		return zero, &BuilderSessionConflict{Head: head}
	}
	next, err := apply(head)
	if err != nil {
		return zero, err
	}
	if err = validateBuilderSessionUpdate(head, next); err != nil {
		return zero, err
	}
	// The Course reference must belong to this Learner; other stores are added by
	// their owning lifecycle tasks and use this server-only publication boundary.
	if next.CourseID != nil {
		var owned bool
		err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM courses WHERE id=$1::uuid AND learner_id=$2::uuid AND deleted_at IS NULL)`, *next.CourseID, owner).Scan(&owned)
		if err != nil {
			return zero, err
		}
		if !owned {
			return zero, errBuilderSessionInput
		}
	}
	for i := len(head.Turns); i < len(next.Turns); i++ {
		raw, _ := json.Marshal(next.Turns[i])
		if err = q.AppendBuilderTurn(ctx, db.AppendBuilderTurnParams{SessionID: id, LearnerID: owner, Sequence: int32(i + 1), TurnID: next.Turns[i].TurnID, Envelope: raw}); err != nil { //nolint:gosec // turn count is bounded by validation
			return zero, err
		}
	}
	raw, _ := json.Marshal(next)
	_, err = q.SaveBuilderSession(ctx, db.SaveBuilderSessionParams{ID: id, LearnerID: owner, ExpectedRevision: expected, Document: raw, LearnerActivity: activity})
	if err != nil {
		return zero, err
	}
	saved, err := loadBuilderSession(ctx, q, owner, id)
	if err != nil {
		return zero, err
	}
	if inTx != nil {
		if err = inTx(ctx, tx, saved); err != nil {
			return zero, err
		}
	}
	raw, _ = json.Marshal(saved)
	if err = q.SaveBuilderOperation(ctx, db.SaveBuilderOperationParams{SessionID: id, LearnerID: owner, IdempotencyKey: key, RequestHash: hash, Response: raw}); err != nil {
		return zero, err
	}
	if err = tx.Commit(ctx); err != nil {
		return zero, err
	}
	// Best effort and after commit: analytics never decides the outcome of a save.
	s.observeBuilderTransition(ctx, owner, head, saved)
	return saved, nil
}

func validateBuilderSessionUpdate(head, next BuilderSession) error {
	if next.SchemaVersion != 1 || next.SessionID != head.SessionID || next.Answers == nil || next.CheckpointRevisions == nil || next.Turns == nil || len(next.Turns) < len(head.Turns) || len(next.Turns) > 1000 || next.PlanRevision < 0 {
		return errBuilderSessionInput
	}
	if !builderTransition(head.State, next.State) || (head.ApprovedAt != nil && !reflect.DeepEqual(head.ApprovedAt, next.ApprovedAt)) {
		return errBuilderSessionInput
	}
	if head.ApprovedAt == nil && next.ApprovedAt != nil && next.State != "building" {
		return errBuilderSessionInput
	}
	if len(next.Answers) > 128 || len(next.CheckpointRevisions) > 128 {
		return errBuilderSessionInput
	}
	for id, value := range next.Answers {
		if !outlineID.MatchString(id) || !validBuilderAnswer(value) {
			return errBuilderSessionInput
		}
	}
	for id, revision := range next.CheckpointRevisions {
		if !outlineID.MatchString(id) || revision < 1 {
			return errBuilderSessionInput
		}
	}
	for i, turn := range next.Turns {
		if i < len(head.Turns) {
			if !reflect.DeepEqual(head.Turns[i], turn) {
				return errBuilderSessionInput
			}
			continue
		}
		if turn.SessionID != head.SessionID || int64(turn.SessionRevision) != int64(head.Revision)+1 || ValidateBuilderTurn(&turn) != nil {
			return errBuilderSessionInput
		}
	}
	return nil
}

func validBuilderAnswer(raw json.RawMessage) bool {
	if len(raw) > 8192 {
		return false
	}
	var value any
	if json.Unmarshal(raw, &value) != nil {
		return false
	}
	switch v := value.(type) {
	case nil, string, bool, float64:
		return true
	case []any:
		for _, item := range v {
			if _, ok := item.(string); !ok {
				return false
			}
		}
		return len(v) <= 128
	default:
		return false
	}
}

func builderTransition(from, to string) bool {
	edges := map[string][]string{
		"guided": {"details"}, "details": {"guided", "planning"}, "planning": {"plan_ready", "plan_failed"},
		"plan_failed": {"planning", "details", "guided"}, "plan_ready": {"creating", "preview_generating", "details", "guided"},
		"creating": {"preview_generating", "create_failed"}, "create_failed": {"creating", "details", "guided"},
		"preview_generating": {"preview_ready", "preview_failed"}, "preview_failed": {"preview_generating", "details", "guided"},
		"preview_ready": {"revising", "building", "details", "guided"}, "revising": {"preview_ready"},
		"building": {"built", "build_failed"}, "build_failed": {"building"}, "built": {},
	}
	allowed, ok := edges[from]
	if !ok {
		return false
	}
	if from == to {
		return true
	}
	for _, state := range allowed {
		if state == to {
			return true
		}
	}
	return false
}

// ServeBuilderSessionHTTP exposes only creation, reads and learner answer saves.
// Lifecycle, job and preview publication cannot be selected by a client snapshot.
func (s *Service) ServeBuilderSessionHTTP(w http.ResponseWriter, r *http.Request) {
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if s.opts.Pool == nil {
		builderSessionError(w, BuilderSession{}, errors.New("unavailable"))
		return
	}
	id := r.PathValue("id")
	if id != "" && !validIDs(id) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if r.Method == http.MethodGet {
		result, err := s.LoadBuilderSession(r.Context(), owner, id)
		builderSessionError(w, result, err)
		return
	}
	key := r.Header.Get("Idempotency-Key")
	if key == "" || len(key) > 128 {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	if r.Method == http.MethodPost && id == "" {
		var input struct{}
		if !decodeBuilderSession(w, r, &input) {
			builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
			return
		}
		q := db.New(s.opts.Pool)
		id, err := q.CreateBuilderSession(r.Context(), db.CreateBuilderSessionParams{LearnerID: owner, CreationKey: key})
		if err != nil {
			builderSessionError(w, BuilderSession{}, err)
			return
		}
		result, err := s.LoadBuilderSession(r.Context(), owner, id)
		if err != nil {
			builderSessionError(w, result, err)
			return
		}
		s.builderEmit(r.Context(), owner, "builder_session_started", id, map[string]any{"session_id": id, "schema_version": result.SchemaVersion})
		w.Header().Set("ETag", builderETag(result.Revision))
		respond(w, http.StatusCreated, result)
		return
	}
	if r.Method != http.MethodPut {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	var input struct {
		Answers map[string]json.RawMessage `json:"answers"`
	}
	if !decodeBuilderSession(w, r, &input) || input.Answers == nil {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	match := r.Header.Get("If-Match")
	expected, err := strconv.ParseInt(strings.Trim(match, `"`), 10, 32)
	if err != nil || match != builderETag(int32(expected)) || expected < 1 {
		respond(w, http.StatusPreconditionRequired, map[string]string{"error": "Expected session revision required."})
		return
	}
	raw, _ := json.Marshal(input)
	result, err := s.mutateBuilderSession(r.Context(), owner, id, int32(expected), key, fmt.Sprintf("answers:%d:%s", expected, raw), true, func(head BuilderSession) (BuilderSession, error) {
		next := head
		switch head.State {
		case "guided", "details":
		case "plan_ready", "plan_failed":
			// Editing after a plan reopens details (precreation edit); the old plan is no longer current.
			next.State, next.PlanID = "details", nil
		default:
			return head, errBuilderSessionInput
		}
		next.Answers = make(map[string]json.RawMessage, len(head.Answers))
		for k, v := range head.Answers {
			next.Answers[k] = v
		}
		next.CheckpointRevisions = make(map[string]int32, len(head.CheckpointRevisions))
		for k, v := range head.CheckpointRevisions {
			next.CheckpointRevisions[k] = v
		}
		for k, v := range input.Answers {
			var compact bytes.Buffer
			if json.Compact(&compact, v) != nil {
				return head, errBuilderSessionInput
			}
			v = compact.Bytes()
			if !bytes.Equal(next.Answers[k], v) {
				next.Answers[k] = v
				next.CheckpointRevisions[k]++
				// An edit after confirmation makes it stale until the details are confirmed again.
				if _, set := input.Answers["brief_confirmed"]; !set && k != "brief_confirmed" && string(next.Answers["brief_confirmed"]) == "true" {
					next.Answers["brief_confirmed"] = json.RawMessage("false")
					next.CheckpointRevisions["brief_confirmed"]++
				}
			}
		}
		return next, nil
	})
	builderSessionError(w, result, err)
}

func decodeBuilderSession(w http.ResponseWriter, r *http.Request, out any) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256*1024))
	decoder.DisallowUnknownFields()
	var extra any
	return decoder.Decode(out) == nil && errors.Is(decoder.Decode(&extra), io.EOF)
}
func builderSessionError(w http.ResponseWriter, result BuilderSession, err error) {
	if err == nil {
		w.Header().Set("ETag", builderETag(result.Revision))
		respond(w, http.StatusOK, result)
		return
	}
	var conflict *BuilderSessionConflict
	switch {
	case errors.As(err, &conflict):
		w.Header().Set("ETag", builderETag(conflict.Head.Revision))
		respond(w, http.StatusConflict, conflict.Head)
	case errors.Is(err, pgx.ErrNoRows):
		respond(w, http.StatusNotFound, map[string]string{"error": "Session not found."})
	case errors.Is(err, errBuilderSessionInput):
		respond(w, http.StatusBadRequest, map[string]string{"error": "Invalid session update."})
	default:
		respond(w, http.StatusServiceUnavailable, map[string]string{"error": "Session unavailable. Retry to recover saved state."})
	}
}

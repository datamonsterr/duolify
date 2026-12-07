package courses

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/jackc/pgx/v5"
)

// ServeCourseLessonLengthHTTP changes the Course lesson length. It only affects Lessons that are
// not generated yet: generation reads the Course value when the worker builds its request.
func (s *Service) ServeCourseLessonLengthHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		lengthError(w, 401)
		return
	}
	if s.opts.Pool == nil {
		lengthError(w, 503)
		return
	}
	courseID := r.PathValue("id")
	var in struct {
		LessonLength *string `json:"lesson_length"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	var extra any
	if decoder.Decode(&in) != nil || in.LessonLength == nil || decoder.Decode(&extra) != io.EOF {
		lengthError(w, 400)
		return
	}
	length := *in.LessonLength
	if length != "short" && length != "medium" && length != "long" {
		lengthError(w, 400)
		return
	}
	if !validIDs(courseID) {
		lengthError(w, 404)
		return
	}
	ctx := r.Context()
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		lengthError(w, 503)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var previous string
	err = tx.QueryRow(ctx, `SELECT c.lesson_length FROM courses c JOIN course_enrollments e ON e.course_id=c.id WHERE e.learner_id=$1::uuid AND c.id=$2::uuid AND c.learner_id=$1::uuid AND c.deleted_at IS NULL FOR UPDATE OF c`, owner, courseID).Scan(&previous)
	if errors.Is(err, pgx.ErrNoRows) {
		lengthError(w, 404)
		return
	}
	if err != nil {
		lengthError(w, 503)
		return
	}
	if _, err = tx.Exec(ctx, `UPDATE courses SET lesson_length=$2 WHERE id=$1::uuid`, courseID, length); err != nil {
		lengthError(w, 503)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		lengthError(w, 503)
		return
	}
	if previous != length && s.opts.Events != nil {
		var optOut bool
		if s.opts.Pool.QueryRow(ctx, `SELECT analytics_opt_out FROM learner_profiles WHERE learner_id=$1::uuid`, owner).Scan(&optOut) == nil && !optOut {
			_ = s.opts.Events.Capture(owner, "lesson_length_changed", map[string]any{
				"source": "api", "platform": "web", "app_version": "0.1.0",
				"course_id": courseID, "from": previous, "to": length,
			})
		}
	}
	respond(w, 200, map[string]any{"course_id": courseID, "lesson_length": length})
}

// lengthError keeps the lesson length endpoint's errors in its own words, never the outline's.
func lengthError(w http.ResponseWriter, code int) {
	respond(w, code, map[string]string{"error": "Could not change the lesson length. Choose short, medium or long and try again."})
}

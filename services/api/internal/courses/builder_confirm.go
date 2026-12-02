package courses

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
)

// builderCharacterVersion is the session answer holding the owned Character version pinned at confirm.
const builderCharacterVersion = "character_version"

// ServeBuilderConfirmDetailsHTTP serves POST /v1/builder-sessions/{id}/confirm-details: the
// production "details confirmed" edge. It needs If-Match and Idempotency-Key and takes no body.
func (s *Service) ServeBuilderConfirmDetailsHTTP(w http.ResponseWriter, r *http.Request) {
	owner := accounts.LearnerID(r.Context())
	id := r.PathValue("id")
	if owner == "" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if !validIDs(id) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if s.opts.Pool == nil {
		builderSessionError(w, BuilderSession{}, errors.New("unavailable"))
		return
	}
	key := r.Header.Get("Idempotency-Key")
	match := r.Header.Get("If-Match")
	expected, err := strconv.ParseInt(strings.Trim(match, `"`), 10, 32)
	var input struct{}
	if key == "" || len(key) > 128 || err != nil || match != builderETag(int32(expected)) || expected < 1 || !decodeBuilderSession(w, r, &input) { //nolint:gosec // parsed as 32-bit above
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.ConfirmBuilderDetails(r.Context(), owner, id, int32(expected), key) //nolint:gosec // parsed as 32-bit above
	builderSessionError(w, result, err)
}

// ConfirmBuilderDetails validates the session's answers as a v2 Brief, records the confirmation
// (`brief_confirmed`, with its own checkpoint revision) and leaves the session in `details`, ready
// for PlanBuilderSession. An invalid or partial brief changes nothing. Re-confirming an already
// confirmed, unchanged brief keeps its confirmation revision; replaying a key returns the
// original result.
func (s *Service) ConfirmBuilderDetails(ctx context.Context, owner, id string, expected int32, key string) (BuilderSession, error) {
	return s.mutateBuilderSession(ctx, owner, id, expected, derivedPlanKey("confirm-details", key), "confirm-details", true, func(head BuilderSession) (BuilderSession, error) {
		switch head.State {
		case "guided", "details", "plan_failed", "plan_ready":
		default:
			return head, errBuilderSessionInput
		}
		brief, err := briefFromDraftAnswers(head.Answers)
		if err != nil {
			return head, errBuilderSessionInput
		}
		// An explicit Character must belong to this Learner and be live. The version current now
		// is pinned in the session, so later edits to the Character never change this Brief.
		// Explicit none (null) is plain narration and pins nothing.
		var pinned int32
		if brief.CharacterID != nil {
			if !validIDs(*brief.CharacterID) {
				return head, errBuilderSessionInput
			}
			err = s.opts.Pool.QueryRow(ctx, `SELECT current_version FROM characters WHERE id=$1::uuid AND learner_id=$2::uuid AND deleted_at IS NULL`, *brief.CharacterID, owner).Scan(&pinned)
			if errors.Is(err, pgx.ErrNoRows) {
				return head, errBuilderSessionInput
			}
			if err != nil {
				return head, err
			}
		}
		next := head
		next.Answers = make(map[string]json.RawMessage, len(head.Answers)+1)
		for k, v := range head.Answers {
			next.Answers[k] = v
		}
		next.CheckpointRevisions = make(map[string]int32, len(head.CheckpointRevisions)+1)
		for k, v := range head.CheckpointRevisions {
			next.CheckpointRevisions[k] = v
		}
		if pinned > 0 {
			next.Answers[builderCharacterVersion] = json.RawMessage(strconv.Itoa(int(pinned)))
		} else {
			delete(next.Answers, builderCharacterVersion)
		}
		if string(head.Answers["brief_confirmed"]) != "true" {
			next.Answers["brief_confirmed"] = json.RawMessage("true")
			next.CheckpointRevisions["brief_confirmed"]++
		}
		next.State, next.PlanID = "details", nil
		return next, nil
	})
}

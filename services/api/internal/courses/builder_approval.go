package courses

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// CB15: charge only on Approve. Every builder step before this one (questions, plan, Create,
// previews, revisions, playback) is platform-funded and must never reach this file's money path:
// no other builder file may reserve, settle or quote (TestFreeBuilderActionsNeverReserve).
//
// Approve binds one snapshot: the saved plan (id and revision), the explicitly chosen immutable
// preview version (an older one is allowed) and the session revision the Learner saw. It prices the
// approval with an immutable quote at the existing creation reservation price (the configured
// `outline` action; the client sends no price), reserves through the credits machinery, approves
// the session and records a "build requested" row atomically. Funding terms:
//
//   - Quote expiry: a quote lives for the pricing policy TTL. A pending approval whose quote has
//     lapsed (or that a different binding supersedes) becomes `expired`; any hold taken for it is
//     released and the Learner approves again against a fresh quote.
//   - Reservation: held once per quote (credit_jobs.quote_id is unique), so a replayed or
//     concurrent approval returns the same hold and can never charge twice. The credit job's own
//     deadline still applies; the credits reaper releases a hold nothing claimed in time.
//   - Release: ReleaseBuilderApproval returns the hold when the build cannot start or ends with
//     nothing delivered. Insufficient funds, a budget cap or a lost race hold nothing.
//   - Settlement: SettleBuilderApproval captures delivered components once through
//     credits.SettleWith when CB16 finishes every remaining Lesson.
//   - Partial build (some remaining Lessons delivered, others failed) is an OPEN QUESTION pending
//     E12 sign-off (ADR 0026, design.md). Until it is recorded, nothing here settles a partial
//     build: the hold stays reserved so CB16 retries only unfinished work within the approved
//     ceiling, and an abandoned hold is released by the credits reaper, never captured.

// approvalAction is the existing creation reservation price the approval is quoted at.
const approvalAction = "outline"

var builderActionID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

// BuilderBuildRequest is what CB16 receives after an approval commits: the approved snapshot and
// the held reservation. The builder_build_requests row is the durable source; this is the nudge.
type BuilderBuildRequest struct {
	ApprovalID    string
	SessionID     string
	Owner         string
	CourseID      string
	PlanID        string
	PlanRevision  int32
	VersionID     string
	QuoteID       string
	ReservationID string
}

// BuilderBuildRequester starts (or wakes) the remaining-lesson build. It is best effort: a missed
// call is recovered from the durable builder_build_requests rows, so it must be idempotent.
type BuilderBuildRequester interface {
	BuilderBuildRequested(ctx context.Context, request BuilderBuildRequest) error
}

type builderApprovalInput struct {
	ActionID  string `json:"action_id"`
	VersionID string `json:"version_id"`
	PlanID    string `json:"plan_id"`
}

type builderApproval struct {
	ID              string
	ActionID        string
	PlanID          string
	PlanRevision    int32
	VersionID       string
	CourseID        string
	SessionRevision int32
	QuoteID         string
	PricingVersion  string
	MaxCredits      int64
	QuoteExpiresAt  time.Time
	State           string
}

// builderApprovalRefusal carries the saved session with a fixed status.error reason. No funds are
// held and no build is requested; the session stays preview_ready.
type builderApprovalRefusal struct {
	Session BuilderSession
	Reason  string
}

func (e *builderApprovalRefusal) Error() string { return e.Reason }

// ServeBuilderApproveHTTP serves POST /v1/builder-sessions/{id}/approve {action_id, version_id,
// plan_id} with If-Match and Idempotency-Key. 200 returns the approved session; 409 the canonical
// head; 402 insufficient_credits and 429 limit_exceeded the unchanged-funds session with its
// status.error turn.
func (s *Service) ServeBuilderApproveHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := r.PathValue("id")
	owner, key, expected, ok := builderRequestKeys(w, r, id)
	if !ok {
		return
	}
	var input builderApprovalInput
	if s.opts.Pool == nil || !decodeBuilderSession(w, r, &input) || !builderActionID.MatchString(input.ActionID) || !validIDs(input.VersionID, input.PlanID) {
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	result, err := s.ApproveBuilder(r.Context(), owner, id, expected, key, input)
	var refusal *builderApprovalRefusal
	if errors.As(err, &refusal) {
		w.Header().Set("ETag", builderETag(refusal.Session.Revision))
		status := http.StatusPaymentRequired
		if refusal.Reason == "limit_exceeded" {
			status = http.StatusTooManyRequests
		}
		respond(w, status, refusal.Session)
		return
	}
	builderSessionError(w, result, err)
}

// ApproveBuilder approves the explicitly chosen version of the saved plan and charges once. A stale
// or concurrent request (session revision, plan, version, state) conflicts before anything is
// reserved. Replaying the key returns the stored approval even after the head moved on.
func (s *Service) ApproveBuilder(ctx context.Context, owner, id string, expected int32, key string, in builderApprovalInput) (BuilderSession, error) {
	if s.opts.Pool == nil || s.opts.Financial == nil {
		return BuilderSession{}, errors.New("unavailable")
	}
	fingerprint := fmt.Sprintf("approve:%d:%s:%s:%s", expected, in.ActionID, in.PlanID, in.VersionID)
	opKey := derivedPlanKey("approve", key)
	if replay, found, err := s.replayBuilderOperation(ctx, owner, id, opKey, fingerprint); found || err != nil {
		return replay, err
	}
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return head, err
	}
	if head.Revision != expected || head.State != "preview_ready" || head.ApprovedAt != nil || head.PlanID == nil || *head.PlanID != in.PlanID || head.CourseID == nil {
		return head, &BuilderSessionConflict{Head: head}
	}
	var versionPlan, contentDigest string
	var versionPlanRevision int32
	err = s.opts.Pool.QueryRow(ctx, `SELECT plan_id::text, plan_revision, content_sha256 FROM builder_preview_versions WHERE id=$1::uuid AND session_id=$2::uuid AND learner_id=$3::uuid`, in.VersionID, id, owner).Scan(&versionPlan, &versionPlanRevision, &contentDigest)
	if errors.Is(err, pgx.ErrNoRows) {
		return head, errBuilderSessionInput
	}
	if err != nil {
		return head, err
	}
	// A version of an older plan stays inspectable but can never be approved.
	if versionPlan != in.PlanID || versionPlanRevision != head.PlanRevision {
		return head, &BuilderSessionConflict{Head: head}
	}
	approval, err := s.prepareBuilderApproval(ctx, owner, head, in, versionPlanRevision, contentDigest)
	if err != nil {
		return head, err
	}
	s.builderEmit(ctx, owner, "builder_approval_requested", "approval:"+approval.ID, map[string]any{"approval_id": approval.ID, "quote_id": approval.QuoteID, "pricing_version": approval.PricingVersion, "plan_revision": int(approval.PlanRevision), "version_id": approval.VersionID})
	quotes := pricing.NewQuotes(s.opts.Pool)
	if err = quotes.Accept(ctx, owner, approval.QuoteID); err != nil {
		return s.expireBuilderApproval(ctx, owner, head, approval, "quote_expired")
	}
	job, err := s.opts.Financial.ReserveAction(ctx, owner, approval.QuoteID, approvalAction)
	switch {
	case err == nil:
	case errors.Is(err, credits.ErrInsufficient), errors.Is(err, credits.ErrSourceDebt):
		return s.declineBuilderApproval(ctx, owner, head, approval, "insufficient_credits")
	case errors.Is(err, credits.ErrBudget), errors.Is(err, credits.ErrConcurrency):
		return s.declineBuilderApproval(ctx, owner, head, approval, "limit_exceeded")
	case errors.Is(err, credits.ErrReservation):
		return s.expireBuilderApproval(ctx, owner, head, approval, "quote_expired")
	default:
		// Unknown (database) failure: keep the pending row. Replaying this key resumes from it and the
		// reservation is idempotent per quote, so the retry cannot double-charge.
		return head, err
	}
	// The approval hold's own deadline is the short `outline` timeout. The build outlives it, so the
	// hold is leased past that deadline now and kept alive by the build's heartbeat (see
	// HeartbeatBuilderApproval); a build that stops heartbeating lets the reaper release the hold.
	_, _ = s.opts.Financial.ExtendDeadline(ctx, owner, job.ID, builderHoldLease)
	approvedAt := time.Now().UTC().Truncate(time.Microsecond)
	result, err := s.mutateBuilderSessionTx(ctx, owner, id, expected, opKey, fingerprint, true, func(h BuilderSession) (BuilderSession, error) {
		if h.State != "preview_ready" || h.ApprovedAt != nil || h.PlanID == nil || *h.PlanID != in.PlanID {
			return h, &BuilderSessionConflict{Head: h}
		}
		revision := uint32(h.Revision) + 1 //nolint:gosec // positive revision
		turn, e := NewBuilderTurn(id, revision, "turn-approve-"+approval.ID, approvalReceipt(approval, in, revision), approvalOwns(id, approval))
		if e != nil {
			return h, errBuilderSessionInput
		}
		next := h
		next.State, next.ApprovedAt = "building", &approvedAt
		jobID := approval.ID
		next.JobID = &jobID
		next.SelectedPreviewVersionID = &in.VersionID
		next.Turns = append(append([]BuilderTurn{}, h.Turns...), *turn)
		return next, nil
	}, func(ctx context.Context, tx pgx.Tx, _ BuilderSession) error {
		tag, e := tx.Exec(ctx, `UPDATE builder_approvals SET state='reserved', reservation_id=$2::uuid, reason_code=NULL, updated_at=now() WHERE id=$1::uuid AND state='pending'`, approval.ID, job.ID)
		if e != nil {
			return e
		}
		if tag.RowsAffected() != 1 {
			return errBuilderSessionInput
		}
		_, e = tx.Exec(ctx, `INSERT INTO builder_build_requests(approval_id, session_id, learner_id, course_id, plan_id, plan_revision, version_id) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6,$7::uuid) ON CONFLICT DO NOTHING`,
			approval.ID, id, owner, approval.CourseID, approval.PlanID, approval.PlanRevision, approval.VersionID)
		if e != nil {
			return e
		}
		// The build job commits with the hold: no job exists before a successful approval.
		return s.enqueueBuilderBuild(ctx, tx, approval.ID, 1)
	})
	var conflict *BuilderSessionConflict
	if errors.As(err, &conflict) || errors.Is(err, errBuilderSessionInput) {
		// The session moved after funds were held. Give the hold back unless a concurrent identical
		// approval already committed with it (then the row is no longer pending and nothing is released).
		s.releaseLostApproval(ctx, owner, approval)
		return head, err
	}
	if err != nil {
		return head, err
	}
	if s.opts.BuildRequester != nil {
		_ = s.opts.BuildRequester.BuilderBuildRequested(context.WithoutCancel(ctx), BuilderBuildRequest{
			ApprovalID: approval.ID, SessionID: id, Owner: owner, CourseID: approval.CourseID, PlanID: approval.PlanID,
			PlanRevision: approval.PlanRevision, VersionID: approval.VersionID, QuoteID: approval.QuoteID, ReservationID: job.ID,
		})
	}
	return result, nil
}

// prepareBuilderApproval returns this binding's pending approval, creating its immutable quote
// once. A pending approval for a different binding, or whose quote lapsed, is expired (and any hold
// taken for it released) first. No transaction spans the quote call: the partial unique index
// builder_approvals_one_pending lets exactly one racing request insert, and the losers re-read and
// reuse the winner's snapshot.
func (s *Service) prepareBuilderApproval(ctx context.Context, owner string, head BuilderSession, in builderApprovalInput, planRevision int32, digest string) (builderApproval, error) {
	for range 4 {
		rows, err := s.opts.Pool.Query(ctx, `SELECT id::text, action_id, plan_id::text, plan_revision, version_id::text, course_id::text, session_revision, quote_id::text, pricing_version, max_credits, quote_expires_at, state
FROM builder_approvals WHERE session_id=$1::uuid AND learner_id=$2::uuid AND state IN ('pending','declined')`, head.SessionID, owner)
		if err != nil {
			return builderApproval{}, err
		}
		var open []builderApproval
		for rows.Next() {
			var a builderApproval
			if err = rows.Scan(&a.ID, &a.ActionID, &a.PlanID, &a.PlanRevision, &a.VersionID, &a.CourseID, &a.SessionRevision, &a.QuoteID, &a.PricingVersion, &a.MaxCredits, &a.QuoteExpiresAt, &a.State); err != nil {
				rows.Close()
				return builderApproval{}, err
			}
			open = append(open, a)
		}
		rows.Close()
		if err = rows.Err(); err != nil {
			return builderApproval{}, err
		}
		var reusable *builderApproval
		var drop []builderApproval
		for i, a := range open {
			if reusable == nil && a.QuoteExpiresAt.After(time.Now()) && a.PlanID == in.PlanID && a.VersionID == in.VersionID && a.PlanRevision == planRevision && a.SessionRevision == head.Revision {
				reusable = &open[i]
				continue
			}
			drop = append(drop, a)
		}
		for _, a := range drop {
			if _, err = s.opts.Pool.Exec(ctx, `UPDATE builder_approvals SET state='expired', reason_code='superseded', updated_at=now() WHERE id=$1::uuid AND state IN ('pending','declined')`, a.ID); err != nil {
				return builderApproval{}, err
			}
		}
		s.releaseDropped(ctx, owner, drop)
		if reusable != nil {
			if reusable.State == "declined" {
				tag, e := s.opts.Pool.Exec(ctx, `UPDATE builder_approvals SET state='pending', reason_code=NULL, updated_at=now() WHERE id=$1::uuid AND state='declined'`, reusable.ID)
				if isUniqueViolation(e) || (e == nil && tag.RowsAffected() == 0) {
					continue
				}
				if e != nil {
					return builderApproval{}, e
				}
				reusable.State = "pending"
			}
			return *reusable, nil
		}
		quote, err := pricing.NewQuotes(s.opts.Pool).CreateBuilderApproval(ctx, owner, pricing.BuilderApprovalBinding{SessionID: head.SessionID, PlanID: in.PlanID, PlanRevision: int64(planRevision), VersionID: in.VersionID})
		if err != nil {
			if errors.Is(err, pricing.ErrQuoteUnavailable) {
				return builderApproval{}, &BuilderSessionConflict{Head: head}
			}
			return builderApproval{}, err
		}
		a := builderApproval{ActionID: in.ActionID, PlanID: in.PlanID, PlanRevision: planRevision, VersionID: in.VersionID, CourseID: *head.CourseID, SessionRevision: head.Revision, QuoteID: quote.ID, PricingVersion: quote.PricingVersion, MaxCredits: quote.ContentCeiling + quote.AudioCeiling, QuoteExpiresAt: quote.ExpiresAt, State: "pending"}
		err = s.opts.Pool.QueryRow(ctx, `INSERT INTO builder_approvals(session_id, learner_id, action_id, plan_id, plan_revision, version_id, version_content_sha256, course_id, session_revision, quote_id, pricing_version, max_credits, quote_expires_at)
VALUES($1::uuid,$2::uuid,$3,$4::uuid,$5,$6::uuid,$7,$8::uuid,$9,$10::uuid,$11,$12,$13) RETURNING id::text`,
			head.SessionID, owner, a.ActionID, a.PlanID, a.PlanRevision, a.VersionID, digest, a.CourseID, a.SessionRevision, a.QuoteID, a.PricingVersion, a.MaxCredits, a.QuoteExpiresAt).Scan(&a.ID)
		if err == nil {
			return a, nil
		}
		var pg *pgconn.PgError
		if errors.As(err, &pg) && pg.Code == "23505" && pg.ConstraintName == "builder_approvals_one_pending" {
			// A concurrent request saved its snapshot first; reuse it.
			continue
		}
		if isUniqueViolation(err) {
			// The Approve action ID already belongs to a live approval of another binding.
			return builderApproval{}, &BuilderSessionConflict{Head: head}
		}
		return builderApproval{}, err
	}
	return builderApproval{}, &BuilderSessionConflict{Head: head}
}

func isUniqueViolation(err error) bool {
	var pg *pgconn.PgError
	return errors.As(err, &pg) && pg.Code == "23505"
}

func (s *Service) releaseDropped(ctx context.Context, owner string, dropped []builderApproval) {
	for _, a := range dropped {
		s.releaseQuoteHold(ctx, owner, a.QuoteID)
	}
}

// releaseQuoteHold returns the credit job held for a quote, if any. credits.Release is idempotent.
func (s *Service) releaseQuoteHold(ctx context.Context, owner, quoteID string) {
	var job string
	if s.opts.Pool.QueryRow(ctx, `SELECT id::text FROM credit_jobs WHERE quote_id=$1::uuid AND learner_id=$2::uuid AND state='reserved'`, quoteID, owner).Scan(&job) == nil {
		_, _ = s.opts.Financial.Release(context.WithoutCancel(ctx), owner, job)
	}
}

// releaseLostApproval undoes a hold whose session commit lost a race. It acts only while the row is
// still pending, so a concurrent identical approval that committed keeps its reservation.
func (s *Service) releaseLostApproval(ctx context.Context, owner string, a builderApproval) {
	tag, err := s.opts.Pool.Exec(context.WithoutCancel(ctx), `UPDATE builder_approvals SET state='released', reason_code='conflict', updated_at=now() WHERE id=$1::uuid AND state='pending'`, a.ID)
	if err == nil && tag.RowsAffected() == 1 {
		s.releaseQuoteHold(ctx, owner, a.QuoteID)
	}
}

func (s *Service) expireBuilderApproval(ctx context.Context, owner string, head BuilderSession, a builderApproval, reason string) (BuilderSession, error) {
	if tag, err := s.opts.Pool.Exec(context.WithoutCancel(ctx), `UPDATE builder_approvals SET state='expired', reason_code=$2, updated_at=now() WHERE id=$1::uuid AND state='pending'`, a.ID, reason); err == nil && tag.RowsAffected() == 1 {
		s.releaseQuoteHold(ctx, owner, a.QuoteID)
		s.builderEmit(ctx, owner, "builder_approval_failed", "approval-failed:"+a.ID, map[string]any{"approval_id": a.ID, "reason_id": builderReasonID(reason)})
	}
	current, err := s.LoadBuilderSession(ctx, owner, head.SessionID)
	if err != nil {
		return head, err
	}
	return current, &BuilderSessionConflict{Head: current}
}

// declineBuilderApproval records a refusal (nothing held, no build) and publishes its status.error
// turn. The session stays preview_ready with every version intact.
func (s *Service) declineBuilderApproval(ctx context.Context, owner string, head BuilderSession, a builderApproval, reason string) (BuilderSession, error) {
	if _, err := s.opts.Pool.Exec(context.WithoutCancel(ctx), `UPDATE builder_approvals SET state='declined', reason_code=$2, updated_at=now() WHERE id=$1::uuid AND state='pending'`, a.ID, reason); err != nil {
		return head, err
	}
	s.builderEmit(ctx, owner, "builder_approval_failed", "approval-failed:"+a.ID, map[string]any{"approval_id": a.ID, "reason_id": builderReasonID(reason)})
	session, err := s.publishCreation(ctx, owner, head.SessionID, creationPublication{
		key: "approve-declined:" + a.ID, turnID: "turn-approve-" + a.ID + "-declined", state: "preview_ready",
		blocks: func(rev uint32) []BuilderBlock {
			return []BuilderBlock{{BlockID: "block-approve-" + a.ID + "-declined", Type: "status.error", PayloadVersion: 1, Payload: map[string]any{
				"job_id": nil, "reason_code": reason, "safe_checkpoint_ids": []any{}, "retry_action_id": nil, "retry_after_seconds": nil,
			}, Actions: []BuilderAction{{ActionID: "action-approve-" + a.ID + "-change", Kind: "change_details", ExpectedSessionRevision: rev, TargetIDs: []string{}}}}}
		},
		owns: func(kind, id string) bool { return kind == "session_id" && id == head.SessionID },
	})
	if err != nil {
		return head, err
	}
	return session, &builderApprovalRefusal{Session: session, Reason: reason}
}

func approvalReceipt(a builderApproval, in builderApprovalInput, revision uint32) []BuilderBlock {
	return []BuilderBlock{{BlockID: "block-approve-" + a.ID, Type: "confirm.credits", PayloadVersion: 1, Payload: map[string]any{
		"quote_id": a.QuoteID, "pricing_version": a.PricingVersion, "plan_revision": int(a.PlanRevision), "preview_version_id": a.VersionID,
		"max_credits": a.MaxCredits, "expires_at": a.QuoteExpiresAt.UTC().Format(time.RFC3339Nano), "approval_action_id": in.ActionID,
	}, Actions: []BuilderAction{{ActionID: in.ActionID, Kind: "approve_version", ExpectedSessionRevision: revision, TargetIDs: []string{a.QuoteID, a.VersionID}}}}}
}

func approvalOwns(sessionID string, a builderApproval) BuilderOwns {
	return func(kind, id string) bool {
		switch kind {
		case "session_id":
			return id == sessionID
		case "quote_id":
			return id == a.QuoteID
		case "preview_version_id":
			return id == a.VersionID
		case "action_target":
			return id == a.QuoteID || id == a.VersionID
		}
		return false
	}
}

// --- Release, settlement and expiry (called by CB16 and maintenance) -----------------------------

// builderHoldLease is how long an approval hold stays alive past its original deadline without a
// heartbeat. A build heartbeats every few seconds; a dead worker lets the hold lapse and the
// credits reaper releases it (never captures it).
const builderHoldLease = 10 * time.Minute

// HeartbeatBuilderApproval extends the lease of a reserved approval's hold. It reports false when
// the approval is no longer reserved or its hold already lapsed: the build must then stop without
// delivering into a released reservation.
func (s *Service) HeartbeatBuilderApproval(ctx context.Context, owner, approvalID string) (bool, error) {
	if s.opts.Pool == nil || s.opts.Financial == nil || !validIDs(approvalID) {
		return false, errBuilderSessionInput
	}
	var reservation string
	err := s.opts.Pool.QueryRow(ctx, `SELECT reservation_id::text FROM builder_approvals WHERE id=$1::uuid AND learner_id=$2::uuid AND state='reserved'`, approvalID, owner).Scan(&reservation)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return s.opts.Financial.ExtendDeadline(ctx, owner, reservation, builderHoldLease)
}

// ReleaseBuilderApproval returns the held funds of a reserved approval because the build could not
// start or ended with nothing delivered. It is idempotent: a released or expired approval is a
// no-op, and a settled one is refused. The build request is cancelled with it.
func (s *Service) ReleaseBuilderApproval(ctx context.Context, owner, approvalID, reason string) error {
	if s.opts.Pool == nil || s.opts.Financial == nil || !validIDs(approvalID) || reason == "" || len(reason) > 64 {
		return errBuilderSessionInput
	}
	var state, reservation string
	err := s.opts.Pool.QueryRow(ctx, `SELECT state, COALESCE(reservation_id::text,'') FROM builder_approvals WHERE id=$1::uuid AND learner_id=$2::uuid`, approvalID, owner).Scan(&state, &reservation)
	if err != nil {
		return err
	}
	switch state {
	case "released", "expired", "declined":
		return nil
	case "settled":
		return errBuilderSessionInput
	case "pending":
		return errBuilderSessionInput
	}
	if _, err = s.opts.Financial.Release(ctx, owner, reservation); err != nil {
		return err
	}
	return s.markApproval(ctx, approvalID, "released", reason, "cancelled")
}

// SettleBuilderApproval captures the delivered components of a fully built approval exactly once,
// in the same transaction that marks the approval settled and its build request completed. Partial
// builds are NOT settled here (open question, E12 sign-off): see the policy at the top of this file.
func (s *Service) SettleBuilderApproval(ctx context.Context, owner, approvalID string, usage []*enginev1.Usage) (credits.Reservation, error) {
	if s.opts.Pool == nil || s.opts.Financial == nil || !validIDs(approvalID) {
		return credits.Reservation{}, errBuilderSessionInput
	}
	var state, reservation string
	err := s.opts.Pool.QueryRow(ctx, `SELECT state, COALESCE(reservation_id::text,'') FROM builder_approvals WHERE id=$1::uuid AND learner_id=$2::uuid`, approvalID, owner).Scan(&state, &reservation)
	if err != nil {
		return credits.Reservation{}, err
	}
	if state != "reserved" && state != "settled" {
		return credits.Reservation{}, errBuilderSessionInput
	}
	return s.opts.Financial.SettleWith(ctx, owner, reservation, usage, func(tx pgx.Tx, _ credits.Reservation) error {
		if _, e := tx.Exec(ctx, `UPDATE builder_approvals SET state='settled', updated_at=now() WHERE id=$1::uuid AND state='reserved'`, approvalID); e != nil {
			return e
		}
		_, e := tx.Exec(ctx, `UPDATE builder_build_requests SET state='completed', updated_at=now() WHERE approval_id=$1::uuid AND state IN ('requested','started')`, approvalID)
		return e
	})
}

// SettleBuilderBuild settles a fully built approval at the approved creation price. The delivered
// provider usage is reduced to one component record in the quote's own route, with token counts
// clamped to the quote bounds, so settlement never fails validation because a Lesson used a
// different (evaluated) route than the outline quote. The record's artifact ID is the approval's,
// so the captured component can never be charged twice. The build's own per-attempt provider
// usage is recorded separately as $ai_generation events by the build.
func (s *Service) SettleBuilderBuild(ctx context.Context, owner, approvalID string, delivered []*enginev1.Usage) (credits.Reservation, error) {
	if s.opts.Pool == nil || s.opts.Financial == nil || !validIDs(approvalID) {
		return credits.Reservation{}, errBuilderSessionInput
	}
	var quoteID string
	if err := s.opts.Pool.QueryRow(ctx, `SELECT quote_id::text FROM builder_approvals WHERE id=$1::uuid AND learner_id=$2::uuid`, approvalID, owner).Scan(&quoteID); err != nil {
		return credits.Reservation{}, err
	}
	q, err := pricing.ReadQuote(ctx, s.opts.Pool, owner, quoteID)
	if err != nil {
		return credits.Reservation{}, err
	}
	var input, output int64
	for _, u := range delivered {
		if u != nil && u.Delivered && !u.Cached && u.Component != "audio" {
			input += int64(u.InputTokens)
			output += int64(u.OutputTokens)
		}
	}
	input, output = min(input, q.Bounds["input_tokens"]), min(output, q.Bounds["output_tokens"])
	usage := []*enginev1.Usage{{Provider: q.Rate.Provider, Model: q.Rate.Model, Attempt: 1, Component: "content", Delivered: true, ArtifactId: "builder-build-" + approvalID, InputTokens: uint32(input), OutputTokens: uint32(output)}} //nolint:gosec // clamped to quote bounds
	return s.SettleBuilderApproval(ctx, owner, approvalID, usage)
}

func (s *Service) markApproval(ctx context.Context, approvalID, state, reason, requestState string) error {
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `UPDATE builder_approvals SET state=$2, reason_code=$3, updated_at=now() WHERE id=$1::uuid AND state='reserved'`, approvalID, state, reason); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE builder_build_requests SET state=$2, updated_at=now() WHERE approval_id=$1::uuid AND state IN ('requested','started','failed')`, approvalID, requestState); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// MaintainBuilderApprovals applies the expiry rules: a pending approval whose quote lapsed becomes
// expired (its hold, if a crash left one, is released), and an approval whose credit job the
// credits reaper released becomes released with its build request cancelled. Safe to run often.
func (s *Service) MaintainBuilderApprovals(ctx context.Context) error {
	if s.opts.Pool == nil || s.opts.Financial == nil {
		return nil
	}
	rows, err := s.opts.Pool.Query(ctx, `UPDATE builder_approvals SET state='expired', reason_code='quote_expired', updated_at=now() WHERE state='pending' AND quote_expires_at<=now() RETURNING learner_id::text, quote_id::text`)
	if err != nil {
		return err
	}
	type held struct{ owner, quote string }
	var lapsed []held
	for rows.Next() {
		var h held
		if err = rows.Scan(&h.owner, &h.quote); err != nil {
			rows.Close()
			return err
		}
		lapsed = append(lapsed, h)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	for _, h := range lapsed {
		s.releaseQuoteHold(ctx, h.owner, h.quote)
	}
	_, err = s.opts.Pool.Exec(ctx, `WITH gone AS (UPDATE builder_approvals a SET state='released', reason_code='reservation_expired', updated_at=now()
 FROM credit_jobs j WHERE j.id=a.reservation_id AND a.state='reserved' AND j.state='released' RETURNING a.id)
UPDATE builder_build_requests r SET state='cancelled', updated_at=now() FROM gone WHERE r.approval_id=gone.id AND r.state IN ('requested','started','failed')`)
	return err
}

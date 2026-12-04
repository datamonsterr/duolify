package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/engine"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/sse"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type sendInput struct {
	QuoteID        string       `json:"quote_id"`
	IdempotencyKey string       `json:"idempotency_key"`
	Class          string       `json:"class"`
	Message        string       `json:"message"`
	ThreadID       string       `json:"thread_id"`
	Lesson         *lessonInput `json:"lesson"`
	// Region optionally selects part of the Slide named by Lesson; see regionInput.
	Region *regionInput `json:"region"`
	// SpeakerKey picks a supporting tutor from the effective Cast; empty means the main guide.
	SpeakerKey string `json:"speaker_key"`
}

func writeEvent(w http.ResponseWriter, name string, data any) {
	raw, _ := json.Marshal(data)
	sse.Extend(w)
	_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", name, raw)
	_ = http.NewResponseController(w).Flush()
}

func startSSE(w http.ResponseWriter) {
	sse.Extend(w)
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
}

// settlementUsage normalises Engine usage into one delivered content attempt that the E7 quote
// can price. Without reported usage (an interrupted reply) the tokens are estimated from the
// delivered bytes and clamped to the quote, so the settlement is partial but never unbounded.
func settlementUsage(q pricing.Quote, promptSize int, delivered string, reported *enginev1.Usage) []*enginev1.Usage {
	u := &enginev1.Usage{Provider: q.Rate.Provider, Model: q.Rate.Model, Component: "content", Attempt: 1, Delivered: true}
	if reported != nil {
		u.Provider, u.Model = reported.Provider, reported.Model
		u.InputTokens, u.OutputTokens = reported.InputTokens, reported.OutputTokens
		u.CacheWriteTokens, u.CacheReadTokens = reported.CacheWriteTokens, reported.CacheReadTokens
		u.LatencyMs = min(reported.LatencyMs, u32(q.Bounds["timeout_ms"]))
		u.UsageUnavailable = reported.UsageUnavailable
		u.Estimated = reported.Estimated
		u.LlmTransport = reported.GetLlmTransport()
		// A same-model retry (Z.ai) is only identifiable by the engine's own flag.
		u.FallbackUsed = reported.FallbackUsed || reported.Provider != q.Rate.Provider || reported.Model != q.Rate.Model
	} else {
		u.InputTokens = u32(min(estimateTokens(promptSize), q.Bounds["input_tokens"]))
		u.OutputTokens = u32(min(estimateTokens(len(delivered)), q.Bounds["output_tokens"]))
		u.Estimated = true
	}
	return []*enginev1.Usage{u}
}

// tutorUsage keeps rejected provider attempts in operational spend and bills only a delivered
// model reply. The numbered content frames distinguish guarded usage from older stream frames.
func tutorUsage(q pricing.Quote, promptSize int, delivered string, reported *enginev1.Usage, rejected []*enginev1.Usage) []*enginev1.Usage {
	usage := make([]*enginev1.Usage, 0, len(rejected)+1)
	for _, attempt := range rejected {
		if attempt.GetComponent() != "content" || attempt.GetAttempt() == 0 || int64(attempt.GetAttempt()) > q.Bounds["max_attempts"] {
			continue
		}
		u := settlementUsage(q, promptSize, "", attempt)[0]
		u.Attempt, u.Delivered, u.ErrorCode = attempt.GetAttempt(), false, attempt.GetErrorCode()
		usage = append(usage, u)
	}
	if reported.GetComponent() == "content" && reported.GetAttempt() > 0 {
		u := settlementUsage(q, promptSize, delivered, reported)[0]
		u.Attempt, u.Delivered, u.ErrorCode = reported.GetAttempt(), reported.GetDelivered() && delivered != "", reported.GetErrorCode()
		return append(usage, u)
	}
	if delivered == "" {
		return usage
	}
	u := settlementUsage(q, promptSize, delivered, reported)[0]
	if len(usage) > 0 {
		u.Attempt = usage[len(usage)-1].Attempt + 1
		if int64(u.Attempt) > q.Bounds["max_attempts"] {
			return usage
		}
	}
	return append(usage, u)
}

func boundedTutorUsage(q pricing.Quote, usage []*enginev1.Usage) []*enginev1.Usage {
	bounded := make([]*enginev1.Usage, 0, len(usage))
	for i, u := range usage {
		bounded = append(bounded, &enginev1.Usage{
			Provider: q.Rate.Provider, Model: q.Rate.Model, Component: "content", Attempt: u32(int64(i + 1)),
			Delivered: u.Delivered, UsageUnavailable: true, ErrorCode: u.ErrorCode, LlmTransport: u.GetLlmTransport(),
		})
	}
	return bounded
}

// u32 clamps a quote bound into the protobuf token range.
func u32(n int64) uint32 {
	if n <= 0 {
		return 0
	}
	if n > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(n)
}

var errTurnLost = errors.New("turn state lost")

// beginTurn inserts the idempotency/quote claim. existing is non-nil when the key already ran.
func (s *Service) beginTurn(ctx context.Context, owner, course string, in sendInput, thread string) (id string, replay *storedTurn, status int, err error) {
	for range 2 {
		err = s.opts.Pool.QueryRow(ctx, `INSERT INTO tutor_turns(learner_id,course_id,idempotency_key,quote_id,thread_id)
VALUES($1::uuid,$2::uuid,$3,$4::uuid,NULLIF($5,'')::uuid) ON CONFLICT DO NOTHING RETURNING id::text`, owner, course, in.IdempotencyKey, in.QuoteID, thread).Scan(&id)
		if err == nil {
			return id, nil, 0, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return "", nil, http.StatusServiceUnavailable, err
		}
		var t storedTurn
		err = s.opts.Pool.QueryRow(ctx, `SELECT id::text,state,COALESCE(thread_id::text,''),COALESCE(assistant_message_id::text,''),created_at
FROM tutor_turns WHERE learner_id=$1::uuid AND course_id=$2::uuid AND idempotency_key=$3 AND quote_id=$4::uuid`, owner, course, in.IdempotencyKey, in.QuoteID).Scan(&t.ID, &t.State, &t.ThreadID, &t.AssistantID, &t.CreatedAt)
		if errors.Is(err, pgx.ErrNoRows) {
			// Another key already owns this quote.
			return "", nil, http.StatusConflict, nil
		}
		if err != nil {
			return "", nil, http.StatusServiceUnavailable, err
		}
		if scope, ok := scopeFromContext(ctx); ok && !scope.canReadTurn(t.ThreadID, t.CreatedAt) {
			return "", nil, http.StatusConflict, nil
		}
		if t.State != "pending" {
			return "", &t, 0, nil
		}
		if time.Since(t.CreatedAt) < stalePending {
			return "", nil, http.StatusConflict, nil
		}
		if _, err = s.opts.Pool.Exec(ctx, `DELETE FROM tutor_turns WHERE id=$1::uuid AND state='pending'`, t.ID); err != nil {
			return "", nil, http.StatusServiceUnavailable, err
		}
	}
	return "", nil, http.StatusConflict, nil
}

type storedTurn struct {
	ID, State, ThreadID, AssistantID string
	CreatedAt                        time.Time
}

func (s *Service) dropTurn(turn string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := s.opts.Pool.Exec(ctx, `DELETE FROM tutor_turns WHERE id=$1::uuid AND state='pending'`, turn); err != nil {
		s.opts.Logger.Error("tutor turn cleanup failed", "error", err)
	}
}

// tombstone turns a pending turn that delivered nothing into a text-free `released` row.
func (s *Service) tombstone(turn, reason, job string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	tag, err := s.opts.Pool.Exec(ctx, `UPDATE tutor_turns SET state='released',end_reason=NULLIF($2,''),job_id=$3::uuid,speaker_key=NULL,character_id=NULL,character_version=NULL,cast_source=NULL,cast_version=NULL,persona_fallback=NULL WHERE id=$1::uuid AND state='pending'`, turn, reason, job)
	if err != nil || tag.RowsAffected() != 1 {
		s.opts.Logger.Error("tutor turn tombstone failed", "error", err)
		return false
	}
	return true
}

func (s *Service) replay(ctx context.Context, w http.ResponseWriter, owner string, t *storedTurn) {
	if t.State == "released" {
		// Nothing was delivered or charged for this key; a deliberate resend needs a new key and quote.
		fail(w, http.StatusConflict, "released")
		return
	}
	var content, status string
	if err := s.opts.Pool.QueryRow(ctx, `SELECT content,status FROM tutor_messages WHERE id=$1::uuid AND learner_id=$2::uuid`, t.AssistantID, owner).Scan(&content, &status); err != nil {
		// The thread was deleted after the reply: nothing to replay and nothing to charge.
		fail(w, http.StatusGone, "thread_deleted")
		return
	}
	startSSE(w)
	writeEvent(w, "thread", map[string]any{"thread_id": t.ThreadID})
	if tutor := s.storedTutor(ctx, owner, t.ID); tutor != nil {
		writeEvent(w, "tutor", tutor)
	}
	writeEvent(w, "delta", map[string]any{"text": content})
	if status == "interrupted" {
		writeEvent(w, "error", map[string]any{"code": "interrupted", "interrupted": true, "message_id": t.AssistantID, "replayed": true})
		return
	}
	writeEvent(w, "done", map[string]any{"message_id": t.AssistantID, "thread_id": t.ThreadID, "replayed": true})
}

func (s *Service) send(w http.ResponseWriter, r *http.Request, owner, course string) {
	var in sendInput
	if !decode(w, r, &in) {
		return
	}
	if validateMessage(in.Class, in.Message) != nil || !validUUID(in.QuoteID) || len(in.IdempotencyKey) < 1 || len(in.IdempotencyKey) > 128 || (in.ThreadID != "" && !validUUID(in.ThreadID)) || !in.Lesson.valid() || !characters.ValidTutorSpeaker(in.SpeakerKey) {
		fail(w, http.StatusBadRequest, "invalid_request")
		return
	}
	ctx := r.Context()
	if !s.ownsCourse(ctx, owner, course) {
		fail(w, http.StatusNotFound, "not_found")
		return
	}
	current, err := s.currentLesson(ctx, owner, course, in.Lesson)
	if err != nil {
		lessonFailure(w, err)
		return
	}
	ground, err := s.resolveRegion(ctx, owner, in.Lesson, in.Region)
	if err != nil {
		regionFailure(w, err)
		return
	}
	scope, scoped := scopeFromContext(ctx)
	if scoped {
		if in.ThreadID != "" && in.ThreadID != scope.ThreadID {
			fail(w, http.StatusNotFound, "not_found")
			return
		}
		in.ThreadID = scope.ThreadID
	}
	thread, newThread := in.ThreadID, false
	if thread != "" {
		if !s.ownsThread(ctx, owner, course, thread) {
			fail(w, http.StatusNotFound, "not_found")
			return
		}
	} else if !scoped {
		var err error
		if thread, err = s.latestThread(ctx, owner, course); err != nil {
			fail(w, http.StatusServiceUnavailable, "unavailable")
			return
		}
	}
	existingThread := thread
	if thread == "" {
		thread, newThread = uuid.NewString(), true
	}
	action := classAction(in.Class)
	q, err := pricing.NewQuotes(s.opts.Pool).Get(ctx, owner, in.QuoteID)
	if err != nil || q.Action != action || !q.Accepted || q.Expired {
		fail(w, http.StatusConflict, "quote_unavailable")
		return
	}
	turn, stored, status, err := s.beginTurn(ctx, owner, course, in, existingThread)
	if err != nil {
		s.opts.Logger.Error("tutor turn claim failed", "error", err)
		fail(w, status, "unavailable")
		return
	}
	if stored != nil {
		s.replay(ctx, w, owner, stored)
		return
	}
	if status != 0 {
		fail(w, status, "turn_in_progress")
		return
	}
	// The flight outlives cleanup: a waiting Stop wakes only after settlement and turn cleanup are final.
	streamCtx, cancelCause := context.WithCancelCause(ctx)
	defer cancelCause(nil)
	flight := s.flights.add(owner, in.IdempotencyKey, cancelCause)
	if flight == nil {
		fail(w, http.StatusConflict, "turn_in_progress")
		return
	}
	defer s.flights.finish(owner, in.IdempotencyKey, flight)
	cleanup := true
	defer func() {
		if cleanup {
			s.dropTurn(turn)
		}
	}()
	req, err := s.assemble(ctx, owner, course, map[bool]string{false: thread, true: ""}[newThread], in.Message, current)
	if err != nil {
		s.opts.Logger.Error("tutor context failed", "error", err)
		fail(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	if ground != nil {
		req.RegionQuestion = ground.Question
	}
	assessment, err := s.assessment(ctx, owner, course, in.Lesson)
	if err != nil {
		s.opts.Logger.Error("tutor assessment context failed", "error", err)
		fail(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	req.GuardedQuestions = assessment.questions
	pin, err := s.pinPersona(ctx, owner, course, turn, in)
	if err != nil {
		if errors.Is(err, characters.ErrNotFound) {
			fail(w, http.StatusNotFound, "not_found")
			return
		}
		s.opts.Logger.Error("tutor persona pin failed", "error", err)
		fail(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	req.TutorPersonaJson = pin.Persona
	// The mandatory parts never shrink: if they do not fit the quote's bound the turn is refused, free of charge.
	standard, ceiling := q.Bounds["input_tokens"], q.Bounds["prompt_tokens"]
	if v := judge(estimateTokens(promptBytes(req)), standard, ceiling); v != fits {
		refuseContext(w, v, estimateTokens(promptBytes(req)), standard, ceiling)
		return
	}
	summaries := len(req.History)
	if req.Excerpts, err = s.retrieve(ctx, owner, course, in.Message, int(standard)*4-promptBytes(req)); err != nil {
		s.opts.Logger.Error("tutor retrieval failed", "error", err)
		fail(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	job, err := s.opts.Financial.ReserveAction(ctx, owner, in.QuoteID, action)
	if err != nil {
		if errors.Is(err, credits.ErrInsufficient) {
			respond(w, http.StatusPaymentRequired, map[string]any{"error": "insufficient_credits", "draft_kept": true})
			return
		}
		switch {
		case errors.Is(err, credits.ErrConcurrency):
			respond(w, http.StatusTooManyRequests, map[string]any{"error": "too_many_streams", "draft_kept": true})
		case errors.Is(err, credits.ErrBudget):
			respond(w, http.StatusServiceUnavailable, map[string]any{"error": "capacity_unavailable", "draft_kept": true})
		default:
			fail(w, http.StatusConflict, "quote_unavailable")
		}
		return
	}
	if job.State != "reserved" {
		fail(w, http.StatusConflict, "quote_unavailable")
		return
	}
	claimed := false
	// abort returns every credit: queued jobs are released, running jobs settle with no usage.
	abort := func() {
		fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		var err error
		if claimed {
			_, err = s.opts.Financial.Settle(fctx, owner, job.ID, nil)
		} else {
			_, err = s.opts.Financial.Release(fctx, owner, job.ID)
		}
		if err != nil {
			s.opts.Logger.Error("tutor reservation release failed", "error", err)
		}
	}
	limits, err := s.opts.Financial.Limits(ctx, owner, job.ID, action)
	if err != nil {
		abort()
		fail(w, http.StatusConflict, "quote_unavailable")
		return
	}
	limits.FirstTokenTimeoutMs, limits.IdleTimeoutMs = firstTokenTimeoutMs, idleTimeoutMs
	req.Limits = limits
	if err = s.opts.Financial.Claim(ctx, owner, job.ID); err != nil {
		abort()
		fail(w, http.StatusServiceUnavailable, "busy")
		return
	}
	claimed = true
	if req.SocraticTurn, err = s.claimHintStage(ctx, owner, turn, assessment); err != nil {
		abort()
		s.opts.Logger.Error("tutor hint stage claim failed", "error", err)
		fail(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	s.emitPersona(ctx, owner, pin)
	if ground != nil {
		props := ground.emitted()
		props["course_id"] = course
		s.emit(ctx, owner, "lesson_region_question_sent", props)
	}
	s.emit(ctx, owner, "tutor_message_sent", map[string]any{"course_id": course, "class": in.Class, "message_length": len([]rune(in.Message)), "has_lesson_context": current != nil})
	if errors.Is(context.Cause(streamCtx), errStopped) {
		// Stopped before the Engine was called: nothing was produced.
		abort()
		cleanup = !s.tombstone(turn, "stop", job.ID)
		s.emit(context.WithoutCancel(ctx), owner, "tutor_reply_stopped", map[string]any{"course_id": course, "class": in.Class, "reason": "stop", "delivered_chars": 0, "latency_ms": 0})
		fail(w, http.StatusConflict, "stopped")
		return
	}
	started := time.Now()
	streamCtx, cancelDeadline := context.WithDeadline(streamCtx, job.DeadlineAt)
	defer cancelDeadline()
	guardCtx, late := engine.WithLateVerdict(streamCtx)
	stream, err := s.opts.Engine.Chat(guardCtx, req)
	if blocked, ok := engine.Blocked(err); ok {
		// ADR 0025: the input guard refused the message before any main-model call. Release the
		// hold (no Credits), leave no message behind and keep the thread usable.
		abort()
		cleanup = !s.tombstone(turn, "input_blocked", job.ID)
		s.emit(context.WithoutCancel(ctx), owner, "tutor_reply_failed", map[string]any{"course_id": course, "class": in.Class, "error_code": "input_blocked", "interrupted": false, "retryable": false, "latency_ms": int64(0)})
		body := map[string]any{"error": "input_blocked", "reason_code": blocked.ReasonCode, "retryable": false}
		if blocked.SafeResponse() {
			body["safe_response"] = SafeResponseCopy(r.Header.Get("Accept-Language"))
		}
		respond(w, http.StatusUnprocessableEntity, body)
		return
	}
	var reply strings.Builder
	appendLateSafeResponse := func(*engine.BlockedError) {}
	var reported *enginev1.Usage
	var rejected []*enginev1.Usage
	guardHit := false
	var streamErr, typedErr error
	streaming := false
	if err != nil {
		streamErr = err
	} else {
		// Recv blocks, so read in a goroutine and keep the stream warm while the Engine is silent.
		type received struct {
			ev  *enginev1.ChatEvent
			err error
		}
		msgs := make(chan received)
		loopDone := make(chan struct{})
		defer close(loopDone)
		go func() {
			for {
				ev, rerr := stream.Recv()
				// Deliver every result, including the terminal error, until the loop below exits
				// (it may stop early on a failed heartbeat write).
				select {
				case msgs <- received{ev, rerr}:
				case <-loopDone:
					return
				}
				if rerr != nil {
					return
				}
			}
		}()
		begin := func() {
			if streaming {
				return
			}
			startSSE(w)
			writeEvent(w, "thread", map[string]any{"thread_id": thread})
			if pin.SpeakerKey != "" {
				writeEvent(w, "tutor", tutorEvent(pin))
			}
			streaming = true
		}
		interval := sse.Interval()
		if scoped {
			interval = min(interval, 20*time.Second)
		}
		beat := time.NewTicker(interval)
		defer beat.Stop()
		// ADR 0025 / design.md section 14: a guard verdict that missed the hold still completes. A late
		// self_harm appends the safe response to this reply; any other late block is only counted.
		lateC := late.C()
		appendLateSafeResponse = func(b *engine.BlockedError) {
			if b == nil || !b.SafeResponse() {
				return
			}
			begin()
			msg := "\n\n" + SafeResponseCopy(r.Header.Get("Accept-Language"))
			reply.WriteString(msg)
			writeEvent(w, "delta", map[string]any{"text": msg})
			writeEvent(w, "safe_response", map[string]any{"reason_code": b.ReasonCode})
		}
	recv:
		for {
			var m received
			select {
			case m = <-msgs:
			case b := <-lateC:
				lateC = nil
				appendLateSafeResponse(b)
				continue
			case <-beat.C:
				begin()
				if herr := sse.Heartbeat(w); herr != nil {
					// The client connection is gone: stop reading and settle as an interrupted turn.
					streamErr = herr
					break recv
				}
				continue
			}
			ev, rerr := m.ev, m.err
			if errors.Is(rerr, io.EOF) {
				break
			}
			if rerr != nil {
				streamErr = rerr
				break
			}
			switch e := ev.GetEvent().(type) {
			case *enginev1.ChatEvent_Delta:
				if e.Delta == "" {
					continue
				}
				begin()
				reply.WriteString(e.Delta)
				writeEvent(w, "delta", map[string]any{"text": e.Delta})
			case *enginev1.ChatEvent_Usage:
				reported = e.Usage
			case *enginev1.ChatEvent_Attempt:
				if int64(len(rejected)) < q.Bounds["max_attempts"] {
					rejected = append(rejected, e.Attempt)
				}
			case *enginev1.ChatEvent_AnswerGuardHit:
				if e.AnswerGuardHit && assessment.lessonID != "" && !guardHit {
					guardHit = true
					s.emit(context.WithoutCancel(ctx), owner, "tutor_answer_guard_hit", map[string]any{"lesson_id": assessment.lessonID})
				}
			case *enginev1.ChatEvent_ErrorCode:
				typedErr = &streamFailure{Code: e.ErrorCode, Retryable: true}
			case *enginev1.ChatEvent_StreamError:
				// Keep reading: the Engine sends its bounded usage estimate right after the typed error.
				typedErr = failureOf(e.StreamError)
			}
		}
	}
	if reply.Len() > 0 && late.Pending() {
		// The reply finished before the guard: wait briefly so a late self_harm still reaches the learner.
		select {
		case b := <-late.C():
			appendLateSafeResponse(b)
		case <-time.After(lateGuardGrace):
		case <-ctx.Done():
		}
	}
	if typedErr != nil {
		streamErr = typedErr
	}
	latency := time.Since(started).Milliseconds()
	finished := classifyEnd(streamErr, context.Cause(streamCtx), ctx.Err())
	usage := tutorUsage(q, promptBytes(req), reply.String(), reported, rejected)
	failure := func(code string, interrupted, retryable bool) {
		props := map[string]any{"course_id": course, "class": in.Class, "error_code": code, "interrupted": interrupted, "retryable": retryable, "latency_ms": latency}
		s.emit(context.WithoutCancel(ctx), owner, "tutor_reply_failed", props)
	}
	// stopped records an explicit stop or a disconnect; engine failures use tutor_reply_failed instead.
	ended := func(delivered int) {
		if finished.Reason == "stop" || finished.Reason == "disconnect" {
			s.emit(context.WithoutCancel(ctx), owner, "tutor_reply_stopped", map[string]any{"course_id": course, "class": in.Class, "reason": finished.Reason, "delivered_chars": delivered, "latency_ms": latency})
			return
		}
		failure(finished.Reason, delivered > 0, finished.Retryable)
	}
	if reply.Len() == 0 {
		// Nothing delivered: no message, full release.
		if len(usage) == 0 {
			abort()
		} else {
			finish, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			if _, err := s.opts.Financial.Settle(finish, owner, job.ID, usage); err != nil {
				s.opts.Logger.Error("tutor attempt settlement failed", "error", err)
				abort()
			}
			cancel()
		}
		if finished.State == "completed" {
			finished = end{State: "interrupted", Reason: "engine_error", Retryable: true}
		}
		cleanup = !s.tombstone(turn, finished.Reason, job.ID)
		ended(0)
		if streaming {
			// A heartbeat already committed the 200: report the failure as an event.
			code := "engine_unavailable"
			switch finished.Reason {
			case "stop", "disconnect":
				code = "stopped"
			case "first_token_timeout", "idle_timeout", "deadline_exceeded", "provider_error", "rate_limited":
				code = finished.Reason
			}
			writeEvent(w, "error", map[string]any{"code": code, "interrupted": false, "retryable": finished.Retryable})
			return
		}
		switch finished.Reason {
		case "stop", "disconnect":
			fail(w, http.StatusConflict, "stopped")
		case "rate_limited":
			respond(w, http.StatusTooManyRequests, map[string]any{"error": finished.Reason, "retryable": finished.Retryable})
		case "first_token_timeout", "idle_timeout", "deadline_exceeded", "provider_error":
			respond(w, http.StatusBadGateway, map[string]any{"error": finished.Reason, "retryable": finished.Retryable})
		default:
			respond(w, http.StatusBadGateway, map[string]any{"error": "engine_unavailable", "retryable": true})
		}
		return
	}
	// A reply cut off by a stop, a disconnect or an error is stored once as the delivered prefix.
	interrupted := finished.State != "completed"
	text := reply.String()
	lastUsage := usage[len(usage)-1]
	if interrupted {
		lastUsage.ErrorCode = finished.Reason
	}
	assistantID, userID := uuid.NewString(), uuid.NewString()
	msgStatus := map[string]string{"completed": "complete", "stopped": "stopped", "interrupted": "interrupted"}[finished.State]
	commit := func(tx pgx.Tx, _ credits.Reservation) error {
		fctx := context.WithoutCancel(ctx)
		if newThread {
			if _, e := tx.Exec(fctx, `INSERT INTO tutor_threads(id,learner_id,course_id) VALUES($1::uuid,$2::uuid,$3::uuid)`, thread, owner, course); e != nil {
				return e
			}
		}
		if _, e := tx.Exec(fctx, `INSERT INTO tutor_messages(id,thread_id,learner_id,role,content,`+anchorColumns+`) VALUES($1::uuid,$2::uuid,$3::uuid,'user',$4,`+anchorValues+`)`, append([]any{userID, thread, owner, in.Message}, ground.anchorArgs()...)...); e != nil {
			return e
		}
		if _, e := tx.Exec(fctx, `INSERT INTO tutor_messages(id,thread_id,learner_id,role,content,status,`+anchorColumns+`) VALUES($1::uuid,$2::uuid,$3::uuid,'assistant',$4,$5,`+anchorValues6+`)`, append([]any{assistantID, thread, owner, text, msgStatus}, ground.anchorArgs()...)...); e != nil {
			return e
		}
		tag, e := tx.Exec(fctx, `UPDATE tutor_turns SET state=$2,thread_id=$3::uuid,user_message_id=$4::uuid,assistant_message_id=$5::uuid,end_reason=NULLIF($6,''),job_id=$7::uuid,usage_estimated=$8 WHERE id=$1::uuid AND state='pending'`, turn, finished.State, thread, userID, assistantID, finished.Reason, job.ID, lastUsage.Estimated)
		if e != nil {
			return e
		}
		if tag.RowsAffected() != 1 {
			return errTurnLost
		}
		return nil
	}
	finish, cancelFinish := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancelFinish()
	_, err = s.opts.Financial.SettleWith(finish, owner, job.ID, usage, commit)
	if errors.Is(err, credits.ErrUsage) {
		// The Engine's report fell outside the quote: the reply was delivered, so settle at the quote ceiling.
		_, err = s.opts.Financial.SettleWith(finish, owner, job.ID, boundedTutorUsage(q, usage), commit)
	}
	if err != nil {
		s.opts.Logger.Error("tutor settlement failed", "error", err)
		abort()
		failure("persist_failed", false, true)
		if streaming {
			writeEvent(w, "error", map[string]any{"code": "persist_failed", "interrupted": false, "retryable": true})
		} else {
			fail(w, http.StatusServiceUnavailable, "unavailable")
		}
		return
	}
	cleanup = false
	model := q.Rate.Model
	if reported != nil && reported.Model != "" {
		model = reported.Model
	}
	if interrupted {
		ended(len([]rune(text)))
		code := finished.Reason
		if code == "engine_error" || code == "disconnect" {
			code = "interrupted"
		}
		writeEvent(w, "error", map[string]any{"code": code, "interrupted": true, "stopped": finished.State == "stopped", "retryable": finished.Retryable, "message_id": assistantID, "thread_id": thread})
		return
	}
	s.emit(context.WithoutCancel(ctx), owner, "tutor_reply_completed", map[string]any{"course_id": course, "class": in.Class, "model": model, "latency_ms": latency, "input_tokens": lastUsage.InputTokens, "output_tokens": lastUsage.OutputTokens,
		"envelope": in.Class, "cache_class": cacheClass(lastUsage), "cache_read_tokens": lastUsage.CacheReadTokens, "cache_write_tokens": lastUsage.CacheWriteTokens,
		"summary_count": summaries, "excerpt_count": len(req.Excerpts), "context_tokens": estimateTokens(promptBytes(req))})
	writeEvent(w, "done", map[string]any{"message_id": assistantID, "thread_id": thread, "replayed": false})
}

// pinPersona resolves the effective tutor persona server-side and stores its Character reference on the
// turn row before the Engine is called, so a later selection or edit can only affect the next turn.
// Unusable personas have already been replaced by a safe default; nothing else can fail the pin.
func (s *Service) pinPersona(ctx context.Context, owner, course, turn string, in sendInput) (characters.TutorPersona, error) {
	if s.opts.Personas == nil {
		return characters.TutorPersona{}, nil
	}
	lessonID := ""
	if in.Lesson != nil {
		lessonID = in.Lesson.LessonID
	}
	p, err := s.opts.Personas.ResolveTutor(ctx, owner, course, lessonID, in.SpeakerKey)
	if err != nil {
		return p, err
	}
	tag, err := s.opts.Pool.Exec(ctx, `UPDATE tutor_turns SET speaker_key=$2,character_id=$3,character_version=$4,cast_source=$5,cast_version=$6,persona_fallback=NULLIF($7,'') WHERE id=$1::uuid AND state='pending'`,
		turn, p.SpeakerKey, p.CharacterID, p.CharacterVersion, p.CastSource, p.CastVersion, p.Fallback)
	if err != nil {
		return p, err
	}
	if tag.RowsAffected() != 1 {
		return p, errTurnLost
	}
	return p, nil
}

// emitPersona reports the pre-stream fallback. The selection event is a client event; no persona text,
// name or Character id is ever sent.
func (s *Service) emitPersona(ctx context.Context, owner string, p characters.TutorPersona) {
	if p.Fallback != "" {
		s.emit(ctx, owner, "tutor_character_fallback", map[string]any{"reason_code": p.Fallback, "phase": "before_stream"})
	}
}

// lateGuardGrace bounds the wait for a guard verdict that is still pending when the reply ends.
const lateGuardGrace = 2 * time.Second

func tutorEvent(p characters.TutorPersona) map[string]any {
	return map[string]any{"speaker_key": p.SpeakerKey, "name": p.Name, "character_version": p.CharacterVersion, "cast_source": p.CastSource, "fallback": p.Fallback}
}

// storedTutor rebuilds the tutor event of a replayed turn from its pinned reference.
func (s *Service) storedTutor(ctx context.Context, owner, turn string) map[string]any {
	if s.opts.Personas == nil {
		return nil
	}
	var key, id, source, fallback string
	var version int
	err := s.opts.Pool.QueryRow(ctx, `SELECT COALESCE(speaker_key,''),COALESCE(character_id,''),COALESCE(character_version,0),COALESCE(cast_source,''),COALESCE(persona_fallback,'') FROM tutor_turns WHERE id=$1::uuid AND learner_id=$2::uuid`, turn, owner).Scan(&key, &id, &version, &source, &fallback)
	if err != nil || key == "" {
		return nil
	}
	return map[string]any{"speaker_key": key, "name": s.opts.Personas.TutorLabel(ctx, owner, id, version), "character_version": version, "cast_source": source, "fallback": fallback}
}

package courses

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// BuilderWork is a kind of free (platform-funded) builder provider work.
type BuilderWork string

// The kinds CB17 bounds. Preview (CB12) and revision (CB13) call Reserve before any provider call.
const (
	BuilderWorkPlan     BuilderWork = "plan"
	BuilderWorkPreview  BuilderWork = "preview"
	BuilderWorkRevision BuilderWork = "revision"
)

const builderLimitRetention = 31 * 24 * time.Hour

// LimitError reports a rejected reservation. No provider call may start. RetryAfterSeconds is nil
// when waiting does not help (a per-session lifetime limit).
type LimitError struct {
	Scope             string
	RetryAfterSeconds *int
}

func (e *LimitError) Error() string { return "limit_exceeded:" + e.Scope }

// BuilderLimits reserves bounded capacity for free builder work. All state lives in Postgres, so
// any number of replicas share the same counters and a restart or Redis loss resets nothing.
type BuilderLimits struct {
	pool      *pgxpool.Pool
	cfg       pricing.BuilderFreeLimits
	namespace string
	// onLimit reports a rejected reservation to analytics (CB18); it must not block.
	onLimit func(ctx context.Context, kind BuilderWork, owner, session, key string, limit *LimitError)
}

// NewBuilderLimits validates cfg; an invalid configuration yields an error and no limiter.
func NewBuilderLimits(pool *pgxpool.Pool, cfg pricing.BuilderFreeLimits) (*BuilderLimits, error) {
	if pool == nil {
		return nil, errors.New("builder limits need a database")
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return &BuilderLimits{pool: pool, cfg: cfg, namespace: "platform"}, nil
}

// WithNamespace isolates the platform-wide counters (tests only; production uses the default).
func (l *BuilderLimits) WithNamespace(ns string) *BuilderLimits {
	c := *l
	c.namespace = ns
	return &c
}

// Config returns the validated limits.
func (l *BuilderLimits) Config() pricing.BuilderFreeLimits { return l.cfg }

// PlanBounds converts the configured planning bounds into Engine limits.
func (l *BuilderLimits) PlanBounds() *enginev1.CourseBriefLimits {
	p := l.cfg.Plan
	return &enginev1.CourseBriefLimits{InputTokens: p.InputTokens, OutputTokens: p.OutputTokens, AttemptTimeoutMs: p.AttemptTimeoutMS, MaxAttempts: p.MaxAttempts, MaxCostNanos: p.MaxCostNanos, InputNanosPerToken: p.InputNanosPerToken, OutputNanosPerToken: p.OutputNanosPerToken}
}

// PreviewLimits converts the configured preview bounds into the Engine's usage limits for one
// Lesson generation. The route is left empty: the Engine uses its evaluated lesson route.
func (l *BuilderLimits) PreviewLimits(now time.Time) *enginev1.UsageLimits {
	p := l.cfg.Preview
	total := time.Duration(p.AttemptTimeoutMS) * time.Millisecond * time.Duration(p.MaxAttempts)
	return &enginev1.UsageLimits{InputTokens: p.InputTokens, OutputTokens: p.OutputTokens, TimeoutMs: p.AttemptTimeoutMS, MaxAttempts: p.MaxAttempts, MaxCostNanos: uint64(l.cfg.PreviewMaxCostNanos), InputNanos: p.InputNanosPerToken, OutputNanos: p.OutputNanosPerToken, CacheWriteNanos: p.CacheWriteRate(), CacheReadNanos: p.CacheReadRate(), DeadlineUnixMs: uint64(now.Add(total).UnixMilli())} //nolint:gosec // validated positive
}

// RevisionLimits converts the configured bounds into the Engine's usage limits for one revision.
// A revision writes a whole Lesson, so it uses the preview bounds under the revision spend ceiling.
func (l *BuilderLimits) RevisionLimits(now time.Time) *enginev1.UsageLimits {
	limits := l.PreviewLimits(now)
	limits.MaxCostNanos = uint64(l.cfg.RevisionMaxCostNanos) //nolint:gosec // validated positive
	return limits
}

// PreviewDeadline is the whole preview call's time budget, fallback included.
func (l *BuilderLimits) PreviewDeadline() time.Duration {
	p := l.cfg.Preview
	return time.Duration(p.AttemptTimeoutMS) * time.Millisecond * time.Duration(p.MaxAttempts)
}

// Reservation is held while provider work runs. Release frees the concurrency slot; spend and
// attempt counts stay consumed. A Duplicate reservation consumed nothing and owns no slot.
type Reservation struct {
	ID        string
	Duplicate bool
	limits    *BuilderLimits
}

// Release frees the concurrency slot (idempotent; nil-safe).
func (r *Reservation) Release(ctx context.Context) error {
	if r == nil || r.Duplicate || r.ID == "" {
		return nil
	}
	_, err := r.limits.pool.Exec(ctx, `UPDATE builder_limit_reservations SET released_at=now() WHERE id=$1::uuid AND released_at IS NULL`, r.ID)
	return err
}

func (l *BuilderLimits) cost(kind BuilderWork) (int64, error) {
	switch kind {
	case BuilderWorkPlan:
		return int64(l.cfg.Plan.MaxCostNanos), nil //nolint:gosec // schema-bounded
	case BuilderWorkPreview:
		return l.cfg.PreviewMaxCostNanos, nil
	case BuilderWorkRevision:
		return l.cfg.RevisionMaxCostNanos, nil
	}
	return 0, fmt.Errorf("unknown builder work %q", kind)
}

func (l *BuilderLimits) caps(kind BuilderWork) (session, day int) {
	switch kind {
	case BuilderWorkPlan:
		return l.cfg.PlanGenerationsPerSession, l.cfg.PlanGenerationsPerDay
	case BuilderWorkPreview:
		return l.cfg.PreviewGenerationsPerSession, l.cfg.PreviewGenerationsPerDay
	}
	return l.cfg.RevisionsPerSession, l.cfg.RevisionsPerDay
}

func retryIn(at time.Time, period time.Duration, now time.Time) *int {
	secs := int(math.Ceil(at.Add(period).Sub(now).Seconds()))
	secs = max(1, min(secs, 86400))
	return &secs
}

type reservedRow struct {
	kind    string
	session string
	created time.Time
}

// Reserve atomically counts and records one unit of work for the owner and session, or returns a
// *LimitError. Calls that repeat the same idempotency key return the original reservation and
// consume nothing. Counting is serialised per namespace by a transaction advisory lock, so
// concurrent requests on any replica cannot overshoot a limit.
func (l *BuilderLimits) Reserve(ctx context.Context, kind BuilderWork, owner, session, idemKey string) (*Reservation, error) {
	reservation, err := l.reserve(ctx, kind, owner, session, idemKey)
	var limit *LimitError
	if errors.As(err, &limit) && l.onLimit != nil {
		l.onLimit(ctx, kind, owner, session, idemKey, limit)
	}
	return reservation, err
}

func (l *BuilderLimits) reserve(ctx context.Context, kind BuilderWork, owner, session, idemKey string) (*Reservation, error) {
	cost, err := l.cost(kind)
	if err != nil {
		return nil, err
	}
	if idemKey == "" || len(idemKey) > 128 {
		return nil, errors.New("builder limits need an idempotency key")
	}
	tx, err := l.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('builder_limits:'||$1, 0))`, l.namespace); err != nil {
		return nil, err
	}
	var existing string
	err = tx.QueryRow(ctx, `SELECT id::text FROM builder_limit_reservations WHERE namespace=$1 AND learner_id=$2::uuid AND kind=$3 AND session_id=$4::uuid AND idempotency_key=$5`, l.namespace, owner, string(kind), session, idemKey).Scan(&existing)
	if err == nil {
		return &Reservation{ID: existing, Duplicate: true, limits: l}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	var now time.Time
	if err = tx.QueryRow(ctx, `SELECT now()`).Scan(&now); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `DELETE FROM builder_limit_reservations WHERE namespace=$1 AND created_at < now() - make_interval(secs => $2::float8)`, l.namespace, builderLimitRetention.Seconds()); err != nil {
		return nil, err
	}
	day := 24 * time.Hour
	rows, err := tx.Query(ctx, `SELECT kind, session_id::text, created_at FROM builder_limit_reservations WHERE namespace=$1 AND learner_id=$2::uuid AND created_at > $3 ORDER BY created_at`, l.namespace, owner, now.Add(-day))
	if err != nil {
		return nil, err
	}
	var mine []reservedRow
	for rows.Next() {
		var r reservedRow
		if err = rows.Scan(&r.kind, &r.session, &r.created); err != nil {
			rows.Close()
			return nil, err
		}
		mine = append(mine, r)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	window := time.Duration(l.cfg.WindowSeconds) * time.Second
	var inWindow, ofKind []time.Time
	for _, r := range mine {
		if r.created.After(now.Add(-window)) {
			inWindow = append(inWindow, r.created)
		}
		if r.kind == string(kind) {
			ofKind = append(ofKind, r.created)
		}
	}
	sessionCap, dayCap := l.caps(kind)
	var sessionCount int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM builder_limit_reservations WHERE namespace=$1 AND learner_id=$2::uuid AND session_id=$3::uuid AND kind=$4`, l.namespace, owner, session, string(kind)).Scan(&sessionCount); err != nil {
		return nil, err
	}
	switch {
	case len(inWindow) >= l.cfg.RequestsPerWindow:
		return nil, &LimitError{Scope: "learner_window", RetryAfterSeconds: retryIn(inWindow[len(inWindow)-l.cfg.RequestsPerWindow], window, now)}
	case len(ofKind) >= dayCap:
		return nil, &LimitError{Scope: "learner_day", RetryAfterSeconds: retryIn(ofKind[len(ofKind)-dayCap], day, now)}
	case sessionCount >= sessionCap:
		return nil, &LimitError{Scope: "session"}
	}
	var active int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM builder_limit_reservations WHERE namespace=$1 AND released_at IS NULL AND expires_at > now()`, l.namespace).Scan(&active); err != nil {
		return nil, err
	}
	if active >= l.cfg.PlatformConcurrency {
		secs := l.cfg.ConcurrencyRetrySeconds
		return nil, &LimitError{Scope: "platform_concurrency", RetryAfterSeconds: &secs}
	}
	dayRows, err := tx.Query(ctx, `SELECT created_at, cost_nanos FROM builder_limit_reservations WHERE namespace=$1 AND created_at > $2 ORDER BY created_at`, l.namespace, now.Add(-day))
	if err != nil {
		return nil, err
	}
	var times []time.Time
	var costs []int64
	var spend int64
	for dayRows.Next() {
		var at time.Time
		var c int64
		if err = dayRows.Scan(&at, &c); err != nil {
			dayRows.Close()
			return nil, err
		}
		times, costs, spend = append(times, at), append(costs, c), spend+c
	}
	dayRows.Close()
	if err = dayRows.Err(); err != nil {
		return nil, err
	}
	if len(times) >= l.cfg.PlatformRequestsPerDay {
		return nil, &LimitError{Scope: "platform_requests", RetryAfterSeconds: retryIn(times[len(times)-l.cfg.PlatformRequestsPerDay], day, now)}
	}
	budget := int64(l.cfg.PlatformUSDPerDay * 1e9)
	if spend+cost > budget {
		// Wait until enough of the oldest spend ages out of the rolling day.
		freed, at := spend+cost-budget, now
		for i := 0; i < len(times) && freed > 0; i++ {
			freed -= costs[i]
			at = times[i]
		}
		return nil, &LimitError{Scope: "platform_spend", RetryAfterSeconds: retryIn(at, day, now)}
	}
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO builder_limit_reservations(namespace, learner_id, session_id, kind, idempotency_key, cost_nanos, created_at, expires_at)
VALUES($1,$2::uuid,$3::uuid,$4,$5,$6,$7::timestamptz,$7::timestamptz + make_interval(secs => $8::float8)) RETURNING id::text`,
		l.namespace, owner, session, string(kind), idemKey, cost, now, float64(l.cfg.LeaseSeconds)).Scan(&id)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Reservation{ID: id, limits: l}, nil
}

// builderLimits resolves the limiter: an explicit Options.BuilderLimits override, else the active
// pricing config's `limits.builder_free`, else (development and test only) the finite defaults.
// Missing or invalid configuration returns false, which disables free builder provider work.
func (s *Service) builderLimits() (*BuilderLimits, bool) {
	if s.opts.Pool == nil {
		return nil, false
	}
	cfg, ok := pricing.BuilderFreeLimits{}, false
	switch {
	case s.opts.BuilderLimits != nil:
		cfg, ok = *s.opts.BuilderLimits, true
	case s.opts.Pricing != nil:
		var err error
		cfg, ok, err = s.opts.Pricing.Config().BuilderFree()
		if err != nil {
			return nil, false
		}
	}
	if !ok && (s.opts.Environment == "development" || s.opts.Environment == "test") {
		cfg, ok = pricing.DefaultBuilderFreeLimits(), true
	}
	if !ok {
		return nil, false
	}
	l, err := NewBuilderLimits(s.opts.Pool, cfg)
	if err != nil {
		return nil, false
	}
	l.onLimit = s.builderLimitReached
	return l, true
}

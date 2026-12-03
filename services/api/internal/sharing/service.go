package sharing

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"time"

	pb "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/examples"
	"github.com/datamonsterr/duolify/services/api/internal/narration"
	"github.com/datamonsterr/duolify/services/api/internal/social"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

// Screener is the platform-funded classifier boundary (the engine's ScreenCourse RPC).
type Screener interface {
	ScreenCourse(context.Context, *pb.ScreenCourseRequest) (*pb.ScreenCourseResponse, error)
}

// RateSource supplies per-token USD nanos from the active Pricing config.
type RateSource interface {
	Rates(context.Context) (Rates, error)
}

// AgeSource reports whether a Learner meets the publisher age; unknown dates return ErrBirthDateRequired.
type AgeSource interface {
	MeetsMinAge(ctx context.Context, learnerID string, minAge int) (bool, error)
}

// Service builds immutable drafts and screens them. It never changes visibility and never
// touches private learning tables except to read allowlisted Course content.
type Service struct {
	pool         *pgxpool.Pool
	events       analytics.Events
	cfg          Config
	screen       Screener
	reviewScreen ReviewScreener
	rates        RateSource
	age          AgeSource
	// objects stores immutable published-lesson manifests for copies (E15-03); optional.
	objects     ObjectWriter
	assetOrigin string
	// exampleGet overrides the authored example lookup (tests only).
	exampleGet func(slug string) (examples.Course, bool)
	// gen is the reused private-generation pipeline for missing Lessons in copies (E15-04); optional.
	gen GenerationDeps
	// cache holds derived Marketplace result pages (E15-07); optional, never the source of truth.
	cache *redis.Client
	// push is the notification adapter for invites (E15-06); nil means disabled (in-app only).
	push PushSender
	// assets purges released published objects (E15-11); ledger records severe blocks outside the database.
	assets    AssetStore
	ledger    BlockLedger
	turnstile *accounts.Turnstile
}

// NewService wires the service behind the central fail-closed analytics consent gate.
func NewService(pool *pgxpool.Pool, events analytics.Events, cfg Config) *Service {
	if events != nil {
		events = analytics.WithConsent(events, analytics.DatabaseConsent(pool))
	}
	cfg.MinPublisherAge = max(18, cfg.MinPublisherAge)
	return &Service{pool: pool, events: events, cfg: cfg, age: AccountAge{Pool: pool}}
}

// ConfigureScreening injects the platform-funded classifier and the Pricing-config rate source.
func (s *Service) ConfigureScreening(screen Screener, rates RateSource) {
	s.screen, s.rates = screen, rates
	if review, ok := screen.(ReviewScreener); ok {
		s.reviewScreen = review
	}
}

// WithAgeSource returns a copy so callers can vary the source without sharing state.
func (s *Service) WithAgeSource(a AgeSource) *Service { c := *s; c.age = a; return &c }

func validID(id string) bool { _, err := uuid.Parse(id); return err == nil }

// owns locks the Course row for its owner; anything else is the neutral ErrUnavailable.
func owns(ctx context.Context, q pgx.Tx, owner, courseID string) error {
	if !validID(owner) || !validID(courseID) {
		return ErrUnavailable
	}
	var id string
	err := q.QueryRow(ctx, `SELECT id::text FROM courses WHERE id=$1 AND learner_id=$2 AND deleted_at IS NULL FOR UPDATE`, courseID, owner).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrUnavailable
	}
	return err
}

// BuildDraft snapshots the Course, then screens it. A screening failure still returns the saved
// draft as pending_screening.
func (s *Service) BuildDraft(ctx context.Context, owner, courseID string) (Draft, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Draft{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = owns(ctx, tx, owner, courseID); err != nil {
		return Draft{}, err
	}
	id, snap, findings, err := s.insertDraft(ctx, tx, owner, courseID, "", false)
	if err != nil {
		return Draft{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Draft{}, err
	}
	s.runScreen(ctx, owner, id, snap, findings)
	return s.Get(ctx, owner, courseID, id)
}

// insertDraft stores the next numbered version inside the caller's transaction, which already holds
// the owner's course lock. Stable lesson keys are persisted before the snapshot is read.
func (s *Service) insertDraft(ctx context.Context, tx pgx.Tx, owner, courseID, changelog string, republish bool) (string, Snapshot, []Finding, error) {
	if _, err := tx.Exec(ctx, `UPDATE course_lesson_stubs st SET lesson_key=substr(encode(sha256(convert_to('lesson-key:'||st.id::text,'UTF8')),'hex'),1,32)
FROM course_units u WHERE u.id=st.unit_id AND u.course_id=$1 AND st.lesson_key IS NULL`, courseID); err != nil {
		return "", Snapshot{}, nil, err
	}
	snap, err := s.load(ctx, tx, courseID)
	if err != nil {
		return "", snap, nil, err
	}
	if len(publicationCasts(snap)) > 0 {
		if confirmed, _ := ctx.Value(exportConsentKey{}).(bool); !confirmed {
			return "", snap, nil, ErrCharacterConfirmation
		}
		var live bool
		if err = tx.QueryRow(ctx, `SELECT visibility<>'private' FROM courses WHERE id=$1`, courseID).Scan(&live); err != nil {
			return "", snap, nil, err
		}
		if (republish || live) && !s.cfg.CharacterExportsEnabled {
			return "", snap, nil, ErrCharacterRelease
		}
		if err = s.storeCharacterAssets(ctx, tx, snap); err != nil {
			return "", snap, nil, err
		}
	}
	raw, err := json.Marshal(snap)
	if err != nil {
		return "", snap, nil, err
	}
	if err = CheckAllowlist(raw); err != nil {
		return "", snap, nil, err
	}
	sum := sha256.Sum256(raw)
	findings := ScanFindings(snap)
	lessons := 0
	for _, u := range snap.Units {
		lessons += len(u.Lessons)
	}
	if findings == nil {
		findings = []Finding{}
	}
	fj, _ := json.Marshal(findings)
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO publication_drafts(course_id,owner_id,number,content_hash,snapshot,lesson_count,findings,changelog,republish)
SELECT $1,$2,COALESCE(max(number),0)+1,$3,$4,$5,$6,$7,$8 FROM publication_drafts WHERE course_id=$1 RETURNING id::text`,
		courseID, owner, hex.EncodeToString(sum[:]), raw, lessons, fj, changelog, republish).Scan(&id)
	if err == nil && len(publicationCasts(snap)) > 0 {
		err = pinPrefix(ctx, tx, id)
	}
	if err == nil {
		err = pinNarrationAudio(ctx, tx, id, snap)
	}
	return id, snap, findings, err
}

// loadNarrationAudio references the owner's ready narration (E14) by content hash (ADR 0013). A
// narration whose text no longer matches its slide, whose asset object is missing, or that belongs
// to a pinned-speaker slide is left out; those learners regenerate as before.
func (s *Service) loadNarrationAudio(ctx context.Context, tx pgx.Tx, courseID string, at func(string) *SnapshotLesson) error {
	rows, err := tx.Query(ctx, `SELECT DISTINCT ON (sn.lesson_id,sn.slide_id) sn.lesson_id::text,sn.slide_id,a.content_hash,a.text_hash,a.duration_ms,a.characters
FROM slide_narrations sn JOIN narration_assets a ON a.content_hash=sn.content_hash AND a.state='ready'
JOIN course_lesson_stubs st ON st.id=sn.lesson_id JOIN course_units u ON u.id=st.unit_id JOIN courses c ON c.id=u.course_id
WHERE u.course_id=$1 AND sn.learner_id=c.learner_id AND sn.status='ready' AND sn.speaker_key=''
ORDER BY sn.lesson_id,sn.slide_id,(sn.voice_key='default') DESC,sn.updated_at DESC`, courseID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var stubID, textHash string
		var ref NarrationAudioRef
		if err = rows.Scan(&stubID, &ref.SlideID, &ref.ContentHash, &textHash, &ref.DurationMS, &ref.Characters); err != nil {
			return err
		}
		l := at(stubID)
		if l == nil {
			continue
		}
		for _, sl := range l.Slides {
			if sl.ID == ref.SlideID && len(sl.Segments) == 0 && textHash == narration.TextHash(narration.NormalizeText(sl.Narration)) {
				l.NarrationAudio = append(l.NarrationAudio, ref)
			}
		}
	}
	return rows.Err()
}

// pinNarrationAudio keeps the referenced assets alive while the snapshot can still be enrolled.
func pinNarrationAudio(ctx context.Context, tx pgx.Tx, draftID string, snap Snapshot) error {
	for _, u := range snap.Units {
		for _, l := range u.Lessons {
			for _, r := range l.NarrationAudio {
				if _, err := tx.Exec(ctx, `INSERT INTO published_narration_pins(draft_id,content_hash) VALUES($1,$2) ON CONFLICT DO NOTHING`, draftID, r.ContentHash); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (s *Service) load(ctx context.Context, tx pgx.Tx, courseID string) (Snapshot, error) {
	var snap Snapshot
	if err := tx.QueryRow(ctx, `SELECT title,description FROM courses WHERE id=$1`, courseID).Scan(&snap.Title, &snap.Description); err != nil {
		return snap, err
	}
	rows, err := tx.Query(ctx, `SELECT u.position,u.title,st.id::text,COALESCE(g.title,st.title),st.goal,COALESCE(st.lesson_key,'')
FROM course_units u JOIN course_lesson_stubs st ON st.unit_id=u.id LEFT JOIN generated_lessons g ON g.lesson_stub_id=st.id
WHERE u.course_id=$1 AND u.archived_at IS NULL ORDER BY u.position,st.position`, courseID)
	if err != nil {
		return snap, err
	}
	type key struct{ unit, lesson int }
	index := map[string]key{}
	lastUnit := -1
	for rows.Next() {
		var pos int
		var ut, sid string
		var l SnapshotLesson
		if err = rows.Scan(&pos, &ut, &sid, &l.Title, &l.Goal, &l.Key); err != nil {
			rows.Close()
			return snap, err
		}
		if pos != lastUnit {
			snap.Units = append(snap.Units, SnapshotUnit{Title: ut})
			lastUnit = pos
		}
		u := &snap.Units[len(snap.Units)-1]
		u.Lessons = append(u.Lessons, l)
		index[sid] = key{len(snap.Units) - 1, len(u.Lessons) - 1}
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return snap, err
	}
	at := func(sid string) *SnapshotLesson {
		k, ok := index[sid]
		if !ok {
			return nil
		}
		return &snap.Units[k.unit].Lessons[k.lesson]
	}
	// Content tables are read by an explicit column list: nothing learner-specific is selected.
	srows, err := tx.Query(ctx, `SELECT s.lesson_stub_id::text,s.slide_id,s.html,s.narration,s.duration_ms,s.segments FROM lesson_slides s
JOIN course_lesson_stubs st ON st.id=s.lesson_stub_id JOIN course_units u ON u.id=st.unit_id WHERE u.course_id=$1 ORDER BY s.lesson_stub_id,s.position`, courseID)
	if err != nil {
		return snap, err
	}
	for srows.Next() {
		var sid string
		var sl SnapshotSlide
		var segments []byte
		if err = srows.Scan(&sid, &sl.ID, &sl.HTML, &sl.Narration, &sl.DurationMS, &segments); err != nil {
			srows.Close()
			return snap, err
		}
		if err = json.Unmarshal(segments, &sl.Segments); err != nil {
			srows.Close()
			return snap, err
		}
		if l := at(sid); l != nil {
			l.Generated = true
			l.Slides = append(l.Slides, sl)
		}
	}
	srows.Close()
	if err = srows.Err(); err != nil {
		return snap, err
	}
	if s.cfg.IncludeNarration {
		if err = s.loadNarrationAudio(ctx, tx, courseID, at); err != nil {
			return snap, err
		}
	}
	qrows, err := tx.Query(ctx, `SELECT q.lesson_stub_id::text,q.topic_id,q.prompt,q.choices,q.answer_index,q.explanation FROM lesson_questions q
JOIN course_lesson_stubs st ON st.id=q.lesson_stub_id JOIN course_units u ON u.id=st.unit_id WHERE u.course_id=$1 AND q.variant_of IS NULL ORDER BY q.lesson_stub_id,q.position`, courseID)
	if err != nil {
		return snap, err
	}
	for qrows.Next() {
		var sid string
		var q SnapshotQ
		var choices []byte
		if err = qrows.Scan(&sid, &q.Topic, &q.Prompt, &choices, &q.AnswerIndex, &q.Explanation); err != nil {
			qrows.Close()
			return snap, err
		}
		if err = json.Unmarshal(choices, &q.Choices); err != nil {
			qrows.Close()
			return snap, err
		}
		if l := at(sid); l != nil {
			l.Questions = append(l.Questions, q)
		}
	}
	qrows.Close()
	if err = qrows.Err(); err != nil {
		return snap, err
	}
	prows, err := tx.Query(ctx, `SELECT p.lesson_stub_id::text,p.topic_id,p.variants FROM lesson_retry_pools p
JOIN course_lesson_stubs st ON st.id=p.lesson_stub_id JOIN course_units u ON u.id=st.unit_id WHERE u.course_id=$1 ORDER BY p.lesson_stub_id,p.topic_id`, courseID)
	if err != nil {
		return snap, err
	}
	for prows.Next() {
		var sid string
		var r RetryTopic
		if err = prows.Scan(&sid, &r.Topic, &r.Variants); err != nil {
			prows.Close()
			return snap, err
		}
		if l := at(sid); l != nil {
			l.RetryPool = append(l.RetryPool, r)
		}
	}
	prows.Close()
	if prows.Err() != nil {
		return snap, prows.Err()
	}
	castIndex := map[string][2]int{}
	for id, pos := range index {
		castIndex[id] = [2]int{pos.unit, pos.lesson}
	}
	if err = s.loadCharacters(ctx, tx, courseID, &snap, castIndex); err != nil {
		return snap, err
	}
	return snap, nil
}

func (s *Service) runScreen(ctx context.Context, owner, draftID string, snap Snapshot, findings []Finding) {
	ctx, cancelPublication := context.WithTimeout(context.WithoutCancel(ctx), time.Duration(s.cfg.TimeoutMs)*time.Millisecond)
	defer cancelPublication()
	sample, n := BuildSample(snap, s.cfg)
	var resp *pb.ScreenCourseResponse
	var callErr error
	rates, rateErr := Rates{}, errors.New("screening not configured")
	if s.rates != nil {
		rates, rateErr = s.rates.Rates(ctx)
	}
	characterOutcome, characterErr := Outcome{Verdict: VerdictPass}, error(nil)
	if rateErr == nil {
		characterOutcome, characterErr = s.screenCharacters(ctx, owner, snap, rates)
	}
	courseCfg := s.cfg
	courseCfg.MaxCostNanos -= characterOutcome.CostNanos
	if s.screen != nil && rateErr == nil && characterErr == nil && characterOutcome.Verdict == VerdictPass && courseCfg.MaxCostNanos > 0 {
		callCtx, cancel := context.WithTimeout(ctx, time.Duration(s.cfg.TimeoutMs)*time.Millisecond)
		resp, callErr = s.screen.ScreenCourse(callCtx, &pb.ScreenCourseRequest{SampleJson: sample, SampledLessons: boundedUint32(n), Limits: &pb.UsageLimits{
			InputTokens: s.cfg.MaxInputTokens, OutputTokens: s.cfg.MaxOutputTokens, TimeoutMs: s.cfg.TimeoutMs, MaxAttempts: s.cfg.MaxAttempts,
			MaxCostNanos: boundedUint64(courseCfg.MaxCostNanos), InputNanos: rates.Input, OutputNanos: rates.Output, CacheWriteNanos: rates.CacheWrite, CacheReadNanos: rates.CacheRead,
			DeadlineUnixMs: publicationDeadline(ctx),
		}})
		cancel()
	} else {
		callErr = rateErr
	}
	out := Decide(findings, resp, callErr, courseCfg, rates)
	if characterErr != nil || characterOutcome.Verdict != VerdictPass {
		out = characterOutcome
		if characterErr != nil {
			out.Verdict = VerdictPending
		}
	} else {
		out.CostNanos += characterOutcome.CostNanos
	}
	sampled := 0
	if out.Verdict != VerdictPending {
		sampled = n
	}
	tx, err := s.pool.Begin(ctx)
	if err == nil {
		defer func() { _ = tx.Rollback(ctx) }()
		codes := out.ReasonCodes
		if codes == nil {
			codes = []string{}
		}
		if _, err = tx.Exec(ctx, `UPDATE publication_drafts SET verdict=$2,reason_codes=$3,sampled_lessons=$4,screened_at=now() WHERE id=$1`, draftID, out.Verdict, codes, sampled); err == nil {
			_, err = tx.Exec(ctx, `INSERT INTO publication_screenings(draft_id,owner_id,verdict,reason_codes,policy_version,attempts,fallback_used,cost_nanos) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
				draftID, owner, out.Verdict, codes, PolicyVersion, out.Attempts, out.FallbackUsed, out.CostNanos)
		}
		if err == nil {
			err = s.enqueueHeld(ctx, tx, draftID, out.Verdict)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
	}
	if err != nil {
		slog.ErrorContext(ctx, "publication screening not recorded", "error", err)
		return
	}
	s.emit(owner, "course_screening_completed", map[string]any{"verdict": out.Verdict, "lessons_sampled": sampled, "finding_count": len(findings), "fallback_used": out.FallbackUsed})
	if resp != nil {
		for _, a := range resp.Attempts {
			if a == nil {
				continue
			}
			s.emit(owner, "$ai_generation", analytics.WithLLMTransport(map[string]any{"feature": "course_screen", "provider": a.Provider, "model": a.Model, "input_tokens": a.InputTokens, "output_tokens": a.OutputTokens,
				"cache_write_tokens": a.CacheWriteTokens, "cache_read_tokens": a.CacheReadTokens, "attempt": a.Attempt, "latency_ms": a.LatencyMs, "succeeded": a.Delivered,
				"usage_available": !a.UsageUnavailable, "fallback_used": a.FallbackUsed, "error_code": a.ErrorCode, "provider_cost_nanos": attemptCost(a, rates)}, a.GetLlmTransport()))
		}
	}
}

func (s *Service) emit(owner, event string, props map[string]any) {
	if s.events == nil {
		return
	}
	props["source"] = "api"
	props["platform"], props["app_version"] = "web", "0.1.0"
	if err := s.events.Capture(owner, event, props); err != nil {
		slog.Error("sharing analytics delivery failed", "error", err)
	}
}

// Get returns an owner's draft; every other caller gets ErrUnavailable.
func (s *Service) Get(ctx context.Context, owner, courseID, draftID string) (Draft, error) {
	if !validID(owner) || !validID(courseID) || !validID(draftID) {
		return Draft{}, ErrUnavailable
	}
	var d Draft
	var snap, findings []byte
	err := s.pool.QueryRow(ctx, `SELECT d.id::text,d.course_id::text,d.number,d.content_hash,d.verdict,d.reason_codes,d.snapshot,d.findings,d.lesson_count,d.sampled_lessons,d.created_at,d.changelog,
  d.verdict='pass' AND d.number=(SELECT max(p.number) FROM publication_drafts p WHERE p.course_id=d.course_id AND p.verdict='pass')
FROM publication_drafts d JOIN courses c ON c.id=d.course_id WHERE d.id=$1 AND d.course_id=$2 AND c.learner_id=$3 AND d.owner_id=$3 AND c.deleted_at IS NULL`, draftID, courseID, owner).
		Scan(&d.ID, &d.CourseID, &d.Number, &d.ContentHash, &d.Verdict, &d.ReasonCodes, &snap, &findings, &d.LessonCount, &d.SampledLessons, &d.CreatedAt, &d.Changelog, &d.Live)
	if errors.Is(err, pgx.ErrNoRows) {
		return Draft{}, ErrUnavailable
	}
	if err != nil {
		return Draft{}, err
	}
	var st Snapshot
	if err = json.Unmarshal(snap, &st); err != nil {
		return Draft{}, err
	}
	d.Outline = []OutlineUnit{}
	for _, u := range st.Units {
		ou := OutlineUnit{Title: u.Title, Lessons: []OutlineLesson{}}
		for _, l := range u.Lessons {
			ou.Lessons = append(ou.Lessons, OutlineLesson{Title: l.Title})
		}
		d.Outline = append(d.Outline, ou)
	}
	d.Findings = []Finding{}
	if err = json.Unmarshal(findings, &d.Findings); err != nil {
		return Draft{}, err
	}
	if d.Findings == nil { // stored null must still be a JSON array for clients
		d.Findings = []Finding{}
	}
	if d.ReasonCodes == nil {
		d.ReasonCodes = []string{}
	}
	d.NarrationIncl = s.cfg.IncludeNarration
	return d, nil
}

// Rescreen retries a draft that is still pending_screening; any other draft is returned as is.
func (s *Service) Rescreen(ctx context.Context, owner, courseID, draftID string) (Draft, error) {
	d, err := s.Get(ctx, owner, courseID, draftID)
	if err != nil || d.Verdict != VerdictPending {
		return d, err
	}
	var raw []byte
	if err = s.pool.QueryRow(ctx, `SELECT snapshot FROM publication_drafts WHERE id=$1`, draftID).Scan(&raw); err != nil {
		return Draft{}, err
	}
	var snap Snapshot
	if err = json.Unmarshal(raw, &snap); err != nil {
		return Draft{}, err
	}
	s.runScreen(ctx, owner, draftID, snap, d.Findings)
	got, err := s.Get(ctx, owner, courseID, draftID)
	if err == nil && got.Verdict == VerdictPass {
		s.followLatestPass(ctx, courseID)
		var live bool
		if s.pool.QueryRow(ctx, `SELECT visibility<>'private' FROM courses WHERE id=$1`, courseID).Scan(&live) == nil && live {
			s.emitCharacterPublication(ctx, owner, draftID)
		}
	}
	return got, err
}

// GenerateToken generates a 20-byte (160-bit) cryptographically random share token,
// encoded as base64url (no padding). The token is returned to the caller once and
// never persisted — only its SHA-256 hex hash is stored.
func GenerateToken() (string, error) {
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// HashToken returns the SHA-256 hex of the plaintext token for safe storage.
func HashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

// PublishLink publishes a Course with visibility=link and returns the opaque share token.
// Only the owner, an adult (by config), and a draft with verdict=pass can publish.
func (s *Service) PublishLink(ctx context.Context, owner, courseID string) (string, error) {
	if !validID(owner) || !validID(courseID) {
		return "", ErrUnavailable
	}
	adult := false
	var err error
	if s.age != nil {
		if adult, err = s.age.MeetsMinAge(ctx, owner, s.cfg.MinPublisherAge); err != nil {
			return "", err
		}
	}
	if !adult {
		return "", ErrAdultRequired
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = owns(ctx, tx, owner, courseID); err != nil {
		return "", err
	}
	if err = s.moderated(ctx, tx, owner, courseID); err != nil {
		return "", err
	}
	// Require the latest draft to have verdict=pass.
	var verdict string
	if err = tx.QueryRow(ctx, `SELECT verdict FROM publication_drafts WHERE course_id=$1 ORDER BY number DESC LIMIT 1`, courseID).Scan(&verdict); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrPublishNotAllowed
		}
		return "", err
	}
	if verdict != VerdictPass {
		return "", ErrPublishNotAllowed
	}
	if err = s.characterRelease(ctx, tx, courseID); err != nil {
		return "", err
	}

	token, err := GenerateToken()
	if err != nil {
		return "", err
	}
	hash := HashToken(token)

	// Revoke any existing active link first (rotate semantics).
	if _, err = tx.Exec(ctx, `UPDATE publication_links SET revoked_at=now() WHERE course_id=$1 AND revoked_at IS NULL`, courseID); err != nil {
		return "", err
	}

	// Record the new link (hash only).
	if _, err = tx.Exec(ctx, `INSERT INTO publication_links(course_id,token_hash) VALUES($1,$2)`, courseID, hash); err != nil {
		return "", err
	}

	// Get old visibility for event.
	var oldVis string
	if err = tx.QueryRow(ctx, `SELECT visibility FROM courses WHERE id=$1`, courseID).Scan(&oldVis); err != nil {
		return "", err
	}
	// Set visibility to link; a Marketplace listing stays public.
	if _, err = tx.Exec(ctx, `UPDATE courses SET visibility = CASE WHEN visibility='public' THEN 'public'::course_visibility ELSE 'link'::course_visibility END WHERE id=$1`, courseID); err != nil {
		return "", err
	}

	if err = tx.Commit(ctx); err != nil {
		return "", err
	}

	// Analytics: visibility_changed + course_published (only when visibility actually changes) + share_link_created.
	if oldVis != "link" && oldVis != "public" {
		s.emit(owner, "course_visibility_changed", map[string]any{"course_id": courseID, "from": oldVis, "to": "link"})
		if d, gerr := s.latestPassDraft(ctx, courseID); gerr == nil {
			s.emit(owner, "course_published", map[string]any{"course_id": courseID, "version": d.Number, "visibility": "link", "lesson_count": d.LessonCount})
		}
	}
	s.emit(owner, "share_link_created", map[string]any{"course_id": courseID})
	if d, e := s.latestPassDraft(ctx, courseID); e == nil {
		s.emitCharacterPublication(ctx, owner, d.ID)
	}

	return token, nil
}

// latestPassDraft returns the latest pass draft for a course (best-effort for analytics).
func (s *Service) latestPassDraft(ctx context.Context, courseID string) (Draft, error) {
	var d Draft
	err := s.pool.QueryRow(ctx, `SELECT id::text,course_id::text,number,content_hash,verdict,reason_codes,lesson_count,sampled_lessons,created_at FROM publication_drafts WHERE course_id=$1 AND verdict='pass' ORDER BY number DESC LIMIT 1`, courseID).
		Scan(&d.ID, &d.CourseID, &d.Number, &d.ContentHash, &d.Verdict, &d.ReasonCodes, &d.LessonCount, &d.SampledLessons, &d.CreatedAt)
	return d, err
}

// RevokeLink sets revoked_at on the active link, sets visibility back to private,
// and emits share_link_revoked.
func (s *Service) RevokeLink(ctx context.Context, owner, courseID string) error {
	if !validID(owner) || !validID(courseID) {
		return ErrUnavailable
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = owns(ctx, tx, owner, courseID); err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `UPDATE publication_links SET revoked_at=now() WHERE course_id=$1 AND revoked_at IS NULL`, courseID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrLinkNotFound
	}
	// Revoking the link never unlists a Marketplace course: that is DelistCourse.
	if _, err = tx.Exec(ctx, `UPDATE courses SET visibility = CASE WHEN EXISTS (SELECT 1 FROM marketplace_listings WHERE course_id=$1 AND delisted_at IS NULL) THEN 'public'::course_visibility ELSE 'private'::course_visibility END WHERE id=$1`, courseID); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	s.emit(owner, "share_link_revoked", map[string]any{"course_id": courseID})
	return nil
}

// RotateLink atomically revokes the old link and creates a new one, returning the new token.
func (s *Service) RotateLink(ctx context.Context, owner, courseID string) (string, error) {
	if !validID(owner) || !validID(courseID) {
		return "", ErrUnavailable
	}
	adult := false
	var err error
	if s.age != nil {
		if adult, err = s.age.MeetsMinAge(ctx, owner, s.cfg.MinPublisherAge); err != nil {
			return "", err
		}
	}
	if !adult {
		return "", ErrAdultRequired
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = owns(ctx, tx, owner, courseID); err != nil {
		return "", err
	}
	// Must have an active link to rotate.
	var cnt int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM publication_links WHERE course_id=$1 AND revoked_at IS NULL`, courseID).Scan(&cnt); err != nil {
		return "", err
	}
	if cnt == 0 {
		return "", ErrLinkNotFound
	}
	token, err := GenerateToken()
	if err != nil {
		return "", err
	}
	hash := HashToken(token)
	// Revoke old, insert new.
	if _, err = tx.Exec(ctx, `UPDATE publication_links SET revoked_at=now() WHERE course_id=$1 AND revoked_at IS NULL`, courseID); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO publication_links(course_id,token_hash) VALUES($1,$2)`, courseID, hash); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	s.emit(owner, "share_link_revoked", map[string]any{"course_id": courseID})
	s.emit(owner, "share_link_created", map[string]any{"course_id": courseID})
	return token, nil
}

// GetPreview resolves a share token to the allowlisted public preview payload.
// viewerID may be "" for anonymous visitors. If the viewer is in a block relationship
// with the owner, ErrLinkNotFound is returned (social contract, neutral 404).
func (s *Service) GetPreview(ctx context.Context, token, viewerID string) (PreviewPayload, error) {
	if token == "" {
		return PreviewPayload{}, ErrLinkNotFound
	}
	hash := HashToken(token)
	// Look up the active link.
	var courseID, ownerID string
	err := s.pool.QueryRow(ctx, `SELECT pl.course_id::text, c.learner_id::text
		FROM publication_links pl
		JOIN courses c ON c.id=pl.course_id
		WHERE pl.token_hash=$1 AND pl.revoked_at IS NULL AND c.deleted_at IS NULL`, hash).
		Scan(&courseID, &ownerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return PreviewPayload{}, ErrLinkNotFound
	}
	if err != nil {
		return PreviewPayload{}, err
	}
	// Block check: if signed-in viewer is in a block relationship with the owner, return neutral 404.
	if viewerID != "" && validID(viewerID) {
		blocked, berr := social.BlockedEitherWay(ctx, s.pool, viewerID, ownerID)
		if berr != nil || blocked {
			return PreviewPayload{}, ErrLinkNotFound
		}
	}
	// Load the latest pass draft snapshot.
	var snapRaw []byte
	var draft Draft
	err = s.pool.QueryRow(ctx, `SELECT d.id::text, d.course_id::text, d.number, d.content_hash, d.lesson_count, d.sampled_lessons, d.created_at, d.snapshot
		FROM publication_drafts d
		WHERE d.course_id=$1 AND d.verdict='pass'
		ORDER BY d.number DESC LIMIT 1`, courseID).
		Scan(&draft.ID, &draft.CourseID, &draft.Number, &draft.ContentHash, &draft.LessonCount, &draft.SampledLessons, &draft.CreatedAt, &snapRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return PreviewPayload{}, ErrLinkNotFound
	}
	if err != nil {
		return PreviewPayload{}, err
	}
	var snap Snapshot
	if err = json.Unmarshal(snapRaw, &snap); err != nil {
		return PreviewPayload{}, err
	}
	// Load creator public identity.
	var creator CreatorInfo
	// A missing owner row is an anonymous creator; a database failure must not publish a blank one.
	if err = s.pool.QueryRow(ctx, `SELECT COALESCE(lu.username,''), COALESCE(l.display_name,'')
		FROM learners l
		LEFT JOIN learner_usernames lu ON lu.learner_id=l.id
		WHERE l.id=$1::uuid`, ownerID).
		Scan(&creator.Username, &creator.DisplayName); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return PreviewPayload{}, err
	}
	// Load enrollment count (aggregate only).
	var enrollmentCount int
	if err = s.pool.QueryRow(ctx, `SELECT count(*) FROM course_copies WHERE source_course_id=$1`, courseID).Scan(&enrollmentCount); err != nil {
		return PreviewPayload{}, err
	}

	payload := BuildPreviewPayload(snap, draft, creator, enrollmentCount)

	// Emit share_link_opened: has_account=true if viewerID is set.
	hasAccount := viewerID != "" && validID(viewerID)
	distinct := viewerID
	if !hasAccount {
		distinct = "00000000-0000-4000-8000-000000000011" // anonymous: aggregate under the reserved operations identity, no visitor id
	}
	s.emit(distinct, "share_link_opened", map[string]any{"course_id": courseID, "has_account": hasAccount, "surface": "web"})

	return payload, nil
}

// Publish is the E15-01 stub kept for backward compat (the E15-01 test asserts ErrVisibilityUnavailable).
// Real publishing is now PublishLink.
func (s *Service) Publish(ctx context.Context, owner, courseID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = owns(ctx, tx, owner, courseID); err != nil {
		return err
	}
	adult := false
	if s.age != nil {
		if adult, err = s.age.MeetsMinAge(ctx, owner, s.cfg.MinPublisherAge); err != nil {
			return err
		}
	}
	if !adult {
		return ErrAdultRequired
	}
	return ErrVisibilityUnavailable
}

// PurgeExpired deletes screening history past one year, reports past three and counters past 24 hours.
func (s *Service) PurgeExpired(ctx context.Context) (int64, error) {
	var n int64
	for _, table := range []string{"publication_screenings", "course_review_screenings"} {
		tag, err := s.pool.Exec(ctx, `DELETE FROM `+table+` WHERE created_at < now()-make_interval(days => $1)`, s.cfg.RetentionDays)
		if err != nil {
			return n, err
		}
		n += tag.RowsAffected()
	}
	// Reports are kept three years (configurable); submission counters only for the rolling day.
	tag, err := s.pool.Exec(ctx, `DELETE FROM content_reports WHERE created_at < now()-make_interval(days => $1)`, s.cfg.ReportRetentionDays)
	if err != nil {
		return n, err
	}
	n += tag.RowsAffected()
	moderated, err := s.purgeModeration(ctx)
	n += moderated
	if err != nil {
		return n, err
	}
	for _, table := range []string{"course_review_submissions", "content_report_submissions"} {
		if tag, err = s.pool.Exec(ctx, `DELETE FROM `+table+` WHERE created_at < now()-interval '24 hours'`); err != nil {
			return n, err
		}
		n += tag.RowsAffected()
	}
	return n, nil
}

// Maintain enforces the one-year screening retention even when no endpoint is visited.
func (s *Service) Maintain(ctx context.Context) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		if _, err := s.PurgeExpired(ctx); err != nil && ctx.Err() == nil {
			slog.ErrorContext(ctx, "publication screening purge failed", "error", err)
		}
		if s.cfg.MarketplaceEnabled {
			if err := s.RefreshStats(ctx); err != nil && ctx.Err() == nil {
				slog.ErrorContext(ctx, "marketplace stats refresh failed", "error", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// LinkState is the owner's view of a Course link. The plaintext token is shown once at
// creation and is not recoverable, so this never carries it.
type LinkState struct {
	Visibility  string     `json:"visibility"`
	Active      bool       `json:"active"`
	Version     int        `json:"version,omitempty"`
	LessonCount int        `json:"lesson_count,omitempty"`
	CreatedAt   *time.Time `json:"created_at,omitempty"`
}

// LinkStatus reports the owner's link state; every other caller gets ErrUnavailable.
func (s *Service) LinkStatus(ctx context.Context, owner, courseID string) (LinkState, error) {
	if !validID(owner) || !validID(courseID) {
		return LinkState{}, ErrUnavailable
	}
	var st LinkState
	err := s.pool.QueryRow(ctx, `SELECT c.visibility::text FROM courses c WHERE c.id=$1 AND c.learner_id=$2 AND c.deleted_at IS NULL`, courseID, owner).Scan(&st.Visibility)
	if errors.Is(err, pgx.ErrNoRows) {
		return LinkState{}, ErrUnavailable
	}
	if err != nil {
		return LinkState{}, err
	}
	var created time.Time
	err = s.pool.QueryRow(ctx, `SELECT created_at FROM publication_links WHERE course_id=$1 AND revoked_at IS NULL`, courseID).Scan(&created)
	if err == nil {
		st.Active, st.CreatedAt = true, &created
		if d, derr := s.latestPassDraft(ctx, courseID); derr == nil {
			st.Version, st.LessonCount = d.Number, d.LessonCount
		}
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return LinkState{}, err
	}
	return st, nil
}

// ErrRateLimited means a request budget is spent: the per-IP preview window or the daily enrollment cap.
var ErrRateLimited = errors.New("rate_limited")

// AllowPreview counts one anonymous preview request for an address. The counter key is a
// SHA-256 of the address and its row expires with the window, so no raw IP is stored.
func (s *Service) AllowPreview(ctx context.Context, ip string) error {
	return s.allow(ctx, "sharing-preview:"+ip)
}

// allow counts one request in the shared per-address window under its own key namespace.
func (s *Service) allow(ctx context.Context, key string) error {
	sum := sha256.Sum256([]byte(key))
	window := time.Duration(s.cfg.PreviewRateWindowSeconds) * time.Second
	var count int
	err := s.pool.QueryRow(ctx, `INSERT INTO publication_preview_limits(key_hash,count,expires_at) VALUES($1,1,now()+$2::interval)
ON CONFLICT(key_hash) DO UPDATE SET count=CASE WHEN publication_preview_limits.expires_at<=now() THEN 1 ELSE publication_preview_limits.count+1 END,
expires_at=CASE WHEN publication_preview_limits.expires_at<=now() THEN now()+$2::interval ELSE publication_preview_limits.expires_at END RETURNING count`,
		hex.EncodeToString(sum[:]), window.String()).Scan(&count)
	if err != nil {
		return err
	}
	// Opportunistic purge keeps the table bounded without a worker; a failure only delays cleanup
	// (the limiter below ignores expired rows), so it is intentionally ignored.
	_, _ = s.pool.Exec(ctx, `DELETE FROM publication_preview_limits WHERE expires_at<now()-interval '1 hour'`)
	if count > s.cfg.PreviewRateLimitPerIP {
		return ErrRateLimited
	}
	return nil
}

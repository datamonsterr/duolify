package player

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Objects reads immutable versioned application keys; never a caller supplied URL.
type Objects interface {
	Get(context.Context, string) ([]byte, error)
}

// Entitlements exposes funded subscription snapshot verification.
type Entitlements interface {
	FundedPlan(context.Context, string, time.Time) (*credits.FundedPlan, error)
}

// DownloadLessonItem projects one unlocked lesson available for course download.
type DownloadLessonItem struct {
	LessonID     string `json:"lesson_id"`
	UnitID       string `json:"unit_id"`
	Title        string `json:"title"`
	Position     int    `json:"position"`
	Status       string `json:"status"`
	Unlocked     bool   `json:"unlocked"`
	Downloadable bool   `json:"downloadable"`
	ManifestURL  string `json:"manifest_url"`
}

// CourseDownloadLibrary represents authorized course download metadata and unlocked lessons.
type CourseDownloadLibrary struct {
	CourseID string               `json:"course_id"`
	Title    string               `json:"title"`
	Entitled bool                 `json:"entitled"`
	PlanID   string               `json:"plan_id,omitempty"`
	Lessons  []DownloadLessonItem `json:"lessons"`
}

// IsPlanEntitledToDownload checks whether a funded plan entitles the learner to offline library downloads.
func IsPlanEntitledToDownload(plan *credits.FundedPlan) bool {
	if plan == nil || !plan.Active || plan.Revoked {
		return false
	}
	for _, b := range plan.Benefits {
		if strings.EqualFold(b, "Offline course library downloads") {
			return true
		}
	}
	return false
}

// ResolveDownloadItem constructs a DownloadLessonItem honestly deriving Unlocked and Downloadable.
func ResolveDownloadItem(lessonID, unitID, title string, position int, status string, hasManifest bool) DownloadLessonItem {
	unlocked := status != "locked"
	downloadable := unlocked && hasManifest
	manifestURL := ""
	if downloadable {
		manifestURL = "/v1/lessons/" + lessonID + "/manifest"
	}
	return DownloadLessonItem{
		LessonID:     lessonID,
		UnitID:       unitID,
		Title:        title,
		Position:     position,
		Status:       status,
		Unlocked:     unlocked,
		Downloadable: downloadable,
		ManifestURL:  manifestURL,
	}
}

// Options supplies storage and the trusted asset origin.
type Options struct {
	// CastSafety reapplies current moderation to immutable Casts before playback.
	CastSafety  func(context.Context, json.RawMessage) json.RawMessage
	Pool        *pgxpool.Pool
	Objects     Objects
	AssetOrigin string
	Credits     Entitlements
	// Narration serves the Learner's Retry and Restore actions for failed or missing audio (E14-02).
	Narration NarrationRecovery
	// ManifestCacheEntries bounds the in-process LRU of decoded manifests (default 256).
	ManifestCacheEntries int
	// ManifestCacheTTL bounds how long a decoded manifest is trusted before the manifest
	// object is read and validated again (default 10 minutes; negative disables the cache).
	ManifestCacheTTL time.Duration
	// InteractionCards serves KR-2 checkpoint cards (INTERACTION_CARDS_ENABLED).
	InteractionCards bool
}

// ErrNarrationNotFound hides slides that do not belong to the caller.
var ErrNarrationNotFound = errors.New("narration slide not found")

// NarrationRecovery repairs narration without charging the Learner.
type NarrationRecovery interface {
	Retry(ctx context.Context, owner, lesson, slide string) (string, error)
	Recover(ctx context.Context, owner, lesson, slide string) (string, error)
}

// Service serves enrolled lesson content without granting progress.
type Service struct {
	opts      Options
	manifests *manifestCache
}

// New creates a fail-closed player service.
func New(opts Options) *Service {
	return &Service{opts: opts, manifests: newManifestCache(opts.ManifestCacheEntries, opts.ManifestCacheTTL)}
}

func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		failure(w, 401)
		return
	}
	if s.opts.Pool == nil || s.opts.Objects == nil || !ValidOrigin(s.opts.AssetOrigin) {
		failure(w, 503)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	courseID := r.PathValue("course")
	if courseID == "" {
		courseID = r.PathValue("id")
	}
	if courseID != "" && strings.HasSuffix(r.URL.Path, "/download") {
		courseID, ok := CanonicalUUID(courseID)
		if !ok {
			failure(w, 404)
			return
		}
		s.downloadLibrary(ctx, w, r, owner, courseID)
		return
	}
	// Malformed ids share the unknown-lesson 404 and never reach a typed uuid bind.
	id, ok := CanonicalUUID(r.PathValue("lesson"))
	if !ok {
		failure(w, 404)
		return
	}
	key, version, course, title, err := s.manifestRef(ctx, owner, id)
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, 404)
		return
	}
	if err != nil {
		failure(w, 503)
		return
	}
	if !validKey(key) {
		failure(w, 503)
		return
	}
	if part := r.PathValue("part"); part != "" {
		// Narration audio and recovery need authorization only, not the manifest.
		if r.Method == http.MethodPost {
			s.narrationRecovery(ctx, w, owner, id, r.PathValue("slide"), part)
			return
		}
		s.narrationObject(ctx, w, owner, id, r.PathValue("slide"), part)
		return
	}
	// Authorization ran above on every request. The decoded manifest is learner
	// independent and cached by immutable key and version; a warm hit reads no object.
	m, err := s.manifest(ctx, key, version)
	if err != nil {
		failure(w, 503)
		return
	}
	if r.PathValue("slide") == "" && strings.HasSuffix(r.URL.Path, "/position") {
		s.position(ctx, w, r, owner, id, m)
		return
	}
	if r.PathValue("slide") == "" && strings.HasSuffix(r.URL.Path, "/sync") {
		s.sync(ctx, w, r, owner, id, m)
		return
	}
	if r.PathValue("slide") != "" {
		for _, slide := range m.Slides {
			if slide.ID != r.PathValue("slide") {
				continue
			}
			// The one place slide bytes are read and checked against the manifest digests.
			raw, assets, _, err := s.document(ctx, slide)
			if err != nil {
				failure(w, 503)
				return
			}
			respond(w, 200, map[string]any{"html": string(raw), "assets": assets})
			return
		}
		failure(w, 404)
		return
	}
	cast, segments := s.pinnedCast(ctx, owner, id)
	if s.opts.CastSafety != nil {
		cast = s.opts.CastSafety(ctx, cast)
	}
	segments = overlaySpeakerLabels(cast, segments)
	narrations := s.narrations(ctx, owner, id)
	segmentStates := s.segmentNarrations(ctx, owner, id)
	out := Manifest{Cast: cast, LessonID: id, CourseID: course, Title: title, Version: version, AssetOrigin: s.opts.AssetOrigin, Slides: make([]Slide, 0, len(m.Slides))}
	for _, slide := range m.Slides {
		explanation := slide.Explanation
		if explanation == "" {
			explanation = slide.NarrationText
		}
		slideSegments, status, reason := decorateSegments(segments[slide.ID], segmentStates[slide.ID])
		state := narrations[slide.ID]
		if status != "" {
			// Pinned speakers narrate this slide: the segments carry the audio and the slide shows their summary.
			state = narrationState{Status: status, Reason: reason}
		}
		captions := slide.NarrationText
		if state.Asset != nil {
			captions = NormalizeNarrationText(captions)
		}
		checkpoints := slide.Checkpoints
		if !s.opts.InteractionCards {
			checkpoints = withoutInteractions(checkpoints)
		}
		out.Slides = append(out.Slides, Slide{ID: slide.ID, DurationMS: slide.DurationMS, HTMLURL: "/v1/lessons/" + id + "/slides/" + slide.ID, Assets: slide.Assets, Checkpoints: checkpoints, NarrationStatus: statusOf(state), NarrationReason: state.Reason, Narration: state.Asset, NarrationText: captions, Explanation: explanation, HTMLSHA256: slide.HTMLSHA256, AssetSHA256: assetDigests(slide), Segments: slideSegments, Timeline: slide.Timeline})
	}
	if s.opts.InteractionCards {
		out.Interactions = m.Interactions
	}
	respond(w, 200, out)
}

// assetDigests projects the stored asset digests; always a non-nil object in JSON.
func assetDigests(slide ObjectSlide) map[string]string {
	out := make(map[string]string, len(slide.Assets))
	for _, ref := range slide.Assets {
		out[ref] = slide.AssetSHA256[ref]
	}
	return out
}

func (s *Service) downloadLibrary(ctx context.Context, w http.ResponseWriter, _ *http.Request, owner, courseID string) {
	if s.opts.Credits == nil {
		failure(w, 503)
		return
	}
	plan, err := s.opts.Credits.FundedPlan(ctx, owner, time.Now().UTC())
	if err != nil {
		failure(w, 503)
		return
	}

	if !IsPlanEntitledToDownload(plan) {
		respond(w, 403, map[string]string{
			"error":   "subscription_required",
			"message": "Subscription required to download offline library",
		})
		return
	}

	var courseTitle string
	err = s.opts.Pool.QueryRow(ctx, `SELECT c.title
		FROM courses c JOIN course_enrollments e ON e.course_id=c.id AND e.learner_id=$2::uuid
		WHERE c.id=$1::uuid AND c.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM course_copies bc WHERE bc.copy_course_id=c.id AND bc.blocked_at IS NOT NULL)`, courseID, owner).Scan(&courseTitle)
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, 404)
		return
	}
	if err != nil {
		failure(w, 503)
		return
	}

	rows, err := s.opts.Pool.Query(ctx, `SELECT l.id::text, u.id::text, l.title, l.position, l.status,
		EXISTS(SELECT 1 FROM lesson_manifests m WHERE m.lesson_id=l.id AND m.learner_id=$2::uuid) AS has_manifest
		FROM course_lesson_stubs l
		JOIN course_units u ON u.id=l.unit_id
		JOIN courses c ON c.id=u.course_id
		WHERE c.id=$1::uuid AND l.learner_id=$2::uuid AND u.archived_at IS NULL
		ORDER BY u.position, l.position`, courseID, owner)
	if err != nil {
		failure(w, 503)
		return
	}
	defer rows.Close()

	items := []DownloadLessonItem{}
	for rows.Next() {
		var lessonID, unitID, title, status string
		var position int
		var hasManifest bool
		if err := rows.Scan(&lessonID, &unitID, &title, &position, &status, &hasManifest); err != nil {
			failure(w, 503)
			return
		}
		items = append(items, ResolveDownloadItem(lessonID, unitID, title, position, status, hasManifest))
	}

	planID := ""
	if plan != nil {
		planID = plan.PlanID
	}

	respond(w, 200, CourseDownloadLibrary{
		CourseID: courseID,
		Title:    courseTitle,
		Entitled: true,
		PlanID:   planID,
		Lessons:  items,
	})
}

func failure(w http.ResponseWriter, status int) {
	message := "lesson unavailable"
	if status == 401 {
		message = "sign in required"
	}
	respond(w, status, map[string]string{"error": message})
}
func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// pinnedCast returns the job-pinned Cast and per-Slide dialogue stored with a
// generated Lesson. It never resolves current Characters, so edits and
// deletions affect only new jobs. Missing data yields a plain Lesson.
func (s *Service) pinnedCast(ctx context.Context, owner, lessonID string) (json.RawMessage, map[string]json.RawMessage) {
	var cast []byte
	err := s.opts.Pool.QueryRow(ctx, `SELECT c.snapshot FROM generated_lessons g JOIN lesson_cast_snapshots c ON c.course_id=g.course_id AND c.learner_id=g.learner_id AND c.lesson_key=g.manifest->>'cast_key' WHERE g.lesson_stub_id=$1::uuid AND g.learner_id=$2::uuid`, lessonID, owner).Scan(&cast)
	if err != nil {
		return nil, nil
	}
	rows, err := s.opts.Pool.Query(ctx, `SELECT slide_id,segments FROM lesson_slides WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid`, lessonID, owner)
	if err != nil {
		return nil, nil
	}
	defer rows.Close()
	segments := map[string]json.RawMessage{}
	for rows.Next() {
		var id string
		var raw []byte
		if rows.Scan(&id, &raw) == nil && string(raw) != "[]" {
			segments[id] = raw
		}
	}
	return cast, segments
}

type narrationState struct {
	Status string
	Reason string
	Asset  *NarrationAsset
}

type narrationStates map[string]narrationState

func (n narrationStates) status(slide string) string { return statusOf(n[slide]) }

func statusOf(state narrationState) string {
	if state.Status != "" {
		return state.Status
	}
	return "disabled"
}

// narrations projects per-slide narration status; a slide without a row is disabled.
func (s *Service) narrations(ctx context.Context, owner, lesson string) narrationStates {
	out := narrationStates{}
	// One row per slide: a stored (ready) voice wins over a pending one, and the Learner's chosen
	// voice wins among stored voices, so an old voice keeps playing until the new one is ready.
	rows, err := s.opts.Pool.Query(ctx, `SELECT DISTINCT ON (slide_id) slide_id,status,duration_ms,characters,failure_code FROM slide_narrations
		WHERE lesson_id=$1::uuid AND learner_id=$2::uuid AND speaker_key=''
		ORDER BY slide_id,(status='ready') DESC,(voice_key=COALESCE((SELECT narration_voice FROM learner_profiles WHERE learner_id=$2::uuid),'default')) DESC,updated_at DESC`, lesson, owner)
	if err != nil {
		return out // text and animation stay usable without audio
	}
	defer rows.Close()
	for rows.Next() {
		var slide, status, reason string
		var duration, characters int
		if rows.Scan(&slide, &status, &duration, &characters, &reason) != nil {
			continue
		}
		state := narrationState{Status: status}
		if status == "disabled" {
			state.Reason = reason
		}
		if status == "ready" {
			base := "/v1/lessons/" + lesson + "/slides/" + slide + "/narration/"
			state.Asset = &NarrationAsset{AudioURL: base + "audio", AlignmentURL: base + "alignment", DurationMS: duration, Characters: characters}
		}
		out[slide] = state
	}
	return out
}

// narrationObject serves owner-only audio or alignment bytes for a ready slide.
func (s *Service) narrationObject(ctx context.Context, w http.ResponseWriter, owner, lesson, slide, part string) {
	column, contentType := "audio_key", "audio/wav"
	if part == "alignment" {
		column, contentType = "alignment_key", "application/json"
	} else if part != "audio" {
		failure(w, 404)
		return
	}
	var key string
	err := s.opts.Pool.QueryRow(ctx, `SELECT `+column+` FROM slide_narrations WHERE lesson_id=$1::uuid AND learner_id=$2::uuid AND slide_id=$3 AND status='ready'
		ORDER BY (voice_key=COALESCE((SELECT narration_voice FROM learner_profiles WHERE learner_id=$2::uuid),'default')) DESC,updated_at DESC LIMIT 1`, lesson, owner, slide).Scan(&key)
	if errors.Is(err, pgx.ErrNoRows) {
		failure(w, 404)
		return
	}
	if err != nil || !validKey(key) {
		failure(w, 503)
		return
	}
	if part == "audio" {
		contentType = ContentTypeForKey(key)
	}
	raw, err := s.opts.Objects.Get(ctx, key)
	if err != nil || len(raw) > maxObjectBytes {
		failure(w, 503)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(200)
	_, _ = w.Write(raw)
}

// narrationRecovery runs the Learner's Retry narration or Restore narration action. Neither
// reserves or charges Credits: retries reuse the content hash and restores reuse stored versions.
func (s *Service) narrationRecovery(ctx context.Context, w http.ResponseWriter, owner, lesson, slide, action string) {
	if s.opts.Narration == nil || (action != "retry" && action != "recover") {
		failure(w, 404)
		return
	}
	var state string
	var err error
	if action == "retry" {
		state, err = s.opts.Narration.Retry(ctx, owner, lesson, slide)
	} else {
		state, err = s.opts.Narration.Recover(ctx, owner, lesson, slide)
	}
	if errors.Is(err, ErrNarrationNotFound) {
		failure(w, 404)
		return
	}
	if err != nil {
		failure(w, 503)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(200)
	_ = json.NewEncoder(w).Encode(map[string]string{"state": state})
}

// PlayableConditions is the shared playback authorization predicate over the aliases l (lesson
// stub), c (course) and an enrollment join: the Lesson is unlocked and its course is neither
// deleted nor a moderation-blocked copy. Anything paid or served per Lesson reuses it.
const PlayableConditions = `l.status<>'locked' AND c.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM course_copies bc WHERE bc.copy_course_id=c.id AND bc.blocked_at IS NOT NULL)`

// manifestRef authorizes a Lesson for its owner and returns its manifest object reference.
// A generated Lesson without a manifest is published on first access. pgx.ErrNoRows means no access.
func (s *Service) manifestRef(ctx context.Context, owner, id string) (key string, version int, course, title string, err error) {
	lookup := func() error {
		return s.opts.Pool.QueryRow(ctx, `SELECT m.manifest_key,m.version,c.id::text,l.title
 FROM lesson_manifests m JOIN course_lesson_stubs l ON l.id=m.lesson_id
 JOIN course_units u ON u.id=l.unit_id JOIN courses c ON c.id=u.course_id
 JOIN course_enrollments e ON e.course_id=c.id AND e.learner_id=$2::uuid
 WHERE m.lesson_id=$1::uuid AND m.learner_id=$2::uuid AND l.learner_id=m.learner_id AND `+PlayableConditions, id, owner).Scan(&key, &version, &course, &title)
	}
	err = lookup()
	if errors.Is(err, pgx.ErrNoRows) {
		if err = s.MaterializeGenerated(ctx, owner, id); err == nil {
			err = lookup()
		}
	}
	return
}

// ErrSlideNotFound reports a Slide index beyond the Lesson.
var ErrSlideNotFound = errors.New("slide not found")

// SlideAt returns one Slide of a Lesson the owner may play, with its server-side regions, for
// grounding tutor questions. pgx.ErrNoRows means the Lesson is not available to the owner.
func (s *Service) SlideAt(ctx context.Context, owner, lesson string, index int) (ObjectSlide, error) {
	id, ok := CanonicalUUID(lesson)
	if !ok {
		return ObjectSlide{}, pgx.ErrNoRows
	}
	if s.opts.Pool == nil || s.opts.Objects == nil || !ValidOrigin(s.opts.AssetOrigin) {
		return ObjectSlide{}, errors.New("player storage unavailable")
	}
	key, version, _, _, err := s.manifestRef(ctx, owner, id)
	if err != nil {
		return ObjectSlide{}, err
	}
	if !validKey(key) {
		return ObjectSlide{}, errInvalid
	}
	m, err := s.manifest(ctx, key, version)
	if err != nil {
		return ObjectSlide{}, err
	}
	if index < 0 || index >= len(m.Slides) {
		return ObjectSlide{}, ErrSlideNotFound
	}
	return m.Slides[index], nil
}

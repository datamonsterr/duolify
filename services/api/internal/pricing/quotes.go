package pricing

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/store/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ModelRate stores integer USD nanodollars per token, including cache classes.
type ModelRate struct {
	Provider   string `json:"provider"`
	Model      string `json:"model"`
	ContextMax int64  `json:"context_max"`
	Input      int64  `json:"input"`
	Output     int64  `json:"output"`
	CacheWrite int64  `json:"cache_write"`
	CacheRead  int64  `json:"cache_read"`
}

// AudioModelRate pins the preferred and worst paid endpoint rates for one routed model.
type AudioModelRate struct {
	USDNanosPerCharacter    int64 `json:"usd_nanos_per_character"`
	MaxUSDNanosPerCharacter int64 `json:"max_usd_nanos_per_character"`
}

func (r AudioModelRate) valid() bool {
	return r.USDNanosPerCharacter > 0 && r.MaxUSDNanosPerCharacter >= r.USDNanosPerCharacter && r.MaxUSDNanosPerCharacter <= 1_000_000_000
}

// QuotePolicy is immutable Pricing config data owned by its version.
type QuotePolicy struct {
	FreeConcurrency           int64                     `json:"free_concurrency"`
	MaxAttempts               int64                     `json:"max_attempts"`
	FallbackModels            map[string]string         `json:"fallback_models"`
	TTLSeconds                int64                     `json:"ttl_seconds"`
	USDNanosPerCredit         int64                     `json:"usd_nanos_per_credit"`
	AudioUSDNanosPerCharacter int64                     `json:"audio_usd_nanos_per_character"`
	AudioModel                string                    `json:"audio_model"`
	OpenRouterAudioRates      map[string]AudioModelRate `json:"openrouter_audio_rates,omitempty"`
	Voices                    []string                  `json:"voices"`
	ActionModels              map[string]string         `json:"action_models"`
	// ProviderActionModels optionally maps an LLM provider (LLM_PROVIDER) to its own action -> model key
	// route; see ForProvider. Absent in versions that predate provider routes.
	ProviderActionModels map[string]map[string]string `json:"provider_action_models,omitempty"`
	Models               map[string]ModelRate         `json:"models"`
}

// AudioRate returns the authorized model's worst endpoint rate, or zero for an unquoted route.
func (p QuotePolicy) AudioRate(provider, model string) int64 {
	if provider == "elevenlabs" && model == p.AudioModel {
		return p.AudioUSDNanosPerCharacter
	}
	if provider == "openrouter" {
		if rate := p.OpenRouterAudioRates[model]; rate.valid() {
			return rate.MaxUSDNanosPerCharacter
		}
	}
	return 0
}

// AudioAttemptLimit preserves historical quote limits. The new route authorizes two
// distinct OpenRouter models plus one ElevenLabs attempt within the same deadline.
func (q Quote) AudioAttemptLimit() int64 {
	if q.Action == "narration" && len(q.Policy.OpenRouterAudioRates) > 0 {
		return 3
	}
	return q.Bounds["max_attempts"]
}

// AudioCostEnvelopePerCharacter covers the more expensive of an ElevenLabs-only run
// with its retry or the whole OpenRouter fallback chain ending with one ElevenLabs call.
func (q Quote) AudioCostEnvelopePerCharacter() int64 {
	elevenLabs, attempts := q.Policy.AudioUSDNanosPerCharacter, q.Bounds["max_attempts"]
	if elevenLabs < 0 || attempts < 0 || attempts > 0 && elevenLabs > math.MaxInt64/attempts {
		return -1
	}
	base := elevenLabs * attempts
	if q.Action != "narration" || len(q.Policy.OpenRouterAudioRates) == 0 {
		return base
	}
	fallback := elevenLabs
	for _, model := range []string{"hexgrad/kokoro-82m", "microsoft/mai-voice-2.1-flash"} {
		rate := q.Policy.AudioRate("openrouter", model)
		if rate > math.MaxInt64-fallback {
			return -1
		}
		fallback += rate
	}
	return max(base, fallback)
}

// Fallbacks returns the rates of the ordered fallback chain behind the model key, nearest first.
// A key without a configured rate ends the chain, and a cycle never repeats a key.
func (p QuotePolicy) Fallbacks(key string) []ModelRate {
	var route []ModelRate
	seen := map[string]bool{key: true}
	for next := p.FallbackModels[key]; next != "" && !seen[next]; next = p.FallbackModels[next] {
		seen[next] = true
		rate, ok := p.Models[next]
		if !ok {
			break
		}
		route = append(route, rate)
	}
	return route
}

// QuoteInput contains counts and allowlisted identifiers, never learner text.
type QuoteInput struct {
	CourseID        string `json:"course_id,omitempty"`
	OutlineDraftID  string `json:"outline_draft_id,omitempty"`
	OutlineRevision int64  `json:"outline_revision,omitempty"`
	RequestHash     string `json:"request_hash,omitempty"`
	BriefRevision   string `json:"brief_revision,omitempty"`
	Action          string `json:"action"`
	Model           string `json:"model,omitempty"`
	// LessonLength is resolved by the API from the Course for lesson_content; callers never set it.
	LessonLength  string `json:"lesson_length,omitempty"`
	Voice         string `json:"voice,omitempty"`
	InputTokens   int64  `json:"input_tokens,omitempty"`
	OutputTokens  int64  `json:"output_tokens,omitempty"`
	ContextTokens int64  `json:"context_tokens,omitempty"`
	// LargeContext records the Learner's explicit approval of a tutor context above the standard
	// cached-context bound; the input bound then follows the quoted context, never more than prompt_tokens.
	LargeContext        bool  `json:"large_context,omitempty"`
	NarrationCharacters int64 `json:"narration_characters,omitempty"`
	// BuilderApproval binds a creation-priced quote to one Course builder approval snapshot (CB15).
	// Only the server can set it: Create refuses it from a client.
	BuilderApproval *BuilderApprovalBinding `json:"builder_approval,omitempty"`
}

// BuilderApprovalBinding is the saved plan revision and the explicitly chosen immutable preview
// version an approval quote was priced for. It carries identifiers only, never a price.
type BuilderApprovalBinding struct {
	SessionID    string `json:"session_id"`
	PlanID       string `json:"plan_id"`
	PlanRevision int64  `json:"plan_revision"`
	VersionID    string `json:"version_id"`
}

// Quote is an authoritative component ceiling; accepting it does not reserve funds.
type Quote struct {
	ID                   string           `json:"id"`
	PricingVersion       string           `json:"pricing_version"`
	Action               string           `json:"action"`
	Currency             string           `json:"currency"`
	ContentMinimum       int64            `json:"content_minimum"`
	ContentCeiling       int64            `json:"content_ceiling"`
	AudioCeiling         int64            `json:"audio_ceiling"`
	DailyFreeEligible    bool             `json:"daily_free_eligible"`
	Input                QuoteInput       `json:"input"`
	Bounds               map[string]int64 `json:"bounds"`
	Rate                 ModelRate        `json:"rate"`
	Policy               QuotePolicy      `json:"policy"`
	NarrationNumerator   int64            `json:"narration_numerator"`
	NarrationDenominator int64            `json:"narration_denominator"`
	CreatedAt            time.Time        `json:"created_at"`
	ExpiresAt            time.Time        `json:"expires_at"`
	Accepted             bool             `json:"accepted"`
	Expired              bool             `json:"expired"`
}

// AllowsOutlineClarifications reports whether the issued quote budgeted optional answers.
func (q Quote) AllowsOutlineClarifications() bool {
	return q.Action == "outline" && q.Bounds[outlineClarificationBudget] > 0
}

// WorstRate holds, per token class, the dearest rate among the quoted model and its fallbacks.
func (q Quote) WorstRate() ModelRate {
	worst := q.Rate
	for _, f := range q.Policy.Fallbacks(q.Input.Model) {
		worst.Input, worst.Output = max(worst.Input, f.Input), max(worst.Output, f.Output)
		worst.CacheWrite, worst.CacheRead = max(worst.CacheWrite, f.CacheWrite), max(worst.CacheRead, f.CacheRead)
	}
	return worst
}

var errQuote = errors.New("quote unavailable: invalid action, bounds or missing rate")

// ErrQuoteUnavailable lets callers tell an unquotable request (stale binding, invalid action) from an outage.
var ErrQuoteUnavailable = errQuote

// IsInvalidQuote identifies a persisted quote snapshot that cannot be decoded or validated.
func IsInvalidQuote(err error) bool { return errors.Is(err, errQuote) }

// CalculateQuote rounds the aggregate narration amount once, using integers only.
func CalculateQuote(c Config, p QuotePolicy, in QuoteInput, now time.Time) (Quote, error) {
	q := Quote{PricingVersion: c.Version, Action: in.Action, Currency: c.Currency, Input: in, Policy: p, CreatedAt: now, Bounds: map[string]int64{}}
	action, ok := c.Actions[in.Action]
	if !ok || in.InputTokens < 0 || in.OutputTokens < 0 || in.ContextTokens < 0 || in.NarrationCharacters < 0 || p.TTLSeconds <= 0 || p.TTLSeconds > 86400 || p.USDNanosPerCredit <= 0 {
		return q, errQuote
	}
	var limits map[string]json.RawMessage
	if json.Unmarshal(c.Limits, &limits) != nil {
		return q, errQuote
	}
	key := in.Action
	if key == "narration" {
		key = "lesson_content"
	}
	if key == "tutor_short" || key == "tutor_long" {
		key = "tutor"
	}
	if key != "cached_replay" && json.Unmarshal(limits[key], &q.Bounds) != nil {
		if key == "setup_chat" {
			q.Bounds = map[string]int64{"input_tokens": 2000, "output_tokens": 1000}
		} else {
			return q, errQuote
		}
	}
	maxInput, maxOutput := q.Bounds["input_tokens"], q.Bounds["output_tokens"]
	if key == "tutor" {
		class := "short"
		if in.Action == "tutor_long" {
			class = "long"
		}
		maxInput, maxOutput = q.Bounds[class+"_input_tokens"], q.Bounds[class+"_output_tokens"]
		if in.ContextTokens > q.Bounds["prompt_tokens"]-in.InputTokens || (in.ContextTokens > q.Bounds["cached_context_tokens"] && !in.LargeContext) {
			return q, errQuote
		}
	} else if in.ContextTokens > 0 || in.LargeContext {
		return q, errQuote
	}
	q.Bounds["input_tokens"], q.Bounds["output_tokens"] = maxInput, maxOutput
	if key == "tutor" {
		q.Bounds["input_tokens"] += q.Bounds["cached_context_tokens"]
		if in.LargeContext {
			q.Bounds["input_tokens"] = maxInput + max(q.Bounds["cached_context_tokens"], in.ContextTokens)
		}
	}
	if in.InputTokens > maxInput || in.OutputTokens > maxOutput {
		return q, errQuote
	}
	if in.Action == "cached_replay" && in.Model != "" {
		return q, errQuote
	}
	if in.Action == "narration" {
		if in.InputTokens != 0 || in.OutputTokens != 0 || (in.Model != "" && in.Model != p.AudioModel) {
			return q, errQuote
		}
		in.Model = p.AudioModel
	}
	if in.Model == "" {
		in.Model = p.ActionModels[in.Action]
		if in.Model == "" && (in.Action == "setup_chat" || in.Action == "course_brief_chat" || in.Action == "outline_chat_change") {
			in.Model = "haiku"
		}
	}
	if in.Action != "cached_replay" && in.Action != "narration" {
		rate, found := p.Models[in.Model]
		if !found || rate.Provider == "" || rate.Model == "" || rate.Input <= 0 || rate.Output <= 0 || rate.CacheWrite <= 0 || rate.CacheRead <= 0 || rate.ContextMax <= 0 || in.InputTokens > rate.ContextMax-in.ContextTokens {
			return q, errQuote
		}
		// An action may only use its evaluated, configured model bracket.
		expectedModel := p.ActionModels[in.Action]
		if expectedModel == "" && (in.Action == "setup_chat" || in.Action == "course_brief_chat" || in.Action == "outline_chat_change") {
			expectedModel = "haiku"
		}
		if in.Model != expectedModel {
			return q, errQuote
		}
		q.Rate = rate
	}
	if in.NarrationCharacters > 0 {
		if (in.Action != "lesson_content" && in.Action != "narration") || in.NarrationCharacters > q.Bounds["narration_characters"] || c.Narration.Characters <= 0 || c.Narration.Credits < 0 || c.Narration.Credits > 1000000000 || in.NarrationCharacters > 1000000000 || p.AudioModel == "" || p.AudioUSDNanosPerCharacter <= 0 {
			return q, errQuote
		}
		if in.Voice == "" && len(p.Voices) > 0 {
			in.Voice = p.Voices[0]
		}
		if !slices.Contains(p.Voices, in.Voice) {
			return q, errQuote
		}
		amount := in.NarrationCharacters * int64(c.Narration.Credits)
		q.AudioCeiling = amount / int64(c.Narration.Characters)
		if amount%int64(c.Narration.Characters) != 0 {
			q.AudioCeiling++
		}
	} else if in.Voice != "" || in.Action == "narration" {
		return q, errQuote
	}
	credits := int64(action.Credits)
	if in.LessonLength != "" {
		if in.Action != "lesson_content" || !ValidLessonLength(in.LessonLength) {
			return q, errQuote
		}
		credits = int64(c.LessonContentCredits(in.LessonLength))
	} else if in.Action == "lesson_content" {
		// A quote that names no Course is generated at the default length, so it is priced there too.
		credits = int64(c.LessonContentCredits("medium"))
	}
	q.ContentCeiling = credits
	q.ContentMinimum = credits
	if in.Action == "narration" {
		q.ContentCeiling = 0
	}
	var operational struct {
		Job           float64 `json:"generation_usd_per_request"`
		ProtectedCost float64 `json:"protected_cost_ceiling_usd_per_credit"`
		Free          float64 `json:"free_learner_usd_per_local_day"`
		Paid          float64 `json:"paid_learner_usd_per_local_day"`
		Platform      float64 `json:"platform_usd_per_day"`
		Deadline      int64   `json:"generation_deadline_seconds"`
		ChatDeadline  int64   `json:"tutor_note_deadline_seconds"`
		AudioDeadline int64   `json:"tts_deadline_seconds"`
		Concurrency   int64   `json:"free_concurrent_generation"`
	}
	if json.Unmarshal(c.Limits, &operational) != nil {
		return q, errQuote
	}
	switch in.Action {
	case "outline":
		allowance := outlineClarificationAllowance(p, maxInput, maxOutput, credits, operational.ProtectedCost, operational.Job)
		delete(q.Bounds, outlineClarificationBudget)
		if allowance > 0 {
			q.Bounds["input_tokens"] += allowance
			q.Bounds[outlineClarificationBudget] = allowance
		}
	case "preview":
		// Preview generates the questions before the learner can review an outline.
		// Carry the active outline route's allowance as quote metadata so clients can
		// hide questions when a later outline request cannot carry their answers.
		var outline struct {
			InputTokens  int64 `json:"input_tokens"`
			OutputTokens int64 `json:"output_tokens"`
		}
		if outlineAction, ok := c.Actions["outline"]; ok && json.Unmarshal(limits["outline"], &outline) == nil {
			allowance := outlineClarificationAllowance(p, outline.InputTokens, outline.OutputTokens, int64(outlineAction.Credits), operational.ProtectedCost, operational.Job)
			if allowance > 0 {
				q.Bounds[outlineClarificationBudget] = allowance
			}
		}
	}
	q.Bounds["max_cost_nanos"] = int64(operational.Job * 1e9)
	q.Bounds["free_day_nanos"] = int64(operational.Free * 1e9)
	q.Bounds["paid_day_nanos"] = int64(operational.Paid * 1e9)
	q.Bounds["platform_day_nanos"] = int64(operational.Platform * 1e9)
	q.Bounds["concurrency"] = operational.Concurrency
	if q.Bounds["concurrency"] == 0 {
		q.Bounds["concurrency"] = p.FreeConcurrency
	}
	q.Bounds["max_attempts"] = p.MaxAttempts
	deadline := operational.Deadline
	if key == "tutor" || key == "quick_note" {
		deadline = operational.ChatDeadline
	}
	if in.Action == "narration" {
		deadline = operational.AudioDeadline
	}
	q.Bounds["timeout_ms"] = deadline * 1000
	if in.Action == "outline_chat_change" || in.Action == "character_create" || in.Action == "outline_replan" {
		var feature map[string]int64
		if json.Unmarshal(limits[key], &feature) != nil || feature["timeout_ms"] <= 0 || feature["timeout_ms"] >= q.Bounds["timeout_ms"] || feature["max_attempts"] <= 0 || feature["max_attempts"] > p.MaxAttempts || feature["max_cost_nanos"] <= 0 {
			return q, errQuote
		}
		q.Bounds["timeout_ms"] = feature["timeout_ms"]
		if in.Action == "character_create" {
			if feature["output_tokens"] > 2000 || feature["max_attempts"] > 2 || feature["timeout_ms"] > 90000 || feature["screen_input_tokens"] > 18000 || feature["screen_output_tokens"] > 200 || feature["screen_timeout_ms"] > 10000 || feature["screen_max_attempts"] > 2 {
				return q, errQuote
			}
			for _, key := range []string{"count", "day_attempts", "minute_attempts", "prompt_chars", "screen_input_tokens", "screen_output_tokens", "screen_timeout_ms", "screen_max_attempts"} {
				if feature[key] <= 0 {
					return q, errQuote
				}
				q.Bounds[key] = feature[key]
			}
		}
		q.Bounds["max_attempts"] = feature["max_attempts"]
		q.Bounds["max_cost_nanos"] = min(q.Bounds["max_cost_nanos"], feature["max_cost_nanos"])
	}
	q.Input = in
	q.Bounds["narration_characters"] = in.NarrationCharacters
	q.NarrationNumerator = int64(c.Narration.Credits)
	q.NarrationDenominator = int64(c.Narration.Characters)
	q.DailyFreeEligible = slices.Contains(c.DailyFree.EligibleActions, in.Action)
	q.ExpiresAt = now.Add(time.Duration(p.TTLSeconds) * time.Second)
	return q, nil
}

// AllowVoices returns a copy of the policy whose voice allowlist also holds the approved voices.
// The stored policy is immutable; the quote snapshot records the merged list it was priced under.
func AllowVoices(p QuotePolicy, approved []string) QuotePolicy {
	p.Voices = slices.Clone(p.Voices)
	for _, voice := range approved {
		if !slices.Contains(p.Voices, voice) {
			p.Voices = append(p.Voices, voice)
		}
	}
	return p
}

// Quotes persists original terms and consent independently of wallet operations.
type Quotes struct {
	pool                *pgxpool.Pool
	env                 string
	ownerID             string
	events              analytics.Events
	lessonLengthEnabled bool
	// approvedVoices extends the version's voice allowlist with the approved voice config (E14-06).
	approvedVoices []string
}

// WithEvents adds the consent-aware analytics boundary to quote acceptance.
func (s *Quotes) WithEvents(events analytics.Events) *Quotes {
	c := *s
	c.events = events
	return &c
}

// WithApprovedVoices returns a quote service that also accepts the approved narration voices.
func (s *Quotes) WithApprovedVoices(voices []string) *Quotes {
	c := *s
	c.approvedVoices = voices
	return &c
}

// WithLessonLengthEnabled controls whether new lesson quotes and estimates use a Course length or medium.
func (s *Quotes) WithLessonLengthEnabled(enabled bool) *Quotes {
	c := *s
	c.lessonLengthEnabled = enabled
	return &c
}

// NewQuotes constructs the database-backed quote service.
func NewQuotes(pool *pgxpool.Pool) *Quotes {
	return &Quotes{
		pool:                pool,
		env:                 os.Getenv("DUOLIFY_ENV"),
		ownerID:             os.Getenv("PRICING_OWNER_ID"),
		lessonLengthEnabled: true,
	}
}

// SetEnvironment configures the deployment environment for decision gate checks.
func (s *Quotes) SetEnvironment(env string) {
	s.env = env
}

// SetOwnerID configures the pricing owner ID for decision gate checks.
func (s *Quotes) SetOwnerID(ownerID string) {
	s.ownerID = ownerID
}

// Create resolves database time and snapshots the active version.
func (s *Quotes) Create(ctx context.Context, owner string, in QuoteInput) (Quote, error) {
	if in.BuilderApproval != nil {
		return Quote{}, errQuote
	}
	return s.createVersion(ctx, owner, in, "")
}

// CreateBuilderApproval prices one Course builder approval at the existing creation reservation
// price (the active configuration's `outline` action; no caller supplies a number). The quote is
// immutable and records the plan revision and preview version it was made for. It refuses an
// approved session, a plan that is no longer current and a version of another plan.
func (s *Quotes) CreateBuilderApproval(ctx context.Context, owner string, binding BuilderApprovalBinding) (Quote, error) {
	return s.createVersion(ctx, owner, QuoteInput{Action: "outline", BuilderApproval: &binding}, "")
}

// CreateDevelopmentOutline quotes only the explicitly unapproved development action.
// The caller must gate this server-only path by the deployment environment.
func (s *Quotes) CreateDevelopmentOutline(ctx context.Context, owner string, in QuoteInput) (Quote, error) {
	if in.Action != "outline_chat_change" {
		return Quote{}, errQuote
	}
	// Once an activated version carries the keys, resolve through it:
	if q, err := s.Create(ctx, owner, in); err == nil {
		return q, nil
	}
	// Fall back to dev version only in dev/test for environments without an activated version:
	if !IsDevOrTest(s.env) {
		return Quote{}, errQuote
	}
	var activatedEver bool
	if s.pool != nil {
		_ = s.pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM pricing_activation_events e JOIN pricing_versions v ON v.version=e.version WHERE v.config->'actions' ? 'outline_chat_change')").Scan(&activatedEver)
	}
	if activatedEver {
		return Quote{}, errQuote
	}
	return s.createVersion(ctx, owner, in, "usd-dev-outline-chat-unapproved")
}

// CreateDevelopmentCharacter uses only the explicitly UNAPPROVED proposal.
// Callers must gate this by their server-owned environment.
func (s *Quotes) CreateDevelopmentCharacter(ctx context.Context, owner string, in QuoteInput) (Quote, error) {
	if in.Action != "character_create" {
		return Quote{}, errQuote
	}
	return s.createVersion(ctx, owner, in, "usd-dev-character-create-unapproved")
}

func (s *Quotes) createVersion(ctx context.Context, owner string, in QuoteInput, version string) (Quote, error) {
	queries := db.New(s.pool)
	if in.BuilderApproval != nil {
		b := in.BuilderApproval
		var exists bool
		if in.Action != "outline" || version != "" || in.OutlineDraftID != "" || in.OutlineRevision != 0 || in.RequestHash != "" || in.CourseID != "" || in.BriefRevision != "" || b.PlanRevision < 1 || b.PlanRevision > math.MaxInt32 {
			return Quote{}, errQuote
		}
		// The session must be the owner's, unapproved, in preview_ready on exactly this plan, and the
		// version one of that plan's immutable previews. Anything else is stale and never priced.
		if s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM builder_sessions s JOIN builder_preview_versions v ON v.session_id=s.id WHERE s.id=$1::uuid AND s.learner_id=$2::uuid AND s.state='preview_ready' AND s.approved_at IS NULL AND s.plan_id=$3::uuid AND s.plan_revision=$4 AND v.id=$5::uuid AND v.plan_id=$3::uuid AND v.plan_revision=$4)`,
			b.SessionID, owner, b.PlanID, b.PlanRevision, b.VersionID).Scan(&exists) != nil || !exists {
			return Quote{}, errQuote
		}
	} else if in.Action == "outline_chat_change" || in.Action == "outline" {
		var exists bool
		if len(in.RequestHash) != 64 || in.OutlineRevision < 1 || s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM outline_drafts d JOIN course_brief_revisions b ON b.id=d.brief_revision WHERE d.id=$1::uuid AND d.learner_id=$2::uuid AND d.revision=$3 AND b.expires_at>now())`, in.OutlineDraftID, owner, in.OutlineRevision).Scan(&exists) != nil || !exists {
			return Quote{}, errQuote
		}
	} else if in.Action == "outline_replan" {
		var exists bool
		if in.OutlineDraftID != "" || len(in.RequestHash) != 64 || in.OutlineRevision < 1 || s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM courses c JOIN course_enrollments e ON e.course_id=c.id AND e.learner_id=c.learner_id WHERE c.id=$1::uuid AND c.learner_id=$2::uuid AND c.outline_version=$3 AND c.deleted_at IS NULL AND c.visibility='private' AND NOT EXISTS(SELECT 1 FROM course_copies cc WHERE cc.copy_course_id=c.id AND cc.forked_at IS NULL))`, in.CourseID, owner, in.OutlineRevision).Scan(&exists) != nil || !exists {
			return Quote{}, errQuote
		}
	} else if in.OutlineDraftID != "" || in.OutlineRevision != 0 || in.RequestHash != "" || (in.CourseID != "" && in.Action != "lesson_content") {
		return Quote{}, errQuote
	}
	// The lesson length is never client supplied: a lesson_content quote takes the Course's
	// effective length, so the quote and ledger match what the Engine is asked to generate.
	if in.LessonLength != "" {
		return Quote{}, errQuote
	}
	if in.Action == "lesson_content" {
		if in.CourseID != "" && s.pool.QueryRow(ctx, `SELECT c.lesson_length FROM courses c JOIN course_enrollments e ON e.course_id=c.id WHERE c.id=$1::uuid AND c.learner_id=$2::uuid AND e.learner_id=$2::uuid AND c.deleted_at IS NULL`, in.CourseID, owner).Scan(&in.LessonLength) != nil {
			return Quote{}, errQuote
		}
		if !s.lessonLengthEnabled {
			in.LessonLength = "medium"
		}
	}
	if in.BriefRevision != "" {
		if in.Action != "preview" {
			return Quote{}, errQuote
		}
		if _, err := queries.GetCourseBrief(ctx, db.GetCourseBriefParams{ID: in.BriefRevision, LearnerID: owner}); err != nil {
			return Quote{}, errQuote
		}
	}
	row, err := queries.ActiveQuoteConfig(ctx)
	if version != "" {
		err = s.pool.QueryRow(ctx, `SELECT v.config,p.policy,now() FROM pricing_versions v JOIN pricing_quote_policies p ON p.version=v.version WHERE v.version=$1 AND NOT v.approved`, version).Scan(&row.Config, &row.Policy, &row.QuotedAt)
	}
	if err != nil {
		return Quote{}, err
	}
	c, err := Parse(row.Config)
	if err != nil {
		return Quote{}, err
	}
	if in.Action == "character_create" && version == "" {
		var reviewer string
		_ = s.pool.QueryRow(ctx, "SELECT coalesce((SELECT reviewed_by FROM pricing_drafts WHERE version=$1 AND status='approved'),'')", c.Version).Scan(&reviewer)
		if CheckCharacterCreateDecision(c, reviewer, s.ownerID) != nil {
			return Quote{}, errQuote
		}
	}
	if IsDesignChatAction(in.Action) {
		if _, ok := c.Actions[in.Action]; !ok {
			return Quote{}, errQuote
		}
		if version == "" {
			var reviewer string
			if !IsDevOrTest(s.env) {
				_ = s.pool.QueryRow(ctx, "SELECT coalesce((SELECT reviewed_by FROM pricing_drafts WHERE version=$1),'')", c.Version).Scan(&reviewer)
			}
			if err := CheckDesignChatDecision(c, s.env, reviewer, s.ownerID); err != nil {
				return Quote{}, errQuote
			}
		}
	}
	var policy QuotePolicy
	if err = json.Unmarshal(row.Policy, &policy); err != nil {
		return Quote{}, err
	}
	// Quote on the route the engine serves for LLM_PROVIDER; the snapshot keeps the resolved policy.
	policy = AllowVoices(policy, s.approvedVoices).ForProvider(LLMProvider())
	quote, err := CalculateQuote(c, policy, in, row.QuotedAt.Time)
	if err != nil {
		return Quote{}, err
	}
	raw, err := json.Marshal(quote)
	if err != nil {
		return Quote{}, err
	}
	var learner pgtype.UUID
	if err = learner.Scan(owner); err != nil {
		return Quote{}, err
	}
	quote.ID, err = queries.InsertQuote(ctx, db.InsertQuoteParams{LearnerID: learner, OwnerReference: fmt.Sprintf("%x", sha256.Sum256([]byte(owner))), PricingVersion: c.Version, Snapshot: raw, CreatedAt: pgtype.Timestamptz{Time: quote.CreatedAt, Valid: true}, ExpiresAt: pgtype.Timestamptz{Time: quote.ExpiresAt, Valid: true}})
	return quote, err
}

// Bounds returns the active configuration's bounds for an action without persisting a quote.
func (s *Quotes) Bounds(ctx context.Context, in QuoteInput) (map[string]int64, error) {
	row, err := db.New(s.pool).ActiveQuoteConfig(ctx)
	if err != nil {
		return nil, err
	}
	c, err := Parse(row.Config)
	if err != nil {
		return nil, err
	}
	var policy QuotePolicy
	if err = json.Unmarshal(row.Policy, &policy); err != nil {
		return nil, err
	}
	q, err := CalculateQuote(c, policy.ForProvider(LLMProvider()), in, row.QuotedAt.Time)
	return q.Bounds, err
}

// ActivePolicy reads the approved cost policy before provider budget admission.
func (s *Quotes) ActivePolicy(ctx context.Context) (QuotePolicy, error) {
	var p QuotePolicy
	row, err := db.New(s.pool).ActiveQuoteConfig(ctx)
	if err != nil {
		return p, err
	}
	err = json.Unmarshal(row.Policy, &p)
	return p, err
}

// LessonCredits is the per-lesson price at the active config: the content and narration ceilings a
// lesson_content quote shows for the Course lesson length (medium when empty), computed without
// persisting a quote.
func (s *Quotes) LessonCredits(ctx context.Context, lessonLength string) (int64, error) {
	if !s.lessonLengthEnabled {
		lessonLength = "medium"
	}
	if lessonLength == "" {
		lessonLength = "medium"
	}
	row, err := db.New(s.pool).ActiveQuoteConfig(ctx)
	if err != nil {
		return 0, err
	}
	c, err := Parse(row.Config)
	if err != nil {
		return 0, err
	}
	var policy QuotePolicy
	if err = json.Unmarshal(row.Policy, &policy); err != nil {
		return 0, err
	}
	var limits map[string]json.RawMessage
	var lesson map[string]int64
	if json.Unmarshal(c.Limits, &limits) == nil {
		_ = json.Unmarshal(limits["lesson_content"], &lesson)
	}
	q, err := CalculateQuote(c, AllowVoices(policy, s.approvedVoices).ForProvider(LLMProvider()), QuoteInput{Action: "lesson_content", LessonLength: lessonLength, NarrationCharacters: lesson["narration_characters"]}, row.QuotedAt.Time)
	if err != nil {
		return 0, err
	}
	return q.ContentCeiling + q.AudioCeiling, nil
}

// LessonEstimate is the Credit estimate for one Lesson. It is not a quote: nothing is stored,
// accepted or reserved.
type LessonEstimate struct {
	CourseID         string `json:"course_id,omitempty"`
	LessonLength     string `json:"lesson_length"`
	Narration        bool   `json:"narration"`
	Credits          int64  `json:"credits"`
	ContentCredits   int64  `json:"content_credits"`
	NarrationCredits int64  `json:"narration_credits"`
	PricingVersion   string `json:"pricing_version"`
}

// LessonEstimate prices one Lesson at the active Pricing config: the lesson_content price for the
// lesson length plus the narration price when narration is on. A course id supplies the length
// (the lesson length argument is used otherwise, defaulting to medium); narration overrides the
// learner's narration setting when non-nil.
func (s *Quotes) LessonEstimate(ctx context.Context, owner, courseID, length string, narration *bool) (LessonEstimate, error) {
	var out LessonEstimate
	if courseID != "" {
		if s.pool.QueryRow(ctx, `SELECT c.lesson_length FROM courses c JOIN course_enrollments e ON e.course_id=c.id WHERE c.id=$1::uuid AND c.learner_id=$2::uuid AND e.learner_id=$2::uuid AND c.deleted_at IS NULL`, courseID, owner).Scan(&length) != nil {
			return out, errQuote
		}
		out.CourseID = courseID
	}
	if !s.lessonLengthEnabled {
		length = "medium"
	}
	if length == "" {
		length = "medium"
	}
	if !ValidLessonLength(length) {
		return out, errQuote
	}
	on := true
	if narration != nil {
		on = *narration
	} else if err := s.pool.QueryRow(ctx, `SELECT narration FROM learner_profiles WHERE learner_id=$1::uuid`, owner).Scan(&on); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	} else if err != nil {
		on = true
	}
	row, err := db.New(s.pool).ActiveQuoteConfig(ctx)
	if err != nil {
		return out, err
	}
	c, err := Parse(row.Config)
	if err != nil {
		return out, err
	}
	narrationCharacters := int64(0)
	if on {
		var limits map[string]json.RawMessage
		var lesson map[string]int64
		if json.Unmarshal(c.Limits, &limits) != nil || json.Unmarshal(limits["lesson_content"], &lesson) != nil {
			return out, errQuote
		}
		narrationCharacters = lesson["narration_characters"]
	}
	var policy QuotePolicy
	if err = json.Unmarshal(row.Policy, &policy); err != nil {
		return out, err
	}
	policy = AllowVoices(policy, s.approvedVoices).ForProvider(LLMProvider())
	quote, err := CalculateQuote(c, policy, QuoteInput{Action: "lesson_content", LessonLength: length, NarrationCharacters: narrationCharacters}, row.QuotedAt.Time)
	if err != nil {
		return out, err
	}
	out.LessonLength, out.Narration, out.PricingVersion = length, on, c.Version
	out.ContentCredits, out.NarrationCredits = quote.ContentCeiling, quote.AudioCeiling
	out.Credits = quote.ContentCeiling + quote.AudioCeiling
	return out, nil
}

// Get reads original terms for the authenticated owner.
func (s *Quotes) Get(ctx context.Context, owner, id string) (Quote, error) {
	return ReadQuote(ctx, s.pool, owner, id)
}

// ReadQuote reads pinned terms through the caller's pool or transaction.
func ReadQuote(ctx context.Context, conn db.DBTX, owner, id string) (Quote, error) {
	row, err := db.New(conn).GetQuote(ctx, db.GetQuoteParams{ID: quoteUUID(id), LearnerID: quoteUUID(owner)})
	if err != nil {
		return Quote{}, err
	}
	var q Quote
	if err = json.Unmarshal(row.Snapshot, &q); err != nil {
		return q, fmt.Errorf("%w: malformed persisted quote", errQuote)
	}
	q.ID = id
	q.Accepted = row.Accepted
	q.Expired = row.Expired
	return q, nil
}

// Accept records consent only while the quote remains valid.
func (s *Quotes) Accept(ctx context.Context, owner, id string) error {
	count, err := db.New(s.pool).AcceptQuote(ctx, db.AcceptQuoteParams{ID: quoteUUID(id), LearnerID: quoteUUID(owner)})
	if err != nil {
		return err
	}
	if count == 0 {
		q, err := s.Get(ctx, owner, id)
		if err != nil || !q.Accepted || q.Expired {
			return errQuote
		}
	} else if s.events != nil {
		if q, lookupErr := s.Get(ctx, owner, id); lookupErr == nil {
			_ = s.events.Capture(owner, "action_quote_accepted", map[string]any{"source": "api", "platform": "web", "app_version": "development", "quote_id": id, "feature": q.Action, "pricing_version": q.PricingVersion})
		}
	}
	return nil
}

// ServeHTTP handles authenticated quote creation, readback and consent.
func (s *Quotes) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		http.Error(w, `{"error":"sign in required"}`, http.StatusUnauthorized)
		return
	}
	var result any
	var err error
	switch {
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/lesson-estimate"):
		var narration *bool
		if v := r.URL.Query().Get("narration"); v != "" {
			on, parseErr := strconv.ParseBool(v)
			if parseErr != nil {
				http.Error(w, `{"error":"invalid narration"}`, 400)
				return
			}
			narration = &on
		}
		result, err = s.LessonEstimate(r.Context(), owner, r.PathValue("id"), r.URL.Query().Get("lesson_length"), narration)
		if errors.Is(err, errQuote) {
			http.Error(w, `{"error":"Lesson estimate unavailable."}`, 404)
			return
		}
	case r.Method == http.MethodPost && r.URL.Path == "/v1/quotes":
		var in QuoteInput
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&in) != nil {
			http.Error(w, `{"error":"invalid quote input"}`, 400)
			return
		}
		var extra any
		if decoder.Decode(&extra) != io.EOF {
			http.Error(w, `{"error":"invalid quote input"}`, 400)
			return
		}
		result, err = s.Create(r.Context(), owner, in)
	case r.Method == http.MethodGet:
		result, err = s.Get(r.Context(), owner, r.PathValue("id"))
	case r.Method == http.MethodPost:
		err = s.Accept(r.Context(), owner, r.PathValue("id"))
		result = map[string]bool{"accepted": true}
	default:
		w.WriteHeader(405)
		return
	}
	if err != nil {
		code := 503
		if errors.Is(err, errQuote) {
			code = 409
		} else if r.Method == http.MethodGet {
			code = 404
		}
		http.Error(w, `{"error":"Quote unavailable or expired; renew quote and review terms."}`, code)
		return
	}
	_ = json.NewEncoder(w).Encode(result)
}

func quoteUUID(id string) pgtype.UUID { var value pgtype.UUID; _ = value.Scan(id); return value }

// QuoteCoversLessonLength reports whether a lesson_content quote may generate a Lesson at the
// Course length. A quote that carries a length must match it. A quote without one (an older app
// build, or a quote taken before the Course was named) is accepted when its content ceiling equals
// the price of the Course length at the quote's own Pricing config, so prices are compared, never labels.
func QuoteCoversLessonLength(c Config, q Quote, courseLength string) bool {
	if q.Input.LessonLength != "" {
		return q.Input.LessonLength == courseLength
	}
	return ValidLessonLength(courseLength) && int64(c.LessonContentCredits(courseLength)) == q.ContentCeiling
}

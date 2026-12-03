//go:build integration

package pricing_test

import (
	"database/sql"
	"encoding/json"
	"os"
	"strings"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

const (
	zaiVersion          = "usd-zai-routing-2026-12-03"
	zaiSource           = "usd-voice-preview-2026-11-23"
	zaiMigrationVersion = 20261203000000
)

// setLLMProvider selects the process LLM provider for one (non-parallel) test.
func setLLMProvider(t *testing.T, provider string) {
	t.Helper()
	previous := pricing.LLMProvider()
	if err := pricing.SetLLMProvider(provider); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pricing.SetLLMProvider(previous) })
}

func migratedZaiDB(t *testing.T, name string) (*store.Store, string) {
	t.Helper()
	ctx := t.Context()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase(name), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.CleanupContainer(t, container)
	url, err := container.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	// Running twice proves the migration is idempotent.
	for range 2 {
		if err = migrations.Up(ctx, url); err != nil {
			t.Fatal(err)
		}
	}
	db, err := store.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db, url
}

// The Z.ai routing version is active after migrations, keeps every learner-facing term of its source,
// and quotes the route the engine serves for LLM_PROVIDER: zai/glm-5.3-flash with a same-model retry by
// default, Hy4 then GLM on OpenRouter when LLM_PROVIDER=openrouter. Usage settles on either route.
func TestApprovedZaiRoutingVersionQuotesTheSelectedEngineRoute(t *testing.T) {
	ctx := t.Context()
	db, _ := migratedZaiDB(t, "approved_zai")

	active, err := db.Queries.ActiveQuoteConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := pricing.Parse(active.Config)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Version != zaiVersion {
		t.Fatalf("active quote version %q, want %q", cfg.Version, zaiVersion)
	}

	// Learner credit prices, packs, plans and limits: config identical except version and effective_from.
	// The policy is the source policy plus the zai models, the retry fallback and the zai route only.
	var sameConfig, samePolicyBase, modelsKept, fallbacksKept bool
	var evidence string
	if err = db.Pool.QueryRow(ctx, `SELECT
 (SELECT config-'version'-'effective_from' FROM pricing_versions WHERE version=$1 AND approved)=(SELECT config-'version'-'effective_from' FROM pricing_versions WHERE version=$2 AND approved),
 (SELECT policy-'models'-'fallback_models'-'provider_action_models' FROM pricing_quote_policies WHERE version=$1)=(SELECT policy-'models'-'fallback_models' FROM pricing_quote_policies WHERE version=$2),
 (SELECT (policy->'models')-'glm_zai'-'glm_zai_retry' FROM pricing_quote_policies WHERE version=$1)=(SELECT policy->'models' FROM pricing_quote_policies WHERE version=$2),
 (SELECT (policy->'fallback_models')-'glm_zai' FROM pricing_quote_policies WHERE version=$1)=(SELECT policy->'fallback_models' FROM pricing_quote_policies WHERE version=$2),
 (SELECT evidence::text FROM pricing_verification_evidence WHERE version=$1)`, zaiVersion, zaiSource).Scan(&sameConfig, &samePolicyBase, &modelsKept, &fallbacksKept, &evidence); err != nil {
		t.Fatal(err)
	}
	if !sameConfig || !samePolicyBase || !modelsKept || !fallbacksKept {
		t.Fatalf("config %v policy %v models %v fallbacks %v must match %s", sameConfig, samePolicyBase, modelsKept, fallbacksKept, zaiSource)
	}
	for _, want := range []string{"150/500/150/30", "docs.z.ai", "owner_review_required", "40/79/40/30"} {
		if !strings.Contains(evidence, want) {
			t.Errorf("verification evidence lacks %q: %s", want, evidence)
		}
	}

	var policy pricing.QuotePolicy
	if err = json.Unmarshal(active.Policy, &policy); err != nil {
		t.Fatal(err)
	}
	zaiRate := pricing.ModelRate{Provider: "zai", Model: "glm-5.3-flash", ContextMax: 1048576, Input: 40, Output: 79, CacheWrite: 40, CacheRead: 30}
	if policy.Models["glm_zai"] != zaiRate || policy.Models["glm_zai_retry"] != zaiRate || policy.FallbackModels["glm_zai"] != "glm_zai_retry" {
		t.Fatalf("zai models %+v %+v fallback %q", policy.Models["glm_zai"], policy.Models["glm_zai_retry"], policy.FallbackModels["glm_zai"])
	}
	if len(policy.ProviderActionModels) != 1 || len(policy.ProviderActionModels["zai"]) != len(policy.ActionModels) {
		t.Fatalf("provider routes %v must send every action of %v to zai", policy.ProviderActionModels, policy.ActionModels)
	}
	if err = pricing.ValidateEconomics(active.Config, &pricing.DevelopmentVerifier{}, "", policy); err != nil {
		t.Fatalf("economics and mappings: %v", err)
	}

	var learner string
	if err = db.Pool.QueryRow(ctx, "INSERT INTO learners(display_name) VALUES('zai learner') RETURNING id::text").Scan(&learner); err != nil {
		t.Fatal(err)
	}
	usage := func(provider, model string, fallback bool) []*enginev1.Usage {
		return []*enginev1.Usage{{Provider: provider, Model: model, Attempt: 1, Component: "content", Delivered: true, FallbackUsed: fallback, InputTokens: 1000, OutputTokens: 300}}
	}

	// Default LLM_PROVIDER (zai): the route the engine serves under its default env.
	setLLMProvider(t, pricing.ProviderZai)
	for action := range cfg.Actions {
		if action == "narration" || action == "cached_replay" {
			continue
		}
		route := policy.ForProvider(pricing.LLMProvider())
		primary := route.Models[route.ActionModels[action]]
		fallbacks := route.Fallbacks(route.ActionModels[action])
		if primary.Provider != "zai" || primary.Model != "glm-5.3-flash" || len(fallbacks) != 1 || fallbacks[0].Provider != "zai" || fallbacks[0].Model != "glm-5.3-flash" {
			t.Errorf("%s routes %+v -> %+v, engine serves zai/glm-5.3-flash -> zai/glm-5.3-flash", action, primary, fallbacks)
		}
	}
	q, err := pricing.NewQuotes(db.Pool).Create(ctx, learner, pricing.QuoteInput{Action: "preview"})
	if err != nil {
		t.Fatal(err)
	}
	if q.PricingVersion != zaiVersion || q.Rate.Provider != "zai" || q.Rate.Model != "glm-5.3-flash" {
		t.Fatalf("zai preview quote %s %+v", q.PricingVersion, q.Rate)
	}
	if got, err := credits.CalculateSettlement(q, usage("zai", "glm-5.3-flash", false)); err != nil || got.CostNanos != 1000*40+300*79 {
		t.Fatalf("zai settlement: %+v %v", got, err)
	}
	if got, err := credits.CalculateSettlement(q, usage("zai", "glm-5.3-flash", true)); err != nil || got.CostNanos != 1000*40+300*79 {
		t.Fatalf("zai retry settlement: %+v %v", got, err)
	}
	for _, u := range [][2]string{{"openrouter", "tencent/hy4-flash"}, {"openrouter", "z-ai/glm-5.3-flash"}, {"zai", "glm-5.3"}} {
		if _, err := credits.CalculateSettlement(q, usage(u[0], u[1], true)); err == nil {
			t.Errorf("zai quote must refuse %s/%s usage", u[0], u[1])
		}
	}

	// LLM_PROVIDER=openrouter: today's route, with no code change.
	setLLMProvider(t, pricing.ProviderOpenRouter)
	q, err = pricing.NewQuotes(db.Pool).Create(ctx, learner, pricing.QuoteInput{Action: "preview"})
	if err != nil {
		t.Fatal(err)
	}
	if q.PricingVersion != zaiVersion || q.Rate.Provider != "openrouter" || q.Rate.Model != "tencent/hy4-flash" {
		t.Fatalf("openrouter preview quote %s %+v", q.PricingVersion, q.Rate)
	}
	if got, err := credits.CalculateSettlement(q, usage("openrouter", "z-ai/glm-5.3-flash", true)); err != nil || got.CostNanos != 1000*40+300*79 {
		t.Fatalf("openrouter fallback settlement: %+v %v", got, err)
	}
	if _, err := credits.CalculateSettlement(q, usage("zai", "glm-5.3-flash", false)); err == nil {
		t.Error("openrouter quote must refuse zai usage")
	}
}

func zaiGoose(t *testing.T, url string) *goose.Provider {
	t.Helper()
	conn, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("../../migrations"))
	if err != nil {
		t.Fatal(err)
	}
	return provider
}

// Down is reversible on request: it removes exactly the rows Up wrote and the source version is active
// again; Up re-applies cleanly. Once a quote references the version, Down refuses and deletes nothing.
func TestZaiRoutingMigrationDownIsReversibleUntilReferenced(t *testing.T) {
	ctx := t.Context()
	db, url := migratedZaiDB(t, "zai_down")
	provider := zaiGoose(t, url)
	count := func() (n int) {
		t.Helper()
		if err := db.Pool.QueryRow(ctx, `SELECT
 (SELECT count(*) FROM pricing_versions WHERE version=$1)+(SELECT count(*) FROM pricing_quote_policies WHERE version=$1)
+(SELECT count(*) FROM pricing_verification_evidence WHERE version=$1)+(SELECT count(*) FROM pricing_activation_events WHERE version=$1)
+(SELECT count(*) FROM pricing_audit WHERE version=$1)+(SELECT count(*) FROM pricing_drafts WHERE version=$1)`, zaiVersion).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	activeVersion := func() string {
		t.Helper()
		row, err := db.Queries.ActiveQuoteConfig(ctx)
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := pricing.Parse(row.Config)
		if err != nil {
			t.Fatal(err)
		}
		return cfg.Version
	}
	if n := count(); n != 5 { // version, policy, evidence, activation, activation audit (no owner draft here)
		t.Fatalf("Up wrote %d rows, want 5", n)
	}
	var otherAudit int
	if err := db.Pool.QueryRow(ctx, "SELECT count(*) FROM pricing_audit").Scan(&otherAudit); err != nil {
		t.Fatal(err)
	}

	// Later migrations roll back first so Up can re-apply them in order.
	if _, err := provider.DownTo(ctx, zaiMigrationVersion); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.ApplyVersion(ctx, zaiMigrationVersion, false); err != nil {
		t.Fatal(err)
	}
	if n := count(); n != 0 {
		t.Fatalf("Down left %d rows", n)
	}
	if got := activeVersion(); got != zaiSource {
		t.Fatalf("active after Down %q, want %q", got, zaiSource)
	}
	var auditAfter int
	if err := db.Pool.QueryRow(ctx, "SELECT count(*) FROM pricing_audit").Scan(&auditAfter); err != nil || auditAfter != otherAudit-1 {
		t.Fatalf("Down deleted other audit rows: %d -> %d %v", otherAudit, auditAfter, err)
	}
	// The immutability triggers are back on.
	if _, err := db.Pool.Exec(ctx, "DELETE FROM pricing_versions WHERE version=$1", zaiSource); err == nil {
		t.Fatal("pricing_versions must be immutable again after Down")
	}

	if err := migrations.Up(ctx, url); err != nil {
		t.Fatal(err)
	}
	if got := activeVersion(); got != zaiVersion {
		t.Fatalf("active after re-Up %q", got)
	}
	var learner string
	if err := db.Pool.QueryRow(ctx, "INSERT INTO learners(display_name) VALUES('zai down') RETURNING id::text").Scan(&learner); err != nil {
		t.Fatal(err)
	}
	if _, err := pricing.NewQuotes(db.Pool).Create(ctx, learner, pricing.QuoteInput{Action: "preview"}); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, zaiMigrationVersion); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.ApplyVersion(ctx, zaiMigrationVersion, false); err == nil || !strings.Contains(err.Error(), "roll forward") {
		t.Fatalf("Down with a referencing quote must refuse, got %v", err)
	}
	if n := count(); n != 5 {
		t.Fatalf("refused Down changed %d rows", 5-n)
	}
}

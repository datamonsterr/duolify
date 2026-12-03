//go:build integration

package pricing_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/pressly/goose/v3"
)

const (
	narrationBudgetMigration = 20261203040100
	narrationCostVersion     = "usd-openrouter-narration-cost-unapproved"
)

// The CF-02 migrations roll back cleanly while unused, and refuse once OpenRouter spend history exists.
func TestNarrationProviderMigrationsDownAreReversibleUntilUsed(t *testing.T) {
	ctx := t.Context()
	db, url := migratedZaiDB(t, "narration_down")
	provider := zaiGoose(t, url)
	exists := func(q string, args ...any) (ok bool) {
		t.Helper()
		if err := db.Pool.QueryRow(ctx, q, args...).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}
	ledger := "SELECT to_regclass('openrouter_narration_budget_ledger') IS NOT NULL"
	costRows := "SELECT EXISTS (SELECT 1 FROM pricing_versions WHERE version=$1) OR EXISTS (SELECT 1 FROM pricing_quote_policies WHERE version=$1)"

	if _, err := provider.DownTo(ctx, narrationBudgetMigration-1); err != nil {
		t.Fatalf("unused Down must succeed: %v", err)
	}
	if exists(ledger) || exists(costRows, narrationCostVersion) {
		t.Fatal("Down left CF-02 schema or pricing rows")
	}
	if _, err := db.Pool.Exec(ctx, "DELETE FROM pricing_versions WHERE version=$1", zaiSource); err == nil {
		t.Fatal("pricing_versions must be immutable again after Down")
	}
	if err := migrations.Up(ctx, url); err != nil {
		t.Fatal(err)
	}
	if !exists(ledger) || !exists(costRows, narrationCostVersion) {
		t.Fatal("re-Up did not restore CF-02 schema and pricing rows")
	}

	if _, err := db.Pool.Exec(ctx, "INSERT INTO openrouter_narration_budget_ledger(occurred_at, usd_nanos) VALUES (now(), 1000)"); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, narrationBudgetMigration-1); err == nil || !strings.Contains(err.Error(), "forward migration") {
		t.Fatalf("Down with OpenRouter spend must refuse, got %v", err)
	}
	if !exists(ledger) || !exists("SELECT EXISTS (SELECT 1 FROM openrouter_narration_budget_ledger)") {
		t.Fatal("refused Down dropped spend history")
	}
	// 040200 rolled back before 040100 refused; Up restores it so the chain is whole again.
	if err := migrations.Up(ctx, url); err != nil {
		t.Fatal(err)
	}
	if !exists(costRows, narrationCostVersion) {
		t.Fatal("cost source missing after re-Up")
	}
}

// A write in flight when Down starts must be seen by its guard: Down waits for it, then refuses.
func TestPricingMigrationDownsWaitForInFlightWriters(t *testing.T) {
	audit := func(version string) string {
		return "INSERT INTO pricing_audit(actor_id,action,version,change_class,reason,request_id) VALUES (repeat('a',64),'version_created','" +
			version + "','non_adverse','in-flight reference','pricing-down-race')"
	}
	versionKept := func(version string) string {
		return "SELECT EXISTS (SELECT 1 FROM pricing_versions WHERE version='" + version + "') AND EXISTS (SELECT 1 FROM pricing_quote_policies WHERE version='" + version + "')"
	}
	downTo := func(target int64) func(context.Context, *goose.Provider) error {
		return func(ctx context.Context, p *goose.Provider) error { _, err := p.DownTo(ctx, target); return err }
	}
	cases := []struct {
		name  string
		setup int64 // roll back to this version before the writer starts (0: none)
		down  func(context.Context, *goose.Provider) error
		write []string
		kept  string
	}{
		{"budget ledger", 0, downTo(narrationBudgetMigration - 1), []string{
			"INSERT INTO openrouter_narration_budget_ledger(occurred_at, usd_nanos) VALUES (now(), 1000)",
		}, "SELECT EXISTS (SELECT 1 FROM openrouter_narration_budget_ledger)"},
		{"cost audit reference", 0, downTo(narrationBudgetMigration), []string{
			"LOCK TABLE pricing_quote_policies IN ROW EXCLUSIVE MODE",
			audit(narrationCostVersion),
		}, versionKept(narrationCostVersion)},
		{"zai audit reference", zaiMigrationVersion, func(ctx context.Context, p *goose.Provider) error {
			_, err := p.ApplyVersion(ctx, zaiMigrationVersion, false)
			return err
		}, []string{audit(zaiVersion)}, versionKept(zaiVersion)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			db, url := migratedZaiDB(t, "pricing_race_"+strings.ReplaceAll(tc.name, " ", "_"))
			provider := zaiGoose(t, url)
			if tc.setup != 0 {
				if _, err := provider.DownTo(ctx, tc.setup); err != nil {
					t.Fatal(err)
				}
			}
			writer, err := db.Pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = writer.Rollback(ctx) }()
			for _, q := range tc.write {
				if _, err := writer.Exec(ctx, q); err != nil {
					t.Fatal(err)
				}
			}
			down := make(chan error, 1)
			go func() { down <- tc.down(ctx, provider) }()
			// Commit only once Down is blocked on a lock the writer holds.
			deadline := time.Now().Add(30 * time.Second)
			for {
				var waiting bool
				if err := db.Pool.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database())").Scan(&waiting); err != nil {
					t.Fatal(err)
				}
				if waiting {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("Down never waited for the in-flight writer")
				}
				time.Sleep(50 * time.Millisecond)
			}
			if err := writer.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if err := <-down; err == nil || !strings.Contains(err.Error(), "forward") {
				t.Fatalf("Down must refuse once the in-flight write commits, got %v", err)
			}
			var kept bool
			if err := db.Pool.QueryRow(ctx, tc.kept).Scan(&kept); err != nil || !kept {
				t.Fatalf("refused Down lost guarded data: %v", err)
			}
		})
	}
}

//go:build integration

package pricing_test

import (
	"strings"
	"testing"

	"github.com/datamonsterr/duolify/services/api/migrations"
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

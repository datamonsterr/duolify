//go:build integration

package backup_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/backup"
	"github.com/datamonsterr/duolify/services/api/internal/backuptest"
	"github.com/jackc/pgx/v5/pgxpool"
)

func drillNow(day string) time.Time {
	d, _ := time.Parse(time.DateOnly, day)
	return d.Add(6 * time.Hour)
}

func TestDrillRestoresThroughRestorerIdentityAndPassesAllCheckKinds(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	options := fixture.DrillOptions(t, drillNow("2026-11-12"))
	report, err := backup.RunDrill(t.Context(), options)
	if err != nil || !report.OK {
		t.Fatalf("drill failed: %v %+v", err, report)
	}
	kinds := map[backup.CheckKind]int{}
	for _, c := range report.Checks {
		if !c.OK {
			t.Fatalf("check %q failed", c.Name)
		}
		kinds[c.Kind]++
	}
	for _, kind := range []backup.CheckKind{backup.KindSchema, backup.KindData, backup.KindObjects, backup.KindPrivacy} {
		if kinds[kind] == 0 {
			t.Fatalf("no %s checks ran: %+v", kind, report.Checks)
		}
	}
	if report.RPO != 6*time.Hour || report.RTO <= 0 || report.RTO > 4*time.Hour || report.FinancialReplay != "passed" {
		t.Fatalf("measurements: %+v", report)
	}
	if report.RedisRebuilt == 0 {
		t.Fatal("Redis was not rebuilt from restored Postgres")
	}
}

func TestDrillAppliesDeletionTombstonesFromObjectLedger(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	fixture.DeleteLearnerInLedgerOnly(t, "a1111111-1111-4111-8111-111111111111")
	options := fixture.DrillOptions(t, drillNow("2026-11-12"))
	var survived bool
	options.Inspect = func(ctx context.Context, restored *pgxpool.Pool) error {
		return restored.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM learners WHERE id='a1111111-1111-4111-8111-111111111111')").Scan(&survived)
	}
	if report, err := backup.RunDrill(t.Context(), options); err != nil || !report.OK {
		t.Fatalf("drill: %v %+v", err, report)
	}
	if survived {
		t.Fatal("deleted learner resurrected in drill output")
	}
}

func TestAnonymizerRemovesSeededPIIAndRegistryClassifiesEveryTextColumn(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	options := fixture.DrillOptions(t, drillNow("2026-11-12"))
	var before, after, birthDatesBefore, birthDatesAfter, erasureQueueBefore, erasureQueueAfter int
	options.BeforeAnonymize = func(ctx context.Context, p *pgxpool.Pool) error {
		// Both erasure queues hold identifiers of erased people and must not reach a restore.
		if _, err := p.Exec(ctx, "INSERT INTO posthog_person_deletion_requests(distinct_id) VALUES(gen_random_uuid()) ON CONFLICT DO NOTHING"); err != nil {
			return err
		}
		if err := p.QueryRow(ctx, "SELECT count(*) FROM posthog_person_deletion_requests").Scan(&erasureQueueBefore); err != nil {
			return err
		}
		if err := p.QueryRow(ctx, "SELECT count(*) FROM learners WHERE birth_date IS NOT NULL").Scan(&birthDatesBefore); err != nil {
			return err
		}
		return p.QueryRow(ctx, "SELECT count(*) FROM learners WHERE display_name LIKE 'Synthetic Learner%'").Scan(&before)
	}
	options.Inspect = func(ctx context.Context, p *pgxpool.Pool) error {
		var privateClarifications int
		if err := p.QueryRow(ctx, `SELECT count(*) FROM outline_drafts WHERE clarifications <> '[]'::jsonb`).Scan(&privateClarifications); err != nil {
			return err
		}
		if privateClarifications != 0 {
			return errors.New("anonymized restore retained outline clarifications")
		}
		var privateTeachBack int
		if err := p.QueryRow(ctx, `SELECT count(*) FROM lesson_teach_backs
WHERE messages <> '[]'::jsonb OR response ? 'followUp'`).Scan(&privateTeachBack); err != nil {
			return err
		}
		if privateTeachBack != 0 {
			return errors.New("anonymized restore retained private teach-back content")
		}
		var privateReviewQuestions int
		if err := p.QueryRow(ctx, `SELECT count(*) FROM review_sessions WHERE questions <> '[]'::jsonb`).Scan(&privateReviewQuestions); err != nil {
			return err
		}
		if privateReviewQuestions != 0 {
			return errors.New("anonymized restore retained private review questions")
		}
		if err := p.QueryRow(ctx, "SELECT count(*) FROM learners WHERE birth_date IS NOT NULL").Scan(&birthDatesAfter); err != nil {
			return err
		}
		if err := p.QueryRow(ctx, "SELECT count(*) FROM posthog_person_deletion_requests").Scan(&erasureQueueAfter); err != nil {
			return err
		}
		return p.QueryRow(ctx, "SELECT count(*) FROM learners WHERE display_name LIKE 'Synthetic Learner%'").Scan(&after)
	}
	if report, err := backup.RunDrill(t.Context(), options); err != nil || !report.OK {
		t.Fatalf("drill: %v %+v", err, report)
	}
	if erasureQueueBefore == 0 || erasureQueueAfter != 0 {
		t.Fatalf("posthog erasure queue before=%d after=%d, want it purged", erasureQueueBefore, erasureQueueAfter)
	}
	if before == 0 || after != 0 {
		t.Fatalf("seeded display names before=%d after=%d", before, after)
	}
	if birthDatesBefore == 0 || birthDatesAfter != 0 {
		t.Fatalf("birth dates before=%d after=%d", birthDatesBefore, birthDatesAfter)
	}
}

func TestPrivacyChecksFailClosedOnUnclassifiedColumnAndLeakedEmail(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	options := fixture.DrillOptions(t, drillNow("2026-11-12"))
	options.BeforeAnonymize = func(ctx context.Context, p *pgxpool.Pool) error {
		_, err := p.Exec(ctx, "CREATE TABLE feature_notes(id int PRIMARY KEY, email_address text); INSERT INTO feature_notes VALUES(1,'person@example.com')")
		return err
	}
	report, err := backup.RunDrill(t.Context(), options)
	if err == nil || report.OK {
		t.Fatal("a new unregistered text column carrying an email must fail the drill")
	}
	var names []string
	for _, c := range report.Checks {
		if !c.OK {
			names = append(names, c.Name)
		}
	}
	if !strings.Contains(strings.Join(names, ","), "pii column classification") {
		t.Fatalf("failed checks: %v", names)
	}
}

func TestObjectReferenceCheckFailsWhenReferencedObjectIsLost(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	fixture.LoseApplicationObject(t)
	report, err := backup.RunDrill(t.Context(), fixture.DrillOptions(t, drillNow("2026-11-12")))
	if err == nil || report.OK {
		t.Fatal("missing application object must fail the drill")
	}
	for _, c := range report.Checks {
		if c.Kind == backup.KindObjects && c.OK {
			continue
		}
		if c.Kind == backup.KindObjects {
			return
		}
	}
	t.Fatalf("object check did not report: %+v", report.Checks)
}

func TestMigrationRegistryCoversEveryEmbeddedMigration(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	report, err := backup.RunDrill(t.Context(), fixture.DrillOptions(t, drillNow("2026-11-12")))
	if err != nil {
		t.Fatalf("%v %+v", err, report.Checks)
	}
	seen := false
	for _, c := range report.Checks {
		seen = seen || (c.Name == "migration registry" && c.OK)
	}
	if !seen || report.SchemaVersion < 1 {
		t.Fatalf("registry check missing: %+v", report)
	}
}

func TestPrivacyChecksRejectSurvivingBirthDate(t *testing.T) {
	fixture := backuptest.New(t)
	fixture.Seed(t)
	fixture.RunJob(t, "2026-11-12")
	options := fixture.DrillOptions(t, drillNow("2026-11-12"))
	// Feature checks run after anonymization and before the independent privacy checks.
	// Reintroducing a date must fail even when it is not a known forbidden fixture string.
	options.Checks = append(options.Checks, backup.Check{Name: "synthetic birth date leak", Kind: backup.KindPrivacy, Run: func(ctx context.Context, p *pgxpool.Pool) error {
		_, err := p.Exec(ctx, `UPDATE learners SET birth_date=DATE '1991-08-23'`)
		return err
	}})
	report, err := backup.RunDrill(t.Context(), options)
	if err == nil || report.OK {
		t.Fatal("an anonymized drill must reject every surviving birth date")
	}
	for _, check := range report.Checks {
		if check.Name == "restored output contains no pii" && !check.OK {
			return
		}
	}
	t.Fatal("surviving date did not fail the privacy check")
}

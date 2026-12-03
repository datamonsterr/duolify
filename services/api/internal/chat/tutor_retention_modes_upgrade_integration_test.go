//go:build integration

package chat_test

import (
	"database/sql"
	"os"
	"testing"

	"github.com/datamonsterr/duolify/services/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestTutorRetentionModesMigrationUpgradesAnExistingSchema(t *testing.T) {
	const parentVersion = 20261204041600 // Last migration on main before Tutor retention modes.
	ctx := t.Context()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("tutor_upgrade"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.CleanupContainer(t, container)
	url, err := container.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}

	conn, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("../../migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, parentVersion); err != nil {
		t.Fatalf("apply parent migrations: %v", err)
	}
	const teachBackTableExists = `SELECT to_regclass('public.lesson_teach_backs') IS NOT NULL`
	var hasTeachBack bool
	if err := conn.QueryRowContext(ctx, teachBackTableExists).Scan(&hasTeachBack); err != nil || hasTeachBack {
		t.Fatalf("teach-back table before upgrade: %v, error: %v", hasTeachBack, err)
	}
	if err := migrations.Up(ctx, url); err != nil {
		t.Fatalf("upgrade the parent schema: %v", err)
	}
	if err := conn.QueryRowContext(ctx, teachBackTableExists).Scan(&hasTeachBack); err != nil || !hasTeachBack {
		t.Fatalf("teach-back table after upgrade: %v, error: %v", hasTeachBack, err)
	}
}

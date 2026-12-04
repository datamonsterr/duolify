//go:build integration

package courses_test

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestBuilderMigrationsUpgradeExistingSchema(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Minute)
	defer cancel()
	schema := os.DirFS("../../migrations")
	var builder []string
	for _, pattern := range []string{"*_builder_*.sql", "*_brief_preferences.sql"} {
		matches, err := fs.Glob(schema, pattern)
		if err != nil || len(matches) == 0 {
			t.Fatalf("find migrations for %s: %v, %v", pattern, matches, err)
		}
		builder = append(builder, matches...)
	}
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("builder_upgrade"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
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
	parent, err := goose.NewProvider(goose.DialectPostgres, conn, schema, goose.WithExcludeNames(builder))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = parent.Up(ctx); err != nil {
		t.Fatalf("apply parent migrations: %v", err)
	}
	if err = migrations.Up(ctx, url); err != nil {
		t.Fatalf("upgrade parent schema: %v", err)
	}
}

//go:build integration

package chat_test

import (
	"database/sql"
	"io/fs"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/datamonsterr/duolify/services/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

// A database already on the parent schema (every migration except the Tutor retention modes one)
// must upgrade with a plain Up: Goose refuses a new migration that sorts below one already applied.
func TestTutorRetentionModesMigrationUpgradesAnExistingSchema(t *testing.T) {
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
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, withoutFile{os.DirFS("../../migrations"), "_tutor_retention_modes.sql"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}

	if err := migrations.Up(ctx, url); err != nil {
		t.Fatalf("Up on the parent schema: %v", err)
	}
}

// withoutFile hides the migration whose name ends in suffix, leaving the parent branch's schema.
type withoutFile struct {
	fs.FS
	suffix string
}

func (w withoutFile) Open(name string) (fs.File, error) {
	if strings.HasSuffix(name, w.suffix) {
		return nil, fs.ErrNotExist
	}
	return w.FS.Open(name)
}

func (w withoutFile) ReadDir(name string) ([]fs.DirEntry, error) {
	entries, err := fs.ReadDir(w.FS, name)
	return slices.DeleteFunc(entries, func(e fs.DirEntry) bool { return strings.HasSuffix(e.Name(), w.suffix) }), err
}

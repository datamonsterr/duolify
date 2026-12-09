//go:build integration

package courses_test

import (
	"context"
	"database/sql"
	"io/fs"
	"os"
	"testing"
	"testing/fstest"
	"time"

	"github.com/datamonsterr/duolify/services/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestLessonLengthMigrationUpgradesExistingMainSchema(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("lesson_length_upgrade"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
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

	const mainVersion = int64(20261207120000)
	migrationDir := os.DirFS("../../migrations")
	mainMigrations := fstest.MapFS{}
	if err := fs.WalkDir(migrationDir, ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || entry.Name() == "20261208000000_course_lesson_length.sql" {
			return err
		}
		data, err := fs.ReadFile(migrationDir, path)
		if err != nil {
			return err
		}
		mainMigrations[path] = &fstest.MapFile{Data: data}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, mainMigrations)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, mainVersion); err != nil {
		t.Fatalf("apply main migration history: %v", err)
	}
	if err := migrations.Up(ctx, url); err != nil {
		t.Fatalf("upgrade main schema with lesson length: %v", err)
	}
	var hasLessonLength bool
	if err := conn.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='courses' AND column_name='lesson_length')`).Scan(&hasLessonLength); err != nil || !hasLessonLength {
		t.Fatalf("lesson_length missing after upgrade: present=%v err=%v", hasLessonLength, err)
	}
}

//go:build integration

package pricing_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestQuoteSnapshot(t *testing.T) {
	ctx := t.Context()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("quotes"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.CleanupContainer(t, container)
	url, err := container.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	if err = migrations.Up(ctx, url); err != nil {
		t.Fatal(err)
	}
	st, err := store.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var owner string
	if err = st.Pool.QueryRow(ctx, "INSERT INTO learners(display_name) VALUES('quote fixture') RETURNING id::text").Scan(&owner); err != nil {
		t.Fatal(err)
	}
	events := &pricingActivationCapture{}
	allowed := true
	service := pricing.NewQuotes(st.Pool).WithEvents(analytics.WithConsent(events, func(context.Context, string) (bool, error) { return allowed, nil }))
	type quoteResponse struct {
		pricing.Quote
		EffectiveFrom *time.Time `json:"effective_from"`
	}
	requestQuote := func(t *testing.T, method, id string) quoteResponse {
		t.Helper()
		path := "/v1/quotes"
		if id != "" {
			path += "/" + id
		}
		req := httptest.NewRequestWithContext(accounts.WithLearnerID(ctx, owner), method, path,
			strings.NewReader(`{"action":"lesson_content","narration_characters":1440}`))
		req.SetPathValue("id", id)
		res := httptest.NewRecorder()
		service.ServeHTTP(res, req)
		var quote quoteResponse
		if res.Code != http.StatusOK {
			t.Fatalf("quote status %d: %s", res.Code, res.Body)
		}
		if err := json.Unmarshal(res.Body.Bytes(), &quote); err != nil {
			t.Fatal(err)
		}
		return quote
	}
	q := requestQuote(t, http.MethodPost, "")
	var originalDate time.Time
	if err = st.Pool.QueryRow(ctx, "SELECT effective_from FROM pricing_versions WHERE version=$1", q.PricingVersion).Scan(&originalDate); err != nil {
		t.Fatal(err)
	}
	t.Run("new quote exposes the pinned date", func(t *testing.T) {
		if q.EffectiveFrom == nil || !q.EffectiveFrom.Equal(originalDate) {
			t.Fatalf("POST effective date = %v, want %v", q.EffectiveFrom, originalDate)
		}
		read := requestQuote(t, http.MethodGet, q.ID)
		if read.EffectiveFrom == nil || !read.EffectiveFrom.Equal(originalDate) {
			t.Fatalf("GET effective date = %v, want %v", read.EffectiveFrom, originalDate)
		}
	})
	createLegacy := func(t *testing.T, snapshotVersion string) string {
		t.Helper()
		var id string
		err := st.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at)
			SELECT learner_id,owner_reference,pricing_version,
				jsonb_set(snapshot-'effective_from','{pricing_version}',to_jsonb($2::text)),created_at,expires_at
			FROM pricing_quotes WHERE id=$1::uuid RETURNING id::text`, q.ID, snapshotVersion).Scan(&id)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	if q.ContentCeiling != 140 || q.AudioCeiling != 50 {
		t.Fatalf("bad quote %+v", q)
	}
	if err = service.Accept(ctx, owner, q.ID); err != nil {
		t.Fatal(err)
	}
	if err = service.Accept(ctx, owner, q.ID); err != nil {
		t.Fatal(err)
	}
	if len(events.events) != 1 || events.events[0]["event"] != "action_quote_accepted" {
		t.Fatalf("expected one accepted quote event, got %#v", events.events)
	}
	props := events.events[0]["properties"].(map[string]any)
	if props["quote_id"] != q.ID || props["feature"] != "lesson_content" || props["pricing_version"] != q.PricingVersion || props["source"] != "api" {
		t.Fatalf("accepted quote properties: %#v", props)
	}
	// An expired quote cannot acquire consent, and another learner cannot read terms.
	if _, err = service.Get(ctx, "a1111111-1111-4111-8111-111111111111", q.ID); err == nil {
		t.Fatal("cross-owner read")
	}
	var expiredID string
	err = st.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at) SELECT learner_id,owner_reference,pricing_version,snapshot,now()-interval '2 minutes',now()-interval '1 minute' FROM pricing_quotes LIMIT 1 RETURNING id::text`).Scan(&expiredID)
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Accept(ctx, owner, expiredID); err == nil {
		t.Fatal("accepted expired quote")
	}
	// A later catalogue/policy changes new quotes; accepted snapshots remain original.
	_, err = st.Pool.Exec(ctx, `INSERT INTO pricing_versions(version,effective_from,approved,config) SELECT 'quote-flip',now(),true,jsonb_set(jsonb_set(jsonb_set(config,'{version}','"quote-flip"'),'{effective_from}',to_jsonb(now())),'{actions,lesson_content,credits}','141') FROM pricing_versions LIMIT 1;
 INSERT INTO pricing_quote_policies(version,policy) SELECT 'quote-flip',policy FROM pricing_quote_policies LIMIT 1;
 INSERT INTO pricing_activation_events(version) VALUES ('quote-flip')`)
	if err != nil {
		t.Fatal(err)
	}
	next, err := service.Create(ctx, owner, pricing.QuoteInput{Action: "lesson_content", NarrationCharacters: 1})
	if err != nil {
		t.Fatal(err)
	}
	if next.ContentCeiling != 141 || next.AudioCeiling != 1 {
		t.Fatalf("bad flipped quote %+v", next)
	}
	t.Run("legacy quote resolves its original date after activation changes", func(t *testing.T) {
		id := createLegacy(t, q.PricingVersion)
		read := requestQuote(t, http.MethodGet, id)
		if read.EffectiveFrom == nil || !read.EffectiveFrom.Equal(originalDate) || read.ContentCeiling != q.ContentCeiling {
			t.Fatalf("legacy terms = %+v, want original date %v and ceiling %d", read, originalDate, q.ContentCeiling)
		}
	})
	t.Run("unavailable legacy metadata does not hide the quote", func(t *testing.T) {
		// The FK retains the row's version. Simulate a legacy snapshot whose own metadata
		// cannot be resolved without breaking the database's integrity constraints.
		id := createLegacy(t, "missing-legacy-metadata")
		read := requestQuote(t, http.MethodGet, id)
		if read.EffectiveFrom != nil || read.ContentCeiling != q.ContentCeiling {
			t.Fatalf("unexpected legacy terms: %+v", read)
		}
	})
	allowed = false
	if err = service.Accept(ctx, owner, next.ID); err != nil || len(events.events) != 1 {
		t.Fatalf("opted-out quote acceptance: err=%v events=%#v", err, events.events)
	}
	old, err := service.Get(ctx, owner, q.ID)
	if err != nil || old.ContentCeiling != 140 || !old.Accepted {
		t.Fatalf("lost terms %+v %v", old, err)
	}
	for _, sql := range []string{"UPDATE pricing_quotes SET snapshot='{}'", "DELETE FROM pricing_quotes", "TRUNCATE pricing_quotes"} {
		if _, err = st.Pool.Exec(ctx, sql); err == nil {
			t.Fatal("mutable quote")
		}
	}
	if _, err = st.Pool.Exec(ctx, "DELETE FROM learners WHERE id=$1::uuid", owner); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = st.Pool.QueryRow(ctx, "SELECT count(*) FROM pricing_quotes WHERE learner_id IS NULL").Scan(&count); err != nil || count != 5 {
		t.Fatal("deletion removed financial history", err, count)
	}
}

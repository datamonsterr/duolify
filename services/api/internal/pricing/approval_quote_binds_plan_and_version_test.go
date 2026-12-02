package pricing_test

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/pricing"
)

// CB15 approval_quote_binds_plan_and_version: the approval quote is priced from the configured
// creation action (never a literal), records the plan revision and the explicit preview version it
// was made for, and a client can never ask for a builder-bound quote.
func TestApprovalQuoteBindsPlanAndVersion(t *testing.T) {
	c, err := pricing.Parse(seed(t))
	if err != nil {
		t.Fatal(err)
	}
	p := pricing.QuotePolicy{TTLSeconds: 600, USDNanosPerCredit: 1500000, MaxAttempts: 2, FreeConcurrency: 1,
		Models:       map[string]pricing.ModelRate{"sonnet": {Provider: "anthropic", Model: "claude-sonnet-5-5", ContextMax: 100000, Input: 2000, Output: 10000, CacheWrite: 2500, CacheRead: 100}},
		ActionModels: map[string]string{"outline": "sonnet"}}
	binding := &pricing.BuilderApprovalBinding{SessionID: "s1", PlanID: "p1", PlanRevision: 3, VersionID: "v1"}
	for _, price := range []int{55, 70} {
		c.Actions["outline"] = pricing.Action{Credits: price}
		q, err := pricing.CalculateQuote(c, p, pricing.QuoteInput{Action: "outline", BuilderApproval: binding}, time.Now())
		if err != nil || q.Action != "outline" || q.ContentCeiling != int64(price) || q.AudioCeiling != 0 {
			t.Fatalf("price %d: %+v %v", price, q, err)
		}
		if q.Input.BuilderApproval == nil || *q.Input.BuilderApproval != *binding {
			t.Fatalf("binding not recorded: %+v", q.Input)
		}
	}
	// The binding survives the immutable snapshot round trip, so a reservation reads the same terms.
	q, _ := pricing.CalculateQuote(c, p, pricing.QuoteInput{Action: "outline", BuilderApproval: binding}, time.Now())
	raw, _ := json.Marshal(q)
	var back pricing.Quote
	if err := json.Unmarshal(raw, &back); err != nil || back.Input.BuilderApproval == nil || back.Input.BuilderApproval.VersionID != "v1" || back.Input.BuilderApproval.PlanRevision != 3 {
		t.Fatalf("snapshot lost the binding: %+v %v", back.Input, err)
	}
	// Different plan revisions or versions are different bindings, hence different immutable quotes.
	other := *binding
	other.VersionID = "v0"
	q2, _ := pricing.CalculateQuote(c, p, pricing.QuoteInput{Action: "outline", BuilderApproval: &other}, time.Now())
	raw2, _ := json.Marshal(q2)
	if string(raw) == string(raw2) {
		t.Fatal("version is not part of the quote")
	}
	// The public quote path refuses a builder binding before touching the database.
	if _, err := pricing.NewQuotes(nil).Create(t.Context(), "learner", pricing.QuoteInput{Action: "outline", BuilderApproval: binding}); !errors.Is(err, pricing.ErrQuoteUnavailable) {
		t.Fatalf("client built a builder quote: %v", err)
	}
}

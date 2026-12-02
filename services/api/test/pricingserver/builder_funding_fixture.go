package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/jackc/pgx/v5/pgxpool"
)

// registerBuilderFundingFixture lets a browser-less end-to-end test top up the signed-in Learner so
// Approve (CB15) has funds to hold. The builder preview path itself never needs it: it is free.
func registerBuilderFundingFixture(mux *http.ServeMux, auth *accounts.Service, pool *pgxpool.Pool) {
	mux.Handle("POST /test/builder/fund", auth.Protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Credits int `json:"credits"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&in) != nil || in.Credits < 1 || in.Credits > 100000 {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		suffix := make([]byte, 8)
		_, _ = rand.Read(suffix)
		if _, err := pool.Exec(r.Context(), `INSERT INTO credit_entries(learner_id,amount,kind,reference) VALUES($1::uuid,$2,'purchase',$3)`, accounts.LearnerID(r.Context()), in.Credits, "builder-approval-fixture-"+hex.EncodeToString(suffix)); err != nil {
			http.Error(w, "funding failed", http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})))
}

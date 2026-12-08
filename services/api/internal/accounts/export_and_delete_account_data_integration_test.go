//go:build integration

package accounts_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/accountstest"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func TestExportDeleteCoverageRetentionAndRestoreTombstone(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("privacy"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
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
	db, err := store.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	mail := new(accounts.MailSink)
	auth, err := accounts.New(db.Pool, strings.Repeat("test-key", 5), mail)
	if err != nil {
		t.Fatal(err)
	}
	ledger := accountstest.NewDeletionLedger()
	auth.ConfigureDeletionLedger(ledger)
	call := func(method, path string, body any, token string) *httptest.ResponseRecorder {
		b, _ := json.Marshal(body)
		req := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(string(b)))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		auth.ServeHTTP(w, req)
		return w
	}
	email := "privacy@example.test"
	if w := call("POST", "/v1/auth/code", map[string]any{"email": email, "age_confirmed": true}, ""); w.Code != 202 {
		t.Fatalf("code: %d %s", w.Code, w.Body)
	}
	w := call("POST", "/v1/auth/verify", map[string]any{"email": email, "code": mail.Code(email), "age_confirmed": true}, "")
	if w.Code != 200 {
		t.Fatalf("verify: %d %s", w.Code, w.Body)
	}
	var tokens accounts.Tokens
	if err = json.Unmarshal(w.Body.Bytes(), &tokens); err != nil {
		t.Fatal(err)
	}
	var learnerID string
	if err = db.Pool.QueryRow(ctx, "SELECT learner_id::text FROM auth_identities WHERE email=$1", email).Scan(&learnerID); err != nil {
		t.Fatal(err)
	}
	_, err = db.Pool.Exec(ctx, `INSERT INTO auth_provider_identities(provider,subject,learner_id,verified_email) VALUES('clerk','private-subject',$1::uuid,$2)`, learnerID, email)
	if err != nil {
		t.Fatal(err)
	}
	// A handed-off SSO attempt is learner-linked and must go with the learner.
	_, err = db.Pool.Exec(ctx, `INSERT INTO auth_oauth_attempts(state_hash,code_challenge,redirect_uri,learner_id,clerk_user_id,handed_off_at,expires_at) VALUES(repeat('a',64),repeat('b',43),'duolify://sso/callback',$1::uuid,'private-subject',now(),now()+interval '5 minutes')`, learnerID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Pool.Exec(ctx, `INSERT INTO credit_entries(learner_id,amount,kind,reference) VALUES($1::uuid,80,'purchase','fixture-payment')`, learnerID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Pool.Exec(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at) SELECT $1::uuid,'fixture-pseudonym',version,'{"credits":12}'::jsonb,now(),now()+interval '10 minutes' FROM pricing_quote_policies LIMIT 1`, learnerID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Pool.Exec(ctx, `INSERT INTO pricing_admin_grants(account_id) VALUES($1::uuid)`, learnerID)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Pool.Exec(ctx, `WITH course AS (
		INSERT INTO courses(learner_id,title) VALUES($1::uuid,'Tutor export') RETURNING id
	), unit AS (
		INSERT INTO course_units(learner_id,course_id,authored_id,position,title)
		SELECT $1::uuid,id,'u',0,'Unit' FROM course RETURNING id
	), lesson AS (
		INSERT INTO course_lesson_stubs(learner_id,unit_id,authored_id,position,title,goal,status)
		SELECT $1::uuid,id,'l',0,'Lesson','Goal','locked' FROM unit RETURNING id
	)
	INSERT INTO lesson_teach_backs(learner_id,lesson_stub_id,turn,messages,response,processing_token,processing_until)
	SELECT $1::uuid,id,1,'[{"role":"user","content":"Exported explanation"}]',
		'{"turn":1,"followUp":"What changes?"}',gen_random_uuid(),now() + interval '30 seconds' FROM lesson`, learnerID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `
		INSERT INTO topic_schedules(learner_id,course_id,lesson_stub_id,topic_id,step,due_at,successes)
		SELECT $1::uuid,c.id,l.id,'exported-topic',3,now()+interval '3 days',1
		FROM courses c JOIN course_units u ON u.course_id=c.id JOIN course_lesson_stubs l ON l.unit_id=u.id
		WHERE c.learner_id=$1::uuid LIMIT 1`, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `
		WITH rs AS (
			INSERT INTO review_sessions(learner_id,state,due_count,questions)
			VALUES($1::uuid,'in_progress',1,'[{"question_id":"q-exp"}]'::jsonb) RETURNING id
		)
		INSERT INTO review_answers(session_id,learner_id,course_id,lesson_stub_id,question_id,topic_id,selected_index,correct,confidence)
		SELECT rs.id,$1::uuid,c.id,l.id,'q-exp','exported-topic',0,true,'sure'
		FROM rs, courses c JOIN course_units u ON u.course_id=c.id JOIN course_lesson_stubs l ON l.unit_id=u.id
		WHERE c.learner_id=$1::uuid LIMIT 1`, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO lesson_interaction_answers(learner_id,lesson_stub_id,kind,input,answer_text,grades,misconception,coverage)
		SELECT $1::uuid,lesson_stub_id,'free_recall','voice','Exported recall','{"k1":"present"}',false,1 FROM lesson_teach_backs WHERE learner_id=$1::uuid`, learnerID); err != nil {
		t.Fatal(err)
	}

	// Every table with a direct learner reference must have an export/deletion classification.
	_, err = db.Pool.Exec(ctx, `INSERT INTO credit_checkout_orders(request_id,learner_id,owner_reference,pricing_version,sku,amount_minor,currency,credits,billing_period,platform,return_to)
SELECT gen_random_uuid(),$1::uuid,encode(sha256(convert_to($1::text,'UTF8')),'hex'),version,config->'packs'->0->>'sku',(config->'packs'->0->>'amount_minor')::bigint,config->'packs'->0->>'currency',(config->'packs'->0->>'credits')::bigint,'one_time','web','/credits' FROM pricing_versions WHERE version='usd-launch-2026-11-08'`, learnerID)
	if err != nil {
		t.Fatal(err)
	}
	var linked []string
	rows, err := db.Pool.Query(ctx, `SELECT DISTINCT tc.table_name FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu USING(constraint_catalog,constraint_schema,constraint_name,table_name) JOIN information_schema.constraint_column_usage ccu USING(constraint_catalog,constraint_schema,constraint_name) WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public' AND ccu.table_name='learners' AND ccu.column_name='id' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var n string
		if err = rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		linked = append(linked, n)
	}
	if len(linked) == 0 {
		t.Fatal("expected foreign key tables referencing learners")
	}
	classified := accounts.ClassifiedLearnerTables
	for _, name := range linked {
		if _, ok := classified[name]; !ok {
			t.Errorf("learner-linked table %s has no export/deletion policy", name)
		}
	}

	// A refreshed access token alone must never make an old authentication fresh.
	if _, err := db.Pool.Exec(ctx, "UPDATE auth_sessions SET reauthenticated_at=now()-interval '16 minutes' WHERE learner_id=$1", learnerID); err != nil {
		t.Fatal(err)
	}
	w = call("POST", "/v1/auth/refresh", map[string]string{"refresh_token": tokens.RefreshToken}, "")
	if w.Code != 200 {
		t.Fatalf("refresh: %d %s", w.Code, w.Body)
	}
	if err := json.Unmarshal(w.Body.Bytes(), &tokens); err != nil {
		t.Fatal(err)
	}
	for _, action := range []struct {
		method, path string
		body         any
	}{
		{"GET", "/v1/me/data-export", nil},
		{"POST", "/v1/me/deletion-request", map[string]string{"confirmation": "DELETE"}},
	} {
		if got := call(action.method, action.path, action.body, tokens.AccessToken); got.Code != 403 {
			t.Fatalf("stale authentication allowed %s: %d %s", action.path, got.Code, got.Body)
		}
	}
	if _, err := db.Pool.Exec(ctx, "UPDATE auth_sessions SET reauthenticated_at=now() WHERE learner_id=$1", learnerID); err != nil {
		t.Fatal(err)
	}
	// Both action budgets are learner-scoped and deny repeated stale attempts.
	if _, err := db.Pool.Exec(ctx, "UPDATE auth_sessions SET reauthenticated_at=now()-interval '16 minutes' WHERE learner_id=$1", learnerID); err != nil {
		t.Fatal(err)
	}
	for _, action := range []struct {
		method, path string
		body         any
	}{
		{"GET", "/v1/me/data-export", nil},
		{"POST", "/v1/me/deletion-request", map[string]string{"confirmation": "DELETE"}},
	} {
		for range 2 {
			if got := call(action.method, action.path, action.body, tokens.AccessToken); got.Code != 403 {
				t.Fatalf("expected stale denial: %d %s", got.Code, got.Body)
			}
		}
		got := call(action.method, action.path, action.body, tokens.AccessToken)
		if got.Code != 429 || got.Header().Get("Retry-After") == "" {
			t.Fatalf("missing per-learner rate limit: %d %s", got.Code, got.Body)
		}
	}
	if _, err := db.Pool.Exec(ctx, "DELETE FROM auth_rate_limits; UPDATE auth_sessions SET reauthenticated_at=now()"); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `WITH q AS (SELECT id FROM pricing_quotes WHERE learner_id=$1::uuid LIMIT 1), cr AS (INSERT INTO course_creations(learner_id,draft_id,revision,quote_id,request,state) SELECT $1::uuid,gen_random_uuid(),1,q.id,'{}','enrolled' FROM q RETURNING id,quote_id), c AS (INSERT INTO courses(learner_id,creation_id,title) SELECT $1::uuid,id,'Go' FROM cr RETURNING id) INSERT INTO course_replan_proposals(learner_id,course_id,quote_id,outline_version,input,state,diff) SELECT $1::uuid,c.id,cr.quote_id,1,'{"outline":{}}','proposed','[{"kind":"retitled","lesson_id":"l2"}]' FROM c,cr`, learnerID); err != nil {
		t.Fatal(err)
	}
	export := call("GET", "/v1/me/data-export", nil, tokens.AccessToken)
	if export.Code != 200 {
		t.Fatalf("export: %d %s", export.Code, export.Body)
	}
	var payload map[string]json.RawMessage
	if err = json.Unmarshal(export.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	var exportedTables map[string]json.RawMessage
	_ = json.Unmarshal(payload["tables"], &exportedTables)
	var providerRows []map[string]any
	_ = json.Unmarshal(exportedTables["auth_provider_identities"], &providerRows)
	if len(providerRows) != 1 || providerRows[0]["subject"] != nil {
		t.Fatalf("unsafe/missing provider export: %s", exportedTables["auth_provider_identities"])
	}
	for _, name := range []string{"learners", "learner_profiles", "auth_identities", "auth_provider_identities", "auth_sessions", "credit_entries", "pricing_quotes", "pricing_admin_grants"} {
		if len(exportedTables[name]) == 0 || string(exportedTables[name]) == "null" {
			t.Fatalf("export missing %s", name)
		}
	}
	var replans []map[string]any
	if err = json.Unmarshal(exportedTables["course_replan_proposals"], &replans); err != nil || len(replans) != 1 || replans[0]["state"] != "proposed" {
		t.Fatalf("missing replan proposal export: %s %v", exportedTables["course_replan_proposals"], err)
	}
	var teachBacks []map[string]any
	if err = json.Unmarshal(exportedTables["lesson_teach_backs"], &teachBacks); err != nil || len(teachBacks) != 1 ||
		!strings.Contains(string(exportedTables["lesson_teach_backs"]), "Exported explanation") {
		t.Fatalf("missing teach-back export: %s %v", exportedTables["lesson_teach_backs"], err)
	}
	for _, tableName := range []string{"topic_schedules", "review_sessions", "review_answers"} {
		var rows []map[string]any
		if err = json.Unmarshal(exportedTables[tableName], &rows); err != nil || len(rows) != 1 {
			t.Fatalf("missing %s export: %s %v", tableName, exportedTables[tableName], err)
		}
	}
	if !strings.Contains(string(exportedTables["lesson_interaction_answers"]), "Exported recall") {
		t.Fatalf("missing interaction answer export: %s", exportedTables["lesson_interaction_answers"])
	}
	for _, forbidden := range []string{"refresh_token", "code_hash", "state_hash", "nonce_hash", "token_hash", "private-subject"} {
		if strings.Contains(export.Body.String(), forbidden) {
			t.Fatalf("export exposed %q", forbidden)
		}
	}
	var orders []map[string]any
	if err = json.Unmarshal(exportedTables["credit_checkout_orders"], &orders); err != nil || len(orders) != 1 {
		t.Fatalf("missing order export: %s %v", exportedTables["credit_checkout_orders"], err)
	}
	if w = call("POST", "/v1/me/deletion-request", map[string]string{"confirmation": "no"}, tokens.AccessToken); w.Code != 400 {
		t.Fatalf("unconfirmed delete status=%d", w.Code)
	}
	// Pending codes and email-linked limits must be removed without clearing
	// another learner's limits or the shared IP budget.
	if w = call("POST", "/v1/auth/code", map[string]any{"email": email, "age_confirmed": true}, ""); w.Code != 202 {
		t.Fatal("pending deletion code", w.Code)
	}
	if w = call("POST", "/v1/auth/code", map[string]any{"email": "unrelated@example.test", "age_confirmed": true}, ""); w.Code != 202 {
		t.Fatal("unrelated code", w.Code)
	}
	var linkedRates, retainedRates int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FILTER (WHERE email_hash IS NOT NULL),count(*) FILTER (WHERE email_hash IS NULL) FROM auth_rate_limits").Scan(&linkedRates, &retainedRates); err != nil || linkedRates != 4 || retainedRates < 1 {
		t.Fatal("missing cleanup fixtures", linkedRates, retainedRates, err)
	}
	auth.ConfigureDeletionLedger(nil)
	if got := call("POST", "/v1/me/deletion-request", map[string]string{"confirmation": "DELETE"}, tokens.AccessToken); got.Code != 503 {
		t.Fatalf("deletion accepted without durable ledger: %d", got.Code)
	}
	var stillPresent bool
	if err := db.Pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM learners WHERE id=$1)", learnerID).Scan(&stillPresent); err != nil || !stillPresent {
		t.Fatal("ledger failure erased learner", err)
	}
	auth.ConfigureDeletionLedger(ledger)
	if w = call("POST", "/v1/me/deletion-request", map[string]string{"confirmation": "DELETE"}, tokens.AccessToken); w.Code != 200 {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	var remainingLinked, remainingShared, remainingCodes int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FILTER (WHERE email_hash IS NOT NULL),count(*) FILTER (WHERE email_hash IS NULL) FROM auth_rate_limits").Scan(&remainingLinked, &remainingShared); err != nil || remainingLinked != 2 || remainingShared != retainedRates {
		t.Fatal("email throttles survived deletion or shared budgets changed", remainingLinked, remainingShared, err)
	}
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM auth_codes WHERE email=$1", email).Scan(&remainingCodes); err != nil || remainingCodes != 0 {
		t.Fatal("pending code survived deletion", remainingCodes, err)
	}
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM auth_codes WHERE email='unrelated@example.test'").Scan(&remainingCodes); err != nil || remainingCodes != 1 {
		t.Fatal("unrelated code removed", remainingCodes, err)
	}
	var entryLearner any
	var owner string
	if err = db.Pool.QueryRow(ctx, "SELECT learner_id,owner_reference FROM credit_entries WHERE reference='fixture-payment'").Scan(&entryLearner, &owner); err != nil {
		t.Fatal(err)
	}
	h := sha256.Sum256([]byte(learnerID))
	if entryLearner != nil || owner != hex.EncodeToString(h[:]) {
		t.Fatalf("ledger not pseudonymized: learner=%v owner=%q", entryLearner, owner)
	}
	var anonymized bool
	if err = db.Pool.QueryRow(ctx, "SELECT learner_id IS NULL AND owner_reference=$1 FROM credit_checkout_orders", owner).Scan(&anonymized); err != nil || !anonymized {
		t.Fatalf("order not anonymized: %v %v", anonymized, err)
	}
	var grantCount int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM pricing_admin_grants WHERE account_id=$1::uuid", learnerID).Scan(&grantCount); err != nil || grantCount != 0 {
		t.Fatalf("pricing_admin_grants not removed: count=%d err=%v", grantCount, err)
	}
	if strings.Contains(string(exportedTables["lesson_teach_backs"]), "processing_token") {
		t.Fatal("teach-back export included the processing token")
	}
	var teachBackCount int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM lesson_teach_backs WHERE learner_id=$1::uuid", learnerID).Scan(&teachBackCount); err != nil || teachBackCount != 0 {
		t.Fatalf("teach-back sessions remaining=%d err=%v", teachBackCount, err)
	}
	for _, tableName := range []string{"topic_schedules", "review_sessions", "review_answers"} {
		var left int
		if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM "+tableName+" WHERE learner_id=$1::uuid", learnerID).Scan(&left); err != nil || left != 0 {
			t.Fatalf("%s remaining=%d err=%v", tableName, left, err)
		}
	}
	var interactionCount int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM lesson_interaction_answers WHERE learner_id=$1::uuid", learnerID).Scan(&interactionCount); err != nil || interactionCount != 0 {
		t.Fatalf("interaction answers remaining=%d err=%v", interactionCount, err)
	}
	var tombstone int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM account_deletion_tombstones WHERE learner_reference=$1", owner).Scan(&tombstone); err != nil || tombstone != 1 {
		t.Fatalf("tombstone=%d err=%v", tombstone, err)
	}
	if w = call("GET", "/v1/me", nil, tokens.AccessToken); w.Code != 401 {
		t.Fatalf("deleted access still valid: %d", w.Code)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO learners(id,display_name) VALUES($1::uuid,'Restored private account')`, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO auth_identities(email,learner_id) VALUES($1,$2::uuid)`, email, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO learner_profiles(learner_id) VALUES($1::uuid)`, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, `INSERT INTO pricing_admin_grants(account_id) VALUES($1::uuid)`, learnerID); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Pool.Exec(ctx, "DELETE FROM account_deletion_tombstones"); err != nil {
		t.Fatal(err)
	}
	if err = accounts.ReplayDeletionLedger(ctx, db.Pool, ledger); err != nil {
		t.Fatal(err)
	}
	var restoredPersonal int
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM learners WHERE id=$1::uuid", learnerID).Scan(&restoredPersonal); err != nil || restoredPersonal != 0 {
		t.Fatalf("restore did not replay tombstone: count=%d err=%v", restoredPersonal, err)
	}
	if err = db.Pool.QueryRow(ctx, "SELECT count(*) FROM pricing_admin_grants WHERE account_id=$1::uuid", learnerID).Scan(&grantCount); err != nil || grantCount != 0 {
		t.Fatalf("restore did not clean pricing admin grant: count=%d err=%v", grantCount, err)
	}
}

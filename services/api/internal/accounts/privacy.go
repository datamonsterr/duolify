package accounts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ClassifiedLearnerTables lists every table holding learner data and its retention policy.
// Lesson generation checkpoints join full-row owner export and cascading deletion.
var ClassifiedLearnerTables = map[string]string{
	"learners":                         "erased_including_birth_date_date_only",
	"course_replan_proposals":          "erased_retention_7_days",
	"course_instructions":              "erased_soft_deleted_30_days",
	"lesson_instruction_snapshots":     "erased_independent_payload",
	"bookmarks":                        "erased",
	"quick_notes":                      "erased",
	"quick_note_enrichments":           "erased",
	"quick_note_chat_sources":          "erased",
	"quick_note_anchors":               "erased",
	"quick_note_format_turns":          "erased",
	"guided_chat_drafts":               "erased_expires_30_days_idle",
	"builder_sessions":                 "erased_unapproved_expires_30_days_idle",
	"builder_session_turns":            "erased_with_session",
	"builder_session_operations":       "erased_with_session",
	"builder_plans":                    "erased_with_session",
	"builder_creations":                "erased_with_session",
	"builder_preview_versions":         "erased_unapproved_expires_30_days_idle",
	"builder_revisions":                "erased_with_session",
	"builder_approvals":                "erased_with_session",
	"builder_build_requests":           "erased_with_session",
	"builder_build_lessons":            "erased_with_session",
	"builder_limit_reservations":       "erased_counters_retained_31_days",
	"builder_analytics_events":         "erased_ids_only",
	"tutor_thread_deletion_tombstones": "text_free_retained_35_days",
	"learner_usernames":                "erased_name_held_30_days",
	"learner_social_settings":          "erased",
	"social_rate_limits":               "erased_ephemeral_1_hour",
	"username_holds":                   "retained_30_days_pseudonymous",
	"friend_requests":                  "erased",
	"friendships":                      "erased",
	"friend_links":                     "erased_hash_only",
	"learner_blocks":                   "erased",
	"friend_streaks":                   "erased",
	"friend_streak_days":               "erased",
	"friend_streak_milestones":         "erased",
	"friend_nudges":                    "erased_retention_14_days",
	"publication_drafts":               "erased",
	"publication_screenings":           "erased_1_year",
	"publication_links":                "erased_hash_only",
	"course_copies":                    "erased_creator_attribution_nulled_on_owner_deletion",
	"course_invites":                   "erased_final_purged_90_days",
	"course_invite_deliveries":         "erased_with_invite",
	"marketplace_listings":             "erased",
	"marketplace_listing_stats":        "erased",
	"course_reviews":                   "text_attribution_erased_rating_retained",
	"course_review_screenings":         "erased_1_year",
	"course_review_submissions":        "erased_24_hours",
	"content_reports":                  "text_attribution_erased_report_retained_3_years",
	"content_report_submissions":       "erased_24_hours",
	"moderator_grants":                 "revoked_and_erased",
	"publishing_bans":                  "erased",
	"moderation_actions":               "pseudonymized_audit_retained_3_years",
	"moderation_appeals":               "text_attribution_erased_appeal_retained_3_years",
	"copy_generation_consents":         "erased",
	"xp_events":                        "erased_account_lifetime",
	"daily_goal_achievements":          "erased_account_lifetime",
	"streak_state":                     "erased",
	"streak_days":                      "erased",
	"streak_breaks":                    "erased",
	"streak_freeze_inventory":          "erased",
	"streak_freeze_milestones":         "erased",
	"streak_day_protections":           "erased",
	"league_memberships":               "erased",
	"league_week_results":              "erased",
	"character_create_jobs":            "erased_prompt_terminal_or_24h",
	"characters":                       "erased",
	"character_versions":               "erased_via_character",
	"character_screenings":             "erased_30_days",
	"course_casts":                     "erased",
	"lesson_cast_snapshots":            "erased_independent_payload",
	"lesson_playback_sync_events":      "erased",
	"lesson_playback_positions":        "erased",
	"lesson_manifests":                 "erased",
	// slide_narrations holds one row per slide and voice (E14-06); every voice row is erased with the
	// Lesson or account, and learner_profiles.narration_voice (a logical voice key) with the profile.
	// E17-08 pinned-speaker segments are rows of the same table (speaker key, actual voice and config
	// version, no names or text beyond the caption) and are erased with the same Lesson or account.
	"slide_narrations":                  "erased",
	"narration_assets":                  "unlinked_deleted_after_last_reference_and_retention",
	"narration_regenerations":           "unlinked_erased_with_asset",
	"published_narration_pins":          "unlinked_erased_with_draft_or_asset",
	"course_creations":                  "erased",
	"courses":                           "erased",
	"course_units":                      "erased",
	"course_lesson_stubs":               "erased",
	"course_enrollments":                "erased",
	"lesson_generations":                "erased",
	"generated_lessons":                 "erased",
	"lesson_slides":                     "erased",
	"lesson_questions":                  "erased",
	"lesson_retry_pools":                "erased",
	"lesson_teach_backs":                "erased_explanations_cleared_on_completion_or_30_days_idle",
	"topic_schedules":                   "erased",
	"review_sessions":                   "erased",
	"review_answers":                    "erased",
	"lesson_interaction_answers":        "erased_text_cleared_after_30_days_grades_deleted_after_90_days",
	"lesson_test_sessions":              "erased",
	"lesson_test_answers":               "erased",
	"lesson_test_answer_operations":     "erased",
	"lesson_completion_outbox":          "erased",
	"lesson_completion_summaries":       "erased",
	"lesson_test_variant_snapshots":     "erased",
	"credit_subscription_lifecycle":     "financial_retained_via_subscription",
	"credit_subscription_transitions":   "financial_retained_via_subscription",
	"credit_subscription_schedule":      "financial_retained_via_subscription",
	"credit_subscription_revocations":   "financial_retained_via_subscription",
	"credit_subscription_cancellations": "financial_retained_via_subscription",
	"credit_reversals":                  "financial_retained_via_order",
	"credit_refund_allocations":         "financial_retained_via_reversal",
	"credit_dispute_keys":               "financial_retained_via_order",
	"credit_debt_history":               "financial_retained_anonymized",
	"credit_goodwill_audit":             "financial_retained_anonymized",
	"credit_subscriptions":              "financial_retained_via_order",
	"credit_subscription_terms":         "financial_retained_via_subscription",
	"credit_payment_sessions":           "financial_retained_via_order",
	"credit_payment_inbox":              "financial_retained_via_session",
	"credit_payment_attempts":           "financial_retained_via_inbox_7_years",
	"credit_payment_results":            "financial_retained_via_order",
	"credit_payment_payloads":           "redacted_expire_30_days",
	"credit_checkout_orders":            "financial_retained_anonymized",
	"credit_allocations":                "financial_retained_via_job",
	"credit_usage":                      "financial_retained_via_job",
	"credit_cost_counters":              "financial_retained_pseudonymous",
	"credit_artifacts":                  "financial_retained_pseudonymous",
	"credit_jobs":                       "financial_retained_anonymized",
	"credit_outbox":                     "financial_retained_anonymized",
	"course_brief_revisions":            "erased",
	"outline_drafts":                    "erased",
	"outline_proposals":                 "erased",
	"tutor_threads":                     "erased_or_deleted_per_thread",
	"tutor_messages":                    "erased_or_deleted_per_thread",
	"tutor_turns":                       "erased",
	"learner_profiles":                  "erased_including_onboarding_progress",
	"auth_identities":                   "erased",
	"auth_provider_identities":          "erased",
	"auth_oauth_attempts":               "erased",
	"auth_sessions":                     "revoked_and_erased",
	"credit_entries":                    "financial_retained_pseudonymous",
	"credit_check_ins":                  "deleted_with_account",
	"pricing_quotes":                    "financial_retained_anonymized",
	"pricing_admin_grants":              "revoked_and_erased",
	"pricing_drafts":                    "financial_retained_pseudonymous",
	"pricing_audit":                     "financial_retained_pseudonymous",
	"pricing_version_cancellations":     "financial_retained_anonymized",
	"credit_timezones":                  "financial_retained_pseudonymous",
}

// LearnerReference is a stable pseudonym used only for legally retained records.
func LearnerReference(learnerID string) string {
	sum := sha256.Sum256([]byte(learnerID))
	return hex.EncodeToString(sum[:])
}

func (s *Service) registerPrivacy() {
	s.mux.Handle("GET /v1/me/data-export", s.Protect(s.privacyAccess("export", s.exportAccountData)))
	s.mux.Handle("POST /v1/me/deletion-request", s.Protect(s.privacyAccess("delete", s.deleteAccount)))
}

func (s *Service) exportAccountData(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := contextID(r)
	var learner string
	if err := s.pool.QueryRow(ctx, "SELECT id::text FROM learners WHERE id=$1", id).Scan(&learner); err != nil {
		respond(w, 404, map[string]string{"error": "Account data is unavailable."})
		return
	}
	tables := map[string]json.RawMessage{}
	type exportQuery struct {
		table string
		query string
	}
	queries := []exportQuery{
		{table: "credit_payment_attempts", query: `SELECT COALESCE(jsonb_agg(to_jsonb(a)),'[]'::jsonb) FROM credit_payment_attempts a JOIN credit_payment_inbox i USING(event_id) WHERE EXISTS(SELECT 1 FROM credit_checkout_orders o LEFT JOIN credit_payment_sessions s ON s.order_id=o.id LEFT JOIN credit_subscriptions b ON b.order_id=o.id LEFT JOIN credit_subscription_terms t ON t.subscription_id=b.subscription_id LEFT JOIN credit_payment_results r ON r.order_id=o.id WHERE o.learner_id=$1 AND (i.session_id=s.session_id OR i.session_id=b.subscription_id OR i.session_id=t.invoice_id OR i.event_id=r.event_id))`},
		{table: "character_versions", query: `SELECT COALESCE(jsonb_agg(to_jsonb(v)),'[]'::jsonb) FROM character_versions v JOIN characters c ON c.id=v.character_id WHERE c.learner_id=$1`},
		{table: "credit_subscription_lifecycle", query: `SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM credit_subscription_lifecycle x JOIN credit_subscriptions b USING(subscription_id) JOIN credit_checkout_orders o ON o.id=b.order_id WHERE o.learner_id=$1`},
		{table: "credit_subscription_transitions", query: `SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM credit_subscription_transitions x JOIN credit_subscriptions b USING(subscription_id) JOIN credit_checkout_orders o ON o.id=b.order_id WHERE o.learner_id=$1`},
		{table: "credit_subscriptions", query: `SELECT COALESCE(jsonb_agg(to_jsonb(s)),'[]'::jsonb) FROM credit_subscriptions s JOIN credit_checkout_orders o ON o.id=s.order_id WHERE o.learner_id=$1`},
		{table: "credit_subscription_terms", query: `SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM credit_subscription_terms t JOIN credit_subscriptions s USING(subscription_id) JOIN credit_checkout_orders o ON o.id=s.order_id WHERE o.learner_id=$1`},
		{table: "credit_payment_sessions", query: `SELECT COALESCE(jsonb_agg(to_jsonb(p)),'[]'::jsonb) FROM credit_payment_sessions p JOIN credit_checkout_orders o ON o.id=p.order_id WHERE o.learner_id=$1`},
		{table: "credit_payment_inbox", query: `SELECT COALESCE(jsonb_agg(to_jsonb(i)),'[]'::jsonb) FROM credit_payment_inbox i WHERE EXISTS(SELECT 1 FROM credit_checkout_orders o LEFT JOIN credit_payment_sessions s ON s.order_id=o.id LEFT JOIN credit_subscriptions b ON b.order_id=o.id LEFT JOIN credit_subscription_terms t ON t.subscription_id=b.subscription_id LEFT JOIN credit_payment_results r ON r.order_id=o.id WHERE o.learner_id=$1 AND (i.session_id=s.session_id OR i.session_id=b.subscription_id OR i.session_id=t.invoice_id OR i.event_id=r.event_id))`},
		{table: "credit_reversals", query: `SELECT COALESCE(jsonb_agg(to_jsonb(x)),'[]'::jsonb) FROM credit_reversals x JOIN credit_checkout_orders o ON o.id=x.order_id WHERE o.learner_id=$1`},
		{table: "credit_refund_allocations", query: `SELECT COALESCE(jsonb_agg(to_jsonb(a)),'[]'::jsonb) FROM credit_refund_allocations a JOIN credit_reversals x USING(reversal_key) JOIN credit_checkout_orders o ON o.id=x.order_id WHERE o.learner_id=$1`},
		{table: "credit_dispute_keys", query: `SELECT COALESCE(jsonb_agg(to_jsonb(d)),'[]'::jsonb) FROM credit_dispute_keys d JOIN credit_checkout_orders o ON o.id=d.order_id WHERE o.learner_id=$1`},
		{table: "credit_debt_history", query: `SELECT COALESCE(jsonb_agg(to_jsonb(h)),'[]'::jsonb) FROM credit_debt_history h WHERE h.learner_id=$1`},
		{table: "credit_payment_results", query: `SELECT COALESCE(jsonb_agg(to_jsonb(p)),'[]'::jsonb) FROM credit_payment_results p JOIN credit_checkout_orders o ON o.id=p.order_id WHERE o.learner_id=$1`},
		{table: "credit_payment_payloads", query: `SELECT COALESCE(jsonb_agg(to_jsonb(p)),'[]'::jsonb) FROM credit_payment_payloads p JOIN credit_payment_inbox i ON i.event_id=p.event_id WHERE p.expires_at>now() AND EXISTS(SELECT 1 FROM credit_checkout_orders o LEFT JOIN credit_payment_sessions s ON s.order_id=o.id LEFT JOIN credit_subscriptions b ON b.order_id=o.id LEFT JOIN credit_subscription_terms t ON t.subscription_id=b.subscription_id LEFT JOIN credit_payment_results r ON r.order_id=o.id WHERE o.learner_id=$1 AND (i.session_id=s.session_id OR i.session_id=b.subscription_id OR i.session_id=t.invoice_id OR i.event_id=r.event_id))`},
		// Full rows include the immutable brief, its hash and schema version.
		// Keep v2 preferences and explicit null Character intact in owner exports.
		{table: "course_brief_revisions", query: `SELECT COALESCE(jsonb_agg(to_jsonb(b)),'[]'::jsonb) FROM course_brief_revisions b WHERE learner_id=$1 AND expires_at>now()`},
		{table: "course_replan_proposals", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'course_id',course_id,'outline_version',outline_version,'state',state,'reason',reason,'input',input,'result_outline',result_outline,'diff',diff,'created_at',created_at,'expires_at',expires_at,'decided_at',decided_at,'decision',decision)),'[]'::jsonb) FROM course_replan_proposals WHERE learner_id=$1`},
		{table: "outline_proposals", query: `SELECT COALESCE(jsonb_agg(to_jsonb(p)),'[]'::jsonb) FROM outline_proposals p JOIN outline_drafts d ON d.id=p.draft_id JOIN course_brief_revisions b ON b.id=d.brief_revision WHERE p.learner_id=$1 AND b.expires_at>now()`},
		{table: "outline_drafts", query: `SELECT COALESCE(jsonb_agg(to_jsonb(d)),'[]'::jsonb) FROM outline_drafts d JOIN course_brief_revisions b ON b.id=d.brief_revision WHERE d.learner_id=$1 AND b.expires_at>now()`},
		{table: "friendships", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',f.id,'created_at',f.created_at,'friend_username',u.username)),'[]'::jsonb) FROM friendships f JOIN learner_usernames u ON u.learner_id=CASE WHEN f.learner_low=$1 THEN f.learner_high ELSE f.learner_low END WHERE f.learner_low=$1 OR f.learner_high=$1`},
		{table: "friend_requests", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',q.id,'direction',CASE WHEN q.sender_id=$1 THEN 'sent' ELSE 'received' END,'status',q.status,'method',q.method,'created_at',q.created_at,'decided_at',q.decided_at,'other_username',u.username)),'[]'::jsonb) FROM friend_requests q JOIN learner_usernames u ON u.learner_id=CASE WHEN q.sender_id=$1 THEN q.recipient_id ELSE q.sender_id END WHERE q.sender_id=$1 OR q.recipient_id=$1`},
		{table: "friend_links", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'created_at',created_at,'expires_at',expires_at,'revoked_at',revoked_at)),'[]'::jsonb) FROM friend_links WHERE owner_id=$1`},
		{table: "friend_streaks", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('friend_username',u.username,'current_days',s.current_days,'longest_days',s.longest_days,'run_no',s.run_no)),'[]'::jsonb) FROM friend_streaks s JOIN learner_usernames u ON u.learner_id=CASE WHEN s.learner_low=$1 THEN s.learner_high ELSE s.learner_low END WHERE s.learner_low=$1 OR s.learner_high=$1`},
		{table: "friend_streak_days", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('local_date',CASE WHEN d.learner_low=$1 THEN d.low_date ELSE d.high_date END,'run_no',d.run_no,'outcome',d.outcome,'length',d.length)),'[]'::jsonb) FROM friend_streak_days d WHERE d.learner_low=$1 OR d.learner_high=$1`},
		{table: "friend_streak_milestones", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('reached_on',CASE WHEN m.learner_low=$1 THEN m.reached_low ELSE m.reached_high END,'run_no',m.run_no,'milestone_days',m.milestone_days)),'[]'::jsonb) FROM friend_streak_milestones m WHERE m.learner_low=$1 OR m.learner_high=$1`},
		{table: "friend_nudges", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',n.id,'direction',CASE WHEN n.sender_id=$1 THEN 'sent' ELSE 'received' END,'local_date',n.sender_local_date,'created_at',n.created_at,'read_at',CASE WHEN n.recipient_id=$1 THEN n.read_at END,'other_username',u.username) ORDER BY n.created_at,n.id),'[]'::jsonb) FROM friend_nudges n JOIN learner_usernames u ON u.learner_id=CASE WHEN n.sender_id=$1 THEN n.recipient_id ELSE n.sender_id END WHERE (n.sender_id=$1 OR n.recipient_id=$1) AND (n.sender_id=$1 OR n.delivered)`},
		{table: "publication_drafts", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'course_id',course_id,'number',number,'verdict',verdict,'changelog',changelog,'republish',republish,'created_at',created_at)),'[]'::jsonb) FROM publication_drafts WHERE owner_id=$1`},
		{table: "publication_screenings", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('draft_id',draft_id,'verdict',verdict,'reason_codes',reason_codes,'created_at',created_at)),'[]'::jsonb) FROM publication_screenings WHERE owner_id=$1`},
		{table: "publication_links", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',pl.id,'course_id',pl.course_id,'created_at',pl.created_at,'revoked_at',pl.revoked_at)),'[]'::jsonb) FROM publication_links pl JOIN courses c ON c.id=pl.course_id WHERE c.learner_id=$1`},
		{table: "copy_generation_consents", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('generation_id',generation_id,'course_id',copy_course_id,'lesson_id',lesson_id,'pricing_version',pricing_version,'consented_at',consented_at)),'[]'::jsonb) FROM copy_generation_consents WHERE learner_id=$1`},
		{table: "course_reviews", query: `SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM course_reviews r WHERE learner_id=$1`},
		{table: "course_review_screenings", query: `SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM course_review_screenings r WHERE learner_id=$1`},
		{table: "course_review_submissions", query: `SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) FROM course_review_submissions r WHERE learner_id=$1`},
		{table: "content_reports", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'target_type',target_type,'target_id',target_id,'reason',reason,'text',text,'status',status,'created_at',created_at) ORDER BY created_at,id),'[]'::jsonb) FROM content_reports WHERE reporter_id=$1`},
		{table: "moderation_actions", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'target_type',target_type,'course_id',course_id,'action',action,'reason_code',reason_code,'reason',reason,'severe',severe,'created_at',created_at) ORDER BY created_at,id),'[]'::jsonb) FROM moderation_actions WHERE author_id=$1`},
		{table: "moderation_appeals", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'action_id',action_id,'text',text,'status',status,'decision_reason',decision_reason,'created_at',created_at,'decided_at',decided_at) ORDER BY created_at,id),'[]'::jsonb) FROM moderation_appeals WHERE author_id=$1`},
		{table: "publishing_bans", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('action_id',action_id,'created_at',created_at)),'[]'::jsonb) FROM publishing_bans WHERE learner_id=$1`},
		{table: "moderator_grants", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('account_id',account_id,'granted_at',granted_at)),'[]'::jsonb) FROM moderator_grants WHERE account_id=$1`},
		{table: "marketplace_listings", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('course_id',course_id,'version',version,'category',category,'language',language,'tags',tags,'published_at',published_at,'delisted_at',delisted_at)),'[]'::jsonb) FROM marketplace_listings WHERE owner_id=$1`},
		{table: "course_invites", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',i.id,'direction',CASE WHEN i.sender_id=$1 THEN 'sent' ELSE 'received' END,'course_id',i.course_id,'method',i.method,'status',CASE WHEN i.status='revoked' AND i.cancel_reason='block' THEN 'pending' ELSE i.status END,'created_at',i.created_at,'expires_at',i.expires_at,'resolved_at',CASE WHEN i.cancel_reason IS NULL THEN i.resolved_at END,'other_username',u.username) ORDER BY i.created_at,i.id),'[]'::jsonb) FROM course_invites i LEFT JOIN learner_usernames u ON u.learner_id=CASE WHEN i.sender_id=$1 THEN i.recipient_id ELSE i.sender_id END WHERE i.sender_id=$1 OR (i.recipient_id=$1 AND i.delivered AND i.cancel_reason IS NULL)`},
		{table: "course_copies", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('course_id',copy_course_id,'version',version,'lock_version',lock_version,'forked',forked_at IS NOT NULL,'forked_at_lesson',forked_at_lesson,'source',source,'example_slug',example_slug,'character_cast',character_cast,'created_at',created_at,'updated_at',updated_at)),'[]'::jsonb) FROM course_copies WHERE learner_id=$1`},
		{table: "learner_blocks", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('created_at',b.created_at,'blocked_username',u.username)),'[]'::jsonb) FROM learner_blocks b JOIN learner_usernames u ON u.learner_id=b.blocked_id WHERE b.blocker_id=$1`},
		{table: "learners", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'display_name',display_name,'created_at',created_at,'birth_date',birth_date)),'[]'::jsonb) FROM learners WHERE id=$1`},
		{table: "learner_profiles", query: `SELECT COALESCE(jsonb_agg(to_jsonb(p)),'[]'::jsonb) FROM learner_profiles p WHERE learner_id=$1`},
		{table: "auth_identities", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('email',email,'created_at',created_at)),'[]'::jsonb) FROM auth_identities WHERE learner_id=$1`},
		{table: "auth_provider_identities", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('provider',provider,'verified_email',verified_email,'created_at',created_at)),'[]'::jsonb) FROM auth_provider_identities WHERE learner_id=$1`},
		{table: "auth_sessions", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'created_at',created_at,'expires_at',expires_at,'revoked_at',revoked_at)),'[]'::jsonb) FROM auth_sessions WHERE learner_id=$1`},
		{table: "credit_entries", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'amount',amount,'kind',kind,'reference',reference,'created_at',created_at)),'[]'::jsonb) FROM credit_entries WHERE learner_id=$1`},
		{table: "pricing_quotes", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',q.id,'pricing_version',q.pricing_version,'snapshot',q.snapshot,'created_at',q.created_at,'expires_at',q.expires_at,'accepted_at',c.accepted_at)),'[]'::jsonb) FROM pricing_quotes q LEFT JOIN pricing_quote_consents c ON c.quote_id=q.id WHERE q.learner_id=$1`},
		{table: "pricing_admin_grants", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('account_id',account_id,'granted_at',granted_at)),'[]'::jsonb) FROM pricing_admin_grants WHERE account_id=$1`},
		{table: "credit_timezones", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'time_zone',time_zone,'effective_at',effective_at,'created_at',created_at)),'[]'::jsonb) FROM credit_timezones WHERE learner_id=$1`},
		{table: "lesson_teach_backs", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('lesson_stub_id',lesson_stub_id,'turn',turn,'messages',messages,'response',response,'updated_at',updated_at)),'[]'::jsonb) FROM lesson_teach_backs WHERE learner_id=$1`},
		{table: "lesson_interaction_answers", query: `SELECT COALESCE(jsonb_agg(jsonb_build_object('lesson_stub_id',lesson_stub_id,'kind',kind,'input',input,'answer_text',answer_text,'grades',grades,'misconception',misconception,'coverage',coverage,'created_at',created_at) ORDER BY created_at),'[]'::jsonb) FROM lesson_interaction_answers WHERE learner_id=$1`},
	}
	for _, table := range []string{"builder_sessions", "builder_session_turns", "builder_session_operations", "builder_plans", "builder_creations", "builder_preview_versions", "builder_revisions", "builder_approvals", "builder_build_requests", "builder_build_lessons"} {
		queries = append(queries, exportQuery{table: table, query: "SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM " + table + " t WHERE learner_id=$1"})
	}
	for _, table := range []string{"credit_subscription_schedule", "credit_subscription_revocations", "credit_subscription_cancellations"} {
		queries = append(queries, exportQuery{table: table, query: "SELECT COALESCE(jsonb_agg(to_jsonb(g)),'[]'::jsonb) FROM " + table + " g JOIN credit_subscription_terms t USING(period_key) JOIN credit_subscriptions s USING(subscription_id) JOIN credit_checkout_orders o ON o.id=s.order_id WHERE o.learner_id=$1"})
	}
	for _, table := range []string{"credit_check_ins", "course_replan_proposals", "course_instructions", "lesson_instruction_snapshots", "slide_narrations", "quick_notes", "quick_note_enrichments", "quick_note_chat_sources", "quick_note_anchors", "quick_note_format_turns", "guided_chat_drafts", "bookmarks", "xp_events", "daily_goal_achievements", "streak_state", "streak_days", "streak_breaks", "streak_freeze_inventory", "streak_freeze_milestones", "streak_day_protections", "league_memberships", "league_week_results", "character_create_jobs", "characters", "character_screenings", "course_casts", "lesson_cast_snapshots", "lesson_playback_sync_events", "lesson_playback_positions", "lesson_manifests", "course_creations", "courses", "course_units", "course_lesson_stubs", "course_enrollments", "tutor_threads", "tutor_messages", "tutor_turns", "lesson_generations", "generated_lessons", "lesson_slides", "lesson_questions", "lesson_retry_pools", "topic_schedules", "review_sessions", "review_answers", "lesson_test_sessions", "lesson_test_answers", "lesson_test_answer_operations", "lesson_completion_outbox", "lesson_completion_summaries", "lesson_test_variant_snapshots", "credit_checkout_orders", "credit_jobs", "credit_outbox", "learner_usernames", "learner_social_settings"} {
		queries = append(queries, exportQuery{table: table, query: "SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM " + table + " t WHERE learner_id=$1"})
	}
	for _, table := range []string{"credit_allocations", "credit_usage"} {
		queries = append(queries, exportQuery{table: table, query: "SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM " + table + " t JOIN credit_jobs j ON j.id=t.job_id WHERE j.learner_id=$1"})
	}
	for _, table := range []string{"credit_cost_counters", "credit_artifacts"} {
		queries = append(queries, exportQuery{table: table, query: "SELECT COALESCE(jsonb_agg(to_jsonb(t)),'[]'::jsonb) FROM " + table + " t WHERE owner_reference=encode(sha256(convert_to($1::text,'UTF8')),'hex')"})
	}
	for _, item := range queries {
		var raw []byte
		if err := s.pool.QueryRow(ctx, item.query, id).Scan(&raw); err != nil {
			respond(w, 503, map[string]string{"error": "Could not prepare account export. Retry."})
			return
		}
		tables[item.table] = json.RawMessage(raw)
	}
	now := time.Now().UTC()
	w.Header().Set("Content-Disposition", `attachment; filename="duolify-account-export.json"`)
	respond(w, 200, map[string]any{"schema_version": 1, "exported_at": now, "expires_at": now.Add(7 * 24 * time.Hour), "tables": tables})
}

func (s *Service) deleteAccount(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Confirmation string `json:"confirmation"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	err := d.Decode(&in)
	var extra any
	if err != nil || !errors.Is(d.Decode(&extra), io.EOF) || in.Confirmation != "DELETE" {
		respond(w, 400, map[string]string{"error": "Type DELETE to confirm account removal."})
		return
	}
	ctx := r.Context()
	id := contextID(r)
	var learner string
	if err := s.pool.QueryRow(ctx, "SELECT id::text FROM learners WHERE id=$1", id).Scan(&learner); err != nil {
		respond(w, 404, map[string]string{"error": "Account data is unavailable."})
		return
	}
	ref := LearnerReference(learner)
	clerkQueued := false
	// The external intent is durable first: a failed SQL commit cannot resurrect
	// this learner on restore. Retrying writes the same immutable object.
	if s.deletionLedger == nil || s.deletionLedger.Append(ctx, ref) != nil {
		respond(w, 503, map[string]string{"error": "Could not request account removal. Retry."})
		return
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		respond(w, 503, map[string]string{"error": "Could not request account removal. Retry."})
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Serialize identity binding with the erasure snapshot; the subject lock below
	// additionally coordinates the outbox with the external deletion worker.
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('clerk-link-erasure',0))"); err != nil {
		failure(w, err)
		return
	}
	if _, err = tx.Exec(ctx, "SELECT release_deleted_credit_jobs($1)", ref); err == nil {
		_, err = tx.Exec(ctx, "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE learner_id=$1", id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE credit_entries SET learner_id=NULL,owner_reference=$2 WHERE learner_id=$1", id, ref)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE credit_timezones SET learner_id=NULL,owner_reference=$2 WHERE learner_id=$1", id, ref)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE pricing_quotes SET learner_id=NULL WHERE learner_id=$1", id)
	}
	if err == nil {
		// Payment Sessions, inbox, outcomes and redacted payloads link through this
		// immutable order only. Severing it erases their learner identity together.
		_, err = tx.Exec(ctx, "UPDATE credit_checkout_orders SET learner_id=NULL WHERE learner_id=$1", id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "DELETE FROM pricing_admin_grants WHERE account_id=$1", id)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "INSERT INTO account_deletion_tombstones(learner_reference) VALUES($1) ON CONFLICT DO NOTHING", ref)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "INSERT INTO posthog_person_deletion_requests(distinct_id) VALUES($1::uuid) ON CONFLICT DO NOTHING", learner)
	}
	if err == nil {
		// The Clerk user id cascades away with the learner row: queue its deletion first.
		clerkQueued, err = queueClerkUserDeletion(ctx, tx, learner, s.deletionLedger)
	}
	if err == nil {
		// The cascade below removes the rows naming the learner's private objects: ledger them first.
		err = QueuePrivateObjectPurges(ctx, tx, learner, ObjectPurgeRetention)
	}
	if err == nil {
		err = s.clearEmailAuthentication(ctx, tx, learner)
	}
	if err == nil {
		_, err = tx.Exec(ctx, "DELETE FROM learners WHERE id=$1", id)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		respond(w, 503, map[string]string{"error": "Could not request account removal. Retry."})
		return
	}
	slog.InfoContext(ctx, "posthog person deletion queued; worker credentials required", "count", 1)
	posthogAccepted := false
	if s.personDeleter != nil {
		requestCtx, cancel := context.WithTimeout(ctx, 6*time.Second)
		if s.personDeleter.DeletePerson(requestCtx, learner) == nil {
			posthogAccepted = true
			// Best effort: a leftover pending row is retried later and deleting a person twice is harmless.
			_, _ = s.pool.Exec(ctx, "DELETE FROM posthog_person_deletion_requests WHERE distinct_id=$1::uuid", learner)
		}
		cancel()
	}
	clearWebCookie(w, r)
	respond(w, 200, map[string]any{"deleted": true, "deleted_at": time.Now().UTC(), "posthog_deletion_accepted": posthogAccepted, "clerk_user_deletion_queued": clerkQueued, "retained_financial_reference": ref})
}

// ApplyDeletionTombstones is called after restoring a database and before its
// HTTP listener opens. It deletes any personal account whose pseudonym matches
// a durable tombstone, while leaving null-linked financial rows intact.
func ApplyDeletionTombstones(ctx context.Context, pool *pgxpool.Pool) error {
	if err := applyThreadDeletionTombstones(ctx, pool); err != nil {
		return err
	}
	rows, err := pool.Query(ctx, "SELECT id::text FROM learners")
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('clerk-link-erasure',0))"); err != nil {
		return err
	}

	for _, id := range ids {
		ref := LearnerReference(id)
		var exists bool
		if err = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM account_deletion_tombstones WHERE learner_reference=$1)", ref).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			continue
		}
		if _, err = tx.Exec(ctx, "SELECT release_deleted_credit_jobs($1)", ref); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE auth_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE learner_id=$1::uuid", id); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE credit_entries SET learner_id=NULL,owner_reference=$2 WHERE learner_id=$1::uuid", id, ref); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE credit_debt_history SET learner_id=NULL,owner_reference=$2 WHERE learner_id=$1::uuid", id, ref); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE credit_timezones SET learner_id=NULL,owner_reference=$2 WHERE learner_id=$1::uuid", id, ref); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE pricing_quotes SET learner_id=NULL WHERE learner_id=$1::uuid", id); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE credit_checkout_orders SET learner_id=NULL WHERE learner_id=$1::uuid", id); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM pricing_admin_grants WHERE account_id=$1::uuid", id); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO posthog_person_deletion_requests(distinct_id) VALUES($1::uuid) ON CONFLICT DO NOTHING", id); err != nil {
			return err
		}
		if _, err = queueClerkUserDeletion(ctx, tx, id); err != nil {
			return err
		}
		if err = QueuePrivateObjectPurges(ctx, tx, id, ObjectPurgeRetention); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "DELETE FROM learners WHERE id=$1::uuid", id); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// clearEmailAuthentication erases pending codes and email-linked throttle hashes
// before identity cascades remove the email. Shared IP budgets stay intact.
func (s *Service) clearEmailAuthentication(ctx context.Context, tx pgx.Tx, learner string) error {
	rows, err := tx.Query(ctx, "SELECT email FROM auth_identities WHERE learner_id=$1::uuid", learner)
	if err != nil {
		return err
	}
	var emails []string
	for rows.Next() {
		var email string
		if err = rows.Scan(&email); err != nil {
			rows.Close()
			return err
		}
		emails = append(emails, email)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, email := range emails {
		if _, err = tx.Exec(ctx, "DELETE FROM auth_codes WHERE email=$1", email); err != nil {
			return err
		}
		// Per-email/IP keys are registered alongside their email-wide delivery key.
		if _, err = tx.Exec(ctx, "DELETE FROM auth_rate_limits WHERE key_hash=$1 OR email_hash=$1", keyedHash(s.rateKey, "delivery-email:"+email)); err != nil {
			return err
		}
	}
	return nil
}

// applyThreadDeletionTombstones removes tutor threads a Learner deleted after the restored backup was
// taken: their text is erased again and notes saved from them read "source unavailable".
func applyThreadDeletionTombstones(ctx context.Context, pool *pgxpool.Pool) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for _, q := range []string{
		"UPDATE quick_note_chat_sources SET unavailable=true,thread_id=NULL,message_id=NULL WHERE thread_id IN (SELECT thread_id FROM tutor_thread_deletion_tombstones)",
		"UPDATE tutor_turns SET user_message_id=NULL,assistant_message_id=NULL,speaker_key=NULL,character_id=NULL,character_version=NULL,cast_source=NULL,cast_version=NULL,persona_fallback=NULL WHERE thread_id IN (SELECT thread_id FROM tutor_thread_deletion_tombstones)",
		"DELETE FROM tutor_threads WHERE id IN (SELECT thread_id FROM tutor_thread_deletion_tombstones)",
	} {
		if _, err = tx.Exec(ctx, q); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

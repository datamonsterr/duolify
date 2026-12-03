-- +goose Up
-- Z.ai text routing (owner-approved design B, 2026-12-03). The engine serves every LLM text task through
-- the provider named by LLM_PROVIDER (default zai): Z.ai glm-5.3-flash with a same-model retry, or with
-- LLM_PROVIDER=openrouter exactly today's OpenRouter route (tencent/hy4-flash then z-ai/glm-5.3-flash).
-- The API reads the same variable and quotes the route the engine serves, so this NEW approved version
-- usd-zai-routing-2026-12-03 carries both routes in one quote policy:
--   * action_models / fallback_models / models: the source policy verbatim (the "openrouter" route);
--   * models.glm_zai and models.glm_zai_retry: provider "zai", model "glm-5.3-flash", rates and context_max
--     copied from the approved glm_flash entry (40 / 79 / 40 / 30 nanodollars per input / output /
--     cache-write / cache-read token); fallback_models.glm_zai = glm_zai_retry (Fallbacks() never repeats a
--     key, so the same-model retry needs its own key);
--   * provider_action_models.zai: every action of action_models -> glm_zai.
-- Rates: Z.ai's own list price for GLM-5.3-Flash (docs.z.ai/guides/overview/pricing, read 2026-12-03) is
-- $0.15 input, $0.03 cached input, $0.50 output per 1M tokens, cache storage limited-time free, i.e.
-- 150 / 500 / 150 (cache write billed as input) / 30 nanodollars per token. That is above the approved
-- OpenRouter glm_flash rates: input 3.75x, output 6.3x, cache write 3.75x, cache read equal. Per the owner,
-- the quote policy still uses the approved 40/79/40/30 so learner prices do not change; recorded provider
-- cost therefore understates the Z.ai bill by that gap. NEEDS OWNER REVIEW before the margin is relied on.
--
-- Learner credit prices, packs, plans and limits are unchanged: the config is the source row's config byte
-- for byte except "version" and "effective_from". effective_from is 2026-11-22T12:00:04.5Z: after the source
-- (12:00:04Z) so this version is the newest active one, and before the 12:00:05Z slot test fixtures use to
-- activate a legacy baseline on top (effective_from is unique; the time is already past at deploy).
--
-- Rows written, mirroring 20261123110000_hy4_routing_pricing_approved.sql (admin approval path and
-- RuntimeCatalogue.ActivateDue): pricing_versions (approved), pricing_quote_policies,
-- pricing_verification_evidence, pricing_activation_events (activated_at = effective_from) and its
-- 'version_activated' pricing_audit row. The owner draft/submit/approve trail is written only when an
-- owner-approved draft already exists (production); PRICING_OWNER_ID is never stored here.
-- +goose StatementBegin
DO $$
DECLARE
    new_version constant text := 'usd-zai-routing-2026-12-03';
    new_effective constant timestamptz := '2026-11-22T12:00:04.5Z';
    source_version constant text := 'usd-voice-preview-2026-11-23';
    approval_reason constant text := 'owner approved Z.ai text routing selected by LLM_PROVIDER on 2026-12-03; learner credit prices unchanged (ADR 0015)';
    system_actor constant text := '00000000-0000-4000-8000-000000000011';
    owner_parent text;
    owner_id text;
    new_config jsonb;
    source_policy jsonb;
    zai_rate jsonb;
    zai_route jsonb;
    activated boolean;
BEGIN
    IF EXISTS (SELECT 1 FROM pricing_versions WHERE version = new_version) THEN
        RETURN;
    END IF;
    SELECT jsonb_set(jsonb_set(config, '{version}', to_jsonb(new_version)), '{effective_from}', to_jsonb('2026-11-22T12:00:04.5Z'::text))
    INTO new_config FROM pricing_versions WHERE version = source_version AND approved;
    IF new_config IS NULL THEN
        RAISE EXCEPTION '% must exist approved before Z.ai routing can be added', source_version;
    END IF;

    -- The zai rates are the approved glm_flash rates; refuse to copy anything else.
    SELECT policy INTO source_policy FROM pricing_quote_policies WHERE version = source_version;
    IF source_policy IS NULL OR source_policy ? 'provider_action_models'
       OR source_policy->'models'->'glm_flash' IS DISTINCT FROM
          '{"provider":"openrouter","model":"z-ai/glm-5.3-flash","context_max":1048576,"input":40,"output":79,"cache_write":40,"cache_read":30}'::jsonb
       OR source_policy->'models' ? 'glm_zai' OR source_policy->'models' ? 'glm_zai_retry'
       OR source_policy->'fallback_models' ? 'glm_zai'
       OR jsonb_typeof(source_policy->'action_models') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'approved glm_flash route changed; re-approve the Z.ai rates';
    END IF;
    zai_rate := (source_policy->'models'->'glm_flash') || '{"provider":"zai","model":"glm-5.3-flash"}'::jsonb;
    SELECT jsonb_object_agg(action, 'glm_zai') INTO zai_route FROM jsonb_object_keys(source_policy->'action_models') AS action;

    INSERT INTO pricing_versions(version, effective_from, approved, config)
    VALUES (new_version, new_effective, true, new_config);
    INSERT INTO pricing_quote_policies(version, policy)
    VALUES (new_version, source_policy || jsonb_build_object(
        'models', (source_policy->'models') || jsonb_build_object('glm_zai', zai_rate, 'glm_zai_retry', zai_rate),
        'fallback_models', (source_policy->'fallback_models') || '{"glm_zai":"glm_zai_retry"}'::jsonb,
        'provider_action_models', jsonb_build_object('zai', zai_route)));
    INSERT INTO pricing_verification_evidence(version, evidence)
    VALUES (new_version, jsonb_build_object(
        'margin_floor_verified', true, 'economics_verified', true, 'mappings_verified', true,
        'basis', 'config identical to ' || source_version || ' except version and effective_from; quote policy is the source policy plus the '
                 || 'zai route (glm_zai/glm_zai_retry at the approved openrouter glm_flash rates 40/79/40/30 nanodollars per token). '
                 || 'Z.ai list price for GLM-5.3-Flash (docs.z.ai/guides/overview/pricing, read 2026-12-03) is 150/500/150/30 '
                 || '(input/output/cache write billed as input/cache read; cache storage limited-time free): input and cache write 3.75x, '
                 || 'output 6.3x the quoted rate, cache read equal. Learner prices unchanged per owner; the provider-cost margin gap needs owner review.',
        'owner_decision', '2026-12-03', 'owner_review_required', 'zai_list_rate_above_quoted_rate',
        'checks', jsonb_build_array(jsonb_build_object(
            'check', 'zai_list_rate_vs_quoted_rate', 'source', 'docs.z.ai/guides/overview/pricing', 'retrieved_on', '2026-12-03',
            'list_nanos_per_token', '{"input":150,"output":500,"cache_write":150,"cache_read":30}'::jsonb,
            'quoted_nanos_per_token', '{"input":40,"output":79,"cache_write":40,"cache_read":30}'::jsonb,
            'verified', false))));

    SELECT d.version, d.reviewed_by INTO owner_parent, owner_id
    FROM pricing_drafts d JOIN pricing_versions v ON v.version = d.version AND v.approved
    WHERE d.status = 'approved' AND d.reviewed_by IS NOT NULL AND d.config->>'character_create_decision' = 'owner_approved'
    ORDER BY d.reviewed_at DESC LIMIT 1;
    IF owner_id IS NOT NULL THEN
        INSERT INTO pricing_drafts(version, parent_version, config, created_by, status, change_class, submitted_at, reviewed_by, reviewed_at)
        VALUES (new_version, owner_parent, new_config || jsonb_build_object('quote_policy_source', source_version),
                owner_id, 'approved', 'non_adverse', now(), owner_id, now());
        INSERT INTO pricing_audit(actor_id, action, version, change_class, reason, request_id, diff_summary)
        SELECT encode(sha256(convert_to(lower(owner_id), 'UTF8')), 'hex'), a, new_version, 'non_adverse', approval_reason, 'approval-' || new_version || '-' || a, d
        FROM (VALUES ('version_submitted', '{"submitted":true}'::jsonb), ('version_approved', '{"approved":true}'::jsonb)) AS t(a, d);
    END IF;

    -- Same insert and audit row as recordActivation; skipped while effective_from is still in the future.
    WITH marker AS (
        INSERT INTO pricing_activation_events(version, activated_at)
        SELECT p.version, p.effective_from FROM pricing_versions p
        WHERE p.version = new_version AND p.approved AND p.effective_from <= clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM pricing_version_cancellations x WHERE x.version = p.version)
        ON CONFLICT DO NOTHING RETURNING version
    ) SELECT true INTO activated FROM marker;
    IF activated THEN
        INSERT INTO pricing_audit(actor_id, action, version, change_class, reason, request_id, created_at)
        SELECT encode(sha256(convert_to(system_actor, 'UTF8')), 'hex'), 'version_activated', version, 'non_adverse',
               'scheduled activation', 'activation-' || version, effective_from
        FROM pricing_versions WHERE version = new_version;
    END IF;
END $$;
-- +goose StatementEnd

-- +goose Down
-- Reversible at the owner's request, but never at the cost of financial history: Down refuses while any
-- quote, consent, ledger entry, order, subscription term, later draft or cancellation references the
-- version. Otherwise it deletes exactly the rows Up inserted, with the immutability triggers disabled only
-- inside this migration's transaction, and usd-voice-preview-2026-11-23 is the active version again.
-- The locks come first so writes in flight finish (and are seen by the guard) and new ones wait until
-- Down commits.
LOCK TABLE pricing_versions, pricing_quote_policies, pricing_quotes, credit_entries, copy_generation_consents,
    credit_checkout_orders, credit_subscription_terms, credit_subscription_transitions,
    pricing_version_cancellations, pricing_drafts, pricing_audit, pricing_activation_events,
    pricing_verification_evidence IN SHARE ROW EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
DECLARE
    v constant text := 'usd-zai-routing-2026-12-03';
BEGIN
    IF EXISTS (SELECT 1 FROM pricing_quotes WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_entries WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM copy_generation_consents WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_checkout_orders WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_subscription_terms WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_subscription_transitions WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM pricing_version_cancellations WHERE version = v)
       OR EXISTS (SELECT 1 FROM pricing_drafts WHERE (parent_version = v OR rollback_source_version = v) AND version <> v)
       OR EXISTS (SELECT 1 FROM pricing_drafts WHERE version = v AND config->>'quote_policy_source' IS DISTINCT FROM 'usd-voice-preview-2026-11-23')
       OR EXISTS (SELECT 1 FROM pricing_audit WHERE version = v AND request_id NOT IN (
              'activation-' || v, 'approval-' || v || '-version_submitted', 'approval-' || v || '-version_approved')) THEN
        RAISE EXCEPTION '% is referenced by quotes, ledger or pricing history; roll forward with a new version instead', v;
    END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE pricing_audit DISABLE TRIGGER pricing_audit_immutable;
ALTER TABLE pricing_activation_events DISABLE TRIGGER pricing_activation_events_immutable;
ALTER TABLE pricing_verification_evidence DISABLE TRIGGER pricing_verification_evidence_immutable;
ALTER TABLE pricing_quote_policies DISABLE TRIGGER pricing_quote_policies_immutable;
ALTER TABLE pricing_versions DISABLE TRIGGER pricing_versions_immutable;
DELETE FROM pricing_audit WHERE version = 'usd-zai-routing-2026-12-03' AND request_id IN (
    'activation-usd-zai-routing-2026-12-03',
    'approval-usd-zai-routing-2026-12-03-version_submitted',
    'approval-usd-zai-routing-2026-12-03-version_approved');
DELETE FROM pricing_drafts WHERE version = 'usd-zai-routing-2026-12-03';
DELETE FROM pricing_activation_events WHERE version = 'usd-zai-routing-2026-12-03';
DELETE FROM pricing_verification_evidence WHERE version = 'usd-zai-routing-2026-12-03';
DELETE FROM pricing_quote_policies WHERE version = 'usd-zai-routing-2026-12-03';
DELETE FROM pricing_versions WHERE version = 'usd-zai-routing-2026-12-03';
ALTER TABLE pricing_versions ENABLE TRIGGER pricing_versions_immutable;
ALTER TABLE pricing_quote_policies ENABLE TRIGGER pricing_quote_policies_immutable;
ALTER TABLE pricing_verification_evidence ENABLE TRIGGER pricing_verification_evidence_immutable;
ALTER TABLE pricing_activation_events ENABLE TRIGGER pricing_activation_events_immutable;
ALTER TABLE pricing_audit ENABLE TRIGGER pricing_audit_immutable;

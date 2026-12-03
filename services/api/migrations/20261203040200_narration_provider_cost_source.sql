-- +goose Up
-- An unapproved cost-policy source for the pricing admin approval workflow.
INSERT INTO pricing_versions(version,effective_from,approved,config)
SELECT 'usd-openrouter-narration-cost-unapproved','2099-01-01T00:00:00Z',false,
       config || '{"version":"usd-openrouter-narration-cost-unapproved","effective_from":"2099-01-01T00:00:00Z"}'::jsonb
FROM pricing_versions WHERE version='usd-voice-preview-2026-11-23' AND approved;

INSERT INTO pricing_quote_policies(version,policy)
SELECT 'usd-openrouter-narration-cost-unapproved', policy || '{
  "openrouter_audio_rates": {
    "hexgrad/kokoro-82m": {"usd_nanos_per_character":990,"max_usd_nanos_per_character":4000},
    "microsoft/mai-voice-2.1-flash": {"usd_nanos_per_character":15000,"max_usd_nanos_per_character":15000}
  }
}'::jsonb
FROM pricing_quote_policies WHERE version='usd-voice-preview-2026-11-23';

-- +goose Down
-- Reversible at the owner's request, but never at the cost of financial history: Down refuses while any
-- quote, ledger entry, consent, order, subscription term, cancellation, draft or audit row references the
-- unapproved version. Otherwise it deletes exactly the rows Up inserted, with the immutability triggers
-- disabled only inside this migration's transaction. The locks come first so writes in flight finish
-- (and are seen by the guard) and new ones wait until Down commits.
LOCK TABLE pricing_versions, pricing_quote_policies, pricing_quotes, credit_entries, copy_generation_consents,
    credit_checkout_orders, credit_subscription_terms, credit_subscription_transitions,
    pricing_version_cancellations, pricing_drafts, pricing_audit, pricing_activation_events,
    pricing_verification_evidence IN SHARE ROW EXCLUSIVE MODE;
-- +goose StatementBegin
DO $$
DECLARE
    v constant text := 'usd-openrouter-narration-cost-unapproved';
BEGIN
    IF EXISTS (SELECT 1 FROM pricing_quotes WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_entries WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM copy_generation_consents WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_checkout_orders WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_subscription_terms WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM credit_subscription_transitions WHERE pricing_version = v)
       OR EXISTS (SELECT 1 FROM pricing_version_cancellations WHERE version = v)
       OR EXISTS (SELECT 1 FROM pricing_drafts WHERE version = v OR parent_version = v OR rollback_source_version = v)
       OR EXISTS (SELECT 1 FROM pricing_audit WHERE version = v)
       OR EXISTS (SELECT 1 FROM pricing_activation_events WHERE version = v)
       OR EXISTS (SELECT 1 FROM pricing_verification_evidence WHERE version = v) THEN
        RAISE EXCEPTION '% is referenced by quotes, ledger or pricing history; roll forward with a new version instead', v;
    END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE pricing_quote_policies DISABLE TRIGGER pricing_quote_policies_immutable;
ALTER TABLE pricing_versions DISABLE TRIGGER pricing_versions_immutable;
DELETE FROM pricing_quote_policies WHERE version = 'usd-openrouter-narration-cost-unapproved';
DELETE FROM pricing_versions WHERE version = 'usd-openrouter-narration-cost-unapproved';
ALTER TABLE pricing_versions ENABLE TRIGGER pricing_versions_immutable;
ALTER TABLE pricing_quote_policies ENABLE TRIGGER pricing_quote_policies_immutable;

use super::*;

#[test]
fn kappa_handles_agreement_disagreement_and_degenerate_labels() {
    assert_eq!(
        kappa(&[true, true, false, false], &[true, true, false, false]),
        Some(1.0)
    );
    assert_eq!(
        kappa(&[true, true, false, false], &[false, false, true, true]),
        Some(-1.0)
    );
    assert_eq!(kappa(&[true, true], &[true, true]), None);
}

#[test]
fn family_check_reads_bare_provider_model_ids() {
    // Z.ai serves `glm-5.3-flash` without a vendor prefix (ADR 0030).
    check_family("anthropic/claude-haiku-5.5", "glm-5.3-flash").unwrap();
    assert!(check_family("z-ai/glm-5.1", "glm-5.3-flash").is_err());
    assert!(check_family("anthropic/claude-haiku-5.5", "").is_err());
}

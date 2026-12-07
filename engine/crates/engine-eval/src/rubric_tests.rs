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

#[test]
fn r1_prefers_lesson_plan_objective_over_stub_goal() {
    for (goal, objective, expected) in [
        ("Understand phases", "Explain Moon phases", true),
        ("Explain Moon phases", "Understand phases", false),
    ] {
        let input = serde_json::json!({
            "learner": {"locale": "en"},
            "lesson": {"goal": goal, "plan": {"objective": objective}},
        });
        assert_eq!(static_checks(&input, &Value::Null)["R1"], expected);
    }
}

#[test]
fn judged_includes_kr5_criteria_and_prompts_cover_concreteness_analogy_and_first_principles() {
    for criterion in ["R11", "R12", "R13"] {
        assert!(
            JUDGED.contains(&criterion),
            "JUDGED missing {criterion}: {JUDGED:?}"
        );
    }
    let r11 = prompt("R11", &serde_json::json!({}), "{}");
    let r11_lower = r11.to_lowercase();
    assert!(
        r11_lower.contains("concreteness fading")
            && r11_lower.contains("concrete example")
            && r11_lower.contains("diagram")
            && r11_lower.contains("rule")
            && !r11.contains("FAIL."),
        "R11 prompt missing concreteness fading rubric: {r11}"
    );
    let r12 = prompt("R12", &serde_json::json!({}), "{}");
    let r12_lower = r12.to_lowercase();
    assert!(
        r12_lower.contains("analogy")
            && r12_lower.contains("where it breaks")
            && !r12.contains("FAIL."),
        "R12 prompt missing analogy rubric: {r12}"
    );
    let r13 = prompt("R13", &serde_json::json!({}), "{}");
    let r13_lower = r13.to_lowercase();
    assert!(
        r13_lower.contains("rests on: a, b") && r13.contains("2 to 3") && !r13.contains("FAIL."),
        "R13 prompt missing first-principles rubric: {r13}"
    );
}

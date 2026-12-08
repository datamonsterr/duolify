mod support;

use engine_studio::{Registry, RegistryCheck, Severity, validate};
use support::{course, registry, root};

#[test]
fn checked_in_course_and_registry_fixtures_validate() {
    let registry = registry();
    assert!(validate(&course(), &registry).is_empty());
    let options = RegistryCheck {
        require_baselines: std::env::var("DUOLIFY_STUDIO_REQUIRE_BASELINES").as_deref() == Ok("1"),
        require_v1_minimums: std::env::var("DUOLIFY_STUDIO_REQUIRE_V1_MINIMUMS").as_deref()
            == Ok("1"),
    };
    let issues = registry.check(options);
    if !options.require_baselines {
        assert!(issues.iter().any(|i| i.code == "registry.baseline_missing"));
    }
    assert!(
        issues.iter().all(|i| i.severity == Severity::Warning),
        "{issues:#?}"
    );
}

#[test]
fn registry_resolves_versions_without_falling_forward() {
    let registry = registry();
    assert_eq!(registry.get("bg:lab@1").unwrap().version, 1);
    assert_eq!(registry.get("bg:lab@2").unwrap().version, 2);
    assert!(registry.get("bg:lab@3").is_none());
    assert!(registry.get("bg:lab").is_none());
}

#[test]
fn strict_check_flags_the_missing_screenshot_and_minimums() {
    let issues = registry().check(RegistryCheck {
        require_baselines: true,
        require_v1_minimums: true,
    });
    for code in ["registry.baseline_missing", "registry.minimum_not_met"] {
        assert!(
            issues
                .iter()
                .any(|i| i.code == code && i.severity == Severity::Error)
        );
    }
}

#[test]
fn theme_tokens_are_verified_against_the_design_catalog() {
    let registry = Registry::load(
        &root().join("engine/studio/registry"),
        &serde_json::json!({}),
    )
    .unwrap();
    assert!(
        registry
            .check(RegistryCheck::default())
            .iter()
            .any(|i| { i.code == "registry.bad_token" && i.severity == Severity::Error })
    );
}

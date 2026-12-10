mod support;

use engine_studio::{Registry, Severity, validate};
use support::{course, registry, root};

#[test]
fn checked_in_course_and_registry_fixtures_validate() {
    let registry = registry();
    assert!(
        validate(&course(), registry)
            .iter()
            .all(|issue| issue.severity == Severity::Warning)
    );
    let issues = registry.check();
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
fn theme_tokens_are_verified_against_the_design_catalog() {
    let registry = Registry::load(
        &root().join("engine/studio/registry"),
        &serde_json::json!({}),
    )
    .unwrap();
    assert!(
        registry
            .check()
            .iter()
            .any(|i| { i.code == "registry.bad_token" && i.severity == Severity::Error })
    );
}

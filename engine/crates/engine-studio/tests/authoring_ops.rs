#[allow(dead_code)]
mod support;

use engine_studio::{AuthoringBrief, Draft, Severity};
use serde_json::json;

#[test]
fn replay_folds_to_the_same_document_and_idempotency_returns_original_result() {
    let brief = AuthoringBrief {
        course_id: "course".into(),
        lesson_id: "lesson".into(),
        scene_count: 1,
        ..Default::default()
    };
    let mut draft = Draft::new(support::registry(), &brief);
    let first = draft.call("1", "lesson_add", &json!({}));
    assert!(first.applied);
    let second = draft.call("2", "scene_add", &json!({"title":"One way to compare"}));
    assert!(second.applied);
    assert!(
        second
            .issues
            .iter()
            .any(|issue| issue.code == "cast.no_dialogue")
    );
    assert_eq!(
        draft.call("1", "scene_add", &json!({"title":"Replay"})),
        first
    );
    assert_eq!(draft.ops().len(), 2);
    assert_eq!(draft.fold(), draft.document().clone());
}

#[test]
fn rejected_write_reports_argument_path_and_corrected_write_is_logged() {
    let brief = AuthoringBrief {
        scene_count: 1,
        ..Default::default()
    };
    let mut draft = Draft::new(support::registry(), &brief);
    draft.call("1", "lesson_add", &json!({}));
    let invalid = draft.call(
        "2",
        "scene_add",
        &json!({"title":"Example","layout":"outside-the-kit"}),
    );
    assert!(!invalid.applied);
    assert!(
        invalid
            .issues
            .iter()
            .any(|issue| issue.path == "/layout" && issue.severity == Severity::Error)
    );
    assert_eq!(draft.ops().len(), 1);
    assert!(
        draft
            .call(
                "3",
                "scene_add",
                &json!({"title":"Example","layout":"layout:practice@1"})
            )
            .applied
    );
    assert_eq!(draft.ops().len(), 2);
}

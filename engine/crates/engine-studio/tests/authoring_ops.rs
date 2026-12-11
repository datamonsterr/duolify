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

#[test]
fn scene_write_rejects_gaps_unknown_ids_and_markup_without_partial_edits() {
    let brief = AuthoringBrief {
        scene_count: 3,
        ..Default::default()
    };
    let mut draft = Draft::new(support::registry(), &brief);
    draft.call("start", "lesson_add", &json!({}));
    let before = draft.document().clone();
    let gap = draft.call(
        "gap",
        "scene_write",
        &json!({"scene":2,"title":"Second scene"}),
    );
    assert_eq!(gap.issues[0].code, "scene.index");
    assert_eq!(gap.issues[0].detail["next_scene"], 1);
    let region = draft.call(
        "region",
        "scene_write",
        &json!({"scene":1,"title":"First scene","elements":[
            {"kind":"tap_reveal","region":"left","cards":[{"front":"Prompt","back":"Reveal"}]}
        ]}),
    );
    assert_eq!(region.issues[0].code, "id.unknown");
    assert_eq!(region.issues[0].path, "/elements/0/region");
    assert_eq!(
        region.issues[0].detail["valid_ids"],
        json!(["guide", "main", "title"])
    );
    let markup = draft.call(
        "markup",
        "scene_write",
        &json!({"scene":1,"title":"First scene","body":"<b>Reveal</b>","elements":[
            {"kind":"tap_reveal","region":"main","cards":[{"front":"Prompt","back":"Reveal"}]}
        ]}),
    );
    assert!(!markup.applied);
    assert_eq!(markup.issues[0].path, "/body");
    assert_eq!(draft.ops().len(), 1);
    assert_eq!(*draft.document(), before);

    let first = draft.call(
        "write",
        "scene_write",
        &json!({"scene":1,"title":"First scene"}),
    );
    assert!(first.applied, "{:?}", first.issues);
    assert_eq!(
        draft.call(
            "write",
            "scene_write",
            &json!({"scene":2,"title":"Duplicate"})
        ),
        first
    );
    let update = draft.call(
        "update",
        "scene_write",
        &json!({"scene":1,"title":"Updated scene"}),
    );
    assert!(update.applied);
    assert_eq!(draft.document().lessons[0].scenes.len(), 1);
    assert_eq!(draft.ops().len(), 3);
    assert_eq!(draft.fold(), *draft.document());
}

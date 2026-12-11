#[allow(dead_code)]
mod support;

use engine_studio::{AuthoringBrief, Draft, Element, Severity};
use serde_json::json;

#[test]
fn live_casting_scene_rejects_callout_that_overflows_the_guide_region() {
    let brief = AuthoringBrief {
        scene_count: 2,
        ..Default::default()
    };
    let mut draft = Draft::new(support::registry(), &brief);
    draft.call("start", "lesson_add", &json!({}));
    assert!(
        draft
            .call(
                "first",
                "scene_write",
                &json!({"scene":1,"title":"Nearest neighbors"})
            )
            .ok
    );

    // Scene 2 of live eval sample 03 from workflow run 48730437478.
    let mut scene = json!({
        "scene":2, "title":"Narrator's worked example", "layout":"layout:practice@1",
        "background":"bg:map-table@1", "checkpoint":"guess_first",
        "elements":[
            {"kind":"predict","region":"main","options":["Apple","Banana"],
             "prompt":"A new point sits close to two apples, far from any bananas. Its label?",
             "reveal":"Its nearest examples are apples, so it's an apple. Distance matters!"},
            {"kind":"text","region":"guide","role":"callout",
             "text":"Narrator: measure distances, find the closest example, copy its label."}
        ],
        "script":[
            "Narrator (off-screen): our new point lands near a cluster of apples.",
            "Measure the distance to every labeled example.",
            "The closest example is an apple, so we classify it as an apple.",
            "Distance matters!"
        ],
        "sfx":[{"at":"d2.start","sound":"sfx:ding@1"}],
        "transition_out":"transition:quick-fade@1"
    });
    let result = draft.call("oversize", "scene_write", &scene);
    assert!(!result.applied, "{:?}", result.issues);
    let issue = result
        .issues
        .iter()
        .find(|issue| issue.code == "layout.region_too_small")
        .expect("the compiler returns a fit issue to the authoring loop");
    assert_eq!(issue.path, "/lessons/0/scenes/1/elements/2/text");
    assert_eq!(issue.detail["region"], "guide");
    assert!(
        issue.detail["character_budget"]
            .as_u64()
            .is_some_and(|budget| budget < 70)
    );
    assert!(issue.detail["word_budget"].is_number());
    assert_eq!(draft.document().lessons[0].scenes.len(), 1);

    scene["elements"][1]["text"] = json!("Find it.");
    let repaired = draft.call("shorter", "scene_write", &scene);
    assert!(repaired.applied, "{:?}", repaired.issues);
}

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
    assert!(gap.issues[0].message.contains("Set scene to 1"));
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

#[test]
fn scene_write_shortens_titles_that_would_wrap_on_phone() {
    let brief = AuthoringBrief {
        scene_count: 2,
        ..Default::default()
    };
    let mut draft = Draft::new(support::registry(), &brief);
    draft.call("start", "lesson_add", &json!({}));

    for (number, title) in [
        (1, "Bienvenida: falsos amigos"),
        (2, "Hai dấu thanh đầu tiên"),
    ] {
        let result = draft.call(
            &format!("scene-{number}"),
            "scene_write",
            &json!({"scene":number,"title":title}),
        );
        assert!(result.applied, "{result:?}");
        let written = &draft.document().lessons[0].scenes[number - 1].elements[0];
        let Element::Text { text, .. } = written else {
            panic!("scene title should be text");
        };
        assert_ne!(text, title, "{title:?} should be shortened to one line");
    }
}

#[test]
fn tool_schema_feedback_lists_independent_argument_errors_together() {
    let brief = AuthoringBrief {
        scene_count: 1,
        ..Default::default()
    };
    let mut draft = Draft::new(support::registry(), &brief);
    draft.call("start", "lesson_add", &json!({}));
    let result = draft.call(
        "invalid",
        "scene_write",
        &json!({"scene":1,"title":42,"layout":"unknown","callback":"yes"}),
    );
    assert!(!result.ok);
    assert!(result.issues.len() >= 3, "{:?}", result.issues);
}

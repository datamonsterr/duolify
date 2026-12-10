mod support;

use engine_studio::{
    CastCharacter, CastRole, Expression, Severity, compile, compile_with_cast, validate,
};
use serde_json::{Value, json};
use support::registry;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../studio/fixtures/fun/fixture.duo.json"
    ))
    .unwrap()
}

fn slide(course: &engine_studio::CompiledCourse, lesson: &str, index: usize) -> String {
    let manifest: Value =
        serde_json::from_slice(&course.files[&format!("lessons/{lesson}/manifest.json")]).unwrap();
    let hash = manifest["slides"][index]["html_sha256"].as_str().unwrap();
    String::from_utf8(course.files[&format!("lessons/studio/html/{hash}.html")].clone()).unwrap()
}

#[test]
fn cast_roles_bind_custom_art_and_name_and_fall_back_per_role() {
    let doc = fixture();
    let default = slide(&compile(&doc, registry()).unwrap(), "banter", 0);
    for name in ["Glint", "Moss", "Echo"] {
        assert!(default.contains(name), "{name}");
    }

    let rig = |expression| {
        format!(
            "<svg viewBox=\"0 0 160 160\" data-expression=\"{expression}\"><circle cx=\"80\" cy=\"80\" r=\"54\" fill=\"#003366\"/></svg>"
        )
    };
    let mut host = CastCharacter {
        name: "Fern".into(),
        suppressed: false,
        expressions: [
            (Expression::Idle, rig("idle")),
            (Expression::Happy, rig("happy")),
            (Expression::Sad, rig("sad")),
            (Expression::Thinking, rig("thinking")),
            (Expression::Celebrate, rig("celebrate")),
        ]
        .into(),
        poses: Default::default(),
    };
    let with_host = |host: &CastCharacter| {
        slide(
            &compile_with_cast(&doc, registry(), &[(CastRole::Host, host.clone())].into()).unwrap(),
            "banter",
            0,
        )
    };
    let custom = with_host(&host);
    assert_eq!(custom.matches("Fern").count(), 2);
    assert_eq!(custom.matches("#003366").count(), 2);
    assert!(custom.contains("Moss") && custom.contains("Echo"));
    host.suppressed = true;
    assert_eq!(with_host(&host), default);
    host.suppressed = false;
    host.expressions
        .insert(Expression::Happy, "<svg onload='alert(1)'/>".into());
    assert_eq!(with_host(&host), default);
}

#[test]
fn drag_match_order_is_seeded_by_scene_and_stable() {
    let mut doc = fixture();
    let first = slide(&compile(&doc, registry()).unwrap(), "fun", 2);
    let right_order = |html: &str| {
        let mut found = [
            "Starting amount",
            "Extra amount paid",
            "Total in the account",
        ]
        .map(|label| (html.find(label).unwrap(), label));
        found.sort_unstable();
        found.map(|(_, label)| label)
    };
    let initial = right_order(&first);
    assert_eq!(first, slide(&compile(&doc, registry()).unwrap(), "fun", 2));
    assert!((0..12).any(|seed| {
        doc["lessons"][0]["scenes"][2]["id"] = json!(format!("matching-{seed}"));
        right_order(&slide(&compile(&doc, registry()).unwrap(), "fun", 2)) != initial
    }));
}

#[test]
fn rejects_widget_caps_and_exam_content_outside_closed_slots() {
    let base = fixture();
    let path = "/lessons/0/scenes/";
    let cases = [
        (0, "cards", json!([]), "schema.invalid", "/cards"),
        (
            1,
            "pairs",
            json!([{"term":"One","meaning":"Two"}]),
            "schema.invalid",
            "/pairs",
        ),
        (
            2,
            "pairs",
            json!(vec![json!({"left":"One","right":"Two"}); 6]),
            "schema.invalid",
            "/pairs",
        ),
        (
            3,
            "choices",
            json!([{"text":"A","marked":true,"reason":"A"},{"text":"B","marked":true,"reason":"B"}]),
            "widget.marked_choice",
            "/choices",
        ),
        (
            3,
            "choices",
            json!([{"text":"A","marked":true,"reason":"A"},{"text":"B","marked":false,"reason":"<svg>"}]),
            "text.markup",
            "/choices/1/reason",
        ),
        (
            4,
            "reveal",
            json!("字".repeat(121)),
            "text.too_long",
            "/reveal",
        ),
        (
            4,
            "answer",
            json!("an assignment"),
            "exam.content_in_scene",
            "/answer",
        ),
        (
            4,
            "options",
            json!([{"text":"A", "correct": true},"B"]),
            "exam.content_in_scene",
            "/options/0/correct",
        ),
    ];
    for (scene, field, value, code, suffix) in cases {
        let mut doc = base.clone();
        doc["lessons"][0]["scenes"][scene]["elements"][1][field] = value;
        let issues = validate(&doc, registry());
        let expected = format!("{path}{scene}/elements/1{suffix}");
        assert!(
            issues
                .iter()
                .any(|issue| issue.code == code && issue.path == expected),
            "{issues:?}"
        );
    }
    let mut doc = base;
    doc["lessons"][1]["scenes"][0]["elements"][2]["bubbles"][0]["line"] = json!("x".repeat(91));
    assert!(
        validate(&doc, registry())
            .iter()
            .any(|issue| issue.code == "text.too_long" && issue.path.ends_with("/bubbles/0/line"))
    );
}

#[test]
fn lints_long_runs_missing_banter_and_callbacks() {
    let mut doc = fixture();
    for scene in doc["lessons"][0]["scenes"].as_array_mut().unwrap() {
        scene["elements"].as_array_mut().unwrap().truncate(1);
    }
    doc["lessons"][0]["scenes"][4]["checkpoint"] = json!("guided-recall");
    doc["lessons"][1]["scenes"][0]["running_joke_callback"] = json!(false);
    let issues = validate(&doc, registry());
    let warning = |code, path| {
        issues
            .iter()
            .find(|issue| {
                issue.severity == Severity::Warning && issue.code == code && issue.path == path
            })
            .unwrap()
    };
    let pace = warning("pace.no_interaction", "/lessons/0/scenes/0");
    assert_eq!(
        pace.detail["scene_paths"],
        json!(
            (0..4)
                .map(|i| format!("/lessons/0/scenes/{i}"))
                .collect::<Vec<_>>()
        )
    );
    warning("cast.no_dialogue", "/lessons/0");
    warning("fun.no_callback", "/lessons/1");
    assert_eq!(
        issues
            .iter()
            .filter(|issue| issue.code == "fun.no_callback")
            .count(),
        1
    );
}

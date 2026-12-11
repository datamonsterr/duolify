use std::path::PathBuf;

use serde_json::{Value, json};

use crate::{Registry, compile};

fn inputs() -> (Value, Registry) {
    let root = PathBuf::from(
        std::env::var_os("CARGO_MANIFEST_DIR").unwrap_or_else(|| env!("CARGO_MANIFEST_DIR").into()),
    )
    .join("../../..");
    let tokens = serde_json::from_str(include_str!("../../../../docs/design/tokens.json")).unwrap();
    let registry = Registry::load(&root.join("engine/studio/registry"), &tokens).unwrap();
    let document = serde_json::from_str(include_str!(
        "../../../studio/fixtures/course/fixture.duo.json"
    ))
    .unwrap();
    (document, registry)
}

#[test]
fn highlighted_body_text_uses_a_content_sized_background() {
    let (mut document, registry) = inputs();
    document["lessons"][0]["scenes"][1]["timeline"] = json!([
        {"at":0,"target":"definition","animation":"anim:highlight@1"}
    ]);
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/basics/manifest.json"]).unwrap();
    let hash = manifest["slides"][1]["html_sha256"].as_str().unwrap();
    let html =
        std::str::from_utf8(&output.files[&format!("lessons/studio/html/{hash}.html")]).unwrap();
    assert!(html.contains(
        "#root>[data-region='main']>[id='definition']{height:auto;max-height:100%;width:100%}"
    ));
    assert!(html.contains(
        r#"<div data-region="main" data-duo-region="main" data-duo-required="true"><p id="definition" class="body" data-duo-text>Simple interest uses the starting balance each time.</p></div>"#
    ));
}

#[test]
fn line_value_labels_follow_their_points_when_series_cross() {
    let (mut document, registry) = inputs();
    let series = &mut document["lessons"][0]["scenes"][3]["elements"][1]["series"];
    series[0]["values"] = json!([110, 121, 126]);
    series[1]["values"] = json!([110, 120, 130]);
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/basics/manifest.json"]).unwrap();
    let hash = manifest["slides"][3]["html_sha256"].as_str().unwrap();
    let html =
        std::str::from_utf8(&output.files[&format!("lessons/studio/html/{hash}.html")]).unwrap();
    let y = |series: u32, point: u32| -> f64 {
        html.split_once(&format!(r#"id="__balances-value-{series}-{point}""#))
            .unwrap()
            .1
            .split_once(r#" y=""#)
            .unwrap()
            .1
            .split_once('"')
            .unwrap()
            .0
            .parse()
            .unwrap()
    };
    assert!(
        y(0, 1) < y(1, 1),
        "Compound label belongs above Simple at year two"
    );
    assert!(
        y(1, 2) < y(0, 2),
        "Simple label belongs above Compound at year three"
    );
}

#[test]
fn cue_indices_follow_kr1_whitespace_and_missing_words_fall_back() {
    let (mut document, registry) = inputs();
    let scene = &mut document["lessons"][0]["scenes"][2];
    scene["script"][0]["text"] = "Read\u{a0}first.".into();
    scene["script"][1]["text"] = "比較 cafe\u{301}, then simple.".into();
    scene["timeline"] = json!([
        {"at":"d2.start","target":"balances","animation":"anim:highlight@1"},
        {"at":"d2.word:比較","target":"heading","animation":"anim:highlight@1"},
        {"at":"d2.word:CAFE\u{301}","target":"balances","animation":"anim:underline@1"},
        {"at":"d2.word:then","target":"heading","animation":"anim:underline@1"},
        {"at":"d2.end","target":"balances","animation":"anim:highlight@1"},
        {"at":"d2.word:missing","target":"balances","animation":"anim:highlight@1"},
        {"at":123,"target":"balances","animation":"anim:highlight@1"}
    ]);
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/basics/manifest.json"]).unwrap();
    let timeline = manifest["slides"][2]["timeline"].as_array().unwrap();
    let mapping: Vec<_> = timeline
        .iter()
        .map(|step| json!([step["target"], step["effect"], step["at"]]))
        .collect();
    assert_eq!(
        mapping,
        [
            json!(["balances", "highlight", {"cue": 2}]),
            json!(["heading", "highlight", {"cue": 2}]),
            json!(["balances", "underline", {"cue": 3}]),
            json!(["heading", "underline", {"cue": 4}]),
            json!(["balances", "highlight", {"cue": 5}]),
            json!(["balances", "highlight", {"cue": 2}]),
            json!(["balances", "highlight", 123]),
        ]
    );
    assert!(output.report.warnings.iter().any(|issue| {
        issue.code == "cue.unresolved"
            && issue.path == "/lessons/0/scenes/2/timeline/5/at"
            && issue.detail
                == json!({
                    "reason": "word_missing", "line": "d2", "word": "missing", "clamp": {"cue": 2}
                })
    }));
}

#[test]
fn narration_rejects_unicode_line_separator() {
    let (mut document, registry) = inputs();
    document["lessons"][0]["scenes"][2]["script"][1]["text"] = "One\u{2028}two".into();
    let Err(error) = compile(&document, &registry) else {
        panic!("U+2028 narration compiled");
    };
    assert!(
        error.issues.iter().any(|issue| issue.code == "text.markup"
            && issue.path == "/lessons/0/scenes/2/script/1/text"),
        "{error:?}"
    );
}

#[test]
fn empty_dialog_cues_clamp_without_jumping_to_the_next_line() {
    let (mut document, registry) = inputs();
    let scene = &mut document["lessons"][0]["scenes"][2];
    scene["script"] = json!([
        {"id":"d1","speaker":"narrator","text":" "},
        {"id":"d2","speaker":"narrator","text":"First line"},
        {"id":"d3","speaker":"narrator","text":"\t"},
        {"id":"d4","speaker":"narrator","text":"Next line"}
    ]);
    scene["timeline"] = json!([
        {"at":"d1.end","target":"balances","animation":"anim:highlight@1"},
        {"at":"d3.end","target":"balances","animation":"anim:highlight@1"},
        {"at":"d3.word:absent","target":"heading","animation":"anim:highlight@1"}
    ]);
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/basics/manifest.json"]).unwrap();
    for (step, line, clamp) in [
        (0, "d1", json!(0)),
        (1, "d3", json!({"cue": 1})),
        (2, "d3", json!({"cue": 1})),
    ] {
        assert_eq!(manifest["slides"][2]["timeline"][step]["at"], clamp);
        let warning = output
            .report
            .warnings
            .iter()
            .find(|issue| {
                issue.code == "cue.unresolved"
                    && issue.path == format!("/lessons/0/scenes/2/timeline/{step}/at")
            })
            .unwrap();
        assert_eq!(warning.detail["reason"], "no_words");
        assert_eq!(warning.detail["line"], line);
        assert_eq!(warning.detail["clamp"], clamp);
    }
}

#[test]
fn rejects_the_combined_table_formula_and_authored_step_budget() {
    let (mut document, registry) = inputs();
    let lesson = &mut document["lessons"][1];
    let mut table = lesson["scenes"][2]["elements"][1].clone();
    table["region"] = "main".into();
    table["reveal"] = "row".into();
    table["rows"] = json!(vec![table["rows"][0].clone(); 8]);
    let scene = &mut lesson["scenes"][1];
    scene["elements"][1]["latex"] = json!(vec!["A"; 8]);
    let step = json!({"at": 0, "target": "derivation", "animation": "anim:highlight@1"});
    scene["timeline"] = json!([step]);
    scene["elements"].as_array_mut().unwrap().push(table);
    compile(&document, &registry)
        .expect_err("25 combined steps must be rejected")
        .issues
        .iter()
        .find(|issue| {
            issue.code == "timeline.too_many_steps"
                && issue.path == "/lessons/1/scenes/1/timeline"
                && issue.detail == json!({"actual": 25, "maximum": 24})
        })
        .expect("combined step budget issue");
}

#[test]
fn table_reveal_targets_each_body_row_or_column() {
    for (mode, count) in [("row", 2), ("column", 2), ("all", 0)] {
        let (mut document, registry) = inputs();
        document["lessons"][1]["scenes"][2]["elements"][1]["reveal"] = mode.into();
        let output = compile(&document, &registry).unwrap();
        let manifest: Value =
            serde_json::from_slice(&output.files["lessons/practice/manifest.json"]).unwrap();
        let slide = &manifest["slides"][2];
        let key = format!(
            "lessons/studio/html/{}.html",
            slide["html_sha256"].as_str().unwrap()
        );
        let html = std::str::from_utf8(&output.files[&key]).unwrap();
        assert!(html.contains("<thead"));
        let steps: Vec<_> = slide["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|step| step["effect"] == "reveal")
            .collect();
        assert_eq!(steps.len(), count, "{mode}");
        for step in steps {
            let target = step["target"].as_str().unwrap();
            assert!(html.contains(&format!("id=\"{target}\"")), "{target}");
        }
    }
}

#[test]
fn formulas_reject_disallowed_commands_and_strict_parse_errors() {
    for (latex, code) in [
        (r"\def\x{1}", "formula.command_not_allowed"),
        (r"\href{somewhere}{x}", "formula.command_not_allowed"),
        (r"\htmlId{term-x}{x}", "formula.command_not_allowed"),
        (r"\frac{1}", "formula.parse"),
        ("你", "formula.parse"),
    ] {
        let (mut document, registry) = inputs();
        document["lessons"][1]["scenes"][0]["elements"][1]["latex"] = latex.into();
        let error = compile(&document, &registry).expect_err("invalid latex compiled");
        assert!(
            error.issues.iter().any(|issue| {
                issue.code == code && issue.path == "/lessons/1/scenes/0/elements/1/latex"
            }),
            "{error:?}"
        );
    }
}

#[test]
fn formula_states_target_the_term_and_fit_the_player_timeline() {
    let (mut document, registry) = inputs();
    let scene = &mut document["lessons"][1]["scenes"][1];
    scene["timeline"].as_array_mut().unwrap().truncate(1);
    scene["elements"][1]
        .as_object_mut()
        .unwrap()
        .remove("terms");
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/practice/manifest.json"]).unwrap();
    let slide = &manifest["slides"][1];
    let reveal_times: Vec<_> = slide["timeline"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|step| step["effect"] == "reveal")
        .map(|step| step["at"].as_u64().unwrap())
        .collect();
    assert_eq!(reveal_times, [0, 4000, 8000]);
    assert!(
        slide["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .any(|step| step["effect"] == "highlight" && step["target"] == "term-amount")
    );
    let key = format!(
        "lessons/studio/html/{}.html",
        slide["html_sha256"].as_str().unwrap()
    );
    let html = std::str::from_utf8(&output.files[&key]).unwrap();
    assert_eq!(html.matches("id=\"term-amount\"").count(), 1);
    assert!(html.contains("aria-label=\"A equals"));
    assert!(!html.contains("<math"));
    assert_eq!(
        output.report.lessons[1].analytics_payload(17),
        json!({
            "course_id":"interest", "lesson_id":"practice", "scene_count":3,
            "schema_version":1, "registry_version":1, "duration_ms":17,
        })
    );
}

#[test]
fn escaped_formula_terms_are_literals_and_even_backslash_runs_are_active() {
    let (mut document, registry) = inputs();
    document["lessons"][1]["scenes"][0]["elements"][1]["latex"] =
        r"\begin{aligned}a\\term{x}{b}\\\term{x}{c}\end{aligned}".into();
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/practice/manifest.json"]).unwrap();
    let sha = manifest["slides"][0]["html_sha256"].as_str().unwrap();
    let html =
        std::str::from_utf8(&output.files[&format!("lessons/studio/html/{sha}.html")]).unwrap();
    assert_eq!(html.matches(r#"id="term-x""#).count(), 1);

    document["lessons"][1]["scenes"][0]["elements"][1]["latex"] = r"a\\term{x}{b}".into();
    document["lessons"][1]["scenes"][0]["timeline"] =
        json!([{"at": 0, "target": "term:x", "animation": "anim:highlight@1"}]);
    let error = compile(&document, &registry).unwrap_err();
    assert!(
        error.issues.iter().any(|issue| issue.code == "id.unknown"
            && issue.path == "/lessons/1/scenes/0/timeline/0/target"),
        "{error:?}"
    );
}

#[test]
fn duplicate_active_formula_terms_in_one_state_are_rejected() {
    let (mut document, registry) = inputs();
    document["lessons"][1]["scenes"][0]["elements"][1]["latex"] =
        r"\term{x}{a} + \term{x}{b}".into();
    let error = compile(&document, &registry).unwrap_err();
    assert!(
        error
            .issues
            .iter()
            .any(|issue| issue.code == "formula.parse"
                && issue
                    .detail
                    .as_str()
                    .unwrap_or_default()
                    .contains("duplicate inline term")),
        "{error:?}"
    );
}

#[test]
fn formula_term_steps_target_each_visible_state_at_its_boundary() {
    let (mut document, registry) = inputs();
    document["lessons"][1]["scenes"][1]["timeline"] =
        json!([0, 3999, 4000, 8500].map(|at| {
            json!({"at": at, "target": "term:amount", "animation": "anim:underline@1"})
        }));
    let output = compile(&document, &registry).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/practice/manifest.json"]).unwrap();
    let slide = &manifest["slides"][1];
    let targets: Vec<_> = slide["timeline"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|step| step["effect"] == "underline")
        .map(|step| step["target"].as_str().unwrap())
        .collect();
    assert_eq!(
        targets,
        [
            "term-amount",
            "term-amount",
            "__term-amount--s2",
            "__term-amount--s3"
        ]
    );
    let sha = slide["html_sha256"].as_str().unwrap();
    let html =
        std::str::from_utf8(&output.files[&format!("lessons/studio/html/{sha}.html")]).unwrap();
    for target in ["term-amount", "__term-amount--s2", "__term-amount--s3"] {
        assert_eq!(html.matches(&format!(r#"id="{target}""#)).count(), 1);
    }
}

#[test]
fn formula_term_steps_reject_indeterminate_or_absent_state_targets() {
    let (mut document, registry) = inputs();
    let scene = &mut document["lessons"][1]["scenes"][1];
    scene["elements"][1]
        .as_object_mut()
        .unwrap()
        .remove("terms");
    for (at, code) in [
        (json!("d1.word:rule"), "formula.term_requires_time"),
        (json!(4000), "formula.term_not_visible"),
    ] {
        document["lessons"][1]["scenes"][1]["timeline"][0]["at"] = at;
        let Err(error) = compile(&document, &registry) else {
            panic!("formula compiled without a visible target");
        };
        assert!(
            error.issues.iter().any(|issue| issue.code == code
                && issue.path.starts_with("/lessons/1/scenes/1/timeline/0/")),
            "{error:?}"
        );
    }
}

#[test]
fn katex_entities_decode_without_changing_parsed_text() {
    use scraper::Html;

    let raw = r#"<span>A &amp; B &gt; C &quot;D&#x27; &lt; 10</span><span>&lt;</span>"#;
    let safe = crate::formula::neutralize_html(raw).unwrap();
    let parse_text = |html| {
        Html::parse_fragment(html)
            .root_element()
            .text()
            .collect::<String>()
    };
    assert_eq!(parse_text(raw), parse_text(&safe));
    assert_eq!(parse_text(&safe), "A & B > C \"D' < 10<");
    assert_eq!(
        engine_core::slide::validate(&format!("<div id=\"root\">{safe}</div>"), &[]),
        Ok(())
    );
    assert!(crate::formula::neutralize_html("<span>&lt;script</span>").is_err());
    assert!(crate::formula::neutralize_html("<span>&amp;copy</span>").is_err());
}

//! Visual widget families (#499): schema and rule caps, rendering and timeline targets.
mod support;

use std::fs;

use engine_studio::{Severity, compile, course_schema_validator, validate};
use serde_json::{Value, json};
use support::{registry, root};

/// Index of the widget element in every widget fixture.
const ELEMENT: &str = "/lessons/0/scenes/0/elements/1";
const SCENE: &str = "/lessons/0/scenes/0";

fn fixture(name: &str) -> Value {
    let path = root().join(format!(
        "engine/studio/registry/widget/{name}@1/fixture.duo.json"
    ));
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn element(document: &mut Value) -> &mut Value {
    document.pointer_mut(ELEMENT).unwrap()
}

fn errors(document: &Value) -> Vec<(String, String)> {
    validate(document, registry())
        .into_iter()
        .filter(|issue| issue.severity == Severity::Error)
        .map(|issue| (issue.code, issue.path))
        .collect()
}

#[track_caller]
fn rejects(name: &str, change: impl FnOnce(&mut Value), code: &str, field: &str) {
    let mut document = fixture(name);
    change(element(&mut document));
    let found = errors(&document);
    let path = format!("{ELEMENT}{field}");
    assert!(
        found.iter().any(|(c, p)| c == code && *p == path),
        "{name}: expected {code} at {path}, got {found:?}"
    );
}

fn page(document: &Value) -> (String, Value) {
    let output = compile(document, registry()).unwrap_or_else(|error| panic!("{error:?}"));
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/basics/manifest.json"]).unwrap();
    let sha = manifest["slides"][0]["html_sha256"].as_str().unwrap();
    let html = output.files[&format!("lessons/studio/html/{sha}.html")].clone();
    (
        String::from_utf8(html).unwrap(),
        manifest["slides"][0]["timeline"].clone(),
    )
}

fn targets(timeline: &Value, effect: &str) -> Vec<String> {
    timeline
        .as_array()
        .unwrap()
        .iter()
        .filter(|step| step["effect"] == effect)
        .map(|step| step["target"].as_str().unwrap().to_owned())
        .collect()
}

const FAMILIES: [&str; 14] = [
    "chart-pie",
    "chart-scatter",
    "chart-area",
    "diagram-flow",
    "diagram-tree",
    "diagram-cycle",
    "diagram-venn",
    "diagram-sequence",
    "code",
    "number-counter",
    "icon-set",
    "image",
    "callout",
    "progress",
];

#[test]
fn every_family_fixture_validates_compiles_and_exposes_its_element_id() {
    for name in FAMILIES {
        let document = fixture(name);
        assert!(course_schema_validator().is_valid(&document), "{name}");
        assert_eq!(errors(&document), [], "{name}");
        let (html, _) = page(&document);
        assert!(html.contains(r#"id="visual""#), "{name}");
        assert_eq!(page(&document).0, html, "{name} is not deterministic");
    }
}

#[test]
fn every_family_rejects_unknown_fields_and_other_renderers() {
    for name in FAMILIES {
        rejects(name, |e| e["html"] = json!("x"), "schema.invalid", "/html");
        let mut document = fixture(name);
        element(&mut document)["preset"] = json!("widget:table@1");
        document["style_locks"][0]["lock"]["widgets"] = json!(["widget:table@1"]);
        assert!(
            errors(&document).contains(&("id.unknown".into(), format!("{ELEMENT}/preset"))),
            "{name}"
        );
    }
}

#[test]
fn text_fields_reject_markup() {
    for (name, field) in [
        ("chart-pie", "/categories/0"),
        ("diagram-flow", "/nodes/0/label"),
        ("diagram-venn", "/shared"),
        ("diagram-sequence", "/messages/0/label"),
        ("number-counter", "/suffix"),
        ("icon-set", "/items/0/label"),
        ("image", "/alt"),
        ("image", "/caption"),
        ("callout", "/body"),
        ("progress", "/label"),
    ] {
        rejects(
            name,
            |e| *e.pointer_mut(field).unwrap() = json!("<b>"),
            "text.markup",
            field,
        );
    }
}

#[test]
fn pie_charts_need_one_series_of_up_to_six_labelled_parts() {
    rejects(
        "chart-pie",
        |e| {
            e["categories"] = json!(["a", "b", "c", "d", "e", "f", "g"]);
        },
        "schema.invalid",
        "/categories",
    );
    rejects(
        "chart-pie",
        |e| e["categories"] = json!(["a", "b"]),
        "chart.categories_invalid",
        "/categories",
    );
    rejects(
        "chart-pie",
        |e| e["series"][0]["values"][1] = json!(-1),
        "chart.series_invalid",
        "/series/0/values",
    );
    rejects(
        "chart-pie",
        |e| e["series"][0]["values"] = json!([0, 0, 0, 0]),
        "chart.series_invalid",
        "/series/0/values",
    );
    rejects(
        "chart-pie",
        |e| {
            let mut second = e["series"][0].clone();
            second["name"] = json!("Other");
            e["series"].as_array_mut().unwrap().push(second);
        },
        "chart.too_many_series",
        "/series",
    );
}

#[test]
fn scatter_charts_pair_every_value_with_a_position() {
    rejects(
        "chart-scatter",
        |e| {
            e["series"][0].as_object_mut().unwrap().remove("x");
        },
        "chart.series_invalid",
        "/series/0/x",
    );
    rejects(
        "chart-scatter",
        |e| e["series"][0]["x"] = json!([1]),
        "chart.series_invalid",
        "/series/0/x",
    );
    rejects(
        "chart-scatter",
        |e| {
            e["series"][0]["x"] = json!(vec![1; 33]);
            e["series"][0]["values"] = json!(vec![1; 33]);
        },
        "chart.too_many_points",
        "/series/0/values",
    );
    rejects(
        "chart-area",
        |e| e["series"][0]["x"] = json!([1, 2, 3, 4, 5]),
        "chart.series_invalid",
        "/series/0/x",
    );
    rejects(
        "chart-area",
        |e| e["categories"] = json!(["a"]),
        "chart.categories_invalid",
        "/categories",
    );
}

#[test]
fn diagrams_cap_nodes_per_family() {
    let many = |count: usize| {
        (0..count)
            .map(|i| {
                let mut node = json!({"id": format!("n{i}"), "label": "Step"});
                if i > 0 {
                    node["parent"] = json!("n0");
                }
                node
            })
            .collect::<Vec<_>>()
    };
    for (name, low, high) in [
        ("diagram-flow", 1, 7),
        ("diagram-cycle", 2, 7),
        ("diagram-venn", 1, 4),
        ("diagram-sequence", 1, 5),
    ] {
        for count in [low, high] {
            let mut nodes = many(count);
            for node in &mut nodes {
                node.as_object_mut().unwrap().remove("parent");
            }
            rejects(
                name,
                |e| e["nodes"] = json!(nodes),
                "diagram.node_count",
                "/nodes",
            );
        }
    }
    rejects(
        "diagram-tree",
        |e| e["nodes"] = json!(many(10)),
        "schema.invalid",
        "/nodes",
    );
    rejects(
        "diagram-flow",
        |e| e["nodes"][0]["label"] = json!("x".repeat(25)),
        "text.too_long",
        "/nodes/0/label",
    );
    rejects(
        "diagram-venn",
        |e| e["nodes"][0]["label"] = json!("x".repeat(15)),
        "text.too_long",
        "/nodes/0/label",
    );
    rejects(
        "diagram-sequence",
        |e| e["nodes"][0]["label"] = json!("x".repeat(13)),
        "text.too_long",
        "/nodes/0/label",
    );
}

#[test]
fn diagrams_check_their_structure() {
    rejects(
        "diagram-tree",
        |e| e["nodes"][1]["parent"] = json!("missing"),
        "diagram.tree_invalid",
        "/nodes/1/parent",
    );
    // A second root.
    rejects(
        "diagram-tree",
        |e| {
            e["nodes"][2].as_object_mut().unwrap().remove("parent");
        },
        "diagram.tree_invalid",
        "/nodes/2/parent",
    );
    // A third level below the root.
    rejects(
        "diagram-tree",
        |e| e["nodes"][5]["parent"] = json!("mammals"),
        "diagram.tree_invalid",
        "/nodes/5/parent",
    );
    // A third grandchild under one child.
    rejects(
        "diagram-tree",
        |e| e["nodes"][5]["parent"] = json!("vertebrates"),
        "diagram.tree_invalid",
        "/nodes/5/parent",
    );
    rejects(
        "diagram-flow",
        |e| e["nodes"][1]["parent"] = json!("browser"),
        "diagram.field_not_allowed",
        "/nodes/1/parent",
    );
    rejects(
        "diagram-flow",
        |e| e["shared"] = json!("x"),
        "diagram.field_not_allowed",
        "/shared",
    );
    rejects(
        "diagram-flow",
        |e| e["messages"] = json!([{"id": "m", "from": "dns", "to": "server", "label": "x"}]),
        "diagram.field_not_allowed",
        "/messages",
    );
    rejects(
        "diagram-sequence",
        |e| e["messages"] = json!([]),
        "diagram.message_invalid",
        "/messages",
    );
    rejects(
        "diagram-sequence",
        |e| e["messages"][0]["to"] = json!("nobody"),
        "diagram.message_invalid",
        "/messages/0/to",
    );
    rejects(
        "diagram-sequence",
        |e| e["messages"][0]["to"] = json!("user"),
        "diagram.message_invalid",
        "/messages/0/to",
    );
    rejects(
        "diagram-flow",
        |e| e["nodes"][1]["id"] = json!("browser"),
        "id.duplicate",
        "/nodes/1/id",
    );
    rejects(
        "diagram-flow",
        |e| e["nodes"][1]["id"] = json!("heading"),
        "id.duplicate",
        "/nodes/1/id",
    );
    rejects(
        "diagram-flow",
        |e| e["nodes"][1]["id"] = json!("root"),
        "id.reserved",
        "/nodes/1/id",
    );
}

#[test]
fn code_caps_lines_focus_and_unsupported_text() {
    rejects(
        "code",
        |e| e["lines"] = json!(vec!["x = 1"; 19]),
        "code.too_many_lines",
        "/lines",
    );
    rejects(
        "code",
        |e| e["lines"][0] = json!("x".repeat(45)),
        "text.too_long",
        "/lines/0",
    );
    rejects(
        "code",
        |e| e["language"] = json!("cobol"),
        "schema.invalid",
        "/language",
    );
    rejects(
        "code",
        |e| e["focus"] = json!([[9]]),
        "code.focus_unknown",
        "/focus/0/0",
    );
    for bad in ["\tx", "a\u{0}b", "a\nb", "x \u{202e} y", "a\u{2028}b"] {
        rejects(
            "code",
            |e| e["lines"][0] = json!(bad),
            "code.unsupported_text",
            "/lines/0",
        );
    }
}

/// Source that looks like markup, references, network calls or URLs to a Slide scanner.
const REAL_CODE: [&str; 16] = [
    "let v: Vec<T> = Vec::<u8>::new();",
    "List<String> names = new ArrayList<>();",
    "if (a && b || c < d && e > f) {}",
    r#"re = re.compile(r"\d+\.\w*\\n")"#,
    r"C:\Users\me\notes.txt",
    "see https://example.com/a?b=1&c=2",
    "//evil.example/x.js",
    "<script>alert(1)</script>",
    "</code></div><img src=x onerror=a()>",
    "a &amp; b &lt; &#x41; &copy",
    "<!-- not a comment --> <!DOCTYPE html>",
    "fetch('data:text/plain,x'); @import",
    "javascript:void(0) <iframe src=wss://x>",
    "    indented  with   spaces   ",
    "x = \"Ünïcode → 漢字 🎉\"",
    "",
];

#[test]
fn code_shows_real_source_exactly_and_never_as_markup() {
    use scraper::{Html, Selector};

    let rows = Selector::parse(".code .line > code").unwrap();
    let every = Selector::parse("*").unwrap();
    for language in [
        "plain",
        "python",
        "javascript",
        "typescript",
        "rust",
        "go",
        "sql",
        "shell",
    ] {
        for lines in REAL_CODE.chunks(8) {
            let mut document = fixture("code");
            element(&mut document)["language"] = json!(language);
            element(&mut document)["lines"] = json!(lines);
            element(&mut document)["focus"] = json!([]);
            assert_eq!(errors(&document), [], "{language}");
            let (html, _) = page(&document);
            let dom = Html::parse_document(&html);
            let shown: Vec<String> = dom.select(&rows).map(|row| row.text().collect()).collect();
            assert_eq!(shown, lines, "{language}");
            for row in dom.select(&rows) {
                for child in row.select(&every).filter(|child| child.id() != row.id()) {
                    assert!(
                        matches!(child.value().name(), "span" | "b" | "em"),
                        "source became a <{}> element",
                        child.value().name()
                    );
                    assert_eq!(
                        child.value().attrs().collect::<Vec<_>>(),
                        [("data-literal", "")]
                    );
                }
            }
            assert_eq!(
                engine_core::slide::validate_compiled(&html, &["assets.example.test"]),
                Ok(()),
                "{language}"
            );
        }
    }
}

#[test]
fn code_highlights_keywords_and_comments_and_steps_through_focus() {
    use scraper::{Html, Selector};

    let mut document = fixture("code");
    element(&mut document)["lines"] = json!(["if a < b && c > d {", "  return // done", "}"]);
    element(&mut document)["focus"] = json!([[1], [2, 3]]);
    element(&mut document)["language"] = json!("javascript");
    let (html, timeline) = page(&document);
    let dom = Html::parse_document(&html);
    let text = |css: &str| -> Vec<String> {
        dom.select(&Selector::parse(css).unwrap())
            .map(|found| found.text().collect())
            .collect()
    };
    assert_eq!(text(".code code > b"), ["if", "return"]);
    assert_eq!(text(".code code > em"), ["// done"]);
    assert_eq!(
        targets(&timeline, "reveal"),
        ["__visual-focus-0", "__visual-focus-1"]
    );
    assert_eq!(targets(&timeline, "fade_out"), ["__visual-focus-0"]);
}

#[test]
fn counters_progress_images_icons_and_callouts_enforce_their_caps() {
    rejects(
        "number-counter",
        |e| e["value"] = json!(1_000_000_000),
        "schema.invalid",
        "/value",
    );
    rejects(
        "number-counter",
        |e| e["value"] = json!(1.5),
        "schema.invalid",
        "/value",
    );
    rejects(
        "progress",
        |e| e["total"] = json!(13),
        "schema.invalid",
        "/total",
    );
    rejects(
        "progress",
        |e| e["current"] = json!(6),
        "progress.out_of_range",
        "/current",
    );
    rejects(
        "icon-set",
        |e| e["items"] = json!(vec![e["items"][0].clone(); 7]),
        "schema.invalid",
        "/items",
    );
    rejects(
        "icon-set",
        |e| e["items"][0]["icon"] = json!("unicorn"),
        "schema.invalid",
        "/items/0/icon",
    );
    rejects(
        "image",
        |e| e["illustration"] = json!("https://example.com/a.png"),
        "schema.invalid",
        "/illustration",
    );
    rejects(
        "image",
        |e| e["src"] = json!("a.png"),
        "schema.invalid",
        "/src",
    );
    rejects(
        "callout",
        |e| e["body"] = json!("x".repeat(161)),
        "text.too_long",
        "/body",
    );
    rejects(
        "callout",
        |e| e["tone"] = json!("shout"),
        "schema.invalid",
        "/tone",
    );
}

#[test]
fn widget_parts_are_timeline_targets() {
    for (name, part) in [
        ("diagram-flow", "dns"),
        ("diagram-tree", "birds"),
        ("diagram-cycle", "rain"),
        ("diagram-venn", "bats"),
        ("diagram-sequence", "m2"),
        ("code", "visual-line-3"),
        ("number-counter", "visual-value"),
        ("icon-set", "think"),
        ("progress", "visual-segment-3"),
    ] {
        let mut document = fixture(name);
        document.pointer_mut(SCENE).unwrap()["timeline"] =
            json!([{"at": 0, "target": part, "animation": "anim:highlight@1"}]);
        assert_eq!(errors(&document), [], "{name}");
        let (html, timeline) = page(&document);
        assert!(html.contains(&format!(r#"id="{part}""#)), "{name}");
        assert_eq!(targets(&timeline, "highlight")[0], part, "{name}");
    }
}

#[test]
fn counters_count_up_and_count_against_the_step_cap() {
    let mut document = fixture("number-counter");
    let (html, timeline) = page(&document);
    assert!(html.contains(r#"<span id="visual-value">1440</span>"#));
    assert_eq!(targets(&timeline, "count_up"), ["visual-value"]);
    document.pointer_mut(SCENE).unwrap()["timeline"] = json!(vec![
        json!({"at": 0, "target": "visual", "animation": "anim:highlight@1"});
        24
    ]);
    assert!(errors(&document).contains(&(
        "timeline.too_many_steps".into(),
        format!("{SCENE}/timeline")
    )));
}

#[test]
fn slides_are_self_contained_and_use_theme_colors() {
    for name in FAMILIES {
        let (html, _) = page(&fixture(name));
        let body = html.split_once("<body>").unwrap().1;
        for forbidden in ["href=", "src=", "url(", "<script", "<image"] {
            assert!(!body.contains(forbidden), "{name}: {forbidden}");
        }
        // Theme variables only. Hex colors appear solely in the variable definitions.
        assert!(
            !body.contains("fill=\"#") && !body.contains("stroke=\"#"),
            "{name}"
        );
    }
}

/// Move the widget into another layout region.
fn placed(name: &str, layout: &str, region: &str) -> Value {
    let mut document = fixture(name);
    document["style_locks"][0]["lock"]["layouts"] = json!([layout]);
    document.pointer_mut(SCENE).unwrap()["layout"] = json!(layout);
    let scene = document.pointer_mut(SCENE).unwrap();
    scene["elements"][1]["region"] = json!(region);
    scene["elements"][0]["region"] = json!("title");
    document
}

fn too_small(document: &Value) -> bool {
    errors(document).contains(&(
        "layout.region_too_small".into(),
        format!("{ELEMENT}/region"),
    ))
}

#[test]
fn widgets_scale_to_fit_a_smaller_region() {
    for name in [
        "diagram-flow",
        "diagram-tree",
        "diagram-cycle",
        "diagram-venn",
        "diagram-sequence",
        "code",
        "icon-set",
        "callout",
        "number-counter",
        "progress",
        "chart-pie",
        "image",
    ] {
        let document = placed(name, "layout:two-column@1", "main");
        assert_eq!(errors(&document), [], "{name}");
        let (html, _) = page(&document);
        assert!(html.contains("data-fit"), "{name}");
        assert!(html.contains("cqh"), "{name}");
    }
}

#[test]
fn content_too_dense_for_its_region_is_rejected() {
    let mut code = placed("code", "layout:split-compare@1", "left");
    element(&mut code)["lines"] = json!(vec!["x = 1"; 18]);
    element(&mut code)["focus"] = json!([]);
    assert!(too_small(&code));
    element(&mut code)["lines"] = json!(vec!["x = 1"; 6]);
    assert!(!too_small(&code));

    let mut flow = placed("diagram-flow", "layout:timeline-row@1", "step-1");
    assert!(too_small(&flow));
    flow = placed("diagram-flow", "layout:chart@1", "main");
    assert!(!too_small(&flow));

    // Narrow regions cannot hold a long code line.
    let mut narrow = placed("code", "layout:character-dialogue@1", "caption");
    element(&mut narrow)["lines"] = json!(["let total = price * quantity + tax;"]);
    element(&mut narrow)["focus"] = json!([]);
    assert!(too_small(&narrow));
}

#[test]
fn tables_shrink_when_needed_and_are_rejected_when_unreadable() {
    let mut table = fixture("diagram-flow");
    table["style_locks"][0]["lock"]["widgets"] = json!(["widget:table@1"]);
    let long = "Forty characters of text in one cell ok.";
    *element(&mut table) = json!({
        "kind": "table", "id": "visual", "region": "main", "preset": "widget:table@1",
        "columns": ["Name", "Size", "Age"], "rows": [["Moss", "Small", "4"]],
        "highlight": [], "reveal": "all",
    });
    assert_eq!(errors(&table), []);
    assert!(
        !page(&table).0.contains("data-fit"),
        "a small table is unchanged"
    );

    element(&mut table)["columns"] = json!(vec![long; 6]);
    element(&mut table)["rows"] = json!(vec![vec![long; 6]; 8]);
    assert!(too_small(&table));
}

#[test]
fn tables_and_charts_ignore_the_large_type_of_text_regions() {
    let table = json!({
        "kind": "table", "id": "visual", "region": "quote", "preset": "widget:table@1",
        "columns": ["Year", "Balance"], "rows": [["1", "110 USD"]],
        "highlight": [], "reveal": "all",
    });
    let mut chart = fixture("chart-bar")["lessons"][0]["scenes"][0]["elements"][1].clone();
    chart["id"] = json!("visual");
    chart["region"] = json!("quote");
    for widget in [chart, table] {
        let mut document = fixture("chart-bar");
        document["style_locks"][0]["lock"]["layouts"] = json!(["layout:quote@1"]);
        document["style_locks"][0]["lock"]["widgets"] = json!([widget["preset"]]);
        let scene = document.pointer_mut(SCENE).unwrap();
        scene["layout"] = json!("layout:quote@1");
        scene["elements"] = json!([widget]);
        scene["timeline"] = json!([]);
        assert_eq!(errors(&document), []);
        assert!(
            page(&document)
                .0
                .contains(r#"data-region="quote" data-fit"#)
        );
    }
}

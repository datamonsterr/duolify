mod support;

use engine_studio::{CompiledCourse, compile};
use scraper::{Html, Selector};
use serde_json::{Value, json};
use support::{course, registry};

fn slide_html<'a>(output: &'a CompiledCourse, lesson: &str, scene: usize) -> &'a str {
    let manifest: Value =
        serde_json::from_slice(&output.files[&format!("lessons/{lesson}/manifest.json")]).unwrap();
    let sha = manifest["slides"][scene]["html_sha256"].as_str().unwrap();
    std::str::from_utf8(&output.files[&format!("lessons/studio/html/{sha}.html")]).unwrap()
}

#[test]
fn chart_labels_round_to_two_places_and_normalize_zero() {
    let mut document = course();
    for (scene, series) in [(2, 1), (3, 1)] {
        let chart = &mut document["lessons"][0]["scenes"][scene]["elements"][series];
        chart["series"][0]["values"] = json!([100.0, 133.125, -0.0]);
        chart["series"][1]["values"] = json!([-0.001, 133.5, 999.999]);
    }
    let output = compile(&document, registry()).unwrap();
    for scene in [2, 3] {
        let html = Html::parse_document(slide_html(&output, "basics", scene));
        for size in ["desktop", "phone"] {
            let labels = Selector::parse(&format!("svg.chart-{size} text[id*='-value-']")).unwrap();
            let text: Vec<_> = html
                .select(&labels)
                .map(|element| element.text().collect::<String>())
                .collect();
            assert_eq!(text, ["100", "133.12", "0", "0", "133.5", "1000"], "{size}");
        }
    }
}

#[test]
fn formula_slides_ship_nunito_and_only_the_katex_families_they_use() {
    let mut document = course();
    document["lessons"][1]["scenes"][0]["elements"][1]["latex"] = r"x+\mathbb{R}".into();
    document["lessons"][1]["scenes"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    let output = compile(&document, registry()).unwrap();
    let html = slide_html(&output, "practice", 0);
    assert!(html.contains("font:normal 1.21em KaTeX_Main;"));
    let families: Vec<_> = html
        .split("@font-face{")
        .skip(1)
        .map(|face| {
            face.split_once("font-family:")
                .unwrap()
                .1
                .split(';')
                .next()
                .unwrap()
        })
        .collect();
    assert_eq!(
        families,
        [
            "Nunito",
            "Nunito",
            "KaTeX_AMS",
            "KaTeX_Main",
            "KaTeX_Main",
            "KaTeX_Main",
            "KaTeX_Main",
            "KaTeX_Math",
            "KaTeX_Math",
        ]
    );

    let fonts: Vec<_> = output
        .files
        .keys()
        .filter(|key| key.ends_with(".woff2"))
        .collect();
    assert_eq!(fonts.len(), families.len());
    for key in fonts {
        assert!(html.contains(&format!("https://assets.example.test/{key}")));
    }
}

#[test]
fn render_diagnostics_identify_required_regions_and_distinct_chart_labels() {
    let registry = registry();
    let mut document = course();
    let output = compile(&document, registry).unwrap();
    let chart = Html::parse_document(slide_html(&output, "basics", 2));
    let region = Selector::parse("[data-duo-region='main'][data-duo-required='true']").unwrap();
    let chart = chart.select(&region).next().expect("marked main region");
    let labels = Selector::parse("figcaption, svg text, .legend span").unwrap();
    let mut ids = std::collections::BTreeSet::new();
    for label in chart.select(&labels) {
        assert!(label.attr("data-duo-text").is_some(), "{label:?}");
        let id = label.attr("id").expect("stable ID for chart text");
        assert!(ids.insert(id), "duplicate label ID {id}");
    }
    assert!(ids.len() > 10);

    document["lessons"][0]["scenes"][0]["elements"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let output = compile(&document, registry).unwrap();
    let title = Html::parse_document(slide_html(&output, "basics", 0));
    let required = Selector::parse("[data-duo-region='title'][data-duo-required='true']").unwrap();
    let empty = title
        .select(&required)
        .next()
        .expect("marked empty title region");
    assert!(empty.attr("id").is_some());
    assert!(empty.text().all(|part| part.trim().is_empty()));
}

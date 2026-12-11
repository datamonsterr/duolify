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
    let labels = Selector::parse("svg text[font-size='13']").unwrap();
    for scene in [2, 3] {
        let html = Html::parse_document(slide_html(&output, "basics", scene));
        let text: Vec<_> = html
            .select(&labels)
            .skip(3)
            .map(|element| element.text().collect::<String>())
            .collect();
        assert_eq!(text, ["100", "133.12", "0", "0", "133.5", "1000"]);
    }
}

#[test]
fn formula_slides_ship_only_the_font_families_they_use() {
    let mut document = course();
    document["lessons"][1]["scenes"][0]["elements"][1]["latex"] = r"x+\mathbb{R}".into();
    document["lessons"][1]["scenes"]
        .as_array_mut()
        .unwrap()
        .truncate(1);
    let output = compile(&document, registry()).unwrap();
    let html = slide_html(&output, "practice", 0);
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

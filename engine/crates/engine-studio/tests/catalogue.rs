mod support;

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
};

use engine_studio::{Severity, compile, sfx_recipe, validate};
use serde_json::{Value, json};
use support::{course, registry, root};

/// The v1 widget checklist (registry-format.md).
const WIDGET_FAMILIES: [&str; 18] = [
    "chart-bar",
    "chart-line",
    "chart-pie",
    "chart-scatter",
    "chart-area",
    "diagram-flow",
    "diagram-tree",
    "diagram-cycle",
    "diagram-venn",
    "diagram-sequence",
    "formula",
    "code",
    "table",
    "number-counter",
    "icon-set",
    "image",
    "callout",
    "progress",
];

/// v1 minimums for the kinds that are not widgets or Characters (registry-format.md).
const MINIMUMS: [(&str, usize); 8] = [
    ("theme", 4),
    ("bg", 16),
    ("layout", 12),
    ("anim", 24),
    ("transition", 8),
    ("camera", 1),
    ("sfx", 8),
    ("story", 6),
];

fn preset_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for kind in fs::read_dir(root().join("engine/studio/registry")).unwrap() {
        let kind = kind.unwrap().path();
        if kind.is_dir() {
            dirs.extend(
                fs::read_dir(kind)
                    .unwrap()
                    .map(|entry| entry.unwrap().path()),
            );
        }
    }
    dirs.sort();
    dirs
}

fn read(path: PathBuf) -> Value {
    serde_json::from_slice(&fs::read(&path).unwrap())
        .unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn html(document: &Value) -> String {
    compile(document, registry())
        .unwrap_or_else(|error| panic!("{error:?}"))
        .files
        .into_iter()
        .filter(|(name, _)| name.ends_with(".html"))
        .map(|(_, bytes)| String::from_utf8(bytes).unwrap())
        .collect()
}

#[test]
fn non_widget_kinds_meet_the_v1_minimums() {
    let mut names = BTreeMap::<String, BTreeSet<String>>::new();
    for entry in registry().catalogue() {
        let (kind, rest) = entry.id.split_once(':').unwrap();
        let (name, _) = rest.split_once('@').unwrap();
        names.entry(kind.into()).or_default().insert(name.into());
    }
    for (kind, minimum) in MINIMUMS {
        let actual = names.get(kind).map_or(0, BTreeSet::len);
        assert!(actual >= minimum, "{kind}: {actual} of {minimum}");
    }
}

#[test]
fn every_widget_family_in_the_v1_checklist_is_registered() {
    let names: BTreeSet<_> = registry()
        .catalogue()
        .iter()
        .filter_map(|entry| entry.id.strip_prefix("widget:"))
        .map(|rest| rest.split_once('@').unwrap().0.to_owned())
        .collect();
    let missing: Vec<_> = WIDGET_FAMILIES
        .iter()
        .filter(|family| !names.contains(**family))
        .collect();
    assert!(missing.is_empty(), "missing widget families: {missing:?}");
}

#[test]
fn every_preset_fixture_validates_and_compiles() {
    for dir in preset_dirs() {
        let document = read(dir.join("fixture.duo.json"));
        let errors: Vec<_> = validate(&document, registry())
            .into_iter()
            .filter(|issue| issue.severity == Severity::Error)
            .collect();
        assert!(errors.is_empty(), "{}: {errors:#?}", dir.display());
        compile(&document, registry())
            .unwrap_or_else(|error| panic!("{}: {error:?}", dir.display()));
    }
}

#[test]
fn catalogue_lists_every_preset_and_never_markup() {
    let catalogue = registry().catalogue();
    assert_eq!(catalogue.len(), preset_dirs().len());
    let value = serde_json::to_value(&catalogue).unwrap();
    for entry in value.as_array().unwrap() {
        let keys: BTreeSet<_> = entry.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys,
            ["id", "purpose", "slots", "variants"]
                .map(String::from)
                .into(),
        );
        let purpose = entry["purpose"].as_str().unwrap();
        assert!(
            !purpose.contains('\n') && purpose.chars().count() <= 120,
            "{purpose}"
        );
    }
    let text = value.to_string();
    for markup in [
        "<", ">", "var(--", "viewBox", "#root", "{{", "http:", "https:", "url(",
    ] {
        assert!(!text.contains(markup), "catalogue leaks {markup}");
    }
}

#[test]
fn layouts_have_readable_regions_that_do_not_overlap() {
    for dir in preset_dirs() {
        let preset = read(dir.join("preset.json"));
        if preset["kind"] != "layout" {
            continue;
        }
        let regions = preset["regions"].as_object().unwrap();
        for size in ["1280x720", "360x640"] {
            let boxes: Vec<_> = regions
                .iter()
                .map(|(name, region)| {
                    let b = &region[size];
                    let n = |key: &str| b[key].as_u64().unwrap();
                    (name, n("x"), n("y"), n("width"), n("height"))
                })
                .collect();
            for (i, a) in boxes.iter().enumerate() {
                for b in &boxes[i + 1..] {
                    let apart = a.1 + a.3 <= b.1
                        || b.1 + b.3 <= a.1
                        || a.2 + a.4 <= b.2
                        || b.2 + b.4 <= a.2;
                    assert!(apart, "{} {size}: {} overlaps {}", preset["id"], a.0, b.0);
                }
            }
        }
    }
}

fn luminance(rgb: [f64; 3]) -> f64 {
    let [r, g, b] = rgb.map(|c| {
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn contrast(a: [f64; 3], b: [f64; 3]) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// Text stays readable on every theme, including over the strongest scenery shape.
#[test]
fn every_theme_keeps_text_contrast_over_every_scenery_color() {
    let tokens = read(root().join("docs/design/tokens.json"));
    let rgb = |path: &str| -> [f64; 3] {
        let node = path.split('.').fold(&tokens, |node, key| &node[key]);
        let c = node["$value"]["components"]
            .as_array()
            .unwrap_or_else(|| panic!("{path}"));
        [0, 1, 2].map(|i| c[i].as_f64().unwrap())
    };
    let scenery = html(&read(
        root().join("engine/studio/registry/background/space@1/fixture.duo.json"),
    ));
    let alpha: f64 = scenery
        .split(".scenery{")
        .nth(1)
        .and_then(|css| css.split("opacity:").nth(1))
        .and_then(|css| css.split([';', '}']).next())
        .unwrap()
        .parse()
        .unwrap();
    for dir in preset_dirs() {
        let preset = read(dir.join("preset.json"));
        if preset["kind"] != "theme" {
            continue;
        }
        let canvas_token = preset["palette"]["canvas"].as_str().unwrap();
        let mode = canvas_token.rsplit_once('.').unwrap().0;
        let canvas = rgb(canvas_token);
        let ink = rgb(preset["palette"]["ink"].as_str().unwrap());
        let id = &preset["id"];
        assert!(contrast(ink, canvas) >= 4.5, "{id} canvas");
        assert!(
            contrast(ink, rgb(&format!("{mode}.surface"))) >= 4.5,
            "{id} surface"
        );
        for role in ["surface", "primary", "secondary", "accent", "danger"] {
            let shape = rgb(&format!("{mode}.{role}"));
            let blend = [0, 1, 2].map(|i| shape[i] * alpha + canvas[i] * (1.0 - alpha));
            let ratio = contrast(ink, blend);
            assert!(ratio >= 4.5, "{id} over {role}: {ratio:.2}");
        }
    }
}

#[test]
fn each_new_background_draws_its_own_token_only_scenery() {
    let mut seen = BTreeSet::new();
    for dir in preset_dirs() {
        let preset = read(dir.join("preset.json"));
        let id = preset["id"].as_str().unwrap();
        if preset["kind"] != "background" || ["bg:lab@1", "bg:lab@2", "bg:desk@1"].contains(&id) {
            continue;
        }
        let page = html(&read(dir.join("fixture.duo.json")));
        let svg = page
            .split(r#"<svg class="scenery""#)
            .nth(1)
            .and_then(|rest| rest.split("</svg>").next())
            .unwrap_or_else(|| panic!("{id} has no scenery"));
        assert!(!svg.contains('#') && !svg.contains("href"), "{id}");
        assert!(seen.insert(svg.to_owned()), "{id} repeats another scenery");
    }
}

#[test]
fn camera_lowers_to_a_timeline_step_on_the_stage() {
    let mut document = course();
    document["lessons"][0]["scenes"][0]["camera"] = "camera:pan@1".into();
    let output = compile(&document, registry()).unwrap();
    let manifest: Value =
        serde_json::from_slice(&output.files["lessons/basics/manifest.json"]).unwrap();
    assert!(
        manifest["slides"][0]["timeline"]
            .as_array()
            .unwrap()
            .iter()
            .any(|step| step["target"] == "root" && step["effect"] == "move_to")
    );
}

#[test]
fn sound_effects_have_trusted_recipes_and_warn_that_playback_is_pending() {
    for entry in registry().catalogue() {
        if !entry.id.starts_with("sfx:") {
            continue;
        }
        let renderer = registry().get(entry.id).unwrap().renderer.clone().unwrap();
        let recipe = sfx_recipe(&renderer).unwrap_or_else(|| panic!("{renderer}"));
        assert!(!recipe.layers.is_empty());
        assert!(
            recipe
                .layers
                .iter()
                .all(|l| l.start_ms + l.dur_ms <= 1500 && l.gain > 0.0 && l.gain <= 0.5),
            "{renderer}"
        );
    }
    let mut document = course();
    document["lessons"][0]["scenes"][0]["sfx"] = json!([{"at": "d1.start", "sound": "sfx:pop@1"}]);
    let output = compile(&document, registry()).unwrap();
    assert!(
        output
            .report
            .warnings
            .iter()
            .any(|issue| issue.code == "sfx.playback_pending")
    );

    document["lessons"][0]["scenes"][0]["sfx"][0]["sound"] = "sfx:missing@1".into();
    assert!(validate(&document, registry()).iter().any(|issue| {
        issue.code == "id.unknown" && issue.path == "/lessons/0/scenes/0/sfx/0/sound"
    }));
}

#[test]
fn storylines_describe_beats_that_name_real_layouts() {
    for dir in preset_dirs() {
        let preset = read(dir.join("preset.json"));
        if preset["kind"] != "storyline" {
            continue;
        }
        let beats = preset["beats"].as_array().unwrap();
        assert!((3..=6).contains(&beats.len()), "{}", preset["id"]);
        for beat in beats {
            let layout = beat["layout"].as_str().unwrap();
            assert!(registry().get(layout).is_some(), "{layout}");
            // The catalogue only carries slots, so each beat is also a slot.
            let name = beat["name"].as_str().unwrap();
            assert!(preset["slots"].get(name).is_some(), "{name}");
        }
    }
}

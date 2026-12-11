use std::{collections::BTreeSet, sync::LazyLock};

use serde_json::{Value, json};

use crate::{AnimationFamily, COURSE_SCHEMA, Kind, Preset, Registry};

pub(crate) const DEFAULT_LAYOUT: &str = "layout:practice@1";
pub(crate) const DEFAULT_BACKGROUND: &str = "bg:lab@1";
pub(crate) const ROLES: [&str; 3] = ["host", "sidekick", "guest"];
pub(crate) const CHECKPOINTS: [&str; 3] = ["guess_first", "explain_why", "free_recall"];

static DEFS: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str::<Value>(COURSE_SCHEMA).unwrap()["$defs"].clone());

pub(crate) fn ids(registry: &Registry, kind: Kind) -> Vec<&str> {
    registry
        .presets(kind)
        .map(|preset| preset.id.as_str())
        .collect()
}

fn expand(mut value: Value) -> Value {
    match &mut value {
        Value::Object(fields) => {
            if let Some(reference) = fields.remove("$ref") {
                let key = reference.as_str().unwrap().trim_start_matches("#/$defs/");
                let mut expanded = expand(DEFS[key].clone());
                expanded.as_object_mut().unwrap().append(fields);
                return expanded;
            }
            fields.remove("x-duo-integer-token");
            for value in fields.values_mut() {
                *value = expand(value.take());
            }
        }
        Value::Array(items) => {
            for value in items {
                *value = expand(value.take());
            }
        }
        _ => {}
    }
    value
}

fn closed(properties: Value, required: &[&str]) -> Value {
    json!({"type":"object","properties":properties,"required":required,"additionalProperties":false})
}

fn enumeration(values: impl serde::Serialize) -> Value {
    json!({"enum":values})
}

fn index(maximum: usize) -> Value {
    json!({"type":"integer","minimum":1,"maximum":maximum.max(1)})
}

fn text(max: u64) -> Value {
    json!({"type":"string","minLength":1,"maxLength":max,"pattern":"[^\\s]"})
}

fn function(name: &str, description: &str, parameters: Value) -> Value {
    json!({"type":"function","function":{"name":name,"description":description,"parameters":parameters}})
}

fn remove_property(schema: &mut Value, name: &str) {
    schema["properties"].as_object_mut().unwrap().remove(name);
    schema["required"]
        .as_array_mut()
        .unwrap()
        .retain(|v| v != name);
}

pub(crate) fn widget_kind(renderer: &str) -> &str {
    match renderer {
        r if r.starts_with("chart.") => "chart",
        r if r.starts_with("diagram.") => "diagram",
        "code.focus" => "code",
        "number.counter" => "number_counter",
        "icon.set" => "icon_set",
        "image.library" => "image",
        "callout.card" => "callout",
        "progress.steps" => "progress",
        "formula.add" => "formula",
        "formula.steps" => "formula_steps",
        "table.add" => "table",
        "table.compare" => "table_compare",
        "tap-reveal" => "tap_reveal",
        "flip-cards" => "flip_cards",
        "drag-match" => "drag_match",
        "quick-check" => "quick_check",
        other => other,
    }
}

pub(crate) fn widget_subtype(kind: &str) -> Option<&'static str> {
    match kind {
        "chart" => Some("chart_type"),
        "diagram" => Some("diagram_type"),
        _ => None,
    }
}

pub(crate) fn widget_presets<'a>(
    registry: &'a Registry,
    kind: &'a str,
) -> impl Iterator<Item = &'a Preset> + Clone {
    registry.presets(Kind::Widget).filter(move |p| {
        p.renderer
            .as_deref()
            .is_some_and(|r| widget_kind(r) == kind)
    })
}

pub(crate) fn animation_family(registry: &Registry, id: &str) -> Option<AnimationFamily> {
    registry.get(id)?.motion.as_ref()?.family
}

/// The existing document schema defines the typed payloads and nested caps. The catalogue
/// selects the enabled renderer branches and their pinned presets and layout regions.
pub(crate) fn schemas(
    registry: &Registry,
    scene_count: usize,
    points: usize,
    in_slide_practice: bool,
) -> Vec<Value> {
    let regions: BTreeSet<_> = registry
        .presets(Kind::Layout)
        .flat_map(|p| p.regions.keys())
        .collect();
    let mut variants = Vec::new();
    for kind in ["text", "character"].into_iter().chain(
        registry
            .presets(Kind::Widget)
            .filter_map(|p| p.renderer.as_deref())
            .map(widget_kind)
            .collect::<BTreeSet<_>>(),
    ) {
        if DEFS.get(kind).is_none() {
            continue;
        }
        let mut schema = expand(DEFS[kind].clone());
        remove_property(&mut schema, "id");
        schema["properties"]["region"] = enumeration(&regions);
        if kind == "text" {
            schema["properties"]["text"] = text(280);
        }
        if !matches!(kind, "text" | "character") {
            remove_property(&mut schema, "preset");
            let properties = schema["properties"].as_object_mut().unwrap();
            let presets = widget_presets(registry, kind);
            properties.insert(
                "preset".into(),
                enumeration(presets.clone().map(|p| &p.id).collect::<Vec<_>>()),
            );
            if let Some(field) = widget_subtype(kind) {
                properties.insert(
                    field.into(),
                    enumeration(
                        presets
                            .filter_map(|p| {
                                p.renderer
                                    .as_deref()?
                                    .split_once('.')
                                    .map(|(_, subtype)| subtype)
                            })
                            .collect::<Vec<_>>(),
                    ),
                );
            }
            if properties.contains_key("hold") {
                remove_property(&mut schema, "hold");
            }
        }
        if kind == "dialogue" {
            remove_property(&mut schema["properties"]["bubbles"]["items"], "cue");
            schema["properties"]["bubbles"]["description"] = json!(
                "Bubbles supply narration in order. Studio assigns d1, d2, etc. Omit script and bubble cue fields. A timeline or sound can use d1.start or d1.end for the first bubble, and corresponding cues for later bubbles."
            );
        }
        variants.push(schema);
    }
    let mut sound_cues = expand(DEFS["scene"]["properties"]["sfx"].clone());
    sound_cues["items"]["properties"]["sound"] = enumeration(ids(registry, Kind::Sfx));
    let mut definitions = [
        (
            "course_style",
            "Set Course theme, storyline, cast presets by role, or the recurring joke/example. Reuse the established style for later Lessons.",
            closed(
                json!({
            "theme":enumeration(ids(registry, Kind::Theme)), "storyline":enumeration(ids(registry, Kind::Storyline)),
            "running_joke":DEFS["practice_line"], "cast":closed(json!({
                "host":enumeration(ids(registry,Kind::Character)), "sidekick":enumeration(ids(registry,Kind::Character)),
                "guest":enumeration(ids(registry,Kind::Character))}), &[])}),
                &[],
            ),
        ),
        (
            "lesson_add",
            "Start the requested Lesson if it is not already open, then write its scenes.",
            closed(json!({}), &[]),
        ),
        (
            "scene_add",
            "Append a Scene or update a numbered Scene. Mark callback=true where visible text or dialogue repeats the exact running_joke. Default layout is practice.",
            closed(
                json!({
            "scene":index(scene_count), "layout":enumeration(ids(registry, Kind::Layout)),
            "background":enumeration(ids(registry, Kind::Background)), "key_point":index(points),
            "transition_out":enumeration(ids(registry, Kind::Transition)), "camera":enumeration(ids(registry, Kind::Camera)),
            "sfx":sound_cues,
            "title":text(60), "body":text(160), "callback":{"type":"boolean"},
            "checkpoint":enumeration(CHECKPOINTS)}),
                &["title"],
            ),
        ),
        (
            "element_set",
            "Replace the contents of a Scene region. Use a large region for widgets. Preset is optional. Narrative lines and timing for dialogue are automatic.",
            closed(
                json!({
                    "scene":index(scene_count), "element":{"oneOf":variants}
                }),
                &["scene", "element"],
            ),
        ),
        (
            "timeline_add",
            "Animate a populated region. Cue d1.start/d1.end refers to first narration line. Set narration to replace the script when there is no dialogue.",
            closed(
                json!({
            "scene":index(scene_count), "region":enumeration(regions),
            "animation":enumeration(ids(registry, Kind::Animation)), "at":{"anyOf":[{"type":"integer","minimum":0,"maximum":6000},{"enum":["d1.start","d1.end","d2.start","d2.end","d3.start","d3.end","d4.start","d4.end","d5.start","d5.end","d6.start","d6.end"]}]},
            "narration":text(160)}),
                &["scene", "region", "animation", "at"],
            ),
        ),
        (
            "validate",
            "Check the current Lesson and get repair paths.",
            closed(json!({}), &[]),
        ),
        (
            "finish",
            "Call with {} to finish after composing the Lesson. Repair any returned errors and call finish again.",
            closed(json!({}), &[]),
        ),
    ];
    if in_slide_practice {
        definitions[2].2["properties"]
            .as_object_mut()
            .expect("scene tool properties")
            .remove("checkpoint");
    }
    let mut scene = definitions[2].2.clone();
    scene["required"] = json!(["scene", "title"]);
    scene["properties"]["elements"] =
        json!({"type":"array","maxItems":64,"items":definitions[3].2["properties"]["element"]});
    let mut step = definitions[4].2.clone();
    remove_property(&mut step, "scene");
    remove_property(&mut step, "narration");
    scene["properties"]["timeline"] = json!({"type":"array","maxItems":24,"items":step});
    scene["properties"]["script"] =
        json!({"type":"array","minItems":1,"maxItems":6,"items":text(160)});
    definitions
        .into_iter()
        .map(|(name, description, parameters)| function(name, description, parameters))
        .chain([function(
            "scene_write",
            "Write or replace one whole scene. Append at next_scene. Use each region once. For dialogue, bubbles generate the script and cues in order, so omit script.",
            scene,
        )])
        .collect()
}

/// Catalogue strings and the less common element shapes are omitted from the wire schema.
/// Draft always validates against the full per-registry schemas above.
pub(crate) fn model_tools(tools: &[Value]) -> Vec<Value> {
    tools.iter().filter_map(|tool| {
        let name = tool["function"]["name"].as_str()?;
        if matches!(name, "scene_add" | "element_set" | "timeline_add") {
            return None;
        }
        let mut tool = tool.clone();
        let parameters = &mut tool["function"]["parameters"];
        if name == "scene_write" {
            let elements = &mut parameters["properties"]["elements"]["items"];
            let all = elements["oneOf"].as_array().expect("element choices");
            let (mut common, advanced): (Vec<_>, Vec<_>) = all.iter().cloned().partition(|element| {
                matches!(element["properties"]["kind"]["const"].as_str(),
                    Some("text" | "character" | "dialogue" | "tap_reveal" | "quick_check"))
            });
            if !advanced.is_empty() {
                let kinds = advanced.iter().map(|element| &element["properties"]["kind"]["const"]);
                common.push(json!({
                    "type":"object",
                    "properties":{"kind":enumeration(kinds.collect::<Vec<_>>()),"region":{"type":"string"}},
                    "required":["kind","region"]
                }));
            }
            *elements = json!({"oneOf":common});
        }
        compact_ids(parameters);
        Some(tool)
    }).collect()
}

fn compact_ids(schema: &mut Value) {
    match schema {
        Value::Object(fields) => {
            for (key, value) in fields {
                if key == "region" && value.get("enum").is_some()
                    || value["enum"].as_array().is_some_and(|choices| {
                        choices
                            .first()
                            .and_then(Value::as_str)
                            .is_some_and(|id| id.contains('@'))
                    })
                {
                    *value = json!({"type":"string"});
                } else {
                    compact_ids(value);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(compact_ids),
        _ => {}
    }
}

pub(crate) fn catalogue(registry: &Registry, in_slide_practice: bool) -> String {
    use std::fmt::Write as _;

    let mut summary = format!(
        "Studio catalogue (pinned IDs). Default layout {DEFAULT_LAYOUT}, background {DEFAULT_BACKGROUND}. Use main for dialogue and widgets in the default layout. Layouts with their slot names (* required):\n"
    );
    for preset in registry.presets(Kind::Layout) {
        let regions: Vec<_> = preset
            .regions
            .iter()
            .map(|(name, region)| {
                if region.required {
                    format!("{name}*")
                } else {
                    name.clone()
                }
            })
            .collect();
        let _ = writeln!(summary, "{}: {}", preset.id, regions.join(","));
    }
    for (label, kind) in [
        ("Backgrounds", Kind::Background),
        ("Animations", Kind::Animation),
        ("Transitions", Kind::Transition),
        ("Cameras", Kind::Camera),
        ("Sound effects", Kind::Sfx),
        ("Themes", Kind::Theme),
        ("Storylines", Kind::Storyline),
        ("Characters", Kind::Character),
    ] {
        let _ = writeln!(summary, "{label}: {}", ids(registry, kind).join(" "));
    }
    let _ = writeln!(
        summary,
        "Widget presets (omit preset for the default matching kind): {}",
        ids(registry, Kind::Widget).join(" ")
    );
    summary.push_str(
        "Practice elements need kind and region (usually main), plus these slots:\n\
         tap_reveal: cards [{front, back}] (1-4).\n\
         flip_cards: pairs [{term, meaning}] (2-6).\n\
         drag_match: pairs [{left, right}] (3-5).\n\
         quick_check: prompt, choices [{text, marked, reason}] (2-4, exactly one marked:true).\n\
         predict: prompt, options (2-4 strings), reveal.\n",
    );
    if in_slide_practice {
        summary.push_str("Use an in-slide practice widget for every interaction.");
    }
    summary
}

use std::{collections::BTreeSet, sync::LazyLock};

use serde_json::{Value, json};

use crate::{AnimationFamily, COURSE_SCHEMA, Kind, Registry};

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

fn remove_property(schema: &mut Value, name: &str) {
    schema["properties"].as_object_mut().unwrap().remove(name);
    schema["required"]
        .as_array_mut()
        .unwrap()
        .retain(|v| v != name);
}

pub(crate) fn widget_kind(renderer: &str) -> &str {
    match renderer {
        "chart.bar" | "chart.line" => "chart",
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

pub(crate) fn animation_family(registry: &Registry, id: &str) -> Option<AnimationFamily> {
    registry.get(id)?.motion.as_ref()?.family
}

/// The existing document schema defines the typed payloads and nested caps. The catalogue
/// selects the enabled renderer branches and adds their pinned limits and layout slots.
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
        schema["properties"]["region"] = match kind {
            "text" => enumeration(&regions),
            "character" => enumeration(["guide"]),
            _ => enumeration(["main"]),
        };
        if kind == "text" {
            schema["properties"]["text"] = text(280);
        }
        if !matches!(kind, "text" | "character") {
            remove_property(&mut schema, "preset");
            let presets: Vec<_> = registry
                .presets(Kind::Widget)
                .filter(|p| {
                    p.renderer
                        .as_deref()
                        .is_some_and(|r| widget_kind(r) == kind)
                })
                .collect();
            let properties = schema["properties"].as_object_mut().unwrap();
            properties.retain(|name, _| {
                name == "kind"
                    || name == "region"
                    || presets.iter().any(|p| p.slots.contains_key(name))
            });
            for preset in presets {
                for (slot, limit) in &preset.limits {
                    let name = slot.trim_end_matches("_max");
                    if let Some(property) = properties.get_mut(name) {
                        let key = if property["type"] == "array" {
                            "maxItems"
                        } else {
                            "maxLength"
                        };
                        property[key] = json!(
                            property[key]
                                .as_u64()
                                .unwrap_or(u64::MAX)
                                .min(u64::from(*limit))
                        );
                    }
                }
            }
            if schema["properties"].get("hold").is_some() {
                remove_property(&mut schema, "hold");
            }
        }
        if kind == "dialogue" {
            remove_property(&mut schema["properties"]["bubbles"]["items"], "cue");
        }
        variants.push(schema);
    }
    let mut definitions = [
        (
            "course_style",
            "Set Course theme, storyline, cast presets by role, or the recurring joke/example.",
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
            "Start the requested Lesson.",
            closed(json!({}), &[]),
        ),
        (
            "scene_add",
            "Append a numbered Scene, or set an existing Scene's title, callback or checkpoint using scene. Default layout is practice; title-only layout has no main slot.",
            closed(
                json!({
            "scene":index(scene_count), "layout":enumeration(ids(registry, Kind::Layout)),
            "background":enumeration(ids(registry, Kind::Background)), "key_point":index(points),
            "title":text(60), "body":text(160), "callback":{"type":"boolean"},
            "checkpoint":enumeration(CHECKPOINTS)}),
                &["title"],
            ),
        ),
        (
            "element_set",
            "Replace the contents of one Scene region. Put dialogue, practice and visual widgets in main, and a Character in guide. Narrative lines and timing for dialogue are automatic.",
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
            "Finish when all scenes and key points exist, the running joke is used, and practice and cast banter pass.",
            closed(json!({}), &[]),
        ),
    ];
    if in_slide_practice {
        definitions[2].2["properties"]
            .as_object_mut()
            .expect("scene tool properties")
            .remove("checkpoint");
    }
    definitions.into_iter().map(|(name, description, parameters)| json!({
        "type":"function","function":{"name":name,"description":description,"parameters":parameters}
    })).collect()
}

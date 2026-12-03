//! CharacterSpec v2 validation: the Rust twin of `services/api/internal/characters/spec_v2.go`.
//! Same closed schema, traversal order and reason codes, pinned by the shared `v2.fixtures.json`.
use super::luminance;
use serde_json::{Map, Value};

const SCHEMA_V2: &str =
    include_str!("../../../../../services/api/internal/characters/schema/v2.json");
const SPECIES_V2: &str =
    include_str!("../../../../../services/api/internal/characters/schema/species.v2.json");
const MAX_SPEC_BYTES: usize = 8192;
const MAX_TEXT_RUNES: usize = 2400;
const ROBOT_VISOR: &str = "#16242F";

type Check = Result<(), String>;

fn err(code: &str) -> Check {
    Err(code.into())
}

/// True when the document is a valid v2 spec (shape, text safety and cross-field rules).
pub fn valid_spec_v2(raw: &str) -> bool {
    validate_v2(raw).is_ok()
}

/// Validates a v2 document and returns the first stable reason code on failure.
pub fn validate_v2(raw: &str) -> Check {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(raw) else {
        return err("spec_not_object");
    };
    if serde_json::to_string(&root).map_or(true, |c| c.len() > MAX_SPEC_BYTES) {
        return err("spec_too_large");
    }
    if root.get("schema_version").and_then(Value::as_u64) != Some(2) {
        return err("unsupported_schema_version");
    }
    if root.get("rig_version").and_then(Value::as_str) != Some("original-v2") {
        return err("unsupported_rig_version");
    }
    if root.get("catalog_version").and_then(Value::as_u64) != Some(1) {
        return err("unsupported_catalog_version");
    }
    let schema: Value = serde_json::from_str(SCHEMA_V2).map_err(|_| "invalid_schema")?;
    let doc = Value::Object(root);
    shape(&doc, &schema)?;
    cross_check(&doc)
}

fn sorted(m: &Map<String, Value>) -> Vec<&String> {
    let mut keys: Vec<&String> = m.keys().collect();
    keys.sort();
    keys
}

fn shape(value: &Value, schema: &Value) -> Check {
    if let Some(c) = schema.get("const")
        && c != value
    {
        return err("unknown_catalog_id");
    }
    if let Some(list) = schema["enum"].as_array() {
        let Some(text) = value.as_str() else {
            return err("invalid_type");
        };
        if !list.iter().any(|v| v.as_str() == Some(text)) {
            return err("unknown_catalog_id");
        }
    }
    match schema["type"].as_str().unwrap_or_default() {
        "object" => {
            let Some(obj) = value.as_object() else {
                return err("invalid_type");
            };
            if let Some(disc) = schema["discriminator"].as_str() {
                let Some(kind) = obj.get(disc) else {
                    return err("missing_field");
                };
                let branch = schema["oneOf"]
                    .as_array()
                    .and_then(|b| b.iter().find(|b| b["properties"][disc]["const"] == *kind));
                return match branch {
                    Some(b) => shape(value, b),
                    None => err("unknown_catalog_id"),
                };
            }
            let props = schema["properties"].as_object();
            if let Some(req) = schema["required"].as_array()
                && req
                    .iter()
                    .filter_map(Value::as_str)
                    .any(|n| !obj.contains_key(n))
            {
                return err("missing_field");
            }
            if schema["additionalProperties"] == false {
                for key in sorted(obj) {
                    if !props.is_some_and(|p| p.contains_key(key)) {
                        return err("unknown_field");
                    }
                }
            }
            if let Some(props) = props {
                for key in sorted(props) {
                    if let Some(child) = obj.get(key) {
                        shape(child, &props[key])?;
                    }
                }
            }
            Ok(())
        }
        "string" => {
            let Some(s) = value.as_str() else {
                return err("invalid_type");
            };
            let n = s.chars().count() as u64;
            if n < schema["minLength"].as_u64().unwrap_or(0)
                || n > schema["maxLength"].as_u64().unwrap_or(u64::MAX)
            {
                return err("invalid_length");
            }
            if schema["pattern"].as_str() == Some("^#[0-9A-Fa-f]{6}$") && !is_hex_color(s) {
                return err("invalid_format");
            }
            Ok(())
        }
        "integer" => match value.as_f64() {
            Some(n) if n.fract() == 0.0 => Ok(()),
            _ => err("invalid_type"),
        },
        "array" => {
            let Some(list) = value.as_array() else {
                return err("invalid_type");
            };
            let n = list.len() as u64;
            if n < schema["minItems"].as_u64().unwrap_or(0)
                || n > schema["maxItems"].as_u64().unwrap_or(u64::MAX)
            {
                return err("invalid_length");
            }
            for item in list {
                shape(item, &schema["items"])?;
            }
            if schema["uniqueItems"] == true {
                let by = schema["uniqueBy"].as_str();
                let mut seen: Vec<String> = Vec::new();
                for item in list {
                    let key = by.map_or_else(|| item.to_string(), |b| item[b].to_string());
                    if seen.contains(&key) {
                        return err("duplicate_item");
                    }
                    seen.push(key);
                }
            }
            Ok(())
        }
        _ => err("invalid_type"),
    }
}

fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn safe_text(s: &str) -> bool {
    let lower = s.to_lowercase();
    !["<", ">", "javascript:", "data:", "http://", "https://"]
        .iter()
        .any(|bad| lower.contains(bad))
        && !s
            .chars()
            .any(|c| c < ' ' && !matches!(c, '\t' | '\n' | '\r'))
}

fn contrast(a: &str, b: &str) -> f64 {
    let (la, lb) = (luminance(a), luminance(b));
    (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
}

fn species_allows(kind: &str, species: &str, attr: &str, val: &str) -> bool {
    let rules: Value = serde_json::from_str(SPECIES_V2).unwrap_or(Value::Null);
    rules[kind][species][attr]
        .as_array()
        .is_some_and(|l| l.iter().any(|v| v.as_str() == Some(val)))
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn cross_check(v: &Value) -> Check {
    let mut texts = vec![
        text(&v["info"]["name"]),
        text(&v["info"]["bio"]),
        text(&v["info"]["backstory"]),
        text(&v["identity"]["pronouns"]),
        text(&v["identity"]["label"]),
        text(&v["personality"]["speaking_style"]),
        text(&v["personality"]["persona_prompt"]),
    ];
    for t in v["personality"]["traits"].as_array().into_iter().flatten() {
        texts.push(text(t));
    }
    let mut total = 0;
    for t in &texts {
        if !safe_text(t) {
            return err("unsafe_text");
        }
        total += t.chars().count();
    }
    if total > MAX_TEXT_RUNES {
        return err("text_too_long");
    }
    let body = &v["body"];
    let kind = text(&body["kind"]);
    let eyes = text(&body["eyes"]["color"]);
    if (kind == "robot" && contrast(ROBOT_VISOR, &eyes) < 2.5)
        || (kind != "human"
            && kind != "robot"
            && contrast(&text(&body["primary_color"]), &eyes) < 2.5)
    {
        return err("low_contrast");
    }
    let species = text(&body["species"]);
    let attrs: &[&str] = match kind.as_str() {
        "animal" => &["ears", "tail", "markings"],
        "fantasy" => &["wings", "horns", "tail"],
        _ => &[],
    };
    for a in attrs {
        if !species_allows(&kind, &species, a, &text(&body[*a])) {
            return err("species_attribute_mismatch");
        }
    }
    let clothes = &v["clothes"];
    if kind == "human" {
        let age = text(&body["age_band"]);
        let (top, bottom) = (
            text(&clothes["top"]["style"]),
            text(&clothes["bottom"]["style"]),
        );
        if (age == "child" || age == "teen")
            && (top == "none" || (bottom == "none" && top != "dress" && top != "overalls"))
        {
            return err("clothing_required_for_minor");
        }
        if text(&body["facial_hair"]["style"]) != "none" && age == "child" {
            return err("facial_hair_age");
        }
        let (length, style) = (text(&body["hair"]["length"]), text(&body["hair"]["style"]));
        if (length == "bald" && style != "loose")
            || (length == "buzz" && style != "loose" && style != "mohawk")
        {
            return err("hair_style_mismatch");
        }
    }
    let kinds: Vec<String> = clothes["accessories"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|a| text(&a["kind"]))
        .collect();
    let has = |k: &str| kinds.iter().any(|x| x == k);
    let covering = text(&body["head_covering"]["style"]);
    if (has("tie") && has("bow_tie"))
        || (has("hat") && kind == "human" && covering != "none")
        || (has("headphones") && kind == "human" && (covering == "helmet" || covering == "hood"))
    {
        return err("incompatible_accessories");
    }
    Ok(())
}

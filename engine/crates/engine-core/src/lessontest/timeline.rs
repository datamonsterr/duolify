use anyhow::{Result, bail};
use scraper::{ElementRef, Html};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::OnceLock;

const MAX_STEPS: usize = 24;
const MIN_DUR: u32 = 100;
const MAX_DUR: u32 = 4000;

pub const PROMPT: &str = " Prefer timeline over handwritten @keyframes. timeline: up to 24 {at,target,effect,dur}; at: 0..duration_ms or {\"cue\":zero-based narration word index}; target: existing element id; dur: 100..4000 ms; effect: reveal|fade_out|slide_in|highlight|underline|draw|pulse|count_up|typewriter|move_to|dim_others. draw: SVG stroke; count_up: integer text. Use [] for static slides.";

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Effect {
    Reveal,
    FadeOut,
    SlideIn,
    Highlight,
    Underline,
    Draw,
    Pulse,
    CountUp,
    Typewriter,
    MoveTo,
    DimOthers,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum At {
    Milliseconds(u32),
    Cue { cue: u32 },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Step {
    pub at: At,
    pub target: String,
    pub effect: Effect,
    pub dur: u32,
}

pub fn schema() -> Value {
    use Effect::*;
    let effects = [
        Reveal, FadeOut, SlideIn, Highlight, Underline, Draw, Pulse, CountUp, Typewriter, MoveTo,
        DimOthers,
    ];
    json!({"type":"array","maxItems":MAX_STEPS,"items":{
        "type":"object","additionalProperties":false,"required":["at","target","effect","dur"],
        "properties":{
            "at":{"anyOf":[{"type":"integer","minimum":0},
                {"type":"object","additionalProperties":false,"required":["cue"],
                 "properties":{"cue":{"type":"integer","minimum":0}}}]},
            "target":{"type":"string","minLength":1},
            "effect":{"type":"string","enum":effects},
            "dur":{"type":"integer","minimum":MIN_DUR,"maximum":MAX_DUR}
        }
    }})
}

/// Element `id`s a timeline step may target: every id outside `<template>`.
fn collect_ids(html: &Html) -> HashSet<&str> {
    html.tree
        .root()
        .descendants()
        .filter_map(ElementRef::wrap)
        .filter(|element| {
            !element
                .ancestors()
                .filter_map(ElementRef::wrap)
                .any(|ancestor| ancestor.value().name() == "template")
        })
        .filter_map(|element| element.attr("id"))
        .collect()
}

/// Element `id`s in a slide's HTML that a timeline step may target (see `collect_ids`).
pub(crate) fn element_ids(html: &str) -> HashSet<String> {
    collect_ids(&Html::parse_fragment(html))
        .into_iter()
        .map(str::to_owned)
        .collect()
}

/// Slot names include ambiguous and inert slot declarations. Keep their targets for strict
/// validation instead of treating them as ordinary dangling ids.
pub(crate) fn slot_names(html: &str) -> HashSet<String> {
    static TAG: OnceLock<regex::Regex> = OnceLock::new();
    static SLOT: OnceLock<regex::Regex> = OnceLock::new();
    let tag = TAG.get_or_init(|| {
        regex::Regex::new(r#"<[A-Za-z][A-Za-z0-9:-]*((?:[^>"']|"[^"]*"|'[^']*')*)>"#).unwrap()
    });
    let slot = SLOT.get_or_init(|| {
        regex::Regex::new(r#"(?i)(?:^|\s)data-slot\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)
            .unwrap()
    });
    tag.captures_iter(html)
        .filter_map(|capture| capture.get(1))
        .filter_map(|attrs| {
            slot.captures(attrs.as_str()).and_then(|capture| {
                capture
                    .get(1)
                    .or_else(|| capture.get(2))
                    .or_else(|| capture.get(3))
                    .map(|name| name.as_str().to_owned())
            })
        })
        .collect()
}

/// Checks generated markup and builds the steps before a Lesson can be accepted or projected.
pub fn steps(slide: &Value) -> Result<Vec<Step>> {
    let html = Html::parse_fragment(slide["html"].as_str().unwrap_or_default());
    if html
        .tree
        .root()
        .descendants()
        .filter_map(ElementRef::wrap)
        .any(|element| {
            element.value().name() == "script"
                || element
                    .value()
                    .attrs()
                    .any(|(name, _)| name.starts_with("on"))
        })
    {
        bail!("generated slide HTML must be script-free");
    }
    let ids = collect_ids(&html);
    let Some(value) = slide.get("timeline") else {
        return Ok(Vec::new());
    };
    let Some(raw) = value.as_array() else {
        bail!("timeline must be an array");
    };
    if raw.len() > MAX_STEPS {
        bail!("timeline may have at most {MAX_STEPS} steps");
    }
    let duration = slide["duration_ms"].as_u64();
    let words = slide["narration"]
        .as_str()
        .unwrap_or_default()
        .split_whitespace()
        .count();
    let available_ids = || {
        let mut sorted: Vec<&str> = ids.iter().copied().collect();
        sorted.sort_unstable();
        sorted
    };
    let mut steps = Vec::with_capacity(raw.len());
    let mut errors = Vec::new();
    for (index, item) in raw.iter().enumerate() {
        let step: Step = match serde_json::from_value(item.clone()) {
            Ok(step) => step,
            Err(err) => {
                errors.push(format!("timeline step {index}: {err}"));
                continue;
            }
        };
        let mut step_ok = true;
        if step.target.is_empty() || !ids.contains(step.target.as_str()) {
            errors.push(format!(
                "timeline step {index}: target {:?} must be an element id in this slide (available ids: {:?})",
                step.target,
                available_ids()
            ));
            step_ok = false;
        }
        if !(MIN_DUR..=MAX_DUR).contains(&step.dur) {
            errors.push(format!(
                "timeline step {index}: dur {} must be {MIN_DUR} to {MAX_DUR} ms",
                step.dur
            ));
            step_ok = false;
        }
        match step.at {
            At::Milliseconds(ms) if duration.is_none_or(|duration| u64::from(ms) > duration) => {
                errors.push(format!(
                    "timeline step {index}: at {ms} must be within duration_ms ({})",
                    duration.unwrap_or(0)
                ));
                step_ok = false;
            }
            At::Cue { cue } if cue as usize >= words => {
                errors.push(format!(
                    "timeline step {index}: cue {cue} must be a zero-based narration word index (narration has {words} words)"
                ));
                step_ok = false;
            }
            _ => {}
        }
        if step_ok {
            steps.push(step);
        }
    }
    if !errors.is_empty() {
        bail!("{}", errors.join("; "));
    }
    Ok(steps)
}

/// Clamp well-formed word cues to the last spoken word. Leave other timings and invalid
/// shapes for the strict validator (including any cue on an empty narration).
pub(super) fn clamp_cues(slide: &mut Value, words: u64) -> bool {
    let Some(last_word) = words.checked_sub(1) else {
        return false;
    };
    let mut changed = false;
    for step in slide
        .get_mut("timeline")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if let Ok(At::Cue { cue }) = serde_json::from_value(step["at"].clone())
            && u64::from(cue) > last_word
        {
            step["at"]["cue"] = json!(last_word);
            changed = true;
        }
    }
    changed
}

/// Anchors timeline steps whose target names a slot instead of an element id: when no element
/// has that id and exactly one start tag carries `data-slot` with that name, the step targets
/// that element (its id, or the slot name added as its id). Anything else is left unchanged for
/// `steps` to reject. Returns whether the slide changed.
pub fn anchor_slot_targets(slide: &mut Value) -> bool {
    static RE: OnceLock<[regex::Regex; 3]> = OnceLock::new();
    let [tag, slot, id] = RE.get_or_init(|| {
        let attr = |name: &str| {
            regex::Regex::new(&format!(
                // An unquoted value runs to whitespace or `>`: `top/foo` is never read as `top`.
                r#"(?i)(?:^|\s){name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#
            ))
            .unwrap()
        };
        [
            regex::Regex::new(r#"<[A-Za-z][A-Za-z0-9:-]*((?:[^>"']|"[^"]*"|'[^']*')*)>"#).unwrap(),
            attr("data-slot"),
            attr("id"),
        ]
    });
    let value = |re: &regex::Regex, attrs: &str| {
        re.captures(attrs).and_then(|c| {
            c.get(1)
                .or_else(|| c.get(2))
                .or_else(|| c.get(3))
                .map(|m| m.as_str().to_owned())
        })
    };
    // An entity could spell an id the tag scan cannot compare, and template content is inert:
    // either makes the tag scan disagree with the validator, so the slide is left alone.
    let Some(html) = slide["html"]
        .as_str()
        .filter(|h| !h.contains('&') && !h.to_ascii_lowercase().contains("<template"))
        .map(str::to_owned)
    else {
        return false;
    };
    // (name position, data-slot, id) of every start tag, comments and templates included, so
    // a name used anywhere as an id is never added a second time.
    let tags: Vec<(usize, Option<String>, Option<String>)> = tag
        .captures_iter(&html)
        .map(|c| {
            let attrs = c.get(1).map_or("", |m| m.as_str());
            let at = c.get(0).map_or(0, |m| m.start() + 1);
            (at, value(slot, attrs), value(id, attrs))
        })
        .collect();
    let mut inserts: Vec<(usize, String)> = Vec::new();
    let mut changed = false;
    let Some(steps) = slide.get_mut("timeline").and_then(Value::as_array_mut) else {
        return false;
    };
    for step in steps {
        let Some(target) = step
            .get("target")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let token = target
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if !token || tags.iter().any(|(_, _, i)| i.as_deref() == Some(&target)) {
            continue;
        }
        let mut owners = tags
            .iter()
            .filter(|(_, s, _)| s.as_deref() == Some(&target));
        let (Some((at, _, own)), None) = (owners.next(), owners.next()) else {
            continue;
        };
        let id_uses = |id: &str| {
            tags.iter()
                .filter(|(_, _, i)| i.as_deref() == Some(id))
                .count()
        };
        match own {
            Some(own) if id_uses(own) == 1 => step["target"] = json!(own),
            Some(_) => continue,
            None => {
                if !inserts.iter().any(|(p, _)| p == at) {
                    inserts.push((*at, target));
                }
            }
        }
        changed = true;
    }
    if inserts.is_empty() {
        return changed;
    }
    let mut out = html;
    inserts.sort_unstable_by_key(|a| std::cmp::Reverse(a.0));
    for (at, name) in inserts {
        let end = out[at..]
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == ':' || c == '-'))
            .map_or(out.len(), |n| at + n);
        out.insert_str(end, &format!(" id=\"{name}\""));
    }
    slide["html"] = json!(out);
    true
}

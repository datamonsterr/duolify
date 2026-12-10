use anyhow::{Result, bail};
use scraper::{ElementRef, Html};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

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

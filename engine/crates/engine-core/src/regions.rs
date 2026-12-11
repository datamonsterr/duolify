//! Slide regions (openspec change immersive-mobile-lesson-player, design decision 6).
//!
//! A generated Slide names a layout slot for each region instead of guessing coordinates. The
//! Engine owns every slot's box (`engine/config/regions.toml`) and appends a stylesheet that pins
//! each `data-slot` element inside the root element to its slot with fixed positioning relative
//! to the stage, and removes the transforms, filters and containment that would make an ancestor
//! its containing block. The declared box is therefore the box the element occupies on the 16:9
//! stage, by construction.
use regex::Regex;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::OnceLock;

/// The closed role set of the Slide manifest (`proto` `RegionRole`, API `player.RegionRoles`).
pub const ROLES: [&str; 7] = [
    "title",
    "explanation",
    "example",
    "diagram",
    "code",
    "question",
    "caption",
];

#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    pub emit: bool,
    pub max_per_slide: usize,
    pub max_description_chars: usize,
    pub max_overlap: f64,
    pub slots: BTreeMap<String, [f64; 4]>,
}

/// The embedded `engine/config/regions.toml` (fingerprinted by `promotion::SOURCES`).
pub fn config() -> &'static Config {
    static CONFIG: OnceLock<Config> = OnceLock::new();
    CONFIG.get_or_init(|| {
        toml::from_str(include_str!("../../../config/regions.toml"))
            .expect("engine/config/regions.toml is valid")
    })
}

/// One validated region with the box of its slot. Its id is the slot name: a Slide uses each
/// slot at most once, so the element carrying `data-slot` is the region's only anchor.
#[derive(Debug, Clone, PartialEq)]
pub struct Region {
    pub id: String,
    pub slot: String,
    pub role: String,
    pub description: String,
    /// Slide-clock window in ms; `None` is the whole Slide.
    pub window: Option<(u32, u32)>,
    /// Normalized `[x, y, w, h]` of the stage.
    pub bbox: [f64; 4],
}

/// Why `text` is not plain text: control or bidi override characters, a tag or an HTML entity.
pub fn plain_text_violation(text: &str) -> Option<&'static str> {
    if text
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
    {
        return Some("control characters");
    }
    static MARKUP: OnceLock<Regex> = OnceLock::new();
    let markup = MARKUP.get_or_init(|| {
        Regex::new(r"(?i)<[a-z/!?]|&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);").unwrap()
    });
    markup.is_match(text).then_some("markup")
}

/// Intersection area over the smaller box's area (0 when either box is empty).
pub fn overlap(a: [f64; 4], b: [f64; 4]) -> f64 {
    let w = (a[0] + a[2]).min(b[0] + b[2]) - a[0].max(b[0]);
    let h = (a[1] + a[3]).min(b[1] + b[3]) - a[1].max(b[1]);
    let smaller = (a[2] * a[3]).min(b[2] * b[3]);
    if w <= 0.0 || h <= 0.0 || smaller <= 0.0 {
        return 0.0;
    }
    w * h / smaller
}

fn windows_meet(a: Option<(u32, u32)>, b: Option<(u32, u32)>) -> bool {
    match (a, b) {
        (Some((s1, e1)), Some((s2, e2))) => s1 < e2 && s2 < e1,
        _ => true,
    }
}

fn overlap_in_window(cfg: &Config, a: &Region, b: &Region) -> bool {
    windows_meet(a.window, b.window) && overlap(a.bbox, b.bbox) > cfg.max_overlap
}

/// Remove plain formatting around description text. Attributes, executable tags, entities
/// and control characters still take the repair turn.
fn unwrap_description(mut description: &str) -> &str {
    let original = description;
    description = description.trim();
    while let Some(inner) = ["b", "strong", "i", "em", "u", "code"]
        .iter()
        .find_map(|tag| {
            description
                .strip_prefix(&format!("<{tag}>"))?
                .strip_suffix(&format!("</{tag}>"))
        })
    {
        description = inner.trim();
    }
    if description.is_empty() || plain_text_violation(description).is_some() {
        return original;
    }
    description
}

pub(crate) fn prepare(slide: &mut Value) -> bool {
    let cfg = config();
    let duration = slide["duration_ms"].as_u64();
    let Some(items) = slide.get_mut("regions").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut changed = false;
    for item in items {
        if let Some(description) = item["description"].as_str()
            && plain_text_violation(description) == Some("markup")
        {
            let plain = unwrap_description(description);
            if plain != description && description.chars().count() <= cfg.max_description_chars {
                item["description"] = json!(plain);
                changed = true;
            }
        }
        if let (Some(start), Some(end), Some(duration)) =
            (item["start_ms"].as_u64(), item["end_ms"].as_u64(), duration)
            && start < duration
            && duration < end
            && end <= u64::from(crate::lessontest::MAX_DURATION_MS)
        {
            item["end_ms"] = json!(duration);
            changed = true;
        }
    }
    changed | reassign_duplicate_slots(cfg, slide) | reassign_overlapping_slots(cfg, slide)
}

const CENTER_SLOTS: [&str; 7] = [
    "body",
    "left",
    "right",
    "left_top",
    "left_bottom",
    "right_top",
    "right_bottom",
];

/// Search the fixed grid for a layout that preserves as many original anchors as possible.
/// Top and bottom stay fixed, and every region remains visible over its original window.
fn reassign_overlapping_slots(cfg: &Config, slide: &mut Value) -> bool {
    let Ok(regions) = read_regions(cfg, slide, false) else {
        return false;
    };
    if !regions.iter().enumerate().any(|(i, region)| {
        regions[..i]
            .iter()
            .any(|other| overlap_in_window(cfg, other, region))
    }) {
        return false;
    }
    let html = slide["html"].as_str().unwrap_or_default();
    // Authored selectors and inert trees may refer to the old slot strings by name.
    let lower = html.to_ascii_lowercase();
    if lower.contains("[data-slot") || lower.contains("<template") {
        return false;
    }
    let mut best = (u32::MAX, Vec::new());
    assign_slots(cfg, &regions, &mut Vec::new(), 0, &mut best);
    if best.1.is_empty() {
        return false;
    }
    let Some(html) = rename_region_slots(html, &regions, &best.1) else {
        return false;
    };
    let mut candidate = slide.clone();
    candidate["html"] = json!(html);
    for (item, region) in candidate["regions"]
        .as_array_mut()
        .expect("validated regions")
        .iter_mut()
        .zip(best.1)
    {
        item["slot"] = json!(region.slot);
    }
    if slide_regions_with(cfg, &candidate).is_err() {
        return false;
    }
    *slide = candidate;
    true
}

/// Repair duplicate region slots only when each duplicated anchor represents exactly two
/// separate top-level HTML blocks. Half slots split into their own side's quarters; duplicated
/// body or quarter slots use the same bounded compatible-slot search as overlap repairs.
fn reassign_duplicate_slots(cfg: &Config, slide: &mut Value) -> bool {
    let Ok(mut regions) = read_regions_with(cfg, slide, false, true) else {
        return false;
    };
    let mut counts = HashMap::<String, usize>::new();
    for region in &regions {
        *counts.entry(region.slot.clone()).or_default() += 1;
    }
    let duplicates: Vec<_> = counts.into_iter().filter(|(_, count)| *count > 1).collect();
    if duplicates.is_empty() || duplicates.iter().any(|(_, count)| *count != 2) {
        return false;
    }

    let html = slide["html"].as_str().unwrap_or_default();
    let lower = html.to_ascii_lowercase();
    // Authored selectors and inert trees may depend on the original slot names.
    if lower.contains("[data-slot") || lower.contains("<template") {
        return false;
    }
    let found = elements(html);
    for (slot, _) in &duplicates {
        if !found.get(slot).is_some_and(|element| {
            element.count == 2 && element.in_root && element.inside.is_none()
        }) {
            return false;
        }
    }

    let original = regions.clone();
    let mut fixed_halves = Vec::new();
    for (slot, _) in &duplicates {
        let quarters = match slot.as_str() {
            "left" => ["left_top", "left_bottom"],
            "right" => ["right_top", "right_bottom"],
            _ => continue,
        };
        let indices: Vec<_> = regions
            .iter()
            .enumerate()
            .filter_map(|(index, region)| (region.slot == *slot).then_some(index))
            .collect();
        if indices.len() != 2
            || regions.iter().enumerate().any(|(index, region)| {
                !indices.contains(&index) && quarters.contains(&region.slot.as_str())
            })
        {
            return false;
        }
        for (index, quarter) in indices.iter().zip(quarters) {
            regions[*index].slot = quarter.to_owned();
            regions[*index].id = quarter.to_owned();
            regions[*index].bbox = cfg.slots[quarter];
        }
        fixed_halves.push((indices, quarters));
    }

    // Body and quarter duplicates have no fixed pair. Search for a compatible, unused layout.
    if duplicates
        .iter()
        .any(|(slot, _)| !matches!(slot.as_str(), "left" | "right"))
    {
        let mut best = (u32::MAX, Vec::new());
        assign_slots(cfg, &regions, &mut Vec::new(), 0, &mut best);
        if best.1.is_empty() {
            return false;
        }
        regions = best.1;
        if fixed_halves.iter().any(|(indices, slots)| {
            indices
                .iter()
                .zip(slots)
                .any(|(index, slot)| regions[*index].slot != *slot)
        }) {
            return false;
        }
    }

    let Some(html) = rename_region_slots(html, &original, &regions) else {
        return false;
    };
    let mut candidate = slide.clone();
    candidate["html"] = json!(html);
    for (item, region) in candidate["regions"]
        .as_array_mut()
        .expect("read_regions checked the array")
        .iter_mut()
        .zip(&regions)
    {
        item["slot"] = json!(region.slot);
    }
    if slide_regions_with(cfg, &candidate).is_err() {
        return false;
    }
    *slide = candidate;
    true
}

fn assign_slots(
    cfg: &Config,
    regions: &[Region],
    assigned: &mut Vec<Region>,
    cost: u32,
    best: &mut (u32, Vec<Region>),
) {
    if cost >= best.0 {
        return;
    }
    let Some(region) = regions.get(assigned.len()) else {
        *best = (cost, assigned.clone());
        return;
    };
    let alternatives = CENTER_SLOTS.contains(&region.slot.as_str());
    let slots = std::iter::once(region.slot.as_str()).chain(
        CENTER_SLOTS
            .into_iter()
            .filter(|name| alternatives && *name != "body" && *name != region.slot),
    );
    for slot in slots {
        let Some(&bbox) = cfg.slots.get(slot) else {
            continue;
        };
        let mut next = region.clone();
        next.slot = slot.to_owned();
        next.bbox = bbox;
        if assigned
            .iter()
            .any(|other| other.slot == slot || overlap_in_window(cfg, other, &next))
        {
            continue;
        }
        let moved = if slot == region.slot {
            0
        } else {
            // Prefer the original size and side among layouts with the same number of moves.
            100 + 4 * u32::from((bbox[2] - region.bbox[2]).abs() > 0.01)
                + 4 * u32::from((bbox[3] - region.bbox[3]).abs() > 0.01)
                + 2 * u32::from((bbox[0] - region.bbox[0]).abs() > 0.01)
                + u32::from((bbox[1] - region.bbox[1]).abs() > 0.01)
        };
        assigned.push(next);
        assign_slots(cfg, regions, assigned, cost + moved, best);
        assigned.pop();
    }
}

/// Rewrite data-slot values in region/document order, leaving element ids and timeline anchors
/// intact. A slot may occur twice in the source only when the candidate explicitly splits it.
fn rename_region_slots(html: &str, before: &[Region], after: &[Region]) -> Option<String> {
    if before.len() != after.len() {
        return None;
    }
    let mut targets = HashMap::<String, Vec<String>>::new();
    for (old, new) in before.iter().zip(after) {
        targets
            .entry(old.slot.clone())
            .or_default()
            .push(new.slot.clone());
    }
    static RE: OnceLock<[Regex; 2]> = OnceLock::new();
    let [tag, attr] = RE.get_or_init(|| {
        [
            Regex::new(TAG_PATTERN).unwrap(),
            Regex::new(ATTRIBUTE_PATTERN).unwrap(),
        ]
    });
    let mut edits = Vec::new();
    let mut seen = HashMap::<String, usize>::new();
    for tag in tag.captures_iter(html) {
        let attrs = tag.get(3).expect("tag attributes");
        for attr in attr.captures_iter(attrs.as_str()) {
            if !attr[1].eq_ignore_ascii_case("data-slot") {
                continue;
            }
            let value = attr
                .get(2)
                .or_else(|| attr.get(3))
                .or_else(|| attr.get(4))?;
            if let Some(names) = targets.get(value.as_str()) {
                let index = seen.entry(value.as_str().to_owned()).or_default();
                let new = names.get(*index)?;
                *index += 1;
                if value.as_str() != new {
                    edits.push((
                        attrs.start() + value.start()..attrs.start() + value.end(),
                        new.clone(),
                    ));
                }
            }
        }
    }
    if targets
        .iter()
        .any(|(slot, names)| seen.get(slot).copied() != Some(names.len()))
    {
        return None;
    }
    let mut rewritten = html.to_owned();
    for (range, name) in edits.into_iter().rev() {
        rewritten.replace_range(range, &name);
    }
    Some(rewritten)
}

const TAG_PATTERN: &str = r#"<(/?)([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>"#;
const ATTRIBUTE_PATTERN: &str =
    r#"\s+([^\s=/<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?"#;

/// What the html places under one `data-slot` value.
#[derive(Debug, Default, Clone)]
pub struct Element {
    pub count: usize,
    /// Every occurrence is inside the root element.
    pub in_root: bool,
    /// The slot of a region element some occurrence is inside, if any.
    pub inside: Option<String>,
    /// Visible text inside the element (whitespace collapsed).
    pub text: String,
}

/// Scans tags (comments, scripts and styles removed) and returns each `data-slot` element.
pub fn elements(html: &str) -> HashMap<String, Element> {
    static RE: OnceLock<[Regex; 6]> = OnceLock::new();
    let [comment, script, style, tag, region, root] = RE.get_or_init(|| {
        [
            Regex::new(r"(?s)<!--.*?-->").unwrap(),
            Regex::new(r"(?is)<script\b[^>]*>.*?</script\s*>").unwrap(),
            Regex::new(r"(?is)<style\b[^>]*>.*?</style\s*>").unwrap(),
            Regex::new(TAG_PATTERN).unwrap(),
            Regex::new(r#"(?i)(?:^|\s)data-slot\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+))"#)
                .unwrap(),
            Regex::new(r#"(?i)(?:^|\s)id\s*=\s*(?:"root"|'root'|root(?:\s|/|$))"#).unwrap(),
        ]
    });
    const VOID: [&str; 14] = [
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source",
        "track", "wbr", "param",
    ];
    let html = comment.replace_all(html, "");
    let html = script.replace_all(&html, "");
    let html = style.replace_all(&html, "");
    // (tag name, region id, is root)
    let mut stack: Vec<(String, Option<String>, bool)> = Vec::new();
    let mut found: HashMap<String, Element> = HashMap::new();
    let mut last = 0;
    fn add_text(
        found: &mut HashMap<String, Element>,
        stack: &[(String, Option<String>, bool)],
        text: &str,
    ) {
        let words = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if words.is_empty() {
            return;
        }
        for id in stack.iter().filter_map(|(_, r, _)| r.as_ref()) {
            let e = found.entry(id.clone()).or_default();
            if !e.text.is_empty() {
                e.text.push(' ');
            }
            e.text.push_str(&words);
        }
    }
    let mut opened: Vec<(String, bool, Option<String>)> = Vec::new();
    for m in tag.captures_iter(&html) {
        let whole = m.get(0).unwrap();
        add_text(&mut found, &stack, &html[last..whole.start()]);
        last = whole.end();
        let name = m[2].to_ascii_lowercase();
        let attrs = &m[3];
        if &m[1] == "/" {
            if let Some(at) = stack.iter().rposition(|(t, _, _)| *t == name) {
                stack.truncate(at);
            }
            continue;
        }
        let id = region.captures(attrs).and_then(|c| {
            c.get(1)
                .or_else(|| c.get(2))
                .or_else(|| c.get(3))
                .map(|v| v.as_str().to_owned())
        });
        if let Some(id) = &id {
            let in_root = stack.iter().any(|(_, _, r)| *r);
            let inside = stack.iter().rev().find_map(|(_, r, _)| r.clone());
            opened.push((id.clone(), in_root, inside));
            found.entry(id.clone()).or_default();
        }
        let self_closing = attrs.trim_end().ends_with('/') || VOID.contains(&name.as_str());
        if !self_closing {
            stack.push((name, id, root.is_match(attrs)));
        }
    }
    add_text(&mut found, &stack, &html[last..]);
    for (id, in_root, inside) in opened {
        let e = found.get_mut(&id).expect("recorded");
        e.in_root = in_root && (e.count == 0 || e.in_root);
        if e.inside.is_none() {
            e.inside = inside;
        }
        e.count += 1;
    }
    found
}

/// Regions of one generated Slide JSON object, validated against its html and duration.
/// A Slide without a `regions` key yields none unless the configuration requires them.
pub fn slide_regions(slide: &Value) -> Result<Vec<Region>, String> {
    slide_regions_with(config(), slide)
}

pub fn slide_regions_with(cfg: &Config, slide: &Value) -> Result<Vec<Region>, String> {
    read_regions_with(cfg, slide, true, false)
}

fn read_regions(cfg: &Config, slide: &Value, check_overlap: bool) -> Result<Vec<Region>, String> {
    read_regions_with(cfg, slide, check_overlap, false)
}

fn read_regions_with(
    cfg: &Config,
    slide: &Value,
    check_overlap: bool,
    allow_duplicate_slots: bool,
) -> Result<Vec<Region>, String> {
    let empty = Vec::new();
    let items = match &slide["regions"] {
        Value::Null => &empty,
        Value::Array(items) => items,
        _ => return Err("regions must be an array".into()),
    };
    if items.is_empty() && !cfg.emit {
        return Ok(Vec::new());
    }
    if items.is_empty() || items.len() > cfg.max_per_slide {
        return Err(format!(
            "regions must list 1 to {} regions, one per visible block",
            cfg.max_per_slide
        ));
    }
    let html = slide["html"].as_str().unwrap_or_default();
    let mut errors = Vec::new();
    if html.to_ascii_lowercase().contains("!important") {
        errors.push(
            "slide html must not use !important (the player places region elements in their slots)"
                .into(),
        );
    }
    let duration = slide["duration_ms"].as_u64().unwrap_or(0);
    let found = elements(html);
    let mut seen = HashSet::new();
    let mut out: Vec<Region> = Vec::with_capacity(items.len());
    for item in items {
        let slot = item["slot"].as_str().unwrap_or_default();
        let id = slot;
        let Some(bbox) = cfg.slots.get(slot) else {
            let names: Vec<&str> = cfg.slots.keys().map(String::as_str).collect();
            errors.push(format!(
                "region slot {slot:?} is unknown; use one of {}",
                names.join(", ")
            ));
            continue;
        };
        if !seen.insert(slot) && !allow_duplicate_slots {
            errors.push(format!(
                    "slot {slot} is used by more than one region; give each separate block its own unused slot in both regions and data-slot, and keep one regions entry per block"
            ));
            continue;
        }
        let role = item["role"].as_str().unwrap_or_default();
        if !ROLES.contains(&role) {
            errors.push(format!(
                "region {id}: unknown role {role:?}; use one of {}",
                ROLES.join(", ")
            ));
        }
        let description = item["description"].as_str().unwrap_or_default();
        let chars = description.trim().chars().count();
        if chars == 0 || description.chars().count() > cfg.max_description_chars {
            errors.push(format!(
                "region {id}: description must be 1 to {} characters",
                cfg.max_description_chars
            ));
        }
        if let Some(why) = plain_text_violation(description) {
            errors.push(format!(
                "region {id}: description must be plain text without {why}; describe the block using words visibly printed in it and omit tags, entities and control characters"
            ));
        }
        let start = item["start_ms"].as_u64().unwrap_or(0);
        let end = item["end_ms"].as_u64().unwrap_or(0);
        let (window_ok, window) = if start == 0 && end == 0 {
            (true, None)
        } else if start < end && end <= duration {
            match (u32::try_from(start), u32::try_from(end)) {
                (Ok(start), Ok(end)) => (true, Some((start, end))),
                _ => {
                    errors.push(format!(
                        "region {id}: start_ms and end_ms must fit in 32 bits (at most {})",
                        u32::MAX
                    ));
                    (false, None)
                }
            }
        } else {
            errors.push(format!(
                "region {id}: start_ms and end_ms must be 0 and 0 (whole slide) or 0 <= start_ms < end_ms <= duration_ms ({duration})"
            ));
            (false, None)
        };
        let problem = match found.get(id) {
            None => Some("no element in the html has it".to_owned()),
            Some(e) if e.count > 1 && !allow_duplicate_slots => Some(
                "more than one element has it (put data-slot on the outer element only and give sibling blocks separate slots)".to_owned(),
            ),
            Some(e) if !e.in_root => Some("its element is outside the root element".to_owned()),
            Some(Element {
                inside: Some(outer),
                ..
            }) => Some(format!(
                "its element is inside the data-slot=\"{outer}\" element (no data-slot inside a data-slot element: close the {outer} element first and make both direct blocks of root, or drop one of the two regions)"
            )),
            Some(_) => None,
        };
        if let Some(problem) = problem {
            errors.push(format!(
                "region {id}: the html needs exactly one element with data-slot=\"{id}\" inside the root element and not inside another slot's element, but {problem}"
            ));
        }
        if window_ok {
            let region = Region {
                id: id.to_owned(),
                slot: slot.to_owned(),
                role: role.to_owned(),
                description: description.trim().to_owned(),
                window,
                bbox: *bbox,
            };
            if check_overlap
                && let Some(other) = out.iter().find(|o| overlap_in_window(cfg, o, &region))
            {
                let fits = |slot: &str| {
                    let bbox = cfg.slots[slot];
                    cfg.slots
                        .iter()
                        .filter(|(name, b)| *name != slot && overlap(bbox, **b) <= cfg.max_overlap)
                        .map(|(name, _)| name.as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                errors.push(format!(
                    "slots {other} and {slot} overlap while both are visible; body covers left, right and the quarters, so use body alone or left with right, or disjoint start_ms/end_ms ({other} fits with {}; {slot} fits with {})",
                    fits(&other.slot),
                    fits(slot),
                    other = other.slot
                ));
            }
            out.push(region);
        }
    }
    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(out)
}

/// Validates the regions of every Slide of a generated Lesson, naming the Slide for the repair.
pub fn validate_lesson(lesson: &Value) -> Result<(), String> {
    let mut errors = Vec::new();
    for slide in lesson["slides"].as_array().into_iter().flatten() {
        if let Err(e) = slide_regions(slide) {
            errors.push(format!(
                "slide {}: {e}",
                slide["slide_id"].as_str().unwrap_or_default()
            ));
        }
    }
    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(())
}

fn pct(v: f64) -> String {
    let s = format!("{:.2}", v * 100.0);
    let s = s.trim_end_matches('0').trim_end_matches('.');
    format!("{s}%")
}

/// The Slide html with the Engine's slot stylesheet appended (unchanged without regions).
pub fn layout(html: &str, regions: &[Region]) -> String {
    if regions.is_empty() {
        return html.to_owned();
    }
    let mut css = String::from(
        "#root#root,#root#root :has([data-slot]){transform:none!important;filter:none!important;backdrop-filter:none!important;perspective:none!important;contain:none!important;will-change:auto!important;container-type:normal!important}",
    );
    for r in regions {
        let [x, y, w, h] = r.bbox;
        css.push_str(&format!(
            "#root#root [data-slot=\"{}\"]{{position:fixed!important;left:{}!important;top:{}!important;width:{}!important;height:{}!important;margin:0!important;box-sizing:border-box!important;overflow:hidden!important}}",
            r.id,
            pct(x),
            pct(y),
            pct(w),
            pct(h)
        ));
    }
    // First, so an unclosed raw-text element later in the html cannot swallow the stylesheet.
    format!("<style data-duolify-regions>{css}</style>{html}")
}

fn words(text: &str) -> HashSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3)
        .map(str::to_lowercase)
        .collect()
}

/// Fraction of regions whose description shares words with the text the html puts in them
/// (a diagram may have no text). Deterministic eval signal for description faithfulness.
pub fn faithfulness(html: &str, regions: &[Region]) -> f64 {
    if regions.is_empty() {
        return 0.0;
    }
    let found = elements(html);
    let faithful = regions
        .iter()
        .filter(|r| {
            let raw = found
                .get(&r.id)
                .map(|e| e.text.as_str())
                .unwrap_or_default();
            let text = words(raw);
            if text.is_empty() {
                // Short code or symbols: quoted verbatim; a diagram may have no text at all.
                return r.role == "diagram" || (!raw.is_empty() && r.description.contains(raw));
            }
            let desc = words(&r.description);
            let shared = text.intersection(&desc).count() as f64;
            let smaller = text.len().min(desc.len()).max(1) as f64;
            shared / smaller >= 0.25
        })
        .count();
    faithful as f64 / regions.len() as f64
}

/// The lesson prompt's region contract (empty when emission is off).
pub fn shape() -> String {
    let cfg = config();
    if !cfg.emit {
        return String::new();
    }
    format!(
        " Use 16:9 slots: top (title), body (main), left and right (halves), left_top, left_bottom, right_top and right_bottom (quarters), bottom (caption). Each visible block has one element inside root (never nested in another block) with data-slot, e.g. <h1 data-slot=\"top\">: one element per slot, never also on a child element. The player places it: do not position, size or overflow it, or use !important. Each slide lists regions (1 to {max}), one per block: slot (matching data-slot), role (one of {roles}; diagram for figures, charts or labelled drawings, code for code, question for learner questions, its answer choices as <li> items), description (plain text, at most {chars} characters, no markup; quote exact visible words from the block in the slide's language), and start_ms/end_ms on the slide clock, or 0 and 0 for the whole slide. Simultaneous blocks use nonoverlapping slots: body goes only with top and bottom; left with right, right_top or right_bottom; right with left, left_top or left_bottom; quarters with each other.",
        max = cfg.max_per_slide,
        roles = ROLES.join(", "),
        chars = cfg.max_description_chars,
    )
}

/// Strict JSON schema of one Slide's `regions` (structured outputs, ADR 0018).
pub fn schema() -> Value {
    let slots: Vec<&str> = config().slots.keys().map(String::as_str).collect();
    json!({"type":"array","items":{"type":"object","properties":{
        "slot":{"type":"string","enum":slots},
        "role":{"type":"string","enum":ROLES},
        "description":{"type":"string"},
        "start_ms":{"type":"integer","minimum":0,"maximum":crate::lessontest::MAX_DURATION_MS},
        "end_ms":{"type":"integer","minimum":0,"maximum":crate::lessontest::MAX_DURATION_MS}},
        "required":["slot","role","description","start_ms","end_ms"],
        "additionalProperties":false}})
}

#[cfg(test)]
mod tests;

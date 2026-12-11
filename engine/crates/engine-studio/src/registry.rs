use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use engine_core::lessontest::timeline::Effect;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{Issue, Palette, Severity, Speed, sfx_recipe, validate};

const MOTION_DURATION: std::ops::RangeInclusive<u32> = 100..=4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Theme,
    Background,
    Character,
    Layout,
    Widget,
    Animation,
    Transition,
    Camera,
    Sfx,
    Storyline,
}

impl Kind {
    const ALL: [Self; 10] = [
        Self::Theme,
        Self::Background,
        Self::Character,
        Self::Layout,
        Self::Widget,
        Self::Animation,
        Self::Transition,
        Self::Camera,
        Self::Sfx,
        Self::Storyline,
    ];

    pub fn directory(self) -> &'static str {
        match self {
            Self::Theme => "theme",
            Self::Background => "background",
            Self::Character => "character",
            Self::Layout => "layout",
            Self::Widget => "widget",
            Self::Animation => "animation",
            Self::Transition => "transition",
            Self::Camera => "camera",
            Self::Sfx => "sfx",
            Self::Storyline => "storyline",
        }
    }

    fn prefix(self) -> &'static str {
        match self {
            Self::Background => "bg",
            Self::Character => "char",
            Self::Animation => "anim",
            Self::Storyline => "story",
            _ => self.directory(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    style_packs: BTreeSet<String>,
    enforce: Enforcement,
    #[serde(rename = "comment")]
    _comment: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preset {
    pub id: String,
    pub version: u32,
    pub kind: Kind,
    pub purpose: String,
    pub slots: BTreeMap<String, Slot>,
    pub limits: BTreeMap<String, u32>,
    pub variants: Vec<String>,
    #[serde(default)]
    pub regions: BTreeMap<String, Region>,
    pub palette: Option<Palette>,
    pub renderer: Option<String>,
    pub motion: Option<PresetMotion>,
    /// Storylines only: the scene beats in order.
    #[serde(default)]
    pub beats: Vec<Beat>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Beat {
    pub name: String,
    pub goal: String,
    pub layout: String,
}

/// What the authoring model sees of a preset. Rendering data stays in the compiler.
#[derive(Serialize)]
pub struct CatalogueEntry<'a> {
    pub id: &'a str,
    pub purpose: &'a str,
    pub slots: &'a BTreeMap<String, Slot>,
    pub variants: &'a [String],
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Slot {
    #[serde(rename = "type")]
    pub kind: SlotType,
    pub required: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SlotType {
    Text,
    Number,
    Id,
    List,
    Object,
    Enum,
    Latex,
    Cue,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Region {
    pub required: bool,
    #[serde(rename = "1280x720")]
    pub desktop: RegionBox,
    #[serde(rename = "360x640")]
    pub phone: RegionBox,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegionBox {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl RegionBox {
    fn fits(&self, width: u32, height: u32) -> bool {
        self.width > 0
            && self.height > 0
            && self.x.saturating_add(self.width) <= width
            && self.y.saturating_add(self.height) <= height
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnimationFamily {
    Enter,
    Emphasis,
    Exit,
    Motion,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PresetMotion {
    pub effect: Effect,
    pub dur: u32,
    pub speed: Speed,
    pub family: Option<AnimationFamily>,
}

struct Entry {
    preset: Preset,
    name: String,
    dir: PathBuf,
}

pub struct Registry {
    manifest: Manifest,
    entries: BTreeMap<String, Entry>,
    tokens: Value,
    pub(crate) formula_commands: BTreeSet<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Enforcement {
    baselines: bool,
    v1_minimums: bool,
}

pub(crate) fn is_slug(value: &str) -> bool {
    let mut bytes = value.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

pub(crate) fn pinned_parts(value: &str) -> Option<(&str, &str, &str)> {
    let (kind, rest) = value.split_once(':')?;
    let (name, version) = rest.split_once('@')?;
    (is_slug(kind)
        && is_slug(name)
        && version
            .as_bytes()
            .first()
            .is_some_and(|b| matches!(b, b'1'..=b'9'))
        && version.bytes().all(|b| b.is_ascii_digit()))
    .then_some((kind, name, version))
}

fn pinned(value: &str) -> Option<(&str, &str, u32)> {
    let (kind, name, version) = pinned_parts(value)?;
    Some((kind, name, version.parse().ok()?))
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let raw = fs::read(path).with_context(|| format!("Read {}", path.display()))?;
    serde_json::from_slice(&raw).with_context(|| format!("Decode {}", path.display()))
}

impl Registry {
    /// Load the shipped registry (checkout, workspace or Engine image).
    pub fn bundled() -> Result<&'static Self> {
        static REGISTRY: std::sync::OnceLock<Result<Registry>> = std::sync::OnceLock::new();
        REGISTRY
            .get_or_init(|| {
                let tokens =
                    serde_json::from_str(include_str!("../../../../docs/design/tokens.json"))?;
                let manifest_dir = std::env::var_os("CARGO_MANIFEST_DIR")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")));
                let checkout = manifest_dir.join("../../studio/registry");
                let root = [
                    PathBuf::from("/app/engine/studio/registry"),
                    PathBuf::from("studio/registry"),
                    PathBuf::from("engine/studio/registry"),
                    checkout,
                ]
                .into_iter()
                .find(|path| path.join("registry.json").is_file())
                .context("Studio preset registry was not found")?;
                Self::load(&root, &tokens)
            })
            .as_ref()
            .map_err(|error| anyhow::anyhow!("{error:#}"))
    }

    pub fn load(root: &Path, design_tokens: &Value) -> Result<Self> {
        let manifest: Manifest = read_json(&root.join("registry.json"))?;
        ensure!(
            manifest.version > 0
                && manifest
                    .style_packs
                    .iter()
                    .all(|id| { pinned(id).is_some_and(|(kind, _, _)| kind == "pack") }),
            "Invalid registry version or Style Pack id"
        );
        let formula_commands = read_json(&root.join("formula-commands.json"))?;
        let mut entries = BTreeMap::new();
        for directory in fs::read_dir(root)? {
            let directory = directory?;
            if !directory.file_type()?.is_dir() {
                continue;
            }
            let Some(kind) = Kind::ALL
                .into_iter()
                .find(|k| directory.file_name() == k.directory())
            else {
                anyhow::bail!("Unknown registry directory {}", directory.path().display());
            };
            for version in fs::read_dir(directory.path())? {
                let version = version?;
                ensure!(
                    version.file_type()?.is_dir(),
                    "Expected preset directory {}",
                    version.path().display()
                );
                let dir = version.path();
                let preset: Preset = read_json(&dir.join("preset.json"))?;
                let id = format!(
                    "{}:{}",
                    kind.prefix(),
                    version.file_name().to_string_lossy()
                );
                let Some((_, name, number)) = pinned(&id) else {
                    anyhow::bail!("Invalid pinned preset directory {}", dir.display());
                };
                ensure!(
                    preset.id == id && preset.version == number && preset.kind == kind,
                    "Preset id, version or kind disagrees with {}",
                    dir.display()
                );
                let name = name.to_owned();
                entries.insert(id, Entry { preset, name, dir });
            }
        }
        Ok(Self {
            manifest,
            entries,
            tokens: design_tokens.clone(),
            formula_commands,
        })
    }

    pub fn version(&self) -> u32 {
        self.manifest.version
    }

    pub fn get(&self, id: &str) -> Option<&Preset> {
        self.entries.get(id).map(|entry| &entry.preset)
    }

    /// The model-facing list of presets, ordered by id.
    pub fn catalogue(&self) -> Vec<CatalogueEntry<'_>> {
        self.entries
            .values()
            .map(|Entry { preset, .. }| CatalogueEntry {
                id: &preset.id,
                purpose: &preset.purpose,
                slots: &preset.slots,
                variants: &preset.variants,
            })
            .collect()
    }

    /// Preset catalogue in stable id order.
    pub fn presets(&self, kind: Kind) -> impl Iterator<Item = &Preset> + Clone {
        self.entries
            .values()
            .map(|entry| &entry.preset)
            .filter(move |preset| preset.kind == kind)
    }

    pub(crate) fn has_style_pack(&self, id: &str) -> bool {
        self.manifest.style_packs.contains(id)
    }

    pub(crate) fn has_token(&self, token: &str, token_type: &str) -> bool {
        self.token(token, token_type).is_some()
    }

    pub(crate) fn token(&self, token: &str, token_type: &str) -> Option<&Value> {
        token
            .split('.')
            .try_fold(&self.tokens, |group, segment| group.get(segment))
            .filter(|node| node["$type"] == token_type)?
            .get("$value")
    }

    pub fn check(&self) -> Vec<Issue> {
        let mut issues = Vec::new();
        for entry in self.entries.values() {
            let preset = &entry.preset;
            let path = format!(
                "/{}/{}@{}",
                preset.kind.directory(),
                entry.name,
                preset.version
            );
            self.check_preset(preset, &path, &mut issues);
            match read_json::<Value>(&entry.dir.join("fixture.duo.json")) {
                Ok(fixture) => {
                    if !references(&fixture, &preset.id) {
                        issues.push(Issue::error(
                            "registry.fixture_reference",
                            format!("{path}/fixture.duo.json"),
                            "Fixture must exercise its preset",
                            json!(preset.id),
                        ));
                    }
                    for mut issue in validate(&fixture, self) {
                        issue.path = format!("{path}/fixture.duo.json{}", issue.path);
                        issues.push(issue);
                    }
                }
                Err(_) => issues.push(Issue::error(
                    "registry.fixture_missing",
                    format!("{path}/fixture.duo.json"),
                    "Provide a readable .duo fixture",
                    json!(preset.id),
                )),
            }
            issues.extend(missing_baselines(
                entry,
                &path,
                self.manifest.enforce.baselines,
            ));
        }
        if self.manifest.enforce.v1_minimums {
            issues.extend(minimum_issues(
                self.entries
                    .values()
                    .map(|e| (e.preset.kind, e.name.as_str())),
            ));
        }
        crate::validate::sort_issues(&mut issues);
        issues
    }

    fn check_preset(&self, preset: &Preset, path: &str, issues: &mut Vec<Issue>) {
        let wrong_payload = (preset.kind == Kind::Layout) == preset.regions.is_empty()
            || (preset.kind == Kind::Theme) != preset.palette.is_some()
            || matches!(preset.kind, Kind::Widget | Kind::Sfx) != preset.renderer.is_some()
            || (preset.kind == Kind::Storyline) == preset.beats.is_empty()
            || matches!(
                preset.kind,
                Kind::Animation | Kind::Transition | Kind::Camera
            ) != preset.motion.is_some();
        if wrong_payload || preset.purpose.trim().is_empty() {
            issues.push(Issue::error(
                "registry.preset_invalid",
                path,
                "Preset payload must match its kind and have a purpose",
                json!(preset.id),
            ));
        }
        if preset.kind == Kind::Sfx
            && let Some(renderer) = &preset.renderer
            && sfx_recipe(renderer).is_none()
        {
            issues.push(Issue::error(
                "registry.preset_invalid",
                format!("{path}/renderer"),
                "Use a sound recipe the compiler provides",
                json!(renderer),
            ));
        }
        for (index, beat) in preset.beats.iter().enumerate() {
            if !is_slug(&beat.name)
                || beat.goal.trim().is_empty()
                || self
                    .get(&beat.layout)
                    .is_none_or(|layout| layout.kind != Kind::Layout)
            {
                issues.push(Issue::error(
                    "registry.preset_invalid",
                    format!("{path}/beats/{index}"),
                    "Give each beat a name, a goal and a registered layout",
                    json!(preset.id),
                ));
            }
        }
        if let Some(palette) = &preset.palette {
            for (role, token) in [("canvas", &palette.canvas), ("ink", &palette.ink)] {
                if !self.has_token(token, "color") {
                    issues.push(Issue::error(
                        "registry.bad_token",
                        format!("{path}/palette/{role}"),
                        "Use a color token from docs/design/tokens.json",
                        json!(token),
                    ));
                }
            }
        }
        for (name, region) in &preset.regions {
            if !is_slug(name) || !region.desktop.fits(1280, 720) || !region.phone.fits(360, 640) {
                issues.push(Issue::error(
                    "registry.preset_invalid",
                    format!("{path}/regions/{}", crate::validate::escape(name)),
                    "Use a region id and positive boxes inside both stages",
                    json!(preset.id),
                ));
            }
        }
        if let Some(motion) = &preset.motion
            && (!MOTION_DURATION.contains(&motion.dur)
                || (preset.kind == Kind::Animation) != motion.family.is_some())
        {
            issues.push(Issue::error(
                "registry.preset_invalid",
                format!("{path}/motion"),
                "Use a duration of 100 to 4000 ms and a family on animation presets",
                json!(preset.id),
            ));
        }
    }
}

fn references(value: &Value, id: &str) -> bool {
    match value {
        Value::String(s) => s == id,
        Value::Array(items) => items.iter().any(|item| references(item, id)),
        Value::Object(fields) => fields.values().any(|item| references(item, id)),
        _ => false,
    }
}

fn missing_baselines<'a>(
    entry: &'a Entry,
    path: &'a str,
    required: bool,
) -> impl Iterator<Item = Issue> {
    ["1280x720.png", "360x640.png"]
        .into_iter()
        .filter_map(move |file| {
            let name = format!("baseline/{file}");
            (!entry.dir.join(&name).is_file()).then(|| {
                let mut issue = Issue::error(
                    "registry.baseline_missing",
                    format!("{path}/{name}"),
                    "Provide a preset screenshot for this stage",
                    json!(entry.preset.id),
                );
                if !required {
                    issue.severity = Severity::Warning;
                }
                issue
            })
        })
}

const V1_WIDGETS: [&str; 24] = [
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
    "tap-reveal",
    "flip-cards",
    "drag-match",
    "quick-check",
    "predict",
    "dialogue",
];

fn minimum_issues<'a>(items: impl IntoIterator<Item = (Kind, &'a str)>) -> Vec<Issue> {
    let mut names = BTreeMap::<_, BTreeSet<_>>::new();
    for (kind, name) in items {
        names.entry(kind).or_default().insert(name);
    }
    const DEFAULT_CAST: [&str; 3] = ["echo", "glint", "moss"];
    let minimums = [
        (Kind::Theme, 4),
        (Kind::Background, 16),
        (Kind::Character, DEFAULT_CAST.len()),
        (Kind::Layout, 12),
        (Kind::Widget, V1_WIDGETS.len()),
        (Kind::Animation, 24),
        (Kind::Transition, 8),
        (Kind::Camera, 1),
        (Kind::Sfx, 8),
        (Kind::Storyline, 6),
    ];
    let mut issues = Vec::new();
    for (kind, required) in minimums {
        let actual = names.get(&kind).map_or(0, BTreeSet::len);
        if actual < required {
            issues.push(Issue::error(
                "registry.minimum_not_met",
                format!("/{}", kind.directory()),
                "Add distinct preset names to meet the v1 minimum",
                json!({ "actual": actual, "minimum": required }),
            ));
        }
    }
    for (kind, required) in [
        (Kind::Widget, V1_WIDGETS.as_slice()),
        (Kind::Character, DEFAULT_CAST.as_slice()),
    ] {
        let missing: Vec<_> = required
            .iter()
            .copied()
            .filter(|name| !names.get(&kind).is_some_and(|set| set.contains(name)))
            .collect();
        if !missing.is_empty() {
            issues.push(Issue::error(
                "registry.minimum_not_met",
                format!("/{}", kind.directory()),
                "Add the required v1 presets",
                json!(missing),
            ));
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_switches_enforce_baselines_and_minimums_independently() {
        let root = PathBuf::from(
            std::env::var_os("CARGO_MANIFEST_DIR")
                .unwrap_or_else(|| env!("CARGO_MANIFEST_DIR").into()),
        )
        .join("../../studio/registry");
        let mut registry = Registry::load(&root, &Value::Null).unwrap();
        registry.entries.retain(|id, _| id == "bg:lab@1");
        let entry = registry.entries.get_mut("bg:lab@1").unwrap();
        entry.dir = entry.dir.join("preset.json");
        for (baselines, v1_minimums) in [(false, false), (true, false), (false, true)] {
            registry.manifest.enforce = serde_json::from_value(json!({
                "baselines": baselines,
                "v1_minimums": v1_minimums,
            }))
            .unwrap();
            let issues = registry.check();
            let baseline = issues
                .iter()
                .find(|issue| issue.code == "registry.baseline_missing")
                .unwrap();
            let severity = if baselines {
                Severity::Error
            } else {
                Severity::Warning
            };
            assert_eq!(baseline.severity, severity);
            assert_eq!(
                issues.iter().any(|issue| {
                    issue.code == "registry.minimum_not_met" && issue.severity == Severity::Error
                }),
                v1_minimums
            );
        }
    }

    #[test]
    fn minimums_count_names_once_and_require_named_widgets() {
        let minimums = minimum_issues([
            (Kind::Theme, "lab"),
            (Kind::Theme, "lab"),
            (Kind::Widget, "extra"),
        ]);
        let theme = minimums
            .iter()
            .find(|issue| issue.path == "/theme")
            .unwrap();
        assert_eq!(theme.detail, json!({ "actual": 1, "minimum": 4 }));
        assert!(
            minimums
                .iter()
                .any(|issue| issue.path == "/widget" && issue.detail == json!(V1_WIDGETS))
        );
        assert_eq!(minimums.len(), 12);
    }

    #[test]
    fn missing_baselines_are_warnings_until_required() {
        let registry = PathBuf::from(
            std::env::var_os("CARGO_MANIFEST_DIR")
                .unwrap_or_else(|| env!("CARGO_MANIFEST_DIR").into()),
        )
        .join("../../studio/registry");
        let mut registry = Registry::load(&registry, &Value::Null).unwrap();
        let entry = registry.entries.get_mut("bg:lab@1").unwrap();
        entry.dir = entry.dir.join("preset.json");
        for (required, expected) in [(false, Severity::Warning), (true, Severity::Error)] {
            let missing: Vec<_> = missing_baselines(entry, "/background/lab/1", required).collect();
            assert_eq!(missing.len(), 2);
            assert!(missing.iter().all(|issue| issue.severity == expected));
        }
    }

    #[test]
    fn layout_bounds_do_not_wrap() {
        assert!(
            !RegionBox {
                x: u32::MAX,
                y: 0,
                width: 2,
                height: 2
            }
            .fits(360, 640)
        );
        assert!(
            RegionBox {
                x: 0,
                y: 12,
                width: 360,
                height: 628
            }
            .fits(360, 640)
        );
    }

    #[test]
    fn motion_limits_match_kr1() {
        let runtime = engine_core::lessontest::timeline::schema();
        let duration = &runtime["items"]["properties"]["dur"];
        assert_eq!(duration["minimum"], json!(MOTION_DURATION.start()));
        assert_eq!(duration["maximum"], json!(MOTION_DURATION.end()));
    }
}

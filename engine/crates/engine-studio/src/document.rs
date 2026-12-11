use serde::{Deserialize, Deserializer, Serialize};
use serde_json::json;

use crate::{Issue, Registry, Severity, validate};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CourseDocument {
    pub schema: SchemaVersion,
    pub id: String,
    pub version: u32,
    pub registry: u32,
    pub style_locks: Vec<StyleLockEntry>,
    pub cast: Vec<CastMember>,
    pub storyline: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running_joke: Option<String>,
    pub lessons: Vec<Lesson>,
    pub exams: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SchemaVersion {
    #[serde(rename = "duolify.studio/course@1")]
    V1,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StyleLockEntry {
    pub from_lesson: u32,
    pub lock: StyleLock,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StyleLock {
    pub style_pack: String,
    pub theme: String,
    pub palette: Palette,
    pub fonts: Fonts,
    pub layouts: Vec<String>,
    pub backgrounds: Vec<String>,
    pub widgets: Vec<String>,
    pub cast: Vec<CastVoice>,
    pub motion: MotionGrammar,
    pub pacing: Pacing,
    pub recurring_segments: Vec<Segment>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Palette {
    pub canvas: String,
    pub ink: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Fonts {
    pub title: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CastVoice {
    pub member: String,
    pub voice: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CastMember {
    pub id: String,
    pub character: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MotionGrammar {
    pub enter: Vec<String>,
    pub emphasis: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub exit: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub motion: Vec<String>,
    pub transitions: Vec<String>,
    pub speeds: Vec<Speed>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Speed {
    Fast,
    Normal,
    Slow,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pacing {
    pub wpm: u32,
    pub seconds_per_scene: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Segment {
    Intro,
    Recap,
    QuizBumper,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lesson {
    pub id: String,
    pub scenes: Vec<Scene>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scene {
    pub id: String,
    pub layout: String,
    pub background: String,
    pub elements: Vec<Element>,
    pub cast: Vec<String>,
    pub script: Vec<DialogLine>,
    pub timeline: Vec<TimelineStep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transition_out: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub camera: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sfx: Vec<SoundCue>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub running_joke_callback: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SoundCue {
    pub at: At,
    pub sound: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DialogLine {
    pub id: String,
    pub speaker: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TimelineStep {
    pub at: At,
    pub target: String,
    pub animation: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum At {
    Milliseconds(u32),
    Cue(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Element {
    Text {
        id: String,
        region: String,
        role: TextRole,
        text: String,
    },
    Chart {
        id: String,
        region: String,
        preset: String,
        chart_type: ChartType,
        title: String,
        x_axis: Axis,
        y_axis: Axis,
        series: Vec<Series>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        legend: Vec<String>,
        #[serde(
            default,
            deserialize_with = "deserialize_title_series",
            skip_serializing_if = "Option::is_none"
        )]
        title_series: Option<Vec<String>>,
        /// Slice labels. Pie charts only.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        categories: Vec<String>,
    },
    Diagram {
        id: String,
        region: String,
        preset: String,
        diagram_type: DiagramType,
        title: String,
        nodes: Vec<DiagramNode>,
        /// Sequence diagrams only.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        messages: Vec<Message>,
        /// Venn diagrams only: the label of the overlap.
        #[serde(skip_serializing_if = "Option::is_none")]
        shared: Option<String>,
    },
    Code {
        id: String,
        region: String,
        preset: String,
        language: Language,
        lines: Vec<String>,
        /// Each entry is one timeline step listing one-based line numbers.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        focus: Vec<Vec<u32>>,
    },
    NumberCounter {
        id: String,
        region: String,
        preset: String,
        value: u32,
        label: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        prefix: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        suffix: String,
    },
    IconSet {
        id: String,
        region: String,
        preset: String,
        items: Vec<IconItem>,
    },
    Image {
        id: String,
        region: String,
        preset: String,
        illustration: Illustration,
        alt: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        caption: String,
    },
    Callout {
        id: String,
        region: String,
        preset: String,
        tone: Tone,
        title: String,
        body: String,
    },
    Progress {
        id: String,
        region: String,
        preset: String,
        label: String,
        current: u32,
        total: u32,
    },
    Formula {
        id: String,
        region: String,
        preset: String,
        latex: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        terms: Vec<Term>,
    },
    FormulaSteps {
        id: String,
        region: String,
        preset: String,
        latex: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        terms: Vec<Term>,
        #[serde(skip_serializing_if = "Option::is_none")]
        highlight: Option<String>,
    },
    Table {
        id: String,
        region: String,
        preset: String,
        #[serde(default)]
        columns: Vec<String>,
        rows: Vec<Vec<String>>,
        highlight: Vec<Cell>,
        reveal: Reveal,
    },
    TableCompare {
        id: String,
        region: String,
        preset: String,
        a: String,
        b: String,
        criteria: Vec<Criterion>,
    },
    Character {
        id: String,
        region: String,
        member: String,
        expression: Expression,
    },
    TapReveal {
        id: String,
        region: String,
        preset: String,
        hold: At,
        cards: Vec<RevealCard>,
    },
    FlipCards {
        id: String,
        region: String,
        preset: String,
        hold: At,
        pairs: Vec<FlipPair>,
    },
    DragMatch {
        id: String,
        region: String,
        preset: String,
        hold: At,
        pairs: Vec<MatchPair>,
    },
    QuickCheck {
        id: String,
        region: String,
        preset: String,
        hold: At,
        prompt: String,
        choices: Vec<PracticeChoice>,
    },
    Predict {
        id: String,
        region: String,
        preset: String,
        hold: At,
        prompt: String,
        options: Vec<String>,
        reveal: String,
    },
    Dialogue {
        id: String,
        region: String,
        preset: String,
        bubbles: Vec<Bubble>,
    },
}

fn deserialize_title_series<'de, D>(deserializer: D) -> Result<Option<Vec<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    Vec::deserialize(deserializer).map(Some)
}

impl Element {
    pub fn placement(&self) -> (&str, &str) {
        match self {
            Self::Text { id, region, .. }
            | Self::Chart { id, region, .. }
            | Self::Diagram { id, region, .. }
            | Self::Code { id, region, .. }
            | Self::NumberCounter { id, region, .. }
            | Self::IconSet { id, region, .. }
            | Self::Image { id, region, .. }
            | Self::Callout { id, region, .. }
            | Self::Progress { id, region, .. }
            | Self::Formula { id, region, .. }
            | Self::FormulaSteps { id, region, .. }
            | Self::Table { id, region, .. }
            | Self::TableCompare { id, region, .. }
            | Self::Character { id, region, .. }
            | Self::TapReveal { id, region, .. }
            | Self::FlipCards { id, region, .. }
            | Self::DragMatch { id, region, .. }
            | Self::QuickCheck { id, region, .. }
            | Self::Predict { id, region, .. }
            | Self::Dialogue { id, region, .. } => (id, region),
        }
    }

    pub fn practice(&self) -> Option<(&'static str, &str, &At)> {
        Some(match self {
            Self::TapReveal { preset, hold, .. } => ("tap-reveal", preset, hold),
            Self::FlipCards { preset, hold, .. } => ("flip-cards", preset, hold),
            Self::DragMatch { preset, hold, .. } => ("drag-match", preset, hold),
            Self::QuickCheck { preset, hold, .. } => ("quick-check", preset, hold),
            Self::Predict { preset, hold, .. } => ("predict", preset, hold),
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RevealCard {
    pub front: String,
    pub back: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FlipPair {
    pub term: String,
    pub meaning: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MatchPair {
    pub left: String,
    pub right: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PracticeChoice {
    pub text: String,
    pub marked: bool,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bubble {
    pub speaker: String,
    pub pose: Pose,
    pub line: String,
    pub cue: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Pose {
    Idle,
    Talk,
    Point,
    Think,
    Celebrate,
    Wave,
    Shrug,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextRole {
    Title,
    Body,
    Caption,
    Callout,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChartType {
    Bar,
    Line,
    Pie,
    Scatter,
    Area,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagramType {
    Flow,
    Tree,
    Cycle,
    Venn,
    Sequence,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiagramNode {
    pub id: String,
    pub label: String,
    /// Tree diagrams only. The root has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Message {
    pub id: String,
    pub from: String,
    pub to: String,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Plain,
    Python,
    Javascript,
    Typescript,
    Rust,
    Go,
    Sql,
    Shell,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IconItem {
    pub id: String,
    pub icon: Icon,
    pub label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Icon {
    Bolt,
    Book,
    Bulb,
    Chart,
    Chat,
    Check,
    Clock,
    Cross,
    Flag,
    Gear,
    Globe,
    Heart,
    Key,
    Leaf,
    Lock,
    Person,
    Rocket,
    Search,
    Shield,
    Star,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Illustration {
    CitySkyline,
    IdeaLamp,
    MountainSummit,
    OpenBook,
    PiggyBank,
    PlantGrowth,
    RocketLaunch,
    SolarSystem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    Info,
    Tip,
    Warning,
    Success,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Axis {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub unit: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Series {
    pub name: String,
    pub values: Vec<f64>,
    /// Horizontal positions. Scatter charts only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<Vec<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Term {
    pub id: String,
    pub latex: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cell {
    pub row: u32,
    pub column: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reveal {
    All,
    Row,
    Column,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Criterion {
    pub label: String,
    pub a: String,
    pub b: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Expression {
    Idle,
    Happy,
    Sad,
    Thinking,
    Celebrate,
}

impl CourseDocument {
    /// Lessons are one-based and a planned lock may start beyond the current lesson list.
    pub fn effective_lock(&self, lesson: u32) -> Option<&StyleLock> {
        self.style_locks
            .iter()
            .rev()
            .find(|entry| entry.from_lesson <= lesson)
            .map(|entry| &entry.lock)
    }
}

/// Schedule a validated lock at the first unplayed lesson, preserving later entries.
pub fn style_change(
    doc: &CourseDocument,
    new_lock: StyleLock,
    played_through_lesson: u32,
    registry: &Registry,
) -> Result<CourseDocument, Vec<Issue>> {
    let from_lesson = played_through_lesson.checked_add(1).ok_or_else(|| {
        vec![Issue::error(
            "style.lesson_overflow",
            "/played_through_lesson",
            "The next lesson must fit in a u32",
            json!(played_through_lesson),
        )]
    })?;
    let mut next = doc.clone();
    let entry = StyleLockEntry {
        from_lesson,
        lock: new_lock,
    };
    match next
        .style_locks
        .binary_search_by_key(&from_lesson, |entry| entry.from_lesson)
    {
        Ok(index) => next.style_locks[index] = entry,
        Err(index) => next.style_locks.insert(index, entry),
    }
    let document = serde_json::to_value(&next).expect("Course Document serializes to JSON");
    let errors: Vec<_> = validate(&document, registry)
        .into_iter()
        .filter(|issue| issue.severity == Severity::Error)
        .collect();
    if errors.is_empty() {
        Ok(next)
    } else {
        Err(errors)
    }
}

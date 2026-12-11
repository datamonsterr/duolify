use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};

use engine_core::guard::{Surface, pre_filter};
use jsonschema::error::ValidationErrorKind;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use serde_path_to_error::Segment;

use crate::{
    AnimationFamily, At, CourseDocument, Element, Kind, Preset, Registry, Scene, StyleLock,
    TextRole, fit, registry::pinned_parts, visual,
};

pub const COURSE_SCHEMA: &str = include_str!("../../../studio/schema/course-v1.schema.json");
const MAX_TIMELINE_STEPS: usize = 24;

static SCHEMA_JSON: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(COURSE_SCHEMA).expect("course schema JSON"));

static SCHEMA: LazyLock<jsonschema::Validator> = LazyLock::new(|| {
    jsonschema::draft202012::options()
        .offline()
        .with_keyword("x-duo-integer-token", |_, _, _| Ok(Box::new(IntegerToken)))
        .build(&SCHEMA_JSON)
        .expect("course schema v1")
});

struct IntegerToken;

impl<'a> jsonschema::Keyword<'a> for IntegerToken {
    fn validate(&self, instance: &'a Value) -> Result<(), jsonschema::ValidationError<'a>> {
        if self.is_valid(instance) {
            Ok(())
        } else {
            Err(jsonschema::ValidationError::custom(
                "Use an integer without a fraction or exponent",
            ))
        }
    }

    fn is_valid(&self, instance: &'a Value) -> bool {
        !instance.is_f64()
    }
}

/// The v1 schema with the integer-token extension used by Studio.
pub fn course_schema_validator() -> &'static jsonschema::Validator {
    &SCHEMA
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Error,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Issue {
    pub code: String,
    pub path: String,
    pub severity: Severity,
    pub message: String,
    pub detail: Value,
}

impl Issue {
    pub(crate) fn error(code: &str, path: impl Into<String>, message: &str, detail: Value) -> Self {
        let path = path.into();
        Self {
            code: code.into(),
            path: if path.is_empty() { "/".into() } else { path },
            severity: Severity::Error,
            message: message.into(),
            detail,
        }
    }

    pub(crate) fn warning(
        code: &str,
        path: impl Into<String>,
        message: &str,
        detail: Value,
    ) -> Self {
        Self {
            severity: Severity::Warning,
            ..Self::error(code, path, message, detail)
        }
    }
}

pub(crate) fn sort_issues(issues: &mut [Issue]) {
    issues.sort_by(|a, b| {
        (&a.path, &a.code, a.severity, &a.message).cmp(&(&b.path, &b.code, b.severity, &b.message))
    });
}

pub(crate) fn escape(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

fn stage_direction(text: &str, has_chart: bool, has_diagram: bool) -> bool {
    let text = text.to_lowercase();
    let phrases = [
        "the narrator",
        "a narrator",
        "narrator walks",
        "narrator explains",
        "the host",
        "the slide",
        "this slide",
        "the scene",
        "this scene",
        "this visual",
        "walks through",
        "we will see",
        "veremos",
        "la diapositiva",
        "el narrador",
        "la narradora",
        "el anfitrión",
        "la anfitriona",
        "muestra este gráfico",
        "người dẫn",
        "trang chiếu này",
        "cảnh này",
        "hình ảnh này",
        "chúng ta sẽ thấy",
        "đi qua ví dụ",
        "sẽ đi qua",
    ];
    if phrases.iter().any(|phrase| text.contains(phrase)) {
        return true;
    }
    let promised_chart = [
        "chart",
        "graph",
        "scatter",
        "gráfico",
        "grafica",
        "gráfica",
        "biểu đồ",
    ]
    .iter()
    .any(|word| text.contains(word));
    let promised_diagram = ["diagram", "diagrama", "sơ đồ"]
        .iter()
        .any(|word| text.contains(word));
    (promised_chart && !has_chart) || (promised_diagram && !has_diagram)
}

/// Validate raw JSON first so unknown fields and structural errors retain their JSON Pointers.
pub fn validate(document: &Value, registry: &Registry) -> Vec<Issue> {
    let mut issues = Vec::new();
    exam_fields(document, "", None, &mut issues);
    for error in course_schema_validator().iter_errors(document) {
        schema_issue(&error, &mut issues);
    }
    // Exam fields take precedence over the generic schema error for the same field.
    let exam_paths: BTreeSet<_> = issues
        .iter()
        .filter(|i| i.code == "exam.content_in_scene")
        .map(|i| i.path.clone())
        .collect();
    issues.retain(|issue| issue.code != "schema.invalid" || !exam_paths.contains(&issue.path));
    if issues.is_empty() {
        match serde_path_to_error::deserialize::<_, CourseDocument>(document) {
            Ok(course) => {
                text_fields(document, "", &mut issues);
                let mut lint = Lint {
                    registry,
                    issues: &mut issues,
                };
                lint.course(&course);
            }
            Err(error) => issues.push(serde_issue(&error)),
        }
    }
    sort_issues(&mut issues);
    issues
}

fn serde_issue(error: &serde_path_to_error::Error<serde_json::Error>) -> Issue {
    let mut pointer = String::new();
    for segment in error.path() {
        let field = match segment {
            Segment::Seq { index } => index.to_string(),
            Segment::Map { key } => escape(key),
            Segment::Enum { variant } => escape(variant),
            Segment::Unknown => break,
        };
        pointer.push('/');
        pointer.push_str(&field);
    }
    Issue::error(
        "schema.invalid",
        pointer,
        "Value could not be represented as a Course Document",
        json!({ "reason": error.inner().to_string() }),
    )
}

fn schema_issue(error: &jsonschema::ValidationError<'_>, issues: &mut Vec<Issue>) {
    use ValidationErrorKind::*;
    let path = error.instance_path().to_string();
    let field = path.rsplit('/').next().unwrap_or("");
    let (code, message, detail) = match error.kind() {
        AdditionalProperties { unexpected } => {
            for key in unexpected {
                issues.push(Issue::error(
                    "schema.invalid",
                    format!("{path}/{}", escape(key)),
                    "Unknown field",
                    Value::Null,
                ));
            }
            return;
        }
        Required { property } => {
            let property = property.as_str().unwrap_or("");
            let (code, message) = if matches!(property, "x_axis" | "y_axis") {
                (
                    "chart.axis_unlabelled",
                    "Provide both a label and a unit for each axis",
                )
            } else {
                ("schema.invalid", "Required field is missing")
            };
            issues.push(Issue::error(
                code,
                format!("{path}/{}", escape(property)),
                message,
                Value::Null,
            ));
            return;
        }
        MaxLength { limit } => (
            "text.too_long",
            "Value exceeds its character cap",
            json!({ "maximum": limit }),
        ),
        Pattern { pattern }
            if SCHEMA_JSON["$defs"]["preset"]["pattern"].as_str() == Some(pattern) =>
        {
            let id = error.instance().as_str().expect("pattern checks strings");
            let (code, message) = if pinned_parts(id).is_some() {
                (
                    "id.version_invalid",
                    "Preset version must fit in a positive u32",
                )
            } else {
                ("id.unpinned", "Use a pinned preset id such as bg:lab@1")
            };
            (code, message, json!(id))
        }
        MaxItems { limit } if matches!(field, "rows" | "criteria") => (
            "table.too_many_rows",
            "Split the table across scenes",
            json!({ "maximum": limit, "suggestion": "split" }),
        ),
        MaxItems { limit }
            if field == "columns"
                || path
                    .rsplit_once('/')
                    .is_some_and(|(parent, _)| parent.ends_with("/rows")) =>
        {
            (
                "table.too_many_columns",
                "Table exceeds its column cap",
                json!({ "maximum": limit }),
            )
        }
        MaxItems { limit } if field == "lines" => (
            "code.too_many_lines",
            "Show at most 18 lines, or split the code across scenes",
            json!({ "maximum": limit }),
        ),
        MaxItems { limit } if field == "series" => (
            "chart.too_many_series",
            "Chart exceeds its series cap",
            json!({ "maximum": limit }),
        ),
        MaxItems { limit } if field == "timeline" => (
            "timeline.too_many_steps",
            "Scene exceeds the KR-1 timeline step cap",
            json!({ "maximum": limit }),
        ),
        _ => (
            "schema.invalid",
            "Value does not match the course schema",
            json!({ "keyword": error.kind().keyword() }),
        ),
    };
    issues.push(Issue::error(code, path, message, detail));
}

fn practice_text_slot(kind: &str, path: &str) -> bool {
    let fields: Vec<_> = path.trim_start_matches('/').split('/').collect();
    let indexed = |index: &str| index.bytes().all(|byte| byte.is_ascii_digit());
    match (kind, fields.as_slice()) {
        ("tap_reveal", ["cards", index, "front" | "back"])
        | ("flip_cards", ["pairs", index, "term" | "meaning"])
        | ("drag_match", ["pairs", index, "left" | "right"])
        | ("quick_check", ["choices", index, "text" | "reason"])
        | ("predict", ["options", index]) => indexed(index),
        ("quick_check" | "predict", ["prompt"]) | ("predict", ["reveal"]) => true,
        _ => false,
    }
}

fn exam_fields<'a>(
    value: &'a Value,
    path: &str,
    practice: Option<(&'a str, usize)>,
    issues: &mut Vec<Issue>,
) {
    match value {
        Value::Object(fields) => {
            let practice = if practice.is_none()
                && matches!(
                    path.split('/').collect::<Vec<_>>().as_slice(),
                    ["", "lessons", _, "scenes", _, "elements", _]
                ) {
                fields
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(|kind| (kind, path.len()))
            } else {
                practice
            };
            for (key, value) in fields {
                let path = format!("{path}/{}", escape(key));
                let spelling: String = key
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .map(|c| c.to_ascii_lowercase())
                    .collect();
                if matches!(
                    spelling.as_str(),
                    "question"
                        | "questions"
                        | "questiontext"
                        | "questionstem"
                        | "questionid"
                        | "option"
                        | "options"
                        | "choice"
                        | "choices"
                        | "answer"
                        | "answers"
                        | "answerkey"
                        | "answerindex"
                        | "correctanswer"
                        | "correctoption"
                        | "correctchoice"
                        | "correctindex"
                        | "correctoptionid"
                        | "correctchoiceid"
                        | "distractors"
                        | "correct"
                        | "exam"
                        | "quiz"
                ) && !practice.is_some_and(|(kind, start)| {
                    matches!(
                        (kind, &path[start..]),
                        ("quick_check", "/choices") | ("predict", "/options")
                    ) && value.is_array()
                }) {
                    issues.push(Issue::error(
                        "exam.content_in_scene",
                        path,
                        "Use assignment ids for checkpoints and exams",
                        Value::Null,
                    ));
                } else {
                    exam_fields(value, &path, practice, issues);
                }
            }
        }
        Value::Array(items) => {
            for (i, item) in items.iter().enumerate() {
                exam_fields(item, &format!("{path}/{i}"), practice, issues);
            }
        }
        Value::String(text)
            if !practice.is_some_and(|(kind, start)| practice_text_slot(kind, &path[start..]))
                && (ANSWER_MARKER.is_match(text) || has_option_list(text)) =>
        {
            issues.push(Issue::error(
                "exam.content_in_scene",
                path,
                "Move question choices and answers to an assignment",
                Value::Null,
            ));
        }
        _ => {}
    }
}

static UNSAFE_TEXT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)//|\bwww\.|\burl\s*\(|[\p{Cf}\p{Zl}\p{Zp}]",
        r"|\b(?:https?|ftp|wss?|data|javascript|mailto|file|blob|vbscript)\s*:",
        r"|(?:^|[^\w-])(?:color|position|display|width|height|opacity|overflow|z-index|transform|line-height",
        r"|background(?:-(?:color|image|position|size|repeat|attachment|origin|clip|blend-mode))?",
        r"|font(?:-(?:family|size|style|weight|variant|stretch|kerning|feature-settings|variation-settings))?",
        r"|(?:margin|padding)(?:-(?:top|right|bottom|left|(?:block|inline)(?:-start|-end)?))?",
        r")\s*:",
    ))
    .expect("plain text pattern")
});

static ANSWER_MARKER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:answer\s*:|answer\s+key\b|correct\s+(?:answer|choice|option)\b)")
        .expect("exam marker pattern")
});

static OPTION_MARKERS: LazyLock<[Regex; 2]> = LazyLock::new(|| {
    [
        r"(?m)(?:^|[\s:?])[\t ]*\(?([A-Za-z]|[0-9]+)\)[\t ]+",
        r"(?m)(?:^|[\r:?])[\t ]*([A-Za-z])\.[\t ]+",
    ]
    .map(|pattern| Regex::new(pattern).expect("option marker pattern"))
});

fn has_option_list(text: &str) -> bool {
    OPTION_MARKERS.iter().any(|pattern| {
        let mut markers = pattern.captures_iter(text).peekable();
        while let Some(option) = markers.next() {
            let end = option.get(0).expect("whole match").end();
            let Some(next) = markers.peek() else {
                break;
            };
            let start = next.get(0).expect("whole match").start();
            if end >= start
                || text[end..start].trim().is_empty()
                || text[next.get(0).expect("whole match").end()..]
                    .trim()
                    .is_empty()
            {
                continue;
            }
            let consecutive = match (&option[1], &next[1]) {
                (first, second) if first.as_bytes()[0].is_ascii_alphabetic() => {
                    first.as_bytes()[0].to_ascii_lowercase() + 1
                        == second.as_bytes()[0].to_ascii_lowercase()
                }
                (first, second) => first.parse::<u32>().ok().is_some_and(|index| {
                    index
                        .checked_add(1)
                        .is_some_and(|next| second.parse() == Ok(next))
                }),
            };
            if consecutive {
                return true;
            }
        }
        false
    })
}

pub(crate) fn plain_text(s: &str) -> bool {
    !s.contains(['<', '>', '&', '\\', '{', '}'])
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        && !UNSAFE_TEXT.is_match(s)
}

fn text_fields(value: &Value, path: &str, issues: &mut Vec<Issue>) {
    fn inspect(value: &Value, path: &str, screen: bool, issues: &mut Vec<Issue>) {
        if let Some(s) = value.as_str() {
            if !plain_text(s) {
                issues.push(Issue::error(
                    "text.markup",
                    path,
                    "Use plain text without markup, URLs or CSS",
                    Value::Null,
                ));
            } else if screen && let Some(reason) = pre_filter(Surface::CoursePublish, s) {
                issues.push(Issue::error(
                    "text.input_guard",
                    path,
                    "Revise the practice or dialogue text",
                    json!(reason),
                ));
            }
        } else if let Some(items) = value.as_array() {
            for (i, item) in items.iter().enumerate() {
                inspect(item, &format!("{path}/{i}"), screen, issues);
            }
        }
    }

    if let Some(fields) = value.as_object() {
        for (key, item) in fields {
            let path = format!("{path}/{}", escape(key));
            if matches!(
                key.as_str(),
                "text"
                    | "title"
                    | "label"
                    | "unit"
                    | "name"
                    | "legend"
                    | "title_series"
                    | "rows"
                    | "columns"
                    | "a"
                    | "b"
                    | "front"
                    | "back"
                    | "term"
                    | "meaning"
                    | "left"
                    | "right"
                    | "prompt"
                    | "reason"
                    | "options"
                    | "reveal"
                    | "line"
                    | "running_joke"
                    | "body"
                    | "alt"
                    | "caption"
                    | "prefix"
                    | "suffix"
                    | "shared"
                    | "categories"
            ) {
                inspect(item, &path, true, issues);
            } else if key != "fonts" {
                text_fields(item, &path, issues);
            }
        }
    } else if let Some(items) = value.as_array() {
        for (i, item) in items.iter().enumerate() {
            text_fields(item, &format!("{path}/{i}"), issues);
        }
    }
}

fn missing_local(
    issues: &mut Vec<Issue>,
    path: String,
    id: &str,
    message: &str,
    valid_ids: impl Serialize,
) {
    let valid_ids = serde_json::to_value(valid_ids).unwrap_or(Value::Null);
    issues.push(Issue::error(
        "id.unknown",
        path,
        &format!("{message}. Valid ids: {valid_ids}"),
        json!({"id":id,"valid_ids":valid_ids}),
    ));
}

fn duplicate(issues: &mut Vec<Issue>, path: String, id: &str) {
    issues.push(Issue::error(
        "id.duplicate",
        path,
        "Use a unique id in this scope",
        json!(id),
    ));
}

fn off_lock(issues: &mut Vec<Issue>, path: String, id: &str) {
    issues.push(Issue::error(
        "style.off_lock",
        path,
        "Preset or cast member is outside the effective Style Lock",
        json!(id),
    ));
}

struct Lint<'a> {
    registry: &'a Registry,
    issues: &'a mut Vec<Issue>,
}

impl<'a> Lint<'a> {
    fn preset(&mut self, path: String, id: &str, kind: Kind) -> Option<&'a Preset> {
        match self.registry.get(id).filter(|preset| preset.kind == kind) {
            Some(preset) => Some(preset),
            None => {
                if pinned_parts(id).is_none() {
                    self.issues.push(Issue::error(
                        "id.unpinned",
                        path,
                        "Use a pinned preset id such as bg:lab@1",
                        json!(id),
                    ));
                } else {
                    missing_local(
                        self.issues,
                        path,
                        id,
                        "Preset does not exist at that version and kind",
                        self.registry
                            .presets(kind)
                            .map(|preset| &preset.id)
                            .collect::<Vec<_>>(),
                    );
                }
                None
            }
        }
    }

    fn locked_preset(
        &mut self,
        path: String,
        id: &str,
        kind: Kind,
        allowed: &[String],
    ) -> Option<&'a Preset> {
        let preset = self.preset(path.clone(), id, kind)?;
        if !allowed.iter().any(|candidate| candidate == id) {
            off_lock(self.issues, path, id);
        }
        Some(preset)
    }

    fn course(&mut self, course: &CourseDocument) {
        if course.registry != self.registry.version() {
            self.issues.push(Issue::error(
                "id.unknown",
                "/registry",
                "Registry version is unavailable",
                json!(course.registry),
            ));
        }
        self.preset("/storyline".into(), &course.storyline, Kind::Storyline);
        let mut roster = BTreeSet::new();
        for (i, member) in course.cast.iter().enumerate() {
            self.preset(
                format!("/cast/{i}/character"),
                &member.character,
                Kind::Character,
            );
            if !roster.insert(member.id.as_str()) {
                duplicate(self.issues, format!("/cast/{i}/id"), &member.id);
            }
        }
        let mut previous = 0;
        for (i, entry) in course.style_locks.iter().enumerate() {
            if (i == 0 && entry.from_lesson != 1) || entry.from_lesson <= previous {
                self.issues.push(Issue::error(
                    "style.lock_order",
                    format!("/style_locks/{i}/from_lesson"),
                    "Start at lesson 1 and use strictly increasing lesson numbers",
                    json!(entry.from_lesson),
                ));
            }
            previous = entry.from_lesson;
            self.lock(&entry.lock, &format!("/style_locks/{i}/lock"));
        }
        let mut lessons = BTreeSet::new();
        for (i, lesson) in course.lessons.iter().enumerate() {
            if !lessons.insert(&lesson.id) {
                duplicate(self.issues, format!("/lessons/{i}/id"), &lesson.id);
            }
            let Some(lock) =
                course.effective_lock(u32::try_from(i + 1).expect("schema lesson cap"))
            else {
                continue;
            };
            let mut scenes = BTreeSet::new();
            let mut interaction_gap = Vec::new();
            for (j, scene) in lesson.scenes.iter().enumerate() {
                let path = format!("/lessons/{i}/scenes/{j}");
                if !scenes.insert(&scene.id) {
                    duplicate(self.issues, format!("{path}/id"), &scene.id);
                }
                self.scene(scene, &path, lock);
                if scene.checkpoint.is_some()
                    || scene
                        .elements
                        .iter()
                        .any(|element| element.practice().is_some())
                {
                    self.interaction_gap(&interaction_gap);
                    interaction_gap.clear();
                } else {
                    interaction_gap.push(path);
                }
            }
            self.interaction_gap(&interaction_gap);
            if !lesson
                .scenes
                .iter()
                .flat_map(|scene| &scene.elements)
                .any(|element| matches!(element, Element::Dialogue { .. }))
            {
                self.issues.push(Issue::warning(
                    "cast.no_dialogue",
                    format!("/lessons/{i}"),
                    "Add cast banter in a dialogue widget",
                    Value::Null,
                ));
            }
            if i > 0
                && (course.running_joke.is_none()
                    || !lesson
                        .scenes
                        .iter()
                        .any(|scene| scene.running_joke_callback))
            {
                self.issues.push(Issue::warning(
                    "fun.no_callback",
                    format!("/lessons/{i}"),
                    "Call back to the Course running joke or running example",
                    Value::Null,
                ));
            }
        }
    }

    fn interaction_gap(&mut self, paths: &[String]) {
        if paths.len() > 3 {
            self.issues.push(Issue::warning(
                "pace.no_interaction",
                &paths[0],
                "Add a practice widget or checkpoint within three scenes",
                json!({"scene_paths": paths}),
            ));
        }
    }

    fn lock(&mut self, lock: &StyleLock, path: &str) {
        if !self.registry.has_style_pack(&lock.style_pack) {
            let code = if pinned_parts(&lock.style_pack).is_none() {
                "id.unpinned"
            } else {
                "id.unknown"
            };
            self.issues.push(Issue::error(
                code,
                format!("{path}/style_pack"),
                "Use a known Style Pack at a pinned version",
                json!(lock.style_pack),
            ));
        }
        self.preset(format!("{path}/theme"), &lock.theme, Kind::Theme);
        for (field, token, kind) in [
            ("palette/canvas", &lock.palette.canvas, "color"),
            ("palette/ink", &lock.palette.ink, "color"),
            ("fonts/title", &lock.fonts.title, "fontFamily"),
            ("fonts/body", &lock.fonts.body, "fontFamily"),
        ] {
            if !self.registry.has_token(token, kind) {
                missing_local(
                    self.issues,
                    format!("{path}/{field}"),
                    token,
                    "Design token does not exist with this type",
                    Value::Null,
                );
            }
        }
        for (field, ids, kind) in [
            ("layouts", &lock.layouts, Kind::Layout),
            ("backgrounds", &lock.backgrounds, Kind::Background),
            ("widgets", &lock.widgets, Kind::Widget),
            (
                "motion/transitions",
                &lock.motion.transitions,
                Kind::Transition,
            ),
        ] {
            for (i, id) in ids.iter().enumerate() {
                self.preset(format!("{path}/{field}/{i}"), id, kind);
            }
        }
        for (field, family, ids) in [
            ("enter", AnimationFamily::Enter, &lock.motion.enter),
            ("emphasis", AnimationFamily::Emphasis, &lock.motion.emphasis),
            ("exit", AnimationFamily::Exit, &lock.motion.exit),
            ("motion", AnimationFamily::Motion, &lock.motion.motion),
        ] {
            for (i, id) in ids.iter().enumerate() {
                let path = format!("{path}/motion/{field}/{i}");
                if let Some(preset) = self.preset(path.clone(), id, Kind::Animation)
                    && preset.motion.as_ref().and_then(|motion| motion.family) != Some(family)
                {
                    off_lock(self.issues, path, id);
                }
            }
        }
        let mut members = BTreeSet::new();
        for (i, cast) in lock.cast.iter().enumerate() {
            let path = format!("{path}/cast/{i}/member");
            if !members.insert(&cast.member) {
                duplicate(self.issues, path, &cast.member);
            }
        }
    }

    fn scene(&mut self, scene: &Scene, path: &str, lock: &StyleLock) {
        let layout = self.locked_preset(
            format!("{path}/layout"),
            &scene.layout,
            Kind::Layout,
            &lock.layouts,
        );
        self.locked_preset(
            format!("{path}/background"),
            &scene.background,
            Kind::Background,
            &lock.backgrounds,
        );
        if let Some(id) = &scene.transition_out {
            let path = format!("{path}/transition_out");
            if let Some(transition) =
                self.locked_preset(path.clone(), id, Kind::Transition, &lock.motion.transitions)
                && transition
                    .motion
                    .as_ref()
                    .is_some_and(|motion| !lock.motion.speeds.contains(&motion.speed))
            {
                off_lock(self.issues, path, id);
            }
        }
        if let Some(id) = &scene.camera {
            let path = format!("{path}/camera");
            if let Some(camera) = self.preset(path.clone(), id, Kind::Camera)
                && camera
                    .motion
                    .as_ref()
                    .is_some_and(|motion| !lock.motion.speeds.contains(&motion.speed))
            {
                off_lock(self.issues, path, id);
            }
        }
        for (i, member) in scene.cast.iter().enumerate() {
            let path = format!("{path}/cast/{i}");
            if !lock.cast.iter().any(|cast| cast.member == *member) {
                off_lock(self.issues, path, member);
            }
        }
        let mut elements = BTreeSet::new();
        let mut targets = BTreeSet::new();
        let mut steps = scene.timeline.len()
            + usize::from(scene.transition_out.is_some())
            + usize::from(scene.camera.is_some());
        let element_ids: BTreeSet<_> = scene.elements.iter().map(|e| e.placement().0).collect();
        let has_chart = scene
            .elements
            .iter()
            .any(|e| matches!(e, Element::Chart { .. }));
        let has_diagram = scene
            .elements
            .iter()
            .any(|e| matches!(e, Element::Diagram { .. }));
        for (i, element) in scene.elements.iter().enumerate() {
            let path = format!("{path}/elements/{i}");
            let (id, region) = element.placement();
            if let Element::Text { text, .. } = element
                && stage_direction(text, has_chart, has_diagram)
            {
                self.issues.push(Issue::warning(
                    "content.stage_direction",
                    format!("{path}/elements/{i}/text"),
                    "Put the real content on screen, or add the matching chart or diagram widget.",
                    json!({"text": text}),
                ));
            }
            if !elements.insert(id) {
                duplicate(self.issues, format!("{path}/id"), id);
            }
            if let Some(layout) = layout
                && !layout.regions.contains_key(region)
            {
                let valid_regions: Vec<_> = layout.regions.keys().collect();
                self.issues.push(Issue::error(
                    "id.unknown",
                    format!("{path}/region"),
                    &format!(
                        "Region does not exist on this layout. Valid regions: {valid_regions:?}."
                    ),
                    json!({ "id": region, "layout": layout.id, "valid_ids":valid_regions }),
                ));
            }
            steps += self.element(element, &path, lock, &scene.cast);
            if let Some(layout) = layout {
                if let Some(overflow) = fit::text_overflow(element, layout, region) {
                    let (message, detail) = if matches!(
                        element,
                        Element::Text {
                            role: TextRole::Title,
                            ..
                        }
                    ) {
                        (
                            format!(
                                "The full title cannot fit at the minimum readable sizes. This region holds at most {} characters in up to two lines at 36px desktop and 16px phone; shorten it to this count or use a larger title region.",
                                overflow.character_budget
                            ),
                            json!({
                                "region": region, "stage": overflow.stage,
                                "character_budget": overflow.character_budget,
                                "max_character_count": overflow.character_budget,
                                "word_budget": overflow.word_budget,
                                "minimum_font_size_px": {"desktop":36,"phone":16},
                                "max_lines":2
                            }),
                        )
                    } else {
                        (
                            format!(
                                "At {}, this region supports about {} characters ({} words) at the current text size; shorten to that budget or use a larger region.",
                                overflow.stage, overflow.character_budget, overflow.word_budget
                            ),
                            json!({
                                "region": region, "stage": overflow.stage,
                                "character_budget": overflow.character_budget,
                                "word_budget": overflow.word_budget
                            }),
                        )
                    };
                    self.issues.push(Issue::error(
                        "layout.region_too_small",
                        format!("{path}{}", overflow.path),
                        &message,
                        detail,
                    ));
                } else if let Some(placed) = layout.regions.get(region)
                    && let Some(fit) = fit::estimate(element, layout, region)
                    && !fit.fits(placed)
                {
                    let (desktop_px, phone_px) = fit.available_sizes(placed);
                    self.issues.push(Issue::error(
                        "layout.region_too_small",
                        format!("{path}/region"),
                        &format!(
                            "This content would need {desktop_px:.1}px desktop and {phone_px:.1}px phone text here, below the readable minimum; use a larger region or a shorter content form."
                        ),
                        json!({
                            "id": region,
                            "available_font_size_px":{"desktop":desktop_px,"phone":phone_px},
                            "valid_regions":layout.regions.keys().collect::<Vec<_>>()
                        }),
                    ));
                }
            }
            for (i, term) in visual::terms(element).iter().enumerate() {
                if !targets.insert(term.id.clone()) {
                    duplicate(self.issues, format!("{path}/terms/{i}/id"), &term.id);
                }
            }
            for (field, part) in visual::parts(element) {
                let path = format!("{path}{field}");
                if part == "root" {
                    self.issues.push(Issue::error(
                        "id.reserved",
                        path,
                        "The player reserves the root element id",
                        Value::Null,
                    ));
                } else if element_ids.contains(part.as_str()) || !targets.insert(part.clone()) {
                    duplicate(self.issues, path, &part);
                }
            }
            for term in visual::embedded_terms(element) {
                if !visual::terms(element)
                    .iter()
                    .any(|declared| declared.id == term)
                    && !targets.insert(term.clone())
                {
                    duplicate(self.issues, format!("{path}/latex"), &term);
                }
            }
        }
        let mut lines = BTreeMap::new();
        for (i, line) in scene.script.iter().enumerate() {
            if lines.insert(line.id.as_str(), line.text.as_str()).is_some() {
                duplicate(self.issues, format!("{path}/script/{i}/id"), &line.id);
            } else if line.id != format!("d{}", i + 1) {
                self.issues.push(Issue::error(
                    "script.line_id",
                    format!("{path}/script/{i}/id"),
                    "Number dialog lines consecutively from d1",
                    json!({ "expected": format!("d{}", i + 1) }),
                ));
            }
            if line.speaker != "narrator" && !scene.cast.contains(&line.speaker) {
                missing_local(
                    self.issues,
                    format!("{path}/script/{i}/speaker"),
                    &line.speaker,
                    "Speaker is missing from the scene cast",
                    scene
                        .cast
                        .iter()
                        .map(String::as_str)
                        .chain(["narrator"])
                        .collect::<Vec<_>>(),
                );
            }
        }
        for (i, element) in scene.elements.iter().enumerate() {
            let path = format!("{path}/elements/{i}");
            if let Some((_, _, At::Cue(cue))) = element.practice() {
                check_cue(cue, &format!("{path}/hold"), &lines, self.issues);
            }
            if let Element::Dialogue { bubbles, .. } = element {
                let mut previous = 0;
                for (i, bubble) in bubbles.iter().enumerate() {
                    let cue_index = bubble.cue[1..].parse::<usize>().unwrap_or_default();
                    if cue_index <= previous || !lines.contains_key(bubble.cue.as_str()) {
                        self.issues.push(Issue::error(
                            "cue.invalid",
                            format!("{path}/bubbles/{i}/cue"),
                            "Use existing dialog line ids in script order",
                            json!(bubble.cue),
                        ));
                    }
                    previous = cue_index;
                }
            }
        }
        for (i, step) in scene.timeline.iter().enumerate() {
            let path = format!("{path}/timeline/{i}");
            if !elements.contains(step.target.as_str()) && !targets.contains(step.target.as_str()) {
                missing_local(
                    self.issues,
                    format!("{path}/target"),
                    &step.target,
                    "Timeline target must be in this scene",
                    elements
                        .iter()
                        .copied()
                        .chain(targets.iter().map(String::as_str))
                        .collect::<Vec<_>>(),
                );
            }
            if let At::Cue(cue) = &step.at {
                check_cue(cue, &format!("{path}/at"), &lines, self.issues);
            }
            let path = format!("{path}/animation");
            if let Some(preset) = self.preset(path.clone(), &step.animation, Kind::Animation) {
                let allowed = preset.motion.as_ref().is_some_and(|motion| {
                    let ids = match motion.family {
                        Some(AnimationFamily::Enter) => &lock.motion.enter,
                        Some(AnimationFamily::Emphasis) => &lock.motion.emphasis,
                        Some(AnimationFamily::Exit) => &lock.motion.exit,
                        Some(AnimationFamily::Motion) => &lock.motion.motion,
                        None => return false,
                    };
                    ids.contains(&step.animation) && lock.motion.speeds.contains(&motion.speed)
                });
                if !allowed {
                    off_lock(self.issues, path, &step.animation);
                }
            }
        }
        for (i, cue) in scene.sfx.iter().enumerate() {
            let path = format!("{path}/sfx/{i}");
            if let At::Cue(at) = &cue.at {
                check_cue(at, &format!("{path}/at"), &lines, self.issues);
            }
            self.preset(format!("{path}/sound"), &cue.sound, Kind::Sfx);
        }
        if steps > MAX_TIMELINE_STEPS {
            self.issues.push(Issue::error(
                "timeline.too_many_steps",
                format!("{path}/timeline"),
                "Scene exceeds the KR-1 step cap including transitions and widget reveals",
                json!({ "actual": steps, "maximum": MAX_TIMELINE_STEPS }),
            ));
        }
    }

    fn element(
        &mut self,
        element: &Element,
        path: &str,
        lock: &StyleLock,
        cast: &[String],
    ) -> usize {
        use crate::{ChartType, DiagramType};
        use Element::*;
        let (id, renderer, automatic_steps) = match element {
            Text { .. } => return 0,
            Character { member, .. } => {
                if !cast.contains(member) {
                    missing_local(
                        self.issues,
                        format!("{path}/member"),
                        member,
                        "Character is missing from the scene cast",
                        cast,
                    );
                }
                return 0;
            }
            QuickCheck {
                preset, choices, ..
            } => {
                if choices.iter().filter(|choice| choice.marked).count() != 1 {
                    self.issues.push(Issue::error(
                        "widget.marked_choice",
                        format!("{path}/choices"),
                        "Mark exactly one quick-check choice",
                        Value::Null,
                    ));
                }
                (preset.as_str(), "quick-check", 1)
            }
            Dialogue {
                preset, bubbles, ..
            } => {
                for (i, bubble) in bubbles.iter().enumerate() {
                    if !cast.contains(&bubble.speaker) {
                        missing_local(
                            self.issues,
                            format!("{path}/bubbles/{i}/speaker"),
                            &bubble.speaker,
                            "Speaker is missing from the scene cast",
                            cast,
                        );
                    }
                }
                (preset.as_str(), "dialogue", bubbles.len())
            }
            TapReveal { .. } | FlipCards { .. } | DragMatch { .. } | Predict { .. } => {
                let (renderer, preset, _) = element.practice().expect("practice widget");
                (preset, renderer, 1)
            }
            Chart {
                preset, chart_type, ..
            } => (
                preset.as_str(),
                match chart_type {
                    ChartType::Bar => "chart.bar",
                    ChartType::Line => "chart.line",
                    ChartType::Pie => "chart.pie",
                    ChartType::Scatter => "chart.scatter",
                    ChartType::Area => "chart.area",
                },
                0,
            ),
            Diagram {
                preset,
                diagram_type,
                ..
            } => (
                preset.as_str(),
                match diagram_type {
                    DiagramType::Flow => "diagram.flow",
                    DiagramType::Tree => "diagram.tree",
                    DiagramType::Cycle => "diagram.cycle",
                    DiagramType::Venn => "diagram.venn",
                    DiagramType::Sequence => "diagram.sequence",
                },
                0,
            ),
            Code { preset, .. } => (preset.as_str(), "code.focus", 0),
            NumberCounter { preset, .. } => (preset.as_str(), "number.counter", 0),
            IconSet { preset, .. } => (preset.as_str(), "icon.set", 0),
            Image { preset, .. } => (preset.as_str(), "image.library", 0),
            Callout { preset, .. } => (preset.as_str(), "callout.card", 0),
            Progress { preset, .. } => (preset.as_str(), "progress.steps", 0),
            Formula { preset, .. } => (preset.as_str(), "formula.add", 0),
            FormulaSteps { preset, .. } => (preset.as_str(), "formula.steps", 0),
            Table { preset, .. } => (preset.as_str(), "table.add", 0),
            TableCompare { preset, .. } => (preset.as_str(), "table.compare", 0),
        };
        let preset_path = format!("{path}/preset");
        if let Some(preset) =
            self.locked_preset(preset_path.clone(), id, Kind::Widget, &lock.widgets)
            && preset.renderer.as_deref() != Some(renderer)
        {
            missing_local(
                self.issues,
                preset_path,
                id,
                "Widget preset must match the element renderer",
                lock.widgets
                    .iter()
                    .filter(|id| {
                        self.registry
                            .get(id)
                            .and_then(|preset| preset.renderer.as_deref())
                            == Some(renderer)
                    })
                    .collect::<Vec<_>>(),
            );
        }
        automatic_steps + visual::lint(element, path, &self.registry.formula_commands, self.issues)
    }
}

pub(crate) static CUE_WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{L}\p{N}\p{M}_]+(?:['’-][\p{L}\p{N}\p{M}_]+)*").expect("cue word pattern")
});

fn check_cue(cue: &str, path: &str, lines: &BTreeMap<&str, &str>, issues: &mut Vec<Issue>) {
    let invalid = |detail| {
        Issue::error(
            "cue.invalid",
            path,
            "Use d<n>.start, d<n>.end or d<n>.word:<word>",
            detail,
        )
    };
    let Some((line, event)) = cue.split_once('.') else {
        issues.push(invalid(json!(cue)));
        return;
    };
    let Some(text) = lines.get(line) else {
        issues.push(invalid(json!({ "line": line })));
        return;
    };
    if matches!(event, "start" | "end") {
        return;
    }
    let Some(word) = event
        .strip_prefix("word:")
        .filter(|word| CUE_WORD.find(word).is_some_and(|m| m.as_str() == *word))
    else {
        issues.push(invalid(json!(cue)));
        return;
    };
    if !CUE_WORD
        .find_iter(text)
        .any(|m| m.as_str().to_lowercase() == word.to_lowercase())
    {
        issues.push(Issue::warning(
            "cue.word_missing",
            path,
            "Word is absent from the script. Use the start of its line.",
            json!({ "line": line, "word": word }),
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serde_errors_report_json_pointers() {
        let value = json!({"values/~": [1, 1.0]});
        let error =
            serde_path_to_error::deserialize::<_, BTreeMap<String, Vec<u32>>>(&value).unwrap_err();
        let issue = serde_issue(&error);
        assert_eq!(issue.code, "schema.invalid");
        assert_eq!(issue.path, "/values~1~0/1");
    }

    #[test]
    fn timeline_caps_match_kr1() {
        let runtime = engine_core::lessontest::timeline::schema();
        let course = serde_json::from_str::<Value>(COURSE_SCHEMA).unwrap();
        assert_eq!(runtime["maxItems"], json!(MAX_TIMELINE_STEPS));
        assert_eq!(
            course["$defs"]["scene"]["properties"]["timeline"]["maxItems"],
            runtime["maxItems"],
        );
        assert_eq!(
            course["$defs"]["step"]["properties"]["at"]["anyOf"][0]["maximum"],
            json!(engine_core::lessontest::MAX_DURATION_MS),
        );
    }

    #[test]
    fn stage_direction_lint_covers_english_spanish_vietnamese_and_matching_widgets() {
        assert!(stage_direction(
            "The narrator walks through this slide",
            false,
            false
        ));
        assert!(stage_direction("We will see a scatter plot", false, false));
        assert!(!stage_direction(
            "The graph rises from zero to ten",
            true,
            false
        ));
        assert!(!stage_direction("A real example: 2 + 2 = 4", false, false));
        assert!(stage_direction(
            "El narrador explica este diagrama",
            false,
            false
        ));
        assert!(stage_direction("Veremos el gráfico", false, false));
        assert!(!stage_direction(
            "El gráfico sube de cero a diez",
            true,
            false
        ));
        assert!(stage_direction(
            "Người dẫn sẽ đi qua ví dụ này",
            false,
            false
        ));
        assert!(stage_direction("Chúng ta sẽ thấy biểu đồ", false, false));
        assert!(!stage_direction(
            "Biểu đồ tăng từ không đến mười",
            true,
            false
        ));
    }
}

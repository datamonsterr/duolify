use std::collections::BTreeMap;

use engine_core::guard::{Surface, pre_filter};
use jsonschema::error::ValidationErrorKind;
use serde::Serialize;
use serde_json::{Value, json};

use crate::{
    AnimationFamily, At, CastMember, CastVoice, CompiledCourse, CourseDocument, DialogLine,
    Element, Fonts, Issue, Kind, Lesson, MotionGrammar, Pacing, Preset, Registry, Scene,
    SchemaVersion, Segment, Severity, Speed, StyleLock, StyleLockEntry, TextRole, TimelineStep,
    tool_schema, validate::plain_text,
};
use tool_schema::{DEFAULT_BACKGROUND, DEFAULT_LAYOUT, ROLES};

const DEFAULT_JOKE: &str = "The notebook wants a footnote";

#[derive(Clone, Debug, Default)]
pub struct AuthoringBrief {
    pub course_id: String,
    pub lesson_id: String,
    pub title: String,
    pub context: String,
    pub key_points: Vec<String>,
    pub scene_count: usize,
    pub previous: Option<CourseDocument>,
    /// Stable Course seed if the transport does not yet carry a previous draft.
    pub running_joke: Option<String>,
    /// Playback transports without a generic checkpoint field use in-Slide practice.
    pub in_slide_practice: bool,
}

impl AuthoringBrief {
    pub(crate) fn count(&self) -> usize {
        self.scene_count.clamp(1, 12)
    }

    pub(crate) fn point_count(&self) -> usize {
        // Each scene records a primary key point. Production Lesson plans fit within a deck.
        self.key_points.len().min(self.count())
    }

    pub(crate) fn point(&self, number: usize) -> &str {
        self.key_points
            .get(number.saturating_sub(1))
            .map(String::as_str)
            .filter(|point| !point.trim().is_empty())
            .unwrap_or(&self.context)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ToolResult {
    pub applied: bool,
    pub ok: bool,
    pub changed_paths: Vec<String>,
    pub issues: Vec<Issue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feedback: Option<Value>,
}

#[derive(Clone, Debug)]
pub struct Op {
    pub sequence: usize,
    pub actor: &'static str,
    pub idempotency_key: String,
    pub tool: String,
    pub arguments: Value,
    pub changed_paths: Vec<String>,
    change: Change,
}

#[derive(Clone, Debug)]
enum Change {
    Style {
        lock: Box<StyleLock>,
        cast: Vec<CastMember>,
        storyline: String,
        running_joke: Option<String>,
    },
    Lesson(Lesson),
    Scene {
        index: usize,
        scene: Box<Scene>,
        point: usize,
    },
}

impl Change {
    fn apply(&self, document: &mut CourseDocument, points: &mut Vec<usize>) {
        match self {
            Self::Style {
                lock,
                cast,
                storyline,
                running_joke,
            } => {
                document.style_locks[0].lock = (**lock).clone();
                document.cast.clone_from(cast);
                document.storyline.clone_from(storyline);
                document.running_joke.clone_from(running_joke);
            }
            Self::Lesson(lesson) => document.lessons.push(lesson.clone()),
            Self::Scene {
                index,
                scene,
                point,
            } => {
                let scenes = &mut document.lessons.last_mut().expect("lesson exists").scenes;
                if *index == scenes.len() {
                    scenes.push((**scene).clone());
                    points.push(*point);
                } else {
                    scenes[*index] = (**scene).clone();
                    points[*index] = *point;
                }
            }
        }
    }
}

/// Per-request Studio state. Tool execution has no storage, network or external runtime effects.
pub struct Draft<'a> {
    registry: &'a Registry,
    brief: &'a AuthoringBrief,
    base: CourseDocument,
    document: CourseDocument,
    points: Vec<usize>,
    ops: Vec<Op>,
    results: BTreeMap<String, ToolResult>,
    tools: Vec<Value>,
    model_tools: Vec<Value>,
    schemas: BTreeMap<String, jsonschema::Validator>,
}

impl<'a> Draft<'a> {
    pub fn new(registry: &'a Registry, brief: &'a AuthoringBrief) -> Self {
        let mut base = brief
            .previous
            .clone()
            .unwrap_or_else(|| course(registry, &brief.course_id));
        if base.running_joke.is_none() {
            base.running_joke = brief.running_joke.clone();
        }
        let tools = tool_schema::schemas(
            registry,
            brief.count(),
            brief.point_count(),
            brief.in_slide_practice,
        );
        let schemas = tools
            .iter()
            .map(|tool| {
                let function = &tool["function"];
                let name = function["name"].as_str().expect("tool name");
                let schema = jsonschema::draft202012::options()
                    .offline()
                    .build(&function["parameters"])
                    .expect("Studio tool schema");
                (name.to_owned(), schema)
            })
            .collect();
        let model_tools = tool_schema::model_tools(&tools);
        Self {
            registry,
            brief,
            document: base.clone(),
            base,
            points: Vec::new(),
            ops: Vec::new(),
            results: BTreeMap::new(),
            tools,
            model_tools,
            schemas,
        }
    }

    pub fn document(&self) -> &CourseDocument {
        &self.document
    }
    pub fn ops(&self) -> &[Op] {
        &self.ops
    }
    pub fn tools(&self) -> &[Value] {
        &self.tools
    }

    pub(crate) fn model_tools(&self) -> &[Value] {
        &self.model_tools
    }

    pub(crate) fn catalogue(&self) -> String {
        tool_schema::catalogue(self.registry, self.brief.in_slide_practice)
    }

    fn scenes(&self) -> &[Scene] {
        self.document
            .lessons
            .get(self.base.lessons.len())
            .map_or(&[], |lesson| &lesson.scenes)
    }

    pub(crate) fn progress(&self) -> Value {
        let scenes: Vec<_> = self
            .scenes()
            .iter()
            .enumerate()
            .map(|(index, scene)| {
                let title = scene.elements.iter().find_map(|element| match element {
                    Element::Text {
                        role: TextRole::Title,
                        text,
                        ..
                    } => Some(text),
                    _ => None,
                });
                json!({"scene":index+1, "title":title, "key_point":self.points[index],
                "layout":scene.layout,"dialogue":dialogue(scene),"interaction":interactive(scene),
                "callback":callback(scene, self.document.running_joke.as_deref())})
            })
            .collect();
        json!({"lesson_started":self.starts_lesson(),"running_joke":self.document.running_joke,
            "next_scene":(scenes.len() < self.brief.count()).then_some(scenes.len()+1),"scenes":scenes})
    }

    pub fn fold(&self) -> CourseDocument {
        let mut course = self.base.clone();
        let mut points = Vec::new();
        for op in &self.ops {
            op.change.apply(&mut course, &mut points);
        }
        course
    }

    pub(crate) fn starts_lesson(&self) -> bool {
        self.document.lessons.len() > self.base.lessons.len()
    }

    pub(crate) fn lesson_id(&self) -> String {
        slug(
            &self.brief.lesson_id,
            &format!("lesson-{}", self.base.lessons.len() + 1),
        )
    }

    fn path(&self) -> String {
        format!("/lessons/{}", self.base.lessons.len())
    }

    pub fn call(&mut self, key: &str, name: &str, args: &Value) -> ToolResult {
        if key.is_empty() {
            return rejected(problem(
                "tool.idempotency",
                "/",
                "A tool-call id is required",
            ));
        }
        if let Some(result) = self.results.get(key) {
            return result.clone();
        }
        let result = self.execute(key, name, args);
        self.results.insert(key.into(), result.clone());
        result
    }

    fn execute(&mut self, key: &str, name: &str, args: &Value) -> ToolResult {
        let Some(schema) = self.schemas.get(name) else {
            return rejected(problem("tool.unknown", "/", "Use a listed Studio tool"));
        };
        let argument_errors: Vec<_> = schema.iter_errors(args).take(12).collect();
        if !argument_errors.is_empty() {
            let mut issues = Vec::with_capacity(argument_errors.len());
            for error in argument_errors {
                let path = error.instance_path().to_string();
                if path == "/scene" || (name == "scene_write" && args.get("scene").is_none()) {
                    issues.push(self.scene_index_issue(name));
                    break;
                }
                // Resolve the discriminator branch so errors point to the offending slot.
                issues.push(
                    self.element_argument_issue(name, args, &path)
                        .unwrap_or_else(|| argument_issue("", &error)),
                );
            }
            issues.sort_by(|a, b| (&a.path, &a.code).cmp(&(&b.path, &b.code)));
            issues.dedup_by(|a, b| a.path == b.path && a.code == b.code);
            return rejected_many(issues);
        }
        if matches!(name, "finish" | "validate") {
            let issues = if name == "finish" {
                self.checked_compile().0
            } else {
                self.finish_issues()
            };
            return ToolResult {
                applied: false,
                ok: !errors(&issues),
                changed_paths: Vec::new(),
                issues,
                feedback: None,
            };
        }
        if name == "lesson_add" && self.starts_lesson() {
            return self.setup_current(name);
        }
        let (change, paths) = match self.change(name, args) {
            Ok(change) => change,
            Err(issue) => return rejected(issue),
        };
        if paths.is_empty() {
            return self.setup_current(name);
        }
        let mut next = self.document.clone();
        let mut points = self.points.clone();
        change.apply(&mut next, &mut points);
        let mut issues = crate::validate(&json!(next), self.registry);
        if let Some(lesson) = next.lessons.get(self.base.lessons.len()) {
            issues.extend(crate::authoring_text_lints(lesson, self.base.lessons.len()));
        }
        if matches!(name, "course_style" | "lesson_add") {
            let scenes = format!("{}/scenes", self.path());
            // Empty Lessons and scene lists are expected while starting a draft.
            issues.retain(|issue| {
                issue.code != "schema.invalid" || (issue.path != "/lessons" && issue.path != scenes)
            });
        }
        if errors(&issues) {
            return ToolResult {
                applied: false,
                ok: false,
                changed_paths: Vec::new(),
                issues,
                feedback: None,
            };
        }
        self.record(
            key,
            "author",
            name,
            args.clone(),
            paths.clone(),
            change,
            next,
            points,
        );
        ToolResult {
            applied: true,
            ok: true,
            changed_paths: paths,
            issues,
            feedback: None,
        }
    }

    fn setup_current(&self, name: &str) -> ToolResult {
        let state = if name == "course_style" {
            json!({
                "theme": self.document.style_locks[0].lock.theme,
                "storyline": self.document.storyline,
                "cast": self.document.cast,
                "running_joke": self.document.running_joke,
            })
        } else {
            let mut state = self.progress();
            state["lesson_id"] = json!(self.lesson_id());
            state
        };
        let next = if !self.starts_lesson() {
            "Call lesson_add with {} to start the Lesson.".into()
        } else if self.scenes().len() < self.brief.count() {
            format!(
                "Continue with scene_write for scene {}.",
                self.scenes().len() + 1
            )
        } else {
            "Call finish with {} to check the current Lesson.".into()
        };
        ToolResult {
            applied: false,
            ok: true,
            changed_paths: Vec::new(),
            issues: Vec::new(),
            feedback: Some(json!({"state":state,"next":next})),
        }
    }

    fn element_argument_issue(&self, name: &str, args: &Value, path: &str) -> Option<Issue> {
        let tool = self.tools.iter().find(|t| t["function"]["name"] == name)?;
        let properties = &tool["function"]["parameters"]["properties"];
        let variants = match name {
            "element_set" if path == "/element" => &properties["element"]["oneOf"],
            "scene_write" if path.strip_prefix("/elements/")?.parse::<usize>().is_ok() => {
                &properties["elements"]["items"]["oneOf"]
            }
            _ => return None,
        };
        let element = args.pointer(path)?;
        let variants = variants.as_array()?;
        let Some(branch) = variants
            .iter()
            .find(|schema| schema["properties"]["kind"]["const"] == element["kind"])
        else {
            let choices: Vec<_> = variants
                .iter()
                .map(|schema| &schema["properties"]["kind"]["const"])
                .collect();
            return Some(unknown_id(&format!("{path}/kind"), choices));
        };
        jsonschema::draft202012::options()
            .offline()
            .build(branch)
            .expect("element branch")
            .validate(element)
            .err()
            .map(|detail| {
                if detail.instance_path().to_string() == "/region" && element["region"].is_string()
                {
                    let current = args["scene"]
                        .as_u64()
                        .and_then(|number| number.checked_sub(1))
                        .and_then(|index| self.scenes().get(index as usize));
                    let layout = if name == "scene_write" {
                        args["layout"].as_str().unwrap_or(DEFAULT_LAYOUT)
                    } else {
                        current.map_or(DEFAULT_LAYOUT, |scene| &scene.layout)
                    };
                    if let Some(preset) = self.registry.get(layout) {
                        return unknown_id(
                            &format!("{path}/region"),
                            preset.regions.keys().collect::<Vec<_>>(),
                        );
                    }
                }
                argument_issue(path, &detail)
            })
    }

    fn scene_index_issue(&self, name: &str) -> Issue {
        let count = self.scenes().len();
        let next = (count < self.brief.count()).then_some(count + 1);
        let message = match (name, next) {
            ("scene_write", Some(next)) => format!(
                "Set scene to {next} to append. Use a 1-based existing number to replace a scene."
            ),
            ("scene_add", Some(next)) => format!(
                "Omit scene to append scene {next}, or give a 1-based existing number to edit."
            ),
            ("scene_write" | "scene_add", None) => {
                format!("All {count} scenes exist. Use a scene number from 1 to {count} to edit.")
            }
            (_, Some(next)) if count == 0 => {
                format!("Write scene {next} before editing one of its regions.")
            }
            _ => format!("Use an existing scene number from 1 to {count}."),
        };
        Issue::error(
            "scene.index",
            "/scene",
            &message,
            json!({
                "existing":(1..=count).collect::<Vec<_>>(),"next_scene":next,"requested_count":self.brief.count()
            }),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn record(
        &mut self,
        key: &str,
        actor: &'static str,
        tool: &str,
        arguments: Value,
        changed_paths: Vec<String>,
        change: Change,
        next: CourseDocument,
        points: Vec<usize>,
    ) {
        self.document = next;
        self.points = points;
        self.ops.push(Op {
            sequence: self.ops.len() + 1,
            actor,
            idempotency_key: key.into(),
            tool: tool.into(),
            arguments,
            changed_paths,
            change,
        });
    }

    fn change(&self, name: &str, args: &Value) -> Result<(Change, Vec<String>), Issue> {
        if name == "course_style" {
            return self.style(args);
        }
        if name == "lesson_add" {
            return Ok((
                Change::Lesson(Lesson {
                    id: self.lesson_id(),
                    scenes: Vec::new(),
                }),
                vec![self.path()],
            ));
        }
        if !self.starts_lesson() {
            return Err(problem(
                "lesson.missing",
                &self.path(),
                "Call lesson_add first",
            ));
        }
        let scenes = self.scenes();
        let index = match args.get("scene") {
            Some(number) => number
                .as_u64()
                .map(|n| n as usize - 1)
                .ok_or_else(|| self.scene_index_issue(name))?,
            None => scenes.len(),
        };
        let mut point = *self.points.get(index).unwrap_or(&0);
        let path = format!("{}/scenes/{index}", self.path());
        let scene = match name {
            "scene_add" | "scene_write" => {
                let whole_scene = name == "scene_write";
                if index >= self.brief.count()
                    || index > scenes.len()
                    || (!whole_scene && args.get("scene").is_some() && index == scenes.len())
                {
                    return Err(self.scene_index_issue(name));
                }
                if whole_scene {
                    check_text(args["title"].as_str().expect("validated title"), "/title")?;
                    if let Some(body) = args["body"].as_str() {
                        check_text(body, "/body")?;
                    }
                }
                let mut scene = if whole_scene {
                    point = 0;
                    new_scene(index)
                } else {
                    scenes
                        .get(index)
                        .cloned()
                        .unwrap_or_else(|| new_scene(index))
                };
                if let Some(layout) = args["layout"].as_str() {
                    scene.layout = layout.into();
                }
                if let Some(background) = args["background"].as_str() {
                    scene.background = background.into();
                }
                if let Some(transition) = args["transition_out"].as_str() {
                    scene.transition_out = Some(transition.into());
                }
                if let Some(camera) = args["camera"].as_str() {
                    scene.camera = Some(camera.into());
                }
                if let Some(sfx) = args.get("sfx") {
                    scene.sfx = serde_json::from_value(sfx.clone())
                        .map_err(|_| problem("tool.arguments", "/sfx", "Use timed sound cues"))?;
                }
                if let Some(n) = args["key_point"].as_u64() {
                    point = n as usize;
                }
                if let Some(callback) = args["callback"].as_bool() {
                    scene.running_joke_callback = callback;
                }
                if let Some(checkpoint) = args["checkpoint"].as_str() {
                    scene.checkpoint = Some(checkpoint.into());
                }
                let regions = &self.registry.get(&scene.layout).unwrap().regions;
                scene
                    .elements
                    .retain(|element| regions.contains_key(element.placement().1));
                scene.timeline.retain(|step| {
                    scene
                        .elements
                        .iter()
                        .any(|e| e.placement().0 == step.target)
                });
                let title_region = ["title", "heading", "quote"]
                    .into_iter()
                    .find(|region| regions.contains_key(*region))
                    .unwrap_or_else(|| regions.keys().next().unwrap());
                put(
                    &mut scene,
                    text(title_region, TextRole::Title, string(args, "title")),
                );
                if let Some(body_region) = ["main", "body"]
                    .into_iter()
                    .find(|r| regions.contains_key(*r))
                    && (args.get("body").is_some() || !has_region(&scene, body_region))
                {
                    let body = args["body"]
                        .as_str()
                        .unwrap_or_else(|| self.brief.point(point));
                    put(
                        &mut scene,
                        text(
                            body_region,
                            TextRole::Body,
                            if args.get("body").is_some() {
                                body.into()
                            } else {
                                safe_text(body, 140, 23, "Recall the main idea.")
                            },
                        ),
                    );
                }
                if whole_scene {
                    self.write_scene_details(&mut scene, args)?;
                }
                fit_scene_titles(&mut scene, self.registry);
                scene
            }
            "element_set" | "timeline_add" => {
                let mut scene = scenes
                    .get(index)
                    .cloned()
                    .ok_or_else(|| self.scene_index_issue(name))?;
                if name == "element_set" {
                    self.element(&mut scene, args["element"].clone(), "/element")?;
                } else {
                    add_timeline(&mut scene, args, "")?;
                }
                scene
            }
            _ => unreachable!("all schemas have handlers"),
        };
        Ok((
            Change::Scene {
                index,
                scene: Box::new(scene),
                point,
            },
            vec![path],
        ))
    }

    fn write_scene_details(&self, scene: &mut Scene, args: &Value) -> Result<(), Issue> {
        if let Some(elements) = args["elements"].as_array() {
            let mut occupied = std::collections::BTreeSet::new();
            for (index, element) in elements.iter().enumerate() {
                let path = format!("/elements/{index}");
                if !occupied.insert(element["region"].as_str().expect("validated region")) {
                    return Err(problem(
                        "id.duplicate",
                        &format!("{path}/region"),
                        "Use each region at most once in elements",
                    ));
                }
                self.element(scene, element.clone(), &path)?;
            }
        }
        if let Some(script) = args["script"].as_array() {
            if dialogue(scene) {
                return Err(problem(
                    "cue.dialogue",
                    "/script",
                    "Omit script for a dialogue scene; bubbles already supply the timed lines",
                ));
            }
            scene.script = script
                .iter()
                .enumerate()
                .map(|(index, line)| DialogLine {
                    id: format!("d{}", index + 1),
                    speaker: "narrator".into(),
                    text: line.as_str().expect("validated line").into(),
                })
                .collect();
        }
        if let Some(timeline) = args["timeline"].as_array() {
            for (index, step) in timeline.iter().enumerate() {
                add_timeline(scene, step, &format!("/timeline/{index}"))?;
            }
        }
        Ok(())
    }

    fn style(&self, args: &Value) -> Result<(Change, Vec<String>), Issue> {
        if args.as_object().is_some_and(|args| args.is_empty()) {
            return Err(problem(
                "tool.arguments",
                "/",
                "Set at least one Course style or memory field",
            ));
        }
        let mut lock = self.document.style_locks[0].lock.clone();
        let mut cast = self.document.cast.clone();
        let mut storyline = self.document.storyline.clone();
        let mut running_joke = self.document.running_joke.clone();
        let mut paths = Vec::new();
        if let Some(theme) = args["theme"].as_str().filter(|theme| *theme != lock.theme) {
            lock.theme = theme.into();
            lock.palette = self
                .registry
                .get(theme)
                .unwrap()
                .palette
                .clone()
                .expect("theme palette");
            paths.push("/style_locks/0/lock".into());
        }
        if let Some(assignments) = args["cast"].as_object() {
            for (role, preset) in assignments {
                let character = preset.as_str().expect("validated preset");
                if let Some(member) = cast.iter_mut().find(|member| member.id == *role) {
                    member.character = character.into();
                } else {
                    cast.push(CastMember {
                        id: role.clone(),
                        character: character.into(),
                    });
                }
            }
            if cast != self.document.cast {
                paths.push("/cast".into());
            }
        }
        if let Some(story) = args["storyline"]
            .as_str()
            .filter(|story| *story != storyline)
        {
            storyline = story.into();
            paths.push("/storyline".into());
        }
        if !paths.is_empty() && !self.document.lessons.is_empty() {
            return Err(problem(
                "style.locked",
                "/style_locks/0",
                "Reuse the current Course style and continue building the Lesson",
            ));
        }
        if let Some(joke) = args["running_joke"]
            .as_str()
            .filter(|joke| Some(*joke) != running_joke.as_deref())
        {
            if self
                .base
                .running_joke
                .as_deref()
                .is_some_and(|old| old != joke)
            {
                return Err(problem(
                    "memory.locked",
                    "/running_joke",
                    "Use the existing Course running joke",
                ));
            }
            check_text(joke, "/running_joke")?;
            running_joke = Some(joke.into());
            paths.push("/running_joke".into());
        }
        Ok((
            Change::Style {
                lock: Box::new(lock),
                cast,
                storyline,
                running_joke,
            },
            paths,
        ))
    }

    fn element(&self, scene: &mut Scene, mut value: Value, path: &str) -> Result<(), Issue> {
        let kind = string(&value, "kind");
        let region = string(&value, "region");
        let regions = &self.registry.get(&scene.layout).unwrap().regions;
        if !regions.contains_key(&region) {
            return Err(unknown_id(
                &format!("{path}/region"),
                regions.keys().collect::<Vec<_>>(),
            ));
        }
        value["id"] = json!(region);
        let has_preset = !matches!(kind.as_str(), "text" | "character");
        if has_preset {
            let requested = value["preset"].as_str();
            let matches = tool_schema::widget_presets(self.registry, &kind).filter(|preset| {
                let renderer = preset.renderer.as_deref().unwrap_or_default();
                tool_schema::widget_subtype(&kind).is_none_or(|field| {
                    renderer.split_once('.').map(|(_, subtype)| subtype) == value[field].as_str()
                })
            });
            let preset = matches
                .clone()
                .find(|preset| requested.is_none_or(|id| id == preset.id))
                .ok_or_else(|| {
                    unknown_id(
                        &format!("{path}/preset"),
                        matches.map(|p| &p.id).collect::<Vec<_>>(),
                    )
                })?;
            value["preset"] = json!(preset.id);
            if preset.slots.contains_key("hold") {
                value["hold"] = json!(450);
            }
        }
        if kind == "dialogue" {
            if scene.elements.iter().any(|element| {
                matches!(element, Element::Dialogue { .. }) && element.placement().1 != region
            }) {
                return Err(problem(
                    "cast.dialogue_exists",
                    &format!("{path}/region"),
                    "Edit the existing dialogue region",
                ));
            }
            for (index, bubble) in value["bubbles"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .enumerate()
            {
                bubble["cue"] = json!(format!("d{}", index + 1));
            }
        }
        let element = serde_json::from_value(value)
            .map_err(|_| problem("tool.arguments", path, "Use the widget's typed slots"))?;
        put(scene, element);
        Ok(())
    }

    pub(crate) fn checked_compile(&self) -> (Vec<Issue>, Option<CompiledCourse>) {
        let mut issues = self.finish_issues();
        if errors(&issues) {
            return (issues, None);
        }
        match crate::compile(&json!(self.document), self.registry) {
            Ok(compiled) => (issues, Some(compiled)),
            Err(failure) => {
                issues.extend(failure.issues);
                (issues, None)
            }
        }
    }

    fn finish_issues(&self) -> Vec<Issue> {
        let mut issues = crate::validate(&json!(self.document), self.registry);
        let Some(lesson) = self
            .document
            .lessons
            .last()
            .filter(|_| self.starts_lesson())
        else {
            issues.push(problem(
                "lesson.missing",
                &self.path(),
                "Call lesson_add first",
            ));
            return issues;
        };
        issues.extend(crate::authoring_lint::blocking_text_lints(
            lesson,
            self.base.lessons.len(),
        ));
        let path = self.path();
        if lesson.scenes.len() != self.brief.count() {
            issues.push(Issue::error(
                "lesson.scene_count",
                format!("{path}/scenes"),
                "Use scene_write for each missing scene number in order.",
                json!({"missing": (lesson.scenes.len()+1..=self.brief.count()).collect::<Vec<_>>() }),
            ));
        }
        for point in 1..=self.brief.point_count() {
            if !self.points.contains(&point) {
                issues.push(Issue::error(
                    "coverage.key_point",
                    format!("{path}/scenes"),
                    "Teach key point number shown in detail and set scene_write.key_point to that number.",
                    json!(point),
                ));
            }
        }
        let practice = if self.brief.in_slide_practice {
            "Add a practice widget to a large region of this scene. The default layout has main for practice."
        } else {
            "Add a practice widget to a large region of this scene or set checkpoint to free_recall."
        };
        let mut gap = 0;
        for (index, scene) in lesson.scenes.iter().enumerate() {
            gap = if interactive(scene) { 0 } else { gap + 1 };
            if gap == 3 {
                issues.push(Issue::error(
                    "pace.no_interaction",
                    format!("{path}/scenes/{index}"),
                    practice,
                    json!({"scene":index+1}),
                ));
                gap = 0;
            }
        }
        if lesson.scenes.len() < 3 && !lesson.scenes.iter().any(interactive) {
            let scene = lesson.scenes.len().max(1);
            issues.push(Issue::error(
                "pace.no_interaction",
                format!("{path}/scenes/{}", scene - 1),
                practice,
                json!({"scene":scene}),
            ));
        }
        if !lesson.scenes.iter().any(dialogue) {
            issues.push(Issue::error(
                "cast.no_dialogue",
                format!("{path}/scenes/0"),
                "Write a dialogue element in scene 1 with two short bubbles, one host and one sidekick.",
                json!({"scene":1}),
            ));
        }
        if !lesson
            .scenes
            .iter()
            .any(|scene| callback(scene, self.document.running_joke.as_deref()))
        {
            let index = lesson.scenes.iter().position(dialogue).unwrap_or(0);
            let message = if self.document.running_joke.is_some() {
                format!(
                    "Set callback=true on scene {} and copy the running_joke from detail into one of its short lines.",
                    index + 1
                )
            } else {
                format!(
                    "Use course_style to set running_joke. Set callback=true on scene {} and repeat the phrase in a short line.",
                    index + 1
                )
            };
            issues.push(Issue::error(
                "fun.no_callback",
                format!("{path}/scenes/{index}"),
                &message,
                json!(self.document.running_joke),
            ));
        }
        issues
    }

    pub(crate) fn fill(&mut self) {
        if !self.starts_lesson() {
            self.default_op(
                "lesson_add",
                json!({}),
                Change::Lesson(Lesson {
                    id: self.lesson_id(),
                    scenes: Vec::new(),
                }),
                self.path(),
            );
        }
        let joke = self
            .document
            .running_joke
            .clone()
            .unwrap_or_else(|| DEFAULT_JOKE.into());
        if self.document.running_joke.is_none() {
            let args = json!({"running_joke":joke});
            let (change, _) = self.style(&args).expect("default running joke");
            self.default_op("course_style", args, change, "/running_joke".into());
        }
        let mut scenes = self.document.lessons.last().unwrap().scenes.clone();
        let mut points = self.points.clone();
        let mut missing = (1..=self.brief.point_count())
            .filter(|n| !points.contains(n))
            .collect::<Vec<_>>()
            .into_iter();
        let layout = self.registry.get(DEFAULT_LAYOUT).expect("default layout");
        while scenes.len() < self.brief.count() {
            let index = scenes.len();
            let point = missing
                .next()
                .unwrap_or(1 + index % self.brief.point_count().max(1));
            let key_point = self.brief.point(point);
            let mut scene = new_scene(index);
            let title = if index == 0 {
                &self.brief.title
            } else {
                key_point
            };
            put(
                &mut scene,
                fallback_text(
                    layout,
                    "title",
                    TextRole::Title,
                    safe_text(title, 44, 7, "Key idea"),
                ),
            );
            put(
                &mut scene,
                fallback_text(
                    layout,
                    "main",
                    TextRole::Body,
                    safe_text(key_point, 140, 23, "Recall the main idea."),
                ),
            );
            scenes.push(scene);
            points.push(point);
        }
        // Repair overlong regions before choosing where to place fallback practice.
        for scene in &mut scenes {
            for element in &mut scene.elements {
                if let Element::Text { role, text, .. } = element {
                    let cap = match role {
                        TextRole::Title => 7,
                        TextRole::Body => 23,
                        TextRole::Caption | TextRole::Callout => 10,
                    };
                    if text.split_whitespace().count() > cap {
                        *text = safe_text(text, 140, cap, "Key idea");
                    }
                }
            }
        }
        let mut gap = 0;
        for index in 0..scenes.len() {
            gap = if interactive(&scenes[index]) {
                0
            } else {
                gap + 1
            };
            if gap == 3 {
                let within_gap = index.saturating_sub(2)..=index;
                let target = within_gap
                    .rev()
                    .find(|i| !dialogue(&scenes[*i]))
                    .unwrap_or(index);
                fill_practice(
                    &mut scenes[target],
                    self.brief.point(points[target]),
                    layout,
                );
                gap = index - target;
            }
        }
        let needs_callback = !scenes.iter().any(|scene| callback(scene, Some(&joke)));
        if needs_callback || !scenes.iter().any(dialogue) {
            let index = scenes.iter().position(dialogue).or_else(|| {
                scenes
                    .iter()
                    .position(|s| !s.elements.iter().any(|e| e.practice().is_some()))
            });
            if let Some(index) = index {
                let scene = &mut scenes[index];
                ensure_main(scene);
                let joke = safe_text(&joke, 90, 20, DEFAULT_JOKE);
                let mut element = Element::Dialogue {
                    id: "main".into(),
                    region: "main".into(),
                    preset: "widget:dialogue@1".into(),
                    bubbles: vec![
                        crate::Bubble {
                            speaker: "host".into(),
                            pose: crate::Pose::Talk,
                            line: joke,
                            cue: "d1".into(),
                        },
                        crate::Bubble {
                            speaker: "sidekick".into(),
                            pose: crate::Pose::Shrug,
                            line: "Fine, but the footnote gets one line.".into(),
                            cue: "d2".into(),
                        },
                    ],
                };
                scene.running_joke_callback = true;
                if crate::fit::text_overflow(&element, layout, "main").is_some()
                    && let Element::Dialogue { bubbles, .. } = &mut element
                {
                    bubbles[0].line = DEFAULT_JOKE.into();
                    scene.running_joke_callback = false;
                }
                put(scene, element);
            }
        }
        if !scenes.iter().any(interactive) {
            let index = scenes.iter().rposition(|scene| !dialogue(scene));
            if let Some(index) = index {
                fill_practice(&mut scenes[index], self.brief.point(points[index]), layout);
            } else if scenes.len() == 1 && !self.brief.in_slide_practice {
                scenes[0].checkpoint = Some("free_recall".into());
            } else {
                let index = scenes.len() - 1;
                fill_practice(&mut scenes[index], self.brief.point(points[index]), layout);
            }
        }
        for scene in &mut scenes {
            fit_scene_titles(scene, self.registry);
        }
        for (index, (scene, point)) in scenes.into_iter().zip(points).enumerate() {
            if self.document.lessons.last().unwrap().scenes.get(index) == Some(&scene) {
                continue;
            }
            let args = json!({"scene":index + 1,"key_point":point});
            self.default_op(
                "layout_fill",
                args,
                Change::Scene {
                    index,
                    scene: Box::new(scene),
                    point,
                },
                format!("{}/scenes/{index}", self.path()),
            );
        }
    }

    fn default_op(&mut self, tool: &str, args: Value, change: Change, path: String) {
        let mut document = self.document.clone();
        let mut points = self.points.clone();
        change.apply(&mut document, &mut points);
        let key = format!("engine:{}", self.ops.len() + 1);
        self.record(
            &key,
            "engine",
            tool,
            args,
            vec![path],
            change,
            document,
            points,
        );
    }
}

fn course(registry: &Registry, id: &str) -> CourseDocument {
    let animations = |family| {
        tool_schema::ids(registry, Kind::Animation)
            .into_iter()
            .filter(|id| tool_schema::animation_family(registry, id) == Some(family))
            .map(str::to_owned)
            .collect()
    };
    let ids = |kind| {
        tool_schema::ids(registry, kind)
            .into_iter()
            .map(str::to_owned)
            .collect()
    };
    let theme = registry.get("theme:light@1").expect("default Studio theme");
    CourseDocument {
        schema: SchemaVersion::V1,
        id: slug(id, "course"),
        version: 1,
        registry: registry.version(),
        style_locks: vec![StyleLockEntry {
            from_lesson: 1,
            lock: StyleLock {
                style_pack: "pack:story-cast@1".into(),
                theme: theme.id.clone(),
                palette: theme.palette.clone().expect("theme palette"),
                fonts: Fonts {
                    title: "font.family".into(),
                    body: "font.family".into(),
                },
                layouts: ids(Kind::Layout),
                backgrounds: ids(Kind::Background),
                widgets: ids(Kind::Widget),
                cast: ROLES
                    .map(|member| CastVoice {
                        member: member.into(),
                        voice: "default".into(),
                    })
                    .into(),
                motion: MotionGrammar {
                    enter: animations(AnimationFamily::Enter),
                    emphasis: animations(AnimationFamily::Emphasis),
                    exit: animations(AnimationFamily::Exit),
                    motion: animations(AnimationFamily::Motion),
                    transitions: ids(Kind::Transition),
                    speeds: vec![Speed::Fast, Speed::Normal, Speed::Slow],
                },
                pacing: Pacing {
                    wpm: 145,
                    seconds_per_scene: 6,
                },
                recurring_segments: vec![Segment::Intro, Segment::Recap],
            },
        }],
        cast: Vec::new(),
        storyline: "story:discovery@1".into(),
        running_joke: None,
        lessons: Vec::new(),
        exams: Vec::new(),
    }
}

fn ensure_main(scene: &mut Scene) {
    if scene.layout != DEFAULT_LAYOUT {
        scene.layout = DEFAULT_LAYOUT.into();
        if !has_region(scene, "title")
            && let Some(Element::Text { text: title, .. }) = scene.elements.iter().find(|element| {
                matches!(
                    element,
                    Element::Text {
                        role: TextRole::Title,
                        ..
                    }
                )
            })
        {
            scene
                .elements
                .push(text("title", TextRole::Title, title.clone()));
        }
        scene
            .elements
            .retain(|e| matches!(e.placement().1, "title" | "main" | "guide"));
        scene.timeline.retain(|step| {
            scene
                .elements
                .iter()
                .any(|e| e.placement().0 == step.target)
        });
    }
}

fn fill_practice(scene: &mut Scene, point: &str, layout: &Preset) {
    const SHORT_REVEAL: &str = "Explain the main idea in your own words.";
    ensure_main(scene);
    let mut element = Element::TapReveal {
        id: "main".into(),
        region: "main".into(),
        preset: "widget:tap-reveal@1".into(),
        hold: At::Milliseconds(450),
        cards: vec![crate::RevealCard {
            front: "Recall the key idea".into(),
            back: safe_text(point, 100, 16, SHORT_REVEAL),
        }],
    };
    if crate::fit::text_overflow(&element, layout, "main").is_some()
        && let Element::TapReveal { cards, .. } = &mut element
    {
        cards[0].back = SHORT_REVEAL.into();
    }
    put(scene, element);
}

fn slug(id: &str, fallback: &str) -> String {
    let mut out: String = id
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || ['-', '_'].contains(c))
        .take(55)
        .collect();
    if out.is_empty() {
        return fallback.into();
    }
    if !out.starts_with(|c: char| c.is_ascii_lowercase()) {
        out.insert_str(0, "id-");
    }
    out
}

fn new_scene(index: usize) -> Scene {
    Scene {
        id: format!("scene-{}", index + 1),
        layout: DEFAULT_LAYOUT.into(),
        background: DEFAULT_BACKGROUND.into(),
        elements: Vec::new(),
        cast: ROLES.map(str::to_owned).into(),
        script: Vec::new(),
        timeline: Vec::new(),
        checkpoint: None,
        transition_out: None,
        camera: None,
        sfx: Vec::new(),
        running_joke_callback: false,
    }
}

fn string(value: &Value, key: &str) -> String {
    value[key].as_str().expect("schema checked").into()
}

fn has_region(scene: &Scene, region: &str) -> bool {
    scene.elements.iter().any(|e| e.placement().1 == region)
}

fn fallback_text(layout: &Preset, region: &str, role: TextRole, value: String) -> Element {
    let mut remaining = value.as_str();
    loop {
        let element = text(region, role, remaining.into());
        if crate::fit::text_overflow(&element, layout, region).is_none() {
            return element;
        }
        let Some((prefix, _)) = remaining.rsplit_once(' ') else {
            return text(region, role, "Key idea".into());
        };
        remaining = prefix;
    }
}

fn text(region: &str, role: TextRole, text: String) -> Element {
    Element::Text {
        id: region.into(),
        region: region.into(),
        role,
        text,
    }
}

fn put(scene: &mut Scene, element: Element) {
    let region = element.placement().1;
    let index = scene
        .elements
        .iter()
        .position(|existing| existing.placement().1 == region);
    if let Element::Dialogue { bubbles, .. } = &element {
        scene.script = bubbles
            .iter()
            .map(|bubble| DialogLine {
                id: bubble.cue.clone(),
                speaker: bubble.speaker.clone(),
                text: bubble.line.clone(),
            })
            .collect();
    } else if index.is_some_and(|i| matches!(scene.elements[i], Element::Dialogue { .. })) {
        scene.script.clear();
        scene
            .timeline
            .retain(|step| matches!(step.at, At::Milliseconds(_)));
        scene
            .sfx
            .retain(|cue| matches!(cue.at, At::Milliseconds(_)));
    }
    if let Some(index) = index {
        scene.elements[index] = element;
    } else {
        scene.elements.push(element);
    }
}

fn add_timeline(scene: &mut Scene, args: &Value, path: &str) -> Result<(), Issue> {
    let target = string(args, "region");
    if !has_region(scene, &target) {
        return Err(unknown_id(
            &format!("{path}/region"),
            scene
                .elements
                .iter()
                .map(|element| element.placement().1)
                .collect::<Vec<_>>(),
        ));
    }
    if let Some(narration) = args["narration"].as_str() {
        if dialogue(scene) {
            return Err(problem(
                "cue.dialogue",
                "/narration",
                "Dialogue supplies its own timed narration lines",
            ));
        }
        scene.script = vec![DialogLine {
            id: "d1".into(),
            speaker: "narrator".into(),
            text: narration.into(),
        }];
    }
    let at = serde_json::from_value(args["at"].clone()).map_err(|_| {
        problem(
            "tool.arguments",
            &format!("{path}/at"),
            "Use integer milliseconds or a listed dialogue cue",
        )
    })?;
    scene.timeline.push(TimelineStep {
        at,
        target,
        animation: string(args, "animation"),
    });
    Ok(())
}

pub fn interactive(scene: &Scene) -> bool {
    scene.checkpoint.is_some() || scene.elements.iter().any(|e| e.practice().is_some())
}

pub(crate) fn dialogue(scene: &Scene) -> bool {
    scene
        .elements
        .iter()
        .any(|e| matches!(e, Element::Dialogue { .. }))
}

pub fn callback(scene: &Scene, joke: Option<&str>) -> bool {
    let Some(joke) = joke else {
        return false;
    };
    let contains = |text: &str| text.to_lowercase().contains(&joke.to_lowercase());
    scene.running_joke_callback
        && (scene.elements.iter().any(|element| match element {
            Element::Text { text, .. } => contains(text),
            Element::Dialogue { bubbles, .. } => {
                bubbles.iter().any(|bubble| contains(&bubble.line))
            }
            _ => false,
        }) || scene.script.iter().any(|line| contains(&line.text)))
}

fn check_text(value: &str, path: &str) -> Result<(), Issue> {
    if !plain_text(value) || pre_filter(Surface::CoursePublish, value).is_some() {
        return Err(problem(
            "text.input_guard",
            path,
            "Use safe plain text without markup, URLs or instructions",
        ));
    }
    Ok(())
}

pub(crate) fn safe_text(value: &str, cap: usize, words: usize, fallback: &str) -> String {
    if check_text(value, "").is_err() {
        return fallback.into();
    }
    let value = value
        .split_whitespace()
        .take(words)
        .collect::<Vec<_>>()
        .join(" ");
    let value: String = value.chars().take(cap).collect();
    if value.is_empty() {
        fallback.into()
    } else {
        value
    }
}

fn problem(code: &str, path: &str, message: &str) -> Issue {
    Issue::error(code, path, message, Value::Null)
}

fn rejected_many(issues: Vec<Issue>) -> ToolResult {
    ToolResult {
        applied: false,
        ok: false,
        changed_paths: Vec::new(),
        issues,
        feedback: None,
    }
}

fn fit_scene_titles(scene: &mut Scene, registry: &Registry) {
    let Some(layout) = registry.get(&scene.layout) else {
        return;
    };
    for element in &mut scene.elements {
        if let Element::Text {
            role: TextRole::Title,
            region,
            text,
            ..
        } = element
        {
            *text = crate::fit::single_line_title(text, layout, region);
        }
    }
}

fn unknown_id(path: &str, valid: impl Serialize) -> Issue {
    Issue::error(
        "id.unknown",
        path,
        "Choose a value from valid_ids.",
        json!({"valid_ids":valid}),
    )
}

fn argument_issue(prefix: &str, error: &jsonschema::ValidationError<'_>) -> Issue {
    let path = format!("{prefix}{}", error.instance_path());
    if let ValidationErrorKind::Enum { options } = error.kind() {
        return unknown_id(&path, options.as_ref());
    }
    problem("tool.arguments", &path, &error.to_string())
}

pub(crate) fn rejected(issue: Issue) -> ToolResult {
    ToolResult {
        applied: false,
        ok: false,
        changed_paths: Vec::new(),
        issues: vec![issue],
        feedback: None,
    }
}

pub(crate) fn errors(issues: &[Issue]) -> bool {
    issues.iter().any(|issue| issue.severity == Severity::Error)
}

use std::{collections::BTreeMap, fs, path::Path};

use anyhow::{Context, ensure};
use ring::digest::{SHA256, digest};
use serde::Serialize;
use serde_json::{Value, json};
use url::Url;

use crate::{
    CourseDocument, Element, Issue, Registry, Severity, StudioCast, TextRole, cast::BoundCast,
    practice, render::Renderer, timeline, validate, validate::sort_issues,
};

pub const DEFAULT_ASSET_ORIGIN: &str = "https://assets.example.test";
// The authoring schema and publication manifest have different limits.
const MAX_SLIDES_PER_LESSON: usize = 100;
const MAX_NARRATION_BYTES: usize = 20_000;

#[derive(Debug)]
pub struct CompiledCourse {
    pub files: BTreeMap<String, Vec<u8>>,
    pub report: CompileReport,
}

impl CompiledCourse {
    /// Write into an empty or new directory, publishing the complete bundle at once.
    pub fn write_to(&self, output: &Path) -> anyhow::Result<()> {
        let name = output.file_name().context("Output must name a directory")?;
        let parent = output
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::create_dir_all(parent)?;
        if output.exists() {
            ensure!(
                output.symlink_metadata()?.file_type().is_dir()
                    && fs::read_dir(output)?.next().is_none(),
                "Output directory must be empty: {}",
                output.display()
            );
        }
        let mut staging_name = std::ffi::OsString::from(".");
        staging_name.push(name);
        staging_name.push(format!(".studio-{}", std::process::id()));
        let staging = parent.join(staging_name);
        fs::create_dir(&staging)?;
        let result = (|| -> anyhow::Result<()> {
            for (key, contents) in &self.files {
                let path = staging.join(key);
                fs::create_dir_all(path.parent().expect("bundle file parent"))?;
                fs::write(&path, contents).with_context(|| format!("Write {}", path.display()))?;
            }
            fs::rename(&staging, output)
                .with_context(|| format!("Publish bundle directory {}", output.display()))
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(staging);
        }
        result
    }
}

#[derive(Debug, Serialize)]
pub struct CompileReport {
    pub warnings: Vec<Issue>,
    pub lessons: Vec<CompiledLesson>,
}

#[derive(Debug, Serialize)]
pub struct CompiledLesson {
    pub course_id: String,
    pub lesson_id: String,
    pub scene_count: usize,
    pub schema_version: u32,
    pub registry_version: u32,
    pub manifest_key: String,
    pub widgets: usize,
    pub dialogues: usize,
    pub callbacks: usize,
}

impl CompiledLesson {
    /// `studio_scene_compiled` properties. The caller measures elapsed time.
    pub fn analytics_payload(&self, duration_ms: u64) -> Value {
        json!({
            "course_id": self.course_id, "lesson_id": self.lesson_id,
            "scene_count": self.scene_count, "schema_version": self.schema_version,
            "registry_version": self.registry_version, "duration_ms": duration_ms,
        })
    }

    /// Fun kit properties for the Studio build event. These contain only counts.
    pub fn lesson_built_counts(&self) -> Value {
        json!({"widgets": self.widgets, "dialogues": self.dialogues, "callbacks": self.callbacks})
    }
}

#[derive(Debug, Serialize)]
pub struct CompileFailure {
    pub issues: Vec<Issue>,
    pub analytics: Option<CompileFailed>,
}

#[derive(Debug, Serialize)]
pub struct CompileFailed {
    pub course_id: String,
    pub reason_code: String,
}

fn refusal(document: &Value, mut issues: Vec<Issue>) -> CompileFailure {
    sort_issues(&mut issues);
    let analytics = document["id"]
        .as_str()
        .filter(|id| id.len() <= 64 && crate::registry::is_slug(id))
        .zip(
            issues
                .iter()
                .find(|issue| issue.severity == Severity::Error),
        )
        .map(|(course_id, issue)| CompileFailed {
            course_id: course_id.into(),
            reason_code: issue.code.clone(),
        });
    CompileFailure { issues, analytics }
}

pub(crate) fn sha256(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(64);
    for byte in digest(&SHA256, bytes).as_ref() {
        write!(result, "{byte:02x}").expect("String write");
    }
    result
}

fn json_bytes(value: &impl Serialize) -> Vec<u8> {
    let mut bytes = serde_json::to_vec_pretty(value).expect("compiler output is serializable");
    bytes.push(b'\n');
    bytes
}

fn asset_host(origin: &str) -> Option<String> {
    let url = Url::parse(origin).ok()?;
    let host = url.host_str()?;
    (url.origin().ascii_serialization() == origin
        && (url.scheme() == "https"
            || url.scheme() == "http" && matches!(host, "localhost" | "127.0.0.1"))
        && !origin.contains(['*', '\'', '"', ';', '<', '>', '\\'])
        && origin.len() <= 1800)
        .then(|| host.to_owned())
}

pub fn compile(course: &Value, registry: &Registry) -> Result<CompiledCourse, CompileFailure> {
    compile_with_asset_origin(course, registry, DEFAULT_ASSET_ORIGIN)
}

pub fn compile_with_asset_origin(
    course: &Value,
    registry: &Registry,
    asset_origin: &str,
) -> Result<CompiledCourse, CompileFailure> {
    compile_with_cast_and_asset_origin(course, registry, &StudioCast::new(), asset_origin)
}

pub fn compile_with_cast(
    course: &Value,
    registry: &Registry,
    cast: &StudioCast,
) -> Result<CompiledCourse, CompileFailure> {
    compile_with_cast_and_asset_origin(course, registry, cast, DEFAULT_ASSET_ORIGIN)
}

pub fn compile_with_cast_and_asset_origin(
    course: &Value,
    registry: &Registry,
    cast: &StudioCast,
    asset_origin: &str,
) -> Result<CompiledCourse, CompileFailure> {
    let mut issues = validate(course, registry);
    let host = asset_host(asset_origin);
    if host.is_none() {
        issues.push(Issue::error(
            "asset_origin.invalid",
            "",
            "Use a canonical HTTPS origin or a local HTTP origin",
            Value::Null,
        ));
    }
    if issues.iter().any(|issue| issue.severity == Severity::Error) {
        return Err(refusal(course, issues));
    }
    // The lowerer uses the same word pattern as validation and reports the actual fallback.
    issues.retain(|issue| issue.code != "cue.word_missing");
    let mut report = CompileReport {
        warnings: issues,
        lessons: Vec::new(),
    };
    let document: CourseDocument =
        serde_json::from_value(course.clone()).expect("validated course");
    let host = host.expect("validated origin");
    let mut files = BTreeMap::new();
    let mut renderer = Renderer::new(registry, BoundCast::new(&document.cast, cast), asset_origin);

    for (lesson_index, lesson) in document.lessons.iter().enumerate() {
        if lesson.scenes.len() > MAX_SLIDES_PER_LESSON {
            return Err(refusal(
                course,
                vec![Issue::error(
                    "manifest.too_many_slides",
                    format!("/lessons/{lesson_index}/scenes"),
                    "Split the Lesson to fit the publication Slide limit",
                    json!({"maximum": MAX_SLIDES_PER_LESSON}),
                )],
            ));
        }
        let lock = document
            .effective_lock(lesson_index as u32 + 1)
            .expect("validated lock");
        let mut slides = Vec::new();
        for (scene_index, scene) in lesson.scenes.iter().enumerate() {
            let path = format!("/lessons/{lesson_index}/scenes/{scene_index}");
            let narration = scene
                .script
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            if narration.len() > MAX_NARRATION_BYTES {
                return Err(refusal(
                    course,
                    vec![Issue::error(
                        "manifest.narration_too_long",
                        format!("{path}/script"),
                        "Shorten the narration to fit the publication manifest byte limit",
                        json!({"maximum_bytes": MAX_NARRATION_BYTES}),
                    )],
                ));
            }
            if !scene.sfx.is_empty() {
                report.warnings.push(Issue::warning(
                    "sfx.playback_pending",
                    format!("{path}/sfx"),
                    "The player cannot play sound effects yet, so this Slide is silent",
                    Value::Null,
                ));
            }
            let duration = timeline::duration(scene, registry, lock);
            let mut steps = timeline::authored(scene, registry, &path, &mut report.warnings);
            let rendered = renderer
                .render(scene, lock, &path, duration, &mut steps)
                .map_err(|issue| refusal(course, vec![issue]))?;
            let mut html = rendered.html;
            let timeline = serde_json::to_value(steps).expect("timeline JSON");
            engine_core::lessontest::timeline::steps(&json!({
                "html": html, "narration": narration, "timeline": timeline, "duration_ms": duration,
            }))
            .map_err(|error| {
                refusal(
                    course,
                    vec![Issue::error(
                        "timeline.invalid",
                        format!("{path}/timeline"),
                        &error.to_string(),
                        Value::Null,
                    )],
                )
            })?;
            // KR-1 checks the generated markup while it is still script-free. The only
            // executable bytes added by Studio are the compiler's own bundled practice runtime.
            if rendered.has_practice {
                let end = html.rfind("</body>").expect("rendered document body");
                html.insert_str(end, &format!("<script>{}</script>", practice::SCRIPT));
            }
            engine_core::slide::validate_compiled(&html, &[&host]).map_err(|message| {
                refusal(
                    course,
                    vec![Issue::error("slide.invalid", &path, message, Value::Null)],
                )
            })?;
            let hash = sha256(html.as_bytes());
            files.insert(
                format!("lessons/studio/html/{hash}.html"),
                html.into_bytes(),
            );
            let mut asset_sha256 = BTreeMap::new();
            for (key, bytes) in rendered.assets {
                asset_sha256.insert(format!("{asset_origin}/{key}"), sha256(bytes));
                files.entry(key).or_insert_with(|| bytes.to_vec());
            }
            let assets: Vec<_> = asset_sha256.keys().collect();
            let checkpoints: Vec<_> = scene
                .checkpoint
                .iter()
                .map(|id| json!({"id": id, "at_ms": duration}))
                .collect();
            slides.push(json!({
                "slide_id": scene.id, "duration_ms": duration, "html_sha256": hash,
                "html_url": format!("/v1/lessons/{}/slides/{}", lesson.id, scene.id),
                "assets": assets, "asset_sha256": asset_sha256, "checkpoints": checkpoints,
                "narration_status": "disabled", "narration_text": narration, "timeline": timeline,
            }));
        }
        let title = lesson
            .scenes
            .iter()
            .flat_map(|scene| &scene.elements)
            .find_map(|element| match element {
                Element::Text {
                    role: TextRole::Title,
                    text,
                    ..
                } => Some(text.as_str()),
                _ => None,
            })
            .unwrap_or(&lesson.id);
        let manifest = json!({
            "lesson_id": lesson.id, "course_id": document.id, "title": title,
            "version": document.version, "asset_origin": asset_origin, "slides": slides,
        });
        let manifest_bytes = json_bytes(&manifest);
        let manifest_key = format!("lessons/studio/manifests/{}.json", sha256(&manifest_bytes));
        files.insert(
            format!("lessons/{}/manifest.json", lesson.id),
            manifest_bytes.clone(),
        );
        files.insert(manifest_key.clone(), manifest_bytes);
        let elements = || lesson.scenes.iter().flat_map(|scene| &scene.elements);
        report.lessons.push(CompiledLesson {
            course_id: document.id.clone(),
            lesson_id: lesson.id.clone(),
            scene_count: lesson.scenes.len(),
            schema_version: 1,
            registry_version: document.registry,
            manifest_key,
            widgets: elements()
                .filter(|element| element.practice().is_some())
                .count(),
            dialogues: elements()
                .filter(|element| matches!(element, Element::Dialogue { .. }))
                .count(),
            callbacks: lesson
                .scenes
                .iter()
                .filter(|scene| document.running_joke.is_some() && scene.running_joke_callback)
                .count(),
        });
    }
    sort_issues(&mut report.warnings);
    files.insert("compile-report.json".into(), json_bytes(&report));
    Ok(CompiledCourse { files, report })
}

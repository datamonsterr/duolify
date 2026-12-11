use std::{
    collections::VecDeque,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use engine_core::{
    Completion, CompletionStream, LlmProvider, ProviderRouter, Route, ToolTurn, credits::Attempt,
};
use engine_studio::{
    AuthoringBrief, AuthoringBudget, CompiledCourse, CourseDocument, Element, Registry, Severity,
    author_lesson, callback, interactive,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{process::Command, sync::OnceCell, time::timeout};

pub const TASKS: [&str; 2] = ["studio_build", "studio_selfcorrect"];

#[derive(serde::Serialize)]
struct RenderCheck {
    passed: Option<bool>,
    note: Option<&'static str>,
    issues: Vec<Value>,
}

impl RenderCheck {
    fn skipped(note: &'static str) -> Self {
        Self {
            passed: None,
            note: Some(note),
            issues: Vec::new(),
        }
    }

    async fn run(live: bool, model_built: bool, bundle: &CompiledCourse, lesson: &str) -> Self {
        if !live {
            return Self::skipped("Skipped in offline eval");
        }
        if !model_built {
            return Self::skipped("Skipped for layout fallback");
        }
        static CHROMIUM_AVAILABLE: OnceCell<bool> = OnceCell::const_new();
        if !*CHROMIUM_AVAILABLE
            .get_or_init(|| async {
                timeout(
                    Duration::from_secs(20),
                    render_command().arg("--probe").output(),
                )
                .await
                .is_ok_and(|result| result.is_ok_and(|output| output.status.success()))
            })
            .await
        {
            return Self::skipped("Skipped because Chromium is unavailable");
        }

        match check_lesson(bundle, lesson).await {
            Ok(issues) => Self {
                passed: Some(issues.is_empty()),
                note: None,
                issues,
            },
            Err(_) => Self {
                passed: Some(false),
                note: Some("Player render check could not complete"),
                issues: Vec::new(),
            },
        }
    }
}

fn render_command() -> Command {
    let mut command = Command::new("mise");
    command
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.."))
        .args(["run", "studio:render-check", "--"])
        .kill_on_drop(true);
    command
}

async fn check_lesson(bundle: &CompiledCourse, lesson: &str) -> Result<Vec<Value>> {
    let directory = tempfile::tempdir()?;
    let output = directory.path().join("bundle");
    bundle.write_to(&output)?;
    let result = timeout(
        Duration::from_secs(120),
        render_command()
            .arg(output)
            .args(["--lesson", lesson])
            .output(),
    )
    .await??;
    anyhow::ensure!(
        matches!(result.status.code(), Some(0 | 1)),
        "player render check failed to run"
    );
    let mut report: Value = serde_json::from_slice(&result.stdout)?;
    let issues: Vec<Value> = serde_json::from_value(report["issues"].take())?;
    anyhow::ensure!(
        result.status.success() == issues.is_empty(),
        "invalid player render check status"
    );
    Ok(issues)
}

pub async fn evaluate(
    task: &str,
    input: &Value,
    router: &ProviderRouter,
    live: bool,
    prices: &crate::runner::PriceTable,
) -> Result<crate::live::Live> {
    let registry = Registry::bundled()?;
    let route = router
        .models
        .tasks
        .get("studio_build")
        .context("missing Studio model route")?
        .primary_route();
    let brief = input["brief"].as_str().context("Studio eval brief")?;
    let example = input["example"]
        .as_str()
        .unwrap_or("The pocket notebook requests a footnote");
    let key_point = input["key_point"].as_str().unwrap_or(brief);
    let mut previous = None;
    let mut attempts = Vec::new();
    let mut lessons = Vec::new();
    for number in 1..=2 {
        let brief = AuthoringBrief {
            course_id: "studio-eval".into(),
            lesson_id: format!("lesson-{number}"),
            title: input["title"].as_str().unwrap_or("Try the key idea").into(),
            context: brief.into(),
            key_points: vec![key_point.into()],
            scene_count: 4,
            previous,
            ..AuthoringBrief::default()
        };
        let forced_error = task == "studio_selfcorrect" && number == 2;
        let recorded = Script::new(&brief, example, forced_error);
        let inject = InjectError {
            provider: router.primary.as_ref(),
            active: Mutex::new(forced_error),
        };
        let provider: &dyn LlmProvider = if live { &inject } else { &recorded };
        let start = Instant::now();
        let built = author_lesson(
            provider,
            &route,
            registry,
            &brief,
            AuthoringBudget::default(),
        )
        .await?;
        let time = start.elapsed().as_millis() as u64;
        let report = built
            .compiled
            .report
            .lessons
            .last()
            .context("compiled Studio Lesson")?;
        let doc = serde_json::to_value(&built.document)?;
        let issues = engine_studio::validate(&doc, registry);
        let schemas = engine_studio::course_schema_validator().is_valid(&doc);
        let compiled = !report.manifest_key.is_empty()
            && built.compiled.files.contains_key(&report.manifest_key);
        let render = RenderCheck::run(
            live,
            compiled && !built.fallback_used,
            &built.compiled,
            &report.lesson_id,
        )
        .await;
        let fun = fun_checks(&built.document, !built.fallback_used);
        let cost_usd: f64 = built
            .usage
            .iter()
            .filter(|usage| !usage.provider.is_empty())
            .map(|usage| prices.cost_usd(usage))
            .sum();
        let text_and_exam = built
            .document
            .lessons
            .iter()
            .enumerate()
            .all(|(i, lesson)| engine_studio::authoring_text_lints(lesson, i).is_empty())
            && !issues.iter().any(|issue| {
                issue.code.starts_with("text.") || issue.code == "exam.content_in_scene"
            });
        lessons.push(json!({
            "schema_valid_first_pass": schemas && built.valid_first_pass,
            "schema_valid_after_self_correct": schemas && !built.fallback_used,
            "document_valid":schemas && !issues.iter().any(|issue| issue.severity == Severity::Error),
            "compiled":compiled,
            "render_check":render.passed,
            "render_check_note":render.note,
            "render_issues":render.issues,
            "text_caps_and_no_exam":text_and_exam,
            "fun":fun.passed(),
            "interaction_pacing":fun.interaction_pacing,
            "dialogue":fun.dialogue,
            "callback":fun.callback,
            "cast_roles":fun.cast_roles,
            "recovered": built.self_corrections > 0 && !built.fallback_used,
            "tool_calls":built.tool_calls,
            "model_turns":built.usage.len(),
            "model_turn_ms":built.model_turn_ms,
            "input_tokens":built.usage.iter().map(|usage| u64::from(usage.input_tokens) + u64::from(usage.cache_read_tokens) + u64::from(usage.cache_write_tokens)).sum::<u64>(),
            "output_tokens":built.usage.iter().map(|usage| u64::from(usage.output_tokens)).sum::<u64>(),
            "duration_ms":time,
            "cost_usd":cost_usd,
            "fallback":built.fallback_used,
            "stop_reason":built.stop_reason,
            "last_tool_errors":built.last_tool_errors,
            "provider_reason":built.provider_reason,
        }));
        let offset = attempts.len();
        attempts.extend(
            built
                .usage
                .into_iter()
                .zip(built.model_turn_ms)
                .filter(|(usage, _)| !usage.provider.is_empty())
                .enumerate()
                .map(|(i, (usage, latency_ms))| Attempt {
                    provider: usage.provider,
                    model: usage.model,
                    input_tokens: usage.input_tokens,
                    output_tokens: usage.output_tokens,
                    cache_read_tokens: usage.cache_read_tokens,
                    cache_write_tokens: usage.cache_write_tokens,
                    latency_ms,
                    attempt: (offset + i + 1) as u32,
                    fallback_used: built.fallback_used,
                    delivered: !built.fallback_used,
                    usage_unavailable: usage.usage_unavailable,
                    transport: usage.transport,
                    ..Attempt::default()
                }),
        );
        previous = Some(built.document);
    }
    let both = |key: &str| lessons.iter().all(|lesson| lesson[key] == true);
    let render_checks: Vec<_> = lessons
        .iter()
        .filter_map(|lesson| lesson["render_check"].as_bool())
        .collect();
    let render_check =
        (!render_checks.is_empty()).then(|| render_checks.iter().all(|&passed| passed));
    let text = json!({
        "schema_valid_after_self_correct":both("schema_valid_after_self_correct"),
        "document_valid":both("document_valid"), "compiled":both("compiled"),
        "text_caps_and_no_exam":both("text_caps_and_no_exam"),
        "render_check":render_check,
        "fun":both("fun"), "recovered":lessons[1]["recovered"],
        "lessons":lessons, "document":previous,
    })
    .to_string();
    Ok(crate::live::Live {
        text,
        attempts,
        completion: None,
    })
}

struct FunChecks {
    interaction_pacing: bool,
    dialogue: bool,
    callback: Option<bool>,
    cast_roles: bool,
    staging_free: bool,
}

impl FunChecks {
    fn passed(&self) -> bool {
        self.interaction_pacing
            && self.dialogue
            && self.callback.unwrap_or(true)
            && self.cast_roles
            && self.staging_free
    }
}

fn fun_checks(document: &CourseDocument, authored: bool) -> FunChecks {
    let scenes = &document.lessons.last().expect("built Lesson").scenes;
    let mut gap = 0;
    let pacing = scenes.iter().all(|scene| {
        gap = if interactive(scene) { 0 } else { gap + 1 };
        gap < 3
    }) && scenes.iter().any(interactive);
    let dialogue = scenes
        .iter()
        .flat_map(|scene| &scene.elements)
        .any(|element| matches!(element, Element::Dialogue { .. }));
    let role = |s: &str| matches!(s, "host" | "sidekick" | "guest");
    let cast = scenes.iter().all(|scene| {
        scene.cast.iter().all(|s| role(s))
            && scene.elements.iter().all(|element| match element {
                Element::Dialogue { bubbles, .. } => {
                    bubbles.iter().all(|bubble| role(&bubble.speaker))
                }
                Element::Character { member, .. } => role(member),
                _ => true,
            })
    });
    let staging_free = scenes.iter().all(|scene| {
        let chart = scene
            .elements
            .iter()
            .any(|element| matches!(element, Element::Chart { .. }));
        let diagram = scene
            .elements
            .iter()
            .any(|element| matches!(element, Element::Diagram { .. }));
        scene.elements.iter().all(|element| match element {
            Element::Text { text, .. } => {
                let lower = text.to_lowercase();
                ![
                    "the narrator",
                    "the host",
                    "the slide",
                    "this slide",
                    "the scene",
                    "this visual",
                    "walks through",
                    "we will see",
                    "veremos",
                    "la diapositiva",
                    "el narrador",
                    "người dẫn",
                    "trang chiếu này",
                    "chúng ta sẽ thấy",
                ]
                .iter()
                .any(|phrase| lower.contains(phrase))
                    && (!(["chart", "graph", "scatter", "gráfico", "biểu đồ"]
                        .iter()
                        .any(|word| lower.contains(word))
                        && !chart)
                        && !(["diagram", "diagrama", "sơ đồ"]
                            .iter()
                            .any(|word| lower.contains(word))
                            && !diagram))
            }
            _ => true,
        })
    });
    FunChecks {
        interaction_pacing: authored && pacing,
        dialogue: authored && dialogue,
        callback: (document.lessons.len() > 1).then(|| {
            authored
                && scenes
                    .iter()
                    .any(|scene| callback(scene, document.running_joke.as_deref()))
        }),
        cast_roles: authored && cast,
        staging_free: authored && staging_free,
    }
}

struct Script(Mutex<VecDeque<Value>>);

impl Script {
    fn new(brief: &AuthoringBrief, example: &str, fault: bool) -> Self {
        let mut start = vec![("lesson_add", json!({}))];
        if brief.previous.is_none() {
            start.insert(0, ("course_style", json!({"running_joke":example})));
        }
        let mut batches = vec![start];
        if fault {
            batches.push(vec![(
                "scene_write",
                json!({"scene":1,"title":"Repair me","layout":"layout:unknown@1"}),
            )]);
        }
        let topic = &brief.key_points[0];
        let body: String = topic.chars().take(104).collect();
        batches.push(vec![
            ("scene_write",json!({"scene":1,"key_point":1,"title":brief.title,"callback":true,"elements":[
                {"kind":"dialogue","region":"main","bubbles":[
                {"speaker":"host","pose":"talk","line":example},
                {"speaker":"sidekick","pose":"shrug","line":"It brought a clipboard and everything."}
            ]}]})),
            ("scene_write",json!({"scene":2,"title":"Try it","elements":[
                {"kind":"tap_reveal","region":"main","cards":[
                {"front":"Recall the key idea","back":body}
            ]}]})),
        ]);
        batches.push(vec![
            (
                "scene_write",
                json!({"scene":3,"title":"Use it again","body":body}),
            ),
            (
                "scene_write",
                json!({"scene":4,"title":"Say it back","elements":[
                    {"kind":"tap_reveal","region":"main","cards":[
                    {"front":"What would you tell a friend?","back":body}
                ]}]}),
            ),
        ]);
        batches.push(vec![("finish", json!({}))]);
        let script = batches.into_iter().enumerate().map(|(turn, batch)| {
            let calls: Vec<_> = batch.into_iter().enumerate().map(|(i, (name, args))| json!({
                "id":format!("offline-{turn}-{i}"),"type":"function","function":{"name":name,"arguments":args.to_string()}
            })).collect();
            json!({"role":"assistant","tool_calls":calls})
        }).collect();
        Self(Mutex::new(script))
    }
}

fn tool_message(call: Value) -> Value {
    json!({"role":"assistant","tool_calls":[call]})
}

struct InjectError<'a> {
    provider: &'a dyn LlmProvider,
    active: Mutex<bool>,
}

#[async_trait::async_trait]
impl LlmProvider for Script {
    fn name(&self) -> &'static str {
        "mock"
    }

    async fn complete(&self, _: &str, _: &str) -> Result<Completion> {
        anyhow::bail!("expected Studio tools")
    }
    async fn stream(&self, _: &str, _: &str) -> Result<CompletionStream> {
        anyhow::bail!("expected Studio tools")
    }

    async fn complete_tools(
        &self,
        _: &Route,
        _: &[Value],
        _: &[Value],
        _: u32,
    ) -> Result<ToolTurn> {
        Ok(ToolTurn {
            message: self
                .0
                .lock()
                .unwrap()
                .pop_front()
                .context("script ended before finish")?,
            usage: Completion::default(),
            finish_reason: Some(engine_core::ToolFinishReason::ToolCalls),
        })
    }
}

#[async_trait::async_trait]
impl LlmProvider for InjectError<'_> {
    fn name(&self) -> &'static str {
        self.provider.name()
    }

    async fn complete(&self, _: &str, _: &str) -> Result<Completion> {
        anyhow::bail!("expected Studio tools")
    }
    async fn stream(&self, _: &str, _: &str) -> Result<CompletionStream> {
        anyhow::bail!("expected Studio tools")
    }

    async fn complete_tools(
        &self,
        route: &Route,
        messages: &[Value],
        tools: &[Value],
        max: u32,
    ) -> Result<ToolTurn> {
        if std::mem::take(&mut *self.active.lock().unwrap()) {
            return Ok(ToolTurn {
                message: tool_message(json!({"id":"eval-invalid-preset","type":"function",
                    "function":{"name":"scene_write","arguments":"{\"scene\":1,\"title\":\"Try it\",\"layout\":\"invalid-layout\"}"}})),
                usage: Completion::default(),
                finish_reason: Some(engine_core::ToolFinishReason::ToolCalls),
            });
        }
        self.provider
            .complete_tools(route, messages, tools, max)
            .await
    }
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct Gates {
    pub minimum_cases: usize,
    pub schema_valid_first_pass: f64,
    pub schema_valid_after_self_correct: f64,
    pub fun_after_self_correct: f64,
    pub recovery_rate: f64,
    pub tool_calls_p95: usize,
    pub latency_p50_ms: u64,
    pub max_usd_per_lesson: f64,
}

pub fn gates<'a>(gates: &Gates, rows: impl Iterator<Item = (&'a str, &'a str)>) -> Vec<String> {
    let mut first = Vec::new();
    let mut repaired = Vec::new();
    let mut fun = Vec::new();
    let mut recovered = Vec::new();
    let mut calls = Vec::new();
    let mut latency = Vec::new();
    let mut max_cost: f64 = 0.0;
    for (task, text) in rows.filter(|(task, _)| TASKS.contains(task)) {
        let row: Value = serde_json::from_str(text).unwrap_or_default();
        if task == "studio_build" {
            fun.push(row["fun"] == true);
        } else {
            recovered.push(row["recovered"] == true);
        }
        repaired.push(row["schema_valid_after_self_correct"] == true);
        let lessons = row["lessons"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        if task == "studio_build" {
            first.push(
                !lessons.is_empty()
                    && lessons
                        .iter()
                        .all(|lesson| lesson["schema_valid_first_pass"] == true),
            );
        }
        if let Some(lesson) = lessons.first() {
            latency.push(lesson["duration_ms"].as_u64().unwrap_or(u64::MAX));
        }
        for lesson in lessons {
            calls.push(lesson["tool_calls"].as_u64().unwrap_or(u64::MAX));
            max_cost = max_cost.max(lesson["cost_usd"].as_f64().unwrap_or(f64::INFINITY));
        }
    }
    if repaired.is_empty() {
        return Vec::new();
    }
    let mut errors = Vec::new();
    if first.len() < gates.minimum_cases || recovered.len() < gates.minimum_cases {
        errors.push(format!(
            "Studio golden coverage: {} build and {} repair rows; each needs {}",
            first.len(),
            recovered.len(),
            gates.minimum_cases
        ));
    }
    for (name, values, minimum) in [
        (
            "schema-valid first pass",
            first,
            gates.schema_valid_first_pass,
        ),
        (
            "schema-valid after self-correct",
            repaired,
            gates.schema_valid_after_self_correct,
        ),
        (
            "fun checks after self-correct",
            fun,
            gates.fun_after_self_correct,
        ),
        ("tool-error recovery", recovered, gates.recovery_rate),
    ] {
        let score =
            values.iter().filter(|value| **value).count() as f64 / values.len().max(1) as f64;
        if score < minimum {
            errors.push(format!("Studio {name}: {score:.3} below {minimum:.3}"));
        }
    }
    calls.sort_unstable();
    latency.sort_unstable();
    if let Some(p95) = calls
        .len()
        .checked_mul(95)
        .and_then(|n| n.div_ceil(100).checked_sub(1))
        .map(|i| calls[i])
        && p95 > gates.tool_calls_p95 as u64
    {
        errors.push(format!(
            "Studio tool calls p95: {p95} exceeds {}",
            gates.tool_calls_p95
        ));
    }
    if let Some(p50) = latency.len().div_ceil(2).checked_sub(1).map(|i| latency[i])
        && p50 > gates.latency_p50_ms
    {
        errors.push(format!(
            "Studio first playable latency p50: {p50}ms exceeds {}ms",
            gates.latency_p50_ms
        ));
    }
    if max_cost > gates.max_usd_per_lesson {
        errors.push(format!(
            "Studio USD per Lesson: {max_cost:.4} exceeds {:.4}",
            gates.max_usd_per_lesson
        ));
    }
    errors
}

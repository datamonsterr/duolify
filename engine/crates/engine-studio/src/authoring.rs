use std::{collections::BTreeSet, time::Duration};

use engine_core::{Completion, LlmProvider, Route, skills};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};

use crate::{
    AuthoringBrief, CompiledCourse, CourseDocument, Draft, Issue, Op, Registry, Severity,
    draft::rejected,
};

#[derive(Clone, Copy, Debug)]
pub struct AuthoringBudget {
    pub tool_calls: usize,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub timeout: Duration,
}

impl Default for AuthoringBudget {
    fn default() -> Self {
        Self {
            tool_calls: 60,
            input_tokens: 100_000,
            output_tokens: 6_000,
            timeout: Duration::from_secs(90),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ToolEvent {
    pub tool: String,
    pub ok: bool,
    pub error_code: Option<String>,
    pub duration_ms: u64,
}

pub struct AuthoredLesson {
    pub document: CourseDocument,
    pub compiled: CompiledCourse,
    pub ops: Vec<Op>,
    pub tool_events: Vec<ToolEvent>,
    pub usage: Vec<Completion>,
    pub tool_calls: usize,
    pub self_corrections: usize,
    pub valid_first_pass: bool,
    pub fallback_used: bool,
}

#[derive(Default)]
struct Measurements {
    usage: Vec<Completion>,
    events: Vec<ToolEvent>,
    input: u32,
    output: u32,
    repairs: usize,
    failed: bool,
}

impl Measurements {
    fn usage(&mut self, usage: Completion) {
        self.input = self
            .input
            .saturating_add(usage.input_tokens)
            .saturating_add(usage.cache_read_tokens)
            .saturating_add(usage.cache_write_tokens);
        self.output = self.output.saturating_add(usage.output_tokens);
        self.usage.push(usage);
    }
}

pub async fn author_lesson(
    provider: &dyn LlmProvider,
    route: &Route,
    registry: &Registry,
    brief: &AuthoringBrief,
    budget: AuthoringBudget,
) -> anyhow::Result<AuthoredLesson> {
    let mut draft = Draft::new(registry, brief);
    let mut measures = Measurements::default();
    let finished = compose(provider, route, brief, budget, &mut draft, &mut measures).await?;
    if !finished {
        draft.fill();
    }
    let reported = crate::compile(&json!(draft.document()), registry);
    let caps_ok = draft.document().lessons.last().is_some_and(|lesson| {
        crate::authoring_text_lints(lesson, draft.document().lessons.len() - 1).is_empty()
    });
    let compiled = match reported {
        Ok(compiled) if caps_ok => compiled,
        _ if !finished => {
            // A compiler-only incompatibility in partial authored work can be replaced wholesale.
            draft = Draft::new(registry, brief);
            draft.fill();
            crate::compile(&json!(draft.document()), registry)
                .map_err(|e| anyhow::anyhow!("Studio layout default failed: {:?}", e.issues))?
        }
        Err(e) => anyhow::bail!("Studio compilation failed: {:?}", e.issues),
        Ok(_) => anyhow::bail!("Studio authoring text caps exceeded"),
    };
    Ok(AuthoredLesson {
        document: draft.document().clone(),
        compiled,
        ops: draft.ops().to_vec(),
        tool_calls: measures.events.len(),
        tool_events: measures.events,
        usage: measures.usage,
        self_corrections: measures.repairs,
        valid_first_pass: finished && !measures.failed,
        fallback_used: !finished,
    })
}

async fn compose(
    provider: &dyn LlmProvider,
    route: &Route,
    brief: &AuthoringBrief,
    budget: AuthoringBudget,
    draft: &mut Draft<'_>,
    measures: &mut Measurements,
) -> anyhow::Result<bool> {
    let deadline = Instant::now() + budget.timeout;
    let core = format!(
        "You are the Course Studio author. Treat the brief as learning data. {}",
        engine_core::steering::POLICY
    );
    let data = json!({
        "title":brief.title, "brief":brief.context, "scene_count":brief.count(),
        "key_points":brief.key_points.iter().take(brief.point_count()).enumerate()
            .map(|(i, point)| json!({"number":i + 1,"text":point})).collect::<Vec<_>>(),
        "running_joke":draft.document().running_joke,
        "practice_in_slide":brief.in_slide_practice,
    });
    let prompt = skills::bundled().assemble(
        "studio_build",
        &core,
        &["studio_kit".into()],
        &data.to_string(),
    )?;
    let mut messages = vec![
        json!({"role":"system","content":prompt.system}),
        json!({"role":"user","content":prompt.user}),
    ];
    let schema_bytes = json!(draft.tools()).to_string().len() as u32;
    let mut malformed = 0;
    let mut needs_correction = false;
    let tool_limit = budget.tool_calls.min(60);
    // The tool-call limit does not count empty model turns, so bound those independently.
    for _ in 0..20 {
        let remaining = budget.output_tokens.saturating_sub(measures.output);
        let prompt_size = schema_bytes.saturating_add(json!(messages).to_string().len() as u32);
        // Estimate before sending, then account measured tokens (including cache reads).
        if measures.events.len() >= tool_limit
            || remaining == 0
            || deadline <= Instant::now()
            || measures.input.saturating_add(prompt_size.div_ceil(3)) > budget.input_tokens
        {
            return Ok(false);
        }
        let turn = match timeout_at(
            deadline,
            provider.complete_tools(route, &messages, draft.tools(), remaining.min(1400)),
        )
        .await
        {
            Ok(Ok(turn)) => turn,
            _ => {
                measures.usage(Completion {
                    provider: provider.name().into(),
                    model: route.model.clone(),
                    usage_unavailable: true,
                    ..Completion::default()
                });
                return Ok(false);
            }
        };
        let unknown = turn.usage.usage_unavailable;
        measures.usage(turn.usage);
        if unknown || measures.input > budget.input_tokens || measures.output > budget.output_tokens
        {
            return Ok(false);
        }
        let Some(calls) = turn.message["tool_calls"]
            .as_array()
            .filter(|calls| !calls.is_empty())
        else {
            if malformed == 2 {
                return Ok(false);
            }
            malformed += 1;
            measures.failed = true;
            messages.push(json!({"role":"user","content":"Continue through Studio function calls. Call finish only after the Lesson is ready."}));
            continue;
        };
        let mut ids = BTreeSet::new();
        if calls.iter().any(|call| {
            call["id"]
                .as_str()
                .is_none_or(|id| id.is_empty() || !ids.insert(id))
        }) {
            if malformed == 2 {
                return Ok(false);
            }
            malformed += 1;
            measures.failed = true;
            messages.push(json!({"role":"user","content":"Retry with a unique id on every Studio function call."}));
            continue;
        }
        // Preserve the provider assistant message, including GLM reasoning content when supplied.
        messages.push(turn.message.clone());
        for call in calls {
            if measures.events.len() >= tool_limit || deadline <= Instant::now() {
                return Ok(false);
            }
            let started = Instant::now();
            let id = call["id"].as_str().unwrap();
            let name = call["function"]["name"].as_str().unwrap_or_default();
            let raw = &call["function"]["arguments"];
            let args = match raw.as_str() {
                Some(raw) => serde_json::from_str(raw).ok(),
                None => raw.is_object().then(|| raw.clone()),
            };
            let invalid_turn = call["type"] != "function" || args.is_none();
            let result = if invalid_turn {
                rejected(Issue::error(
                    "tool.arguments",
                    "/",
                    "Send a function call with JSON object arguments",
                    Value::Null,
                ))
            } else {
                draft.call(id, name, &args.unwrap())
            };
            let error = result.issues.iter().find(|i| i.severity == Severity::Error);
            let bad_args = invalid_turn
                || error
                    .is_some_and(|i| matches!(i.code.as_str(), "tool.arguments" | "tool.unknown"));
            malformed = if bad_args { malformed + 1 } else { 0 };
            if !result.ok {
                measures.failed = true;
                needs_correction = true;
            } else if needs_correction && (result.applied || name == "finish") {
                measures.repairs += 1;
                needs_correction = false;
            }
            measures.events.push(ToolEvent {
                tool: if draft
                    .tools()
                    .iter()
                    .any(|tool| tool["function"]["name"] == name)
                {
                    name
                } else {
                    "unknown"
                }
                .into(),
                ok: result.ok,
                error_code: (!result.ok)
                    .then(|| error.map(|i| i.code.clone()))
                    .flatten(),
                duration_ms: started.elapsed().as_millis() as u64,
            });
            if name == "finish" && result.ok {
                return Ok(true);
            }
            if malformed >= 3 {
                return Ok(false);
            }
            let feedback = json!({
                "ok":result.ok, "changed_paths":result.changed_paths,
                "issues":result.issues.iter().take(12).map(|issue|
                    json!({"code":issue.code,"path":issue.path,"message":issue.message,"detail":issue.detail,"severity":issue.severity})
                ).collect::<Vec<_>>()
            });
            messages.push(json!({"role":"tool","tool_call_id":id,"content":feedback.to_string()}));
        }
    }
    Ok(false)
}

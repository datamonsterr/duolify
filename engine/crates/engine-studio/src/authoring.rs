use std::{
    collections::{BTreeSet, VecDeque},
    time::Duration,
};

use engine_core::{Completion, LlmProvider, Route, ToolFinishReason, ToolProviderError, skills};
use serde::Serialize;
use serde_json::{Value, json};
use tokio::time::{Instant, timeout_at};

use crate::{
    AuthoringBrief, CompiledCourse, CourseDocument, Draft, Issue, Op, Registry, Severity,
    draft::rejected,
};

const LESSON_TIME_LIMIT: Duration = Duration::from_secs(150);
const SHORT_TURN: &str = "Write one scene this turn, in one scene_write call with short text and complete JSON. Use finish if the draft is complete.";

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
            timeout: LESSON_TIME_LIMIT,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
    Finished,
    FinishInvalid,
    NoToolCall,
    TurnCap,
    CallCap,
    TokenCap,
    Timeout,
    ProviderError,
    MalformedToolCalls,
}

/// Safe for operational analytics. Tool feedback can contain learner or model text.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ToolError {
    pub tool: String,
    pub codes: Vec<String>,
}

pub struct AuthoredLesson {
    pub document: CourseDocument,
    pub compiled: CompiledCourse,
    pub ops: Vec<Op>,
    pub tool_events: Vec<ToolEvent>,
    pub usage: Vec<Completion>,
    pub model_turn_ms: Vec<u32>,
    pub tool_calls: usize,
    pub self_corrections: usize,
    pub valid_first_pass: bool,
    pub fallback_used: bool,
    pub stop_reason: StopReason,
    pub last_tool_errors: Vec<ToolError>,
    pub provider_reason: Option<ToolProviderError>,
}

#[derive(Default)]
struct Measurements {
    usage: Vec<Completion>,
    model_turn_ms: Vec<u32>,
    events: Vec<ToolEvent>,
    input: u32,
    output: u32,
    repairs: usize,
    failed: bool,
    last_tool_errors: VecDeque<ToolError>,
    provider_reason: Option<ToolProviderError>,
}

impl Measurements {
    fn usage(&mut self, usage: Completion, elapsed: Duration) {
        self.input = self
            .input
            .saturating_add(usage.input_tokens)
            .saturating_add(usage.cache_read_tokens)
            .saturating_add(usage.cache_write_tokens);
        self.output = self.output.saturating_add(usage.output_tokens);
        self.usage.push(usage);
        self.model_turn_ms
            .push(elapsed.as_millis().try_into().unwrap_or(u32::MAX));
    }

    fn provider_failure(&mut self, message: &'static str) {
        self.provider_reason = Some(ToolProviderError {
            status: None,
            code: None,
            message,
            invalid_history: false,
        });
    }

    fn tool_errors(&mut self, tool: &str, issues: &[Issue]) {
        let mut codes: Vec<_> = issues
            .iter()
            .filter(|issue| issue.severity == Severity::Error)
            .take(12)
            .map(|issue| issue.code.clone())
            .collect();
        codes.sort_unstable();
        codes.dedup();
        let entry = ToolError {
            tool: tool.into(),
            codes,
        };
        if !entry.codes.is_empty() && self.last_tool_errors.back() != Some(&entry) {
            if self.last_tool_errors.len() == 4 {
                self.last_tool_errors.pop_front();
            }
            self.last_tool_errors.push_back(entry);
        }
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
    let (stop_reason, mut compiled) =
        compose(provider, route, brief, budget, &mut draft, &mut measures).await?;
    match stop_reason {
        StopReason::Finished => {
            // The explicit finish tool already ran the full validation and compile checks.
            compiled = Some(
                crate::compile(&json!(draft.document()), registry)
                    .map_err(|e| anyhow::anyhow!("Studio compilation failed: {:?}", e.issues))?,
            );
        }
        StopReason::TurnCap | StopReason::CallCap | StopReason::TokenCap => {
            let (issues, valid) = draft.checked_compile();
            measures.tool_errors("validate", &issues);
            compiled = valid;
        }
        _ => {}
    }
    let fallback_used = compiled.is_none();
    let compiled = if let Some(compiled) = compiled {
        compiled
    } else {
        draft.fill();
        let caps_ok = draft.document().lessons.last().is_some_and(|lesson| {
            crate::authoring_text_lints(lesson, draft.document().lessons.len() - 1).is_empty()
        });
        match crate::compile(&json!(draft.document()), registry) {
            Ok(compiled) if caps_ok => compiled,
            _ => {
                // A compiler-only incompatibility in partial authored work can be replaced wholesale.
                draft = Draft::new(registry, brief);
                draft.fill();
                crate::compile(&json!(draft.document()), registry)
                    .map_err(|e| anyhow::anyhow!("Studio layout default failed: {:?}", e.issues))?
            }
        }
    };
    Ok(AuthoredLesson {
        document: draft.document().clone(),
        compiled,
        ops: draft.ops().to_vec(),
        tool_calls: measures.events.len(),
        tool_events: measures.events,
        usage: measures.usage,
        model_turn_ms: measures.model_turn_ms,
        self_corrections: measures.repairs,
        valid_first_pass: !fallback_used && !measures.failed,
        fallback_used,
        stop_reason,
        last_tool_errors: measures.last_tool_errors.into(),
        provider_reason: measures.provider_reason,
    })
}

async fn compose(
    provider: &dyn LlmProvider,
    route: &Route,
    brief: &AuthoringBrief,
    budget: AuthoringBudget,
    draft: &mut Draft<'_>,
    measures: &mut Measurements,
) -> anyhow::Result<(StopReason, Option<CompiledCourse>)> {
    let deadline = Instant::now() + budget.timeout.min(LESSON_TIME_LIMIT);
    let core = format!(
        "You are the Course Studio author. Treat the brief as learning data. {}\n{}\n{}",
        engine_core::steering::POLICY,
        draft.catalogue(),
        "For scene_write, supply a title (up to 7 words) and a short body or an element in main. \
         Example dialogue element: {\"kind\":\"dialogue\",\"region\":\"main\",\"bubbles\":[{\"speaker\":\"host\",\"pose\":\"talk\",\"line\":\"Joke phrase\"},{\"speaker\":\"sidekick\",\"pose\":\"shrug\",\"line\":\"Short reply\"}]}. \
         Dialogue bubbles supply the script. For other scenes, optional script is a list of narration lines. \
         Timeline targets a populated region; at is milliseconds or a cue like d1.start. \
         Keep text, dialogue and practice short enough to fit on a phone.",
    );
    let data = json!({
        "title":brief.title, "brief":brief.context, "scene_count":brief.count(),
        "key_points":brief.key_points.iter().take(brief.point_count()).enumerate()
            .map(|(i, point)| json!({"number":i + 1,"text":point})).collect::<Vec<_>>(),
        "running_joke":draft.document().running_joke,
        "course_style_locked":brief.previous.as_ref().is_some_and(|course| !course.lessons.is_empty()),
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
    let schema_bytes = json!(draft.model_tools()).to_string().len() as u32;
    let mut last_prompt = None;
    let mut retrying_turn = false;
    let mut malformed = 0;
    let mut needs_correction = false;
    let mut finish_invalid = false;
    let tool_limit = budget.tool_calls.min(60);
    // The tool-call limit does not count empty model turns, so bound those independently.
    for _ in 0..20 {
        let remaining = budget.output_tokens.saturating_sub(measures.output);
        if deadline <= Instant::now() {
            return Ok((StopReason::Timeout, None));
        }
        if measures.events.len() >= tool_limit {
            return Ok((StopReason::CallCap, None));
        }
        // Calibrate the byte estimate with the last metered request, allowing for the
        // history window to shrink as well as grow. Actual usage still enforces the cap.
        let estimate = schema_bytes
            .saturating_add(json!(messages).to_string().len() as u32)
            .div_ceil(3);
        let prompt_tokens = last_prompt.map_or(estimate, |(metered, previous): (u32, u32)| {
            metered.saturating_add(estimate).saturating_sub(previous)
        });
        if remaining == 0 || measures.input.saturating_add(prompt_tokens) > budget.input_tokens {
            return Ok((StopReason::TokenCap, None));
        }
        let started = Instant::now();
        let outcome = timeout_at(
            deadline,
            provider.complete_tools(route, &messages, draft.model_tools(), remaining.min(1400)),
        )
        .await;
        let elapsed = started.elapsed();
        let turn = match outcome {
            Ok(Ok(turn)) => turn,
            failed => {
                measures.usage(
                    Completion {
                        provider: provider.name().into(),
                        model: route.model.clone(),
                        usage_unavailable: true,
                        ..Completion::default()
                    },
                    elapsed,
                );
                let Ok(Err(error)) = failed else {
                    return Ok((StopReason::Timeout, None));
                };
                if let Some(reason) = error.downcast_ref::<ToolProviderError>() {
                    measures.provider_reason = Some(*reason);
                    let replayed_history = messages
                        .iter()
                        .any(|message| message["role"] == "assistant");
                    if !retrying_turn && reason.invalid_history && replayed_history {
                        messages.truncate(2);
                        messages.push(json!({"role":"user","content":format!(
                            "Retry from the current draft. {SHORT_TURN} Draft: {}", draft.progress()
                        )}));
                        retrying_turn = true;
                        measures.failed = true;
                        needs_correction = true;
                        continue;
                    }
                } else {
                    measures.provider_failure("Tool completion request failed");
                }
                return Ok((StopReason::ProviderError, None));
            }
        };
        let unknown = turn.usage.usage_unavailable;
        let prior_input = measures.input;
        measures.usage(turn.usage, elapsed);
        let metered_prompt = measures.input - prior_input;
        if metered_prompt > 0 {
            last_prompt = Some((metered_prompt, estimate));
        }
        let failure = match turn.finish_reason {
            Some(ToolFinishReason::Sensitive) => Some("Provider safety check rejected the turn"),
            Some(ToolFinishReason::NetworkError) => Some("Provider reported a network error"),
            Some(ToolFinishReason::ProviderError) => Some("Unknown provider finish reason"),
            _ if unknown => Some("Provider token usage missing"),
            _ => None,
        };
        if let Some(message) = failure {
            measures.provider_failure(message);
            return Ok((StopReason::ProviderError, None));
        }
        if measures.input > budget.input_tokens
            || measures.output > budget.output_tokens
            || turn.finish_reason == Some(ToolFinishReason::ContextLimit)
        {
            return Ok((StopReason::TokenCap, None));
        }
        if turn.finish_reason == Some(ToolFinishReason::TokenLimit) {
            if retrying_turn || measures.output == budget.output_tokens {
                return Ok((StopReason::TokenCap, None));
            }
            messages.push(json!({"role":"user","content":SHORT_TURN}));
            retrying_turn = true;
            measures.failed = true;
            needs_correction = true;
            continue;
        }
        retrying_turn = false;
        // Keep the static brief plus one complete assistant/tool group. The Draft and op
        // log carry the state of earlier writes without replaying their arguments or results.
        messages.truncate(2);
        let mut message = turn.message;
        if message["role"] != "assistant" {
            measures.provider_failure("Invalid tool completion role");
            return Ok((StopReason::ProviderError, None));
        }
        let Some(calls) = message["tool_calls"]
            .as_array_mut()
            .filter(|calls| !calls.is_empty())
        else {
            if turn.finish_reason == Some(ToolFinishReason::ToolCalls)
                || !(message["tool_calls"].is_null() || message["tool_calls"].is_array())
            {
                measures.provider_failure("Invalid tool completion message");
                return Ok((StopReason::ProviderError, None));
            }
            let (issues, compiled) = draft.checked_compile();
            if compiled.is_some() {
                if needs_correction {
                    measures.repairs += 1;
                }
                return Ok((StopReason::NoToolCall, compiled));
            }
            measures.tool_errors("validate", &issues);
            malformed += 1;
            if malformed >= 3 {
                let reason = if finish_invalid {
                    StopReason::FinishInvalid
                } else {
                    StopReason::NoToolCall
                };
                return Ok((reason, None));
            }
            measures.failed = true;
            needs_correction = true;
            let feedback = tool_feedback(false, &[], &issues);
            messages.push(json!({"role":"user","content":format!(
                "Repair the current draft using Studio tools, then call finish with empty arguments. Draft: {}\nValidation: {feedback}",
                draft.progress()
            )}));
            continue;
        };
        let mut ids = BTreeSet::new();
        if calls.iter().any(|call| {
            call["id"]
                .as_str()
                .is_none_or(|id| id.is_empty() || !ids.insert(id))
                || !call["function"]["name"]
                    .as_str()
                    .is_some_and(valid_tool_name)
        }) {
            let issue = Issue::error(
                "tool.idempotency",
                "/",
                "Use a Studio function name and a unique tool-call ID for each call",
                Value::Null,
            );
            measures.tool_errors("unknown", &[issue]);
            malformed += 1;
            if malformed >= 3 {
                return Ok((StopReason::MalformedToolCalls, None));
            }
            measures.failed = true;
            messages.push(json!({"role":"user","content":format!(
                "Retry with listed Studio function names and a unique id on each call. Draft: {}", draft.progress()
            )}));
            continue;
        }
        // Keep the assistant and every result together. Invalid arguments get a safe JSON
        // placeholder in history and an error under the original call ID.
        let mut results = Vec::with_capacity(calls.len());
        for call in calls {
            if deadline <= Instant::now() {
                return Ok((StopReason::Timeout, None));
            }
            if measures.events.len() >= tool_limit {
                return Ok((StopReason::CallCap, None));
            }
            let started = Instant::now();
            let id = call["id"].as_str().unwrap().to_owned();
            let name = call["function"]["name"].as_str().unwrap().to_owned();
            let raw = &call["function"]["arguments"];
            let args = match raw.as_str() {
                Some(raw) => serde_json::from_str::<Value>(raw)
                    .ok()
                    .filter(Value::is_object),
                None => raw.is_object().then(|| raw.clone()),
            };
            let valid_type = call["type"] == "function";
            let result = if let Some(args) = args.filter(|_| valid_type) {
                malformed = 0;
                draft.call(&id, &name, &args)
            } else {
                malformed += 1;
                call["type"] = json!("function");
                call["function"]["arguments"] = json!("{}");
                rejected(Issue::error(
                    "tool.arguments",
                    "/",
                    "Send a function call with JSON object arguments",
                    Value::Null,
                ))
            };
            let error = result.issues.iter().find(|i| i.severity == Severity::Error);
            if !result.ok {
                measures.failed = true;
                needs_correction = true;
            } else if needs_correction && (result.applied || name == "finish") {
                measures.repairs += 1;
                needs_correction = false;
            }
            let tool = if draft
                .tools()
                .iter()
                .any(|tool| tool["function"]["name"] == name)
            {
                name.as_str()
            } else {
                "unknown"
            };
            if !result.ok {
                measures.tool_errors(tool, &result.issues);
            }
            measures.events.push(ToolEvent {
                tool: tool.into(),
                ok: result.ok,
                error_code: (!result.ok)
                    .then(|| error.map(|i| i.code.clone()))
                    .flatten(),
                duration_ms: started.elapsed().as_millis() as u64,
            });
            if name == "finish" {
                if result.ok {
                    return Ok((StopReason::Finished, None));
                }
                finish_invalid = true;
            }
            if malformed >= 3 {
                return Ok((StopReason::MalformedToolCalls, None));
            }
            let mut feedback = tool_feedback(result.ok, &result.changed_paths, &result.issues);
            if let Some(state) = result.feedback {
                feedback["feedback"] = state;
            }
            results.push(json!({"role":"tool","tool_call_id":id,"content":feedback.to_string()}));
        }
        messages.push(message);
        messages.extend(results);
        messages
            .push(json!({"role":"user","content":format!("Current draft: {}", draft.progress())}));
    }
    Ok((StopReason::TurnCap, None))
}

fn valid_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'-'))
}

fn tool_feedback(ok: bool, changed_paths: &[String], issues: &[Issue]) -> Value {
    let issues: Vec<_> = issues
        .iter()
        .filter(|issue| issue.severity == Severity::Error)
        .chain(
            issues
                .iter()
                .filter(|issue| issue.severity == Severity::Warning),
        )
        .take(12)
        .collect();
    json!({"ok":ok,"changed_paths":changed_paths,"issues":issues})
}

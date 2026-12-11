//! Model routing and evaluation bounds.
use crate::{
    CompletionStream, ProviderRouter, StreamEvent,
    credits::{Attempt, Limits, Outcome, check_usage, validate_limits},
};
use anyhow::{Context, Result, bail};
use futures::StreamExt;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(test)]
mod gateway_tests;
#[cfg(test)]
mod repair_tests;
#[cfg(test)]
mod tests;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct AlertConfig {
    pub platform_daily_budget_usd: f64,
    pub daily_budget_alert_80_percent: bool,
    pub daily_budget_alert_100_percent: bool,
    pub learner_cost_increase_threshold: f64,
    pub cache_hit_rate_threshold: f64,
    pub paid_margin_threshold: f64,
    pub fallback_rate_threshold: f64,
    pub error_rate_threshold: f64,
}

impl Default for AlertConfig {
    fn default() -> Self {
        Self {
            platform_daily_budget_usd: 50.0,
            daily_budget_alert_80_percent: true,
            daily_budget_alert_100_percent: true,
            learner_cost_increase_threshold: 0.20,
            cache_hit_rate_threshold: 0.60,
            paid_margin_threshold: 0.70,
            fallback_rate_threshold: 0.15,
            error_rate_threshold: 0.05,
        }
    }
}

pub fn evaluate_platform_budget(actual_spent_usd: f64, cfg: &AlertConfig) -> (bool, bool) {
    let fire_80 = cfg.daily_budget_alert_80_percent
        && actual_spent_usd >= 0.80 * cfg.platform_daily_budget_usd;
    let fire_100 = cfg.daily_budget_alert_100_percent
        && actual_spent_usd >= 1.00 * cfg.platform_daily_budget_usd;
    (fire_80, fire_100)
}

pub fn evaluate_learner_cost_increase(prior_avg: f64, current_avg: f64, threshold: f64) -> bool {
    if prior_avg <= 0.0 {
        return false;
    }
    let growth = (current_avg - prior_avg) / prior_avg;
    growth >= threshold
}

pub fn evaluate_cache_hit_rate(cache_read_tokens: u64, total_tokens: u64, threshold: f64) -> bool {
    if total_tokens == 0 {
        return false;
    }
    let rate = (cache_read_tokens as f64) / (total_tokens as f64);
    rate < threshold
}

pub fn evaluate_paid_margin(revenue: f64, cost: f64, threshold: f64) -> bool {
    if revenue <= 0.0 {
        return false;
    }
    let margin = (revenue - cost) / revenue;
    margin < threshold
}

pub fn evaluate_rate(count: u64, total: u64, threshold: f64) -> bool {
    if total == 0 {
        return false;
    }
    let rate = (count as f64) / (total as f64);
    rate >= threshold
}

pub fn dedupe_alert_key(scope: &str, window_id: &str) -> String {
    format!("{}:{}", scope, window_id)
}

fn ends_with_word(s: &str, word: &str) -> bool {
    let Some(prefix) = s.strip_suffix(word) else {
        return false;
    };
    prefix
        .as_bytes()
        .last()
        .is_none_or(|b| !b.is_ascii_alphanumeric() && *b != b'_')
}

fn is_http_5xx_context(s: &str, start: usize, end: usize) -> bool {
    let bytes = s.as_bytes();
    if start > 0 && (bytes[start - 1].is_ascii_alphanumeric() || bytes[start - 1] == b'.') {
        return false;
    }
    if end < bytes.len()
        && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'.' || bytes[end] == b'_')
    {
        return false;
    }

    let before = &s[..start];
    let before_trimmed = before.trim_end();

    if before_trimmed.is_empty() {
        return end == bytes.len() || matches!(bytes[end], b':' | b' ' | b'\t');
    }

    if before_trimmed.ends_with('(') {
        return end == bytes.len() || matches!(bytes[end], b' ' | b')');
    }

    let marker = before.trim_end_matches([' ', '\t', ':', '=']);
    [
        "http",
        "http/1.0",
        "http/1.1",
        "http/2",
        "http/2.0",
        "http/3",
        "status",
        "status code",
        "status_code",
    ]
    .iter()
    .any(|word| ends_with_word(marker, word))
}

fn has_http_5xx(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i - start == 3 && bytes[start] == b'5' && is_http_5xx_context(s, start, i) {
                return true;
            }
        } else {
            i += 1;
        }
    }
    false
}

pub fn sanitize_error_code(err_str: &str) -> &'static str {
    let lower = err_str.to_lowercase();
    if lower.contains("429")
        || lower.contains("rate_limited")
        || lower.contains("too many requests")
    {
        "rate_limited"
    } else if has_http_5xx(&lower)
        || lower.contains("provider_outage")
        || lower.contains("internal server error")
        || lower.contains("service unavailable")
        || lower.contains("http status server error")
    {
        "provider_outage"
    } else if lower.contains("timeout") || lower.contains("deadline") || lower.contains("timed out")
    {
        "timeout"
    } else if lower.contains("invalid_schema")
        || lower.contains("invalid json")
        || lower.contains("missing title")
        || lower.contains("missing slides")
        || lower.contains("invalid slide")
    {
        "invalid_schema"
    } else if lower.contains("expensive_fallback") {
        "expensive_fallback"
    } else if lower.contains("cancel") {
        "cancelled"
    } else {
        "provider_failure"
    }
}

/// Execute a task with strict bounds:
/// - Maximum 1 repair/fallback after primary (at most 2 attempts total)
/// - Hard USD ceiling check preventing expensive fallback
/// - Deadline enforcement per attempt and overall task
/// - Schema validation preventing unsafe or malformed delivery
pub async fn run_bounded<F: Fn(&str) -> bool>(
    router: &ProviderRouter,
    task: &str,
    input: &str,
    l: &Limits,
    validate: F,
) -> Result<Outcome> {
    run_bounded_with_policy(router, task, input, l, validate, true).await
}

pub async fn run_bounded_with_policy<F: Fn(&str) -> bool>(
    router: &ProviderRouter,
    task: &str,
    input: &str,
    l: &Limits,
    validate: F,
    reserve_fallback_time: bool,
) -> Result<Outcome> {
    run_bounded_inputs(router, task, &[input], l, validate, reserve_fallback_time).await
}

/// Like `run_bounded_with_policy`, but attempt N uses `inputs[N]` (the last
/// input repeats). The attempt, USD and deadline caps are unchanged.
pub async fn run_bounded_inputs<F: Fn(&str) -> bool>(
    router: &ProviderRouter,
    task: &str,
    inputs: &[&str],
    l: &Limits,
    validate: F,
    reserve_fallback_time: bool,
) -> Result<Outcome> {
    run_bounded_checked(
        router,
        task,
        inputs,
        l,
        |text| {
            if validate(text) {
                Ok(())
            } else {
                Err(SCHEMA_MISMATCH.to_owned())
            }
        },
        reserve_fallback_time,
    )
    .await
}

/// The repair message for validators that only report pass or fail.
pub const SCHEMA_MISMATCH: &str = "the answer is not valid JSON for the required schema";

/// The bounded runner with a validator that explains a rejection. Every completion passes
/// through `structured::extract_json` before validation, and the delivered text is the extracted
/// JSON. When an answer is rejected, the one remaining attempt carries a corrective repair turn
/// that quotes the validation error, if it still fits the input envelope. Caps are unchanged:
/// at most two attempts, the USD ceiling and the deadline.
pub async fn run_bounded_checked<F: Fn(&str) -> std::result::Result<(), String>>(
    router: &ProviderRouter,
    task: &str,
    inputs: &[&str],
    l: &Limits,
    validate: F,
    reserve_fallback_time: bool,
) -> Result<Outcome> {
    run_bounded_formatted(
        router,
        task,
        inputs,
        l,
        Shape::default(),
        validate,
        reserve_fallback_time,
    )
    .await
}

/// Output cap of a routed lesson (design.md section 6): a 1,961-token mean lesson leaves headroom
/// without letting a runaway generation reach the quote ceiling.
pub const LESSON_OUTPUT_CAP: u32 = 6000;
/// A routed call never asks for fewer output tokens than this (unless the quote ceiling is lower).
pub const ROUTED_OUTPUT_MIN: u32 = 1200;

/// `max_tokens` of a routed prompt: the task cap, bounded by what the USD ceiling leaves after the
/// estimated prompt, never below the task minimum and never above the quote's output ceiling.
/// Monolithic prompts keep sending the quote ceiling unchanged.
pub fn routed_max_tokens(task: &str, l: &Limits, est_input_tokens: u32) -> u32 {
    let cap = if task == "lesson" {
        LESSON_OUTPUT_CAP
    } else {
        u32::MAX
    };
    let input_cost =
        u64::from(est_input_tokens).saturating_mul(l.input_nanos.max(l.cache_write_nanos));
    let room = l.max_cost_nanos.saturating_sub(input_cost) / l.output_nanos.max(1);
    let want = u64::from(cap).min(room).min(u64::from(u32::MAX)) as u32;
    want.max(ROUTED_OUTPUT_MIN).min(l.output_tokens)
}

/// Per-call answer shape for a task route that serves several shapes (lesson generation versus
/// retry variants on `lesson`).
#[derive(Default, Clone)]
pub struct Shape {
    /// `response_format` for this call instead of the task default.
    pub format: Option<serde_json::Value>,
    /// Deterministic, validator-neutral fix-up applied after extraction and before validation
    /// (for example `lessontest::prepare_lesson`); `None` from it keeps the text.
    pub prepare: Option<fn(&str) -> Option<String>>,
    /// Byte-stable system prefix of a routed prompt (`skills::Prompt::system`); `None` keeps
    /// today's single user message.
    pub system: Option<String>,
    /// Sampling temperature for this call (`Route::temperature`); `None` keeps the provider default.
    pub temperature: Option<f32>,
    /// The repair turn sends only the corrective message and never the rejected output, for
    /// callers whose output can echo untrusted Learner text outside its data delimiters.
    pub fixed_repair: bool,
    /// Optional first-attempt fraction of the remaining bounded timeout, reserved for expensive
    /// first-pass shapes such as long lesson generation. The total envelope is unchanged.
    pub first_attempt_share: Option<(u32, u32)>,
}

/// The long lesson's larger first-attempt share, derived from the same length normalization used
/// to build its prompt. Keep this signal typed instead of inspecting the rendered prompt.
pub fn lesson_first_attempt_share(raw_length: &str) -> Option<(u32, u32)> {
    (crate::lessontest::request_lesson_length(raw_length) == "long").then_some((2, 3))
}

/// Allocate a larger first-call window to long lessons while keeping their quoted total deadline
/// fixed. Historical live reports put long lesson calls near the old 90s half-budget; 2/3 leaves
/// 60s of a 180s envelope for the bounded repair attempt.
fn attempt_timeout_duration(
    task: &str,
    remaining: Duration,
    attempts_remaining: u32,
    index: u32,
    reserve_fallback_time: bool,
    first_attempt_share: Option<(u32, u32)>,
) -> Duration {
    if !reserve_fallback_time {
        return remaining;
    }
    if task == "lesson"
        && index == 0
        && attempts_remaining > 1
        && let Some((numerator, denominator)) = first_attempt_share
        && numerator > 0
        && numerator < denominator
    {
        return remaining / denominator * numerator;
    }
    remaining / attempts_remaining
}

/// `run_bounded_checked` with an explicit answer shape for this call.
pub async fn run_bounded_formatted<F: Fn(&str) -> std::result::Result<(), String>>(
    router: &ProviderRouter,
    task: &str,
    inputs: &[&str],
    l: &Limits,
    shape: Shape,
    validate: F,
    reserve_fallback_time: bool,
) -> Result<Outcome> {
    validate_limits(l)?;
    anyhow::ensure!(!inputs.is_empty(), "input required");
    // The trusted system prefix can contain a static catalog. Count its token
    // estimate against the quote and keep the byte bound for request data.
    let prefix = shape
        .system
        .as_deref()
        .map_or(0, crate::skills::estimate_tokens) as usize;
    if inputs
        .iter()
        .any(|i| i.len() + prefix > l.input_tokens as usize)
    {
        bail!("input exceeds API envelope")
    }
    let model = router
        .models
        .tasks
        .get(task)
        .ok_or_else(|| anyhow::anyhow!("unknown task"))?;

    let worst = u64::from(l.input_tokens)
        .checked_mul(
            l.input_nanos
                .max(l.cache_write_nanos)
                .max(l.cache_read_nanos),
        )
        .and_then(|n| n.checked_add(u64::from(l.output_tokens).checked_mul(l.output_nanos)?))
        .ok_or_else(|| anyhow::anyhow!("cost overflow"))?;

    let mut outcome = Outcome {
        completion: None,
        attempts: vec![],
    };
    let mut spent = 0u64;
    let started = Instant::now();
    let mut budget = Duration::from_millis(u64::from(l.timeout_ms));
    if l.deadline_unix_ms != 0 {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
        let remaining = u128::from(l.deadline_unix_ms).saturating_sub(now);
        // This conversion is bounded by the relative API timeout (u32).
        budget = budget.min(Duration::from_millis(
            remaining.min(u128::from(l.timeout_ms)) as u64,
        ));
    }

    // Launch policy: at most 2 attempts total (primary + at most 1 repair/fallback)
    let max_attempts = l.max_attempts.min(2);
    let mut repair: Option<crate::Repair> = None;
    // Behind an AI Gateway each upstream request is one of these attempts; after a gateway-side
    // failure the next one goes direct.
    let mut gateway_failure: Option<crate::GatewayReason> = None;

    for index in 0..max_attempts {
        let fallback = index > 0;
        let route = if fallback {
            &model.fallback_model
        } else {
            &model.model
        };
        let provider = if fallback {
            &router.fallback
        } else {
            &router.primary
        };
        let mut route_cfg = model.attempt_route(fallback);
        if shape.format.is_some() {
            route_cfg.response_format = shape.format.clone();
        }
        route_cfg.system = shape.system.clone();
        route_cfg.temperature = shape.temperature;
        let input = inputs[(index as usize).min(inputs.len() - 1)];
        let max_out = shape.system.as_ref().map_or(l.output_tokens, |s| {
            routed_max_tokens(
                task,
                l,
                crate::skills::estimate_tokens(s) + crate::skills::estimate_tokens(input),
            )
        });
        // The repair turn only rides along while the whole request stays inside the envelope.
        route_cfg.repair = repair.take().filter(|r| {
            prefix + input.len() + r.previous.len() + r.message.len() <= l.input_tokens as usize
        });

        if spent
            .checked_add(worst)
            .is_none_or(|n| n > l.max_cost_nanos)
        {
            // Fallback would exceed USD cap; halt without calling fallback
            break;
        }

        let remaining = budget.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            break;
        }

        let attempt_started = Instant::now();
        let timeout_duration = attempt_timeout_duration(
            task,
            remaining,
            max_attempts - index,
            index,
            reserve_fallback_time,
            shape.first_attempt_share,
        );

        let timeout_duration = if task == "character_create" {
            timeout_duration.min(Duration::from_secs(45))
        } else {
            timeout_duration
        };
        route_cfg.direct = gateway_failure.is_some();
        let transport = crate::LlmTransport::for_attempt(provider.as_ref(), gateway_failure);
        let response = tokio::time::timeout(
            timeout_duration,
            provider.complete_route(&route_cfg, input, max_out),
        )
        .await;

        let latency_ms = attempt_started
            .elapsed()
            .as_millis()
            .min(u128::from(l.timeout_ms)) as u32;

        match response {
            Ok(Ok(mut c)) => {
                let extracted = crate::structured::extract_json(&c.text);
                if extracted.len() != c.text.len() {
                    c.text = extracted.to_owned();
                }
                if let Some(fixed) = shape.prepare.and_then(|prepare| prepare(&c.text)) {
                    c.text = fixed;
                }
                let mut attempt = Attempt {
                    provider: provider.name().into(),
                    // Fallbacks change the serving model; cost follows the model that served.
                    model: if c.model.is_empty() {
                        route.clone()
                    } else {
                        c.model.clone()
                    },
                    input_tokens: c.input_tokens,
                    output_tokens: c.output_tokens,
                    cache_write_tokens: c.cache_write_tokens,
                    cache_read_tokens: c.cache_read_tokens,
                    latency_ms,
                    attempt: index + 1,
                    fallback_used: fallback,
                    delivered: false,
                    usage_unavailable: c.usage_unavailable,
                    worst_case_nanos: worst,
                    error_code: None,
                    transport,
                };
                c.transport = transport;

                let cost_res = check_usage(
                    l,
                    c.input_tokens,
                    c.output_tokens,
                    c.cache_write_tokens,
                    c.cache_read_tokens,
                );

                match cost_res {
                    Ok(actual_cost) => {
                        let cost = if c.usage_unavailable {
                            worst
                        } else {
                            actual_cost
                        };
                        spent += cost;
                        match validate(&c.text) {
                            Ok(()) => {
                                attempt.delivered = true;
                                outcome.completion = Some(c);
                                outcome.attempts.push(attempt);
                                break;
                            }
                            Err(error) => {
                                attempt.error_code = Some("invalid_schema".into());
                                repair = Some(crate::Repair {
                                    previous: if shape.fixed_repair {
                                        String::new()
                                    } else {
                                        c.text
                                            .chars()
                                            .take(crate::structured::REPAIR_QUOTE_CHARS)
                                            .collect()
                                    },
                                    message: crate::structured::repair_message(&error),
                                });
                            }
                        }
                    }
                    Err(_) => {
                        spent += worst;
                        attempt.error_code = Some("usage_outside_envelope".into());
                    }
                }
                outcome.attempts.push(attempt);
            }
            Ok(Err(e)) => {
                spent += worst;
                let code = sanitize_error_code(&e.to_string());
                outcome.attempts.push(Attempt {
                    provider: provider.name().into(),
                    model: route.clone(),
                    input_tokens: 0,
                    output_tokens: 0,
                    cache_write_tokens: 0,
                    cache_read_tokens: 0,
                    latency_ms,
                    attempt: index + 1,
                    fallback_used: fallback,
                    delivered: false,
                    usage_unavailable: true,
                    worst_case_nanos: worst,
                    error_code: Some(code.into()),
                    transport,
                });
                if crate::GatewayError::is_terminal(&e) {
                    break;
                }
                if transport == Some(crate::LlmTransport::Gateway) {
                    gateway_failure = crate::GatewayError::reason(&e);
                }
            }
            Err(_) => {
                // Timeout
                spent += worst;
                outcome.attempts.push(Attempt {
                    provider: provider.name().into(),
                    model: route.clone(),
                    input_tokens: 0,
                    output_tokens: 0,
                    cache_write_tokens: 0,
                    cache_read_tokens: 0,
                    latency_ms,
                    attempt: index + 1,
                    fallback_used: fallback,
                    delivered: false,
                    usage_unavailable: true,
                    worst_case_nanos: worst,
                    error_code: Some("timeout".into()),
                    transport,
                });
                if transport == Some(crate::LlmTransport::Gateway) {
                    gateway_failure = Some(crate::GatewayReason::Timeout);
                }
            }
        }
    }

    // The router breaker compares its own spend with the day's main-model spend.
    crate::router::note_engine_spend(spent).await;
    Ok(outcome)
}

/// Why a bounded stream ended early. Carried inside the stream's `anyhow::Error` so callers can
/// downcast it into a typed, retryable error for the API.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamFailure {
    FirstTokenTimeout,
    IdleTimeout,
    DeadlineExceeded,
}

impl std::fmt::Display for StreamFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::FirstTokenTimeout | Self::IdleTimeout => "stream timeout",
            Self::DeadlineExceeded => "deadline exceeded",
        })
    }
}

impl std::error::Error for StreamFailure {}

/// The provider route a stream actually runs on; `fallback_used` is true only when the primary gave
/// no first token and the single evaluated fallback took over before any delta.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamRoute {
    pub provider: String,
    pub model: String,
    pub fallback_used: bool,
    pub transport: Option<crate::LlmTransport>,
    /// A gateway attempt that failed before any delta: possibly billed, its usage unknown, and
    /// settled ahead of the reply it fell back from.
    pub failed: Option<crate::credits::Attempt>,
}

/// Accounting carried with a failure before any stream can be returned.
#[derive(Debug)]
pub struct FailedStreamAttempts {
    pub attempts: Vec<Attempt>,
    code: &'static str,
}

impl std::fmt::Display for FailedStreamAttempts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code)
    }
}

fn account_stream_failure(error: anyhow::Error, attempts: Vec<Attempt>) -> anyhow::Error {
    if attempts.is_empty() {
        return error;
    }
    let code = sanitize_error_code(&error.to_string());
    error.context(FailedStreamAttempts { attempts, code })
}

impl StreamRoute {
    fn failed_attempt(
        &self,
        error: &anyhow::Error,
        started: Instant,
        worst_case_nanos: u64,
    ) -> Attempt {
        Attempt {
            provider: self.provider.clone(),
            model: self.model.clone(),
            latency_ms: u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX),
            attempt: if self.fallback_used { 2 } else { 1 },
            fallback_used: self.fallback_used,
            usage_unavailable: true,
            worst_case_nanos,
            error_code: Some(sanitize_error_code(&error.to_string()).into()),
            transport: self.transport,
            ..Default::default()
        }
    }
}

// Preserve the plain route's typed streaming timeout and bounded final usage.
fn failed_plain_stream_timed_out(route: &StreamRoute, error: &anyhow::Error) -> bool {
    route.transport.is_none()
        && route.failed.is_none()
        && matches!(
            error.downcast_ref::<StreamFailure>(),
            Some(StreamFailure::FirstTokenTimeout | StreamFailure::DeadlineExceeded)
        )
}

fn stream_timeout(cap: Duration, deadline_ms: u64) -> Result<Duration, StreamFailure> {
    if deadline_ms == 0 {
        return Ok(cap);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| StreamFailure::DeadlineExceeded)?
        .as_millis();
    let remaining = u128::from(deadline_ms).saturating_sub(now);
    if remaining == 0 {
        return Err(StreamFailure::DeadlineExceeded);
    }
    Ok(cap.min(Duration::from_millis(remaining as u64)))
}

/// One first-token timer per attempt, including response headers and the first stream event.
async fn open_stream(
    provider: &dyn crate::LlmProvider,
    route: &crate::Route,
    input: &str,
    transport: Option<crate::LlmTransport>,
    first_token_timeout: Duration,
    timeout: Duration,
) -> Result<(CompletionStream, StreamEvent)> {
    tokio::time::timeout(timeout, async {
        let mut stream =
            crate::with_transport(provider.stream_route(route, input).await?, transport);
        let first = stream
            .next()
            .await
            .ok_or(StreamFailure::FirstTokenTimeout)??;
        Ok((stream, first))
    })
    .await
    .map_err(|_| {
        if timeout < first_token_timeout {
            StreamFailure::DeadlineExceeded
        } else {
            StreamFailure::FirstTokenTimeout
        }
    })?
}

/// Stream with first-token timeout, idle timeout, and no post-delta fallback.
pub async fn stream_bounded(
    router: &ProviderRouter,
    task: &str,
    input: &str,
    limits: Option<&Limits>,
    first_token_timeout: Duration,
    idle_timeout: Duration,
) -> Result<CompletionStream> {
    stream_bounded_routed(
        router,
        task,
        input,
        limits,
        first_token_timeout,
        idle_timeout,
    )
    .await
    .map(|(stream, _)| stream)
}

/// Like [`stream_bounded`] and also returns the route the stream runs on.
pub async fn stream_bounded_routed(
    router: &ProviderRouter,
    task: &str,
    input: &str,
    limits: Option<&Limits>,
    first_token_timeout: Duration,
    idle_timeout: Duration,
) -> Result<(CompletionStream, StreamRoute)> {
    stream_bounded_system(
        router,
        task,
        None,
        input,
        limits,
        first_token_timeout,
        idle_timeout,
    )
    .await
}

/// [`stream_bounded_routed`] for a routed prompt: `system` is the byte-stable prefix (core and
/// skills), `input` the data. The envelope check counts both.
pub async fn stream_bounded_system(
    router: &ProviderRouter,
    task: &str,
    system: Option<String>,
    input: &str,
    limits: Option<&Limits>,
    first_token_timeout: Duration,
    idle_timeout: Duration,
) -> Result<(CompletionStream, StreamRoute)> {
    let mut worst_case_nanos = 0;
    if let Some(l) = limits {
        validate_limits(l)?;
        if input.len() + system.as_ref().map_or(0, String::len) > l.input_tokens as usize {
            bail!("input exceeds API envelope");
        }
        let worst = u64::from(l.input_tokens)
            .checked_mul(
                l.input_nanos
                    .max(l.cache_write_nanos)
                    .max(l.cache_read_nanos),
            )
            .and_then(|n| n.checked_add(u64::from(l.output_tokens).checked_mul(l.output_nanos)?))
            .ok_or_else(|| anyhow::anyhow!("cost overflow"))?;
        if worst > l.max_cost_nanos {
            bail!("worst-case cost exceeds USD cap");
        }
        worst_case_nanos = worst;
        if l.deadline_unix_ms != 0 {
            let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
            if u128::from(l.deadline_unix_ms) <= now {
                bail!("deadline exceeded");
            }
        }
    }

    let model = router.models.tasks.get(task).context("unknown task")?;
    let route = |fallback: bool, direct: bool| {
        let mut r = model.attempt_route(fallback);
        r.system = system.clone();
        r.direct = direct;
        r
    };
    let deadline_unix_ms = limits.map(|l| l.deadline_unix_ms).unwrap_or(0);

    let primary_transport = crate::LlmTransport::for_attempt(router.primary.as_ref(), None);
    let primary_route = StreamRoute {
        provider: router.primary.name().into(),
        model: model.model.clone(),
        fallback_used: false,
        transport: primary_transport,
        failed: None,
    };
    let started = Instant::now();
    let primary = open_stream(
        router.primary.as_ref(),
        &route(false, false),
        input,
        primary_transport,
        first_token_timeout,
        stream_timeout(first_token_timeout, deadline_unix_ms)?,
    )
    .await;
    let (underlying, first_event, route) = match primary {
        Ok((stream, event)) => (stream, event, primary_route),
        Err(error) => {
            let failed = primary_transport
                .map(|_| primary_route.failed_attempt(&error, started, worst_case_nanos));
            let quote_exhausted = limits.is_some_and(|l| {
                failed.is_some()
                    && (l.max_attempts < 2
                        || worst_case_nanos > l.max_cost_nanos - worst_case_nanos)
            });
            if crate::GatewayError::is_terminal(&error)
                || matches!(
                    error.downcast_ref::<StreamFailure>(),
                    Some(StreamFailure::DeadlineExceeded)
                )
                || quote_exhausted
            {
                let attempts = failed.filter(|_| limits.is_some()).into_iter().collect();
                return Err(account_stream_failure(error, attempts));
            }

            let after = if primary_transport == Some(crate::LlmTransport::Gateway) {
                crate::GatewayError::reason(&error).or_else(|| {
                    matches!(
                        error.downcast_ref::<StreamFailure>(),
                        Some(StreamFailure::FirstTokenTimeout)
                    )
                    .then_some(crate::GatewayReason::Timeout)
                })
            } else {
                None
            };
            let transport = crate::LlmTransport::for_attempt(router.fallback.as_ref(), after);
            let fallback_route = StreamRoute {
                provider: router.fallback.name().into(),
                model: model.fallback_model.clone(),
                fallback_used: true,
                transport,
                failed,
            };
            let timeout = match stream_timeout(first_token_timeout, deadline_unix_ms) {
                Ok(timeout) => timeout,
                Err(error) => {
                    let attempts = fallback_route
                        .failed
                        .filter(|_| limits.is_some())
                        .into_iter()
                        .collect();
                    return Err(account_stream_failure(error.into(), attempts));
                }
            };
            let started = Instant::now();
            match open_stream(
                router.fallback.as_ref(),
                &route(true, after.is_some()),
                input,
                transport,
                first_token_timeout,
                timeout,
            )
            .await
            {
                Ok((stream, event)) => (stream, event, fallback_route),
                Err(error) if failed_plain_stream_timed_out(&fallback_route, &error) => {
                    return Ok((
                        Box::pin(futures::stream::once(async { Err(error) })),
                        fallback_route,
                    ));
                }
                Err(error) => {
                    let second = transport
                        .filter(|_| limits.is_some())
                        .map(|_| fallback_route.failed_attempt(&error, started, worst_case_nanos));
                    let attempts = fallback_route
                        .failed
                        .filter(|_| limits.is_some())
                        .into_iter()
                        .chain(second)
                        .collect();
                    return Err(account_stream_failure(error, attempts));
                }
            }
        }
    };

    let remaining = futures::stream::unfold(Some(underlying), move |underlying| async move {
        let mut underlying = underlying?;
        let event = match stream_timeout(idle_timeout, deadline_unix_ms) {
            Ok(timeout) => match tokio::time::timeout(timeout, underlying.next()).await {
                Ok(event) => event?,
                Err(_) if timeout < idle_timeout => Err(StreamFailure::DeadlineExceeded.into()),
                Err(_) => Err(StreamFailure::IdleTimeout.into()),
            },
            Err(error) => Err(error.into()),
        };
        let next = event.is_ok().then_some(underlying);
        Some((event, next))
    });
    let stream = futures::stream::iter([Ok(first_event)]).chain(remaining);
    Ok((Box::pin(stream), route))
}

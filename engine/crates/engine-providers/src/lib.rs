pub mod analytics;
pub mod decisions;
pub mod elevenlabs;
mod llm_gateway;
pub mod openrouter_tts;
pub mod state;
pub mod zai_skill_router;
use anyhow::{Context, Result, bail};
use async_trait::async_trait;
use engine_core::{
    Completion, CompletionStream, GatewayError, GatewayReason, LlmProvider, Route, StreamEvent,
    ToolFinishReason, ToolProviderError, ToolTurn,
};
use futures::{StreamExt, stream};
use llm_gateway::Gateway;
pub use llm_gateway::GatewayConfig;
use serde_json::{Value, json};

fn truncation_reason(value: &Value, anthropic: bool) -> Option<&'static str> {
    if anthropic && value["stop_reason"] == "max_tokens" {
        Some("stop_reason=max_tokens")
    } else if !anthropic && value["choices"][0]["finish_reason"] == "length" {
        Some("finish_reason=length")
    } else {
        None
    }
}

pub struct HttpProvider {
    client: reqwest::Client,
    url: String,
    key: String,
    anthropic: bool,
    /// Z.ai chat completions (ADR 0030): `reasoning_effort` instead of OpenRouter's `reasoning`,
    /// and no OpenRouter provider preferences.
    zai: bool,
    /// OpenRouter key and chat URL for transcription when the text route is Z.ai.
    audio: Option<(String, String)>,
    /// Cloudflare AI Gateway for chat completions (`LLM_GATEWAY_URL`); `None` calls `url`
    /// directly. Transcription never uses it.
    gateway: Option<Gateway>,
}
pub type AnthropicProvider = HttpProvider;
pub type OpenRouterProvider = HttpProvider;
impl HttpProvider {
    pub fn anthropic(key: String, url: String) -> Self {
        Self {
            client: reqwest::Client::new(),
            url,
            key,
            anthropic: true,
            zai: false,
            audio: None,
            gateway: None,
        }
    }
    pub fn openrouter(key: String, url: String) -> Self {
        Self {
            client: reqwest::Client::new(),
            url,
            key,
            anthropic: false,
            zai: false,
            audio: None,
            gateway: None,
        }
    }
    /// Z.ai text route; `audio` is the OpenRouter `(key, chat url)` that keeps serving
    /// transcription (ADR 0030).
    pub fn zai(key: String, url: String, audio: Option<(String, String)>) -> Self {
        Self {
            client: reqwest::Client::new(),
            url,
            key,
            anthropic: false,
            zai: true,
            audio,
            gateway: None,
        }
    }
    /// Routes chat completions through the AI Gateway; an attempt the bounded caller sends
    /// direct (`Route::direct`) calls `url`. `None` leaves the provider unchanged.
    pub fn with_gateway(mut self, config: Option<GatewayConfig>) -> Result<Self> {
        if let Some(config) = config {
            if self.anthropic {
                bail!("the direct Anthropic route has no AI Gateway");
            }
            let gateway = Gateway::new(config)?;
            // Both legs: no redirect can resend a private body elsewhere, and no client retry
            // can add an upstream request the caller did not count.
            self.client = gateway.client().clone();
            self.gateway = Some(gateway);
        }
        Ok(self)
    }
    /// Pinned eval routes (`eval_router`): a redirect to another endpoint fails the attempt.
    fn without_redirects(mut self) -> Self {
        self.client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                attempt.error("redirect refused: eval runs are pinned to the configured LLM route")
            }))
            .build()
            .expect("static client config");
        self
    }
    /// Expand explicit model fallbacks on a direct route. Quoted callers pass single-model
    /// routes, and every call through the Gateway is one upstream request.
    fn chain(&self, route: &Route) -> Option<Vec<Route>> {
        if self.anthropic || (self.gateway.is_some() && !route.direct) || route.fallbacks.is_empty()
        {
            return None;
        }
        Some(
            std::iter::once(&route.model)
                .chain(&route.fallbacks)
                .map(|model| Route {
                    model: model.clone(),
                    fallbacks: Vec::new(),
                    ..route.clone()
                })
                .collect(),
        )
    }
    /// The chat request body; identical on the direct and the gateway route.
    fn body_model(
        &self,
        route: &Route,
        model: &str,
        input: &str,
        streaming: bool,
        max_output: u32,
    ) -> Value {
        let mut body = json!({"model":model,"messages":[{"role":"user","content":input}],"stream":streaming,"max_tokens":max_output});
        if let Some(temperature) = route.temperature {
            body["temperature"] = json!(temperature);
        }
        if self.zai {
            // GLM always reasons and rejects `thinking: disabled`; `none` is sent as `low`.
            if let Some(effort) = route.reasoning.get(model) {
                body["reasoning_effort"] = json!(if effort == "none" { "low" } else { effort });
            }
        } else if !self.anthropic {
            if let Some(effort) = route.reasoning.get(model) {
                body["reasoning"] = json!({"effort":effort});
            }
            // Learner content must never be used for provider training.
            body["provider"] = json!({"data_collection":"deny"});
            if route.zdr {
                body["provider"]["zdr"] = json!(true);
            }
        }
        // A routed prompt keeps its stable prefix first, so the provider can cache it; a
        // steering policy, when present, follows it and the data stays the user message.
        let steering = engine_core::steering::provider_data(input);
        if route.system.is_some() || steering.is_some() {
            let user = steering.as_deref().unwrap_or(input);
            let system = match (&route.system, steering.is_some()) {
                (Some(s), true) => format!("{s}\n\n{}", engine_core::steering::POLICY),
                (Some(s), false) => s.clone(),
                (None, _) => engine_core::steering::POLICY.to_string(),
            };
            if self.anthropic {
                // A routed prefix is the cacheable part: mark it as one explicit breakpoint (the
                // Messages API takes `cache_control` on a system text block, so the system is an
                // array of blocks then). OpenRouter's Hy4 and GLM routes cache the prefix
                // automatically and need no marker.
                body["system"] = if route.system.is_some() {
                    json!([{"type":"text","text":system,"cache_control":{"type":"ephemeral"}}])
                } else {
                    json!(system)
                };
                body["messages"] = json!([{"role":"user","content":user}]);
            } else {
                body["messages"] =
                    json!([{"role":"system","content":system},{"role":"user","content":user}]);
            }
        }
        // The one bounded repair replays the rejected answer and a corrective user turn.
        if let Some(repair) = &route.repair
            && let Some(messages) = body["messages"].as_array_mut()
        {
            if !repair.previous.is_empty() {
                messages.push(json!({"role":"assistant","content":repair.previous}));
            }
            messages.push(json!({"role":"user","content":repair.message}));
        }
        if !self.anthropic
            && let Some(format) = &route.response_format
        {
            body["response_format"] = format.clone();
            // Only endpoints that honour `response_format` may serve a structured task.
            if !self.zai {
                body["provider"]["require_parameters"] = json!(true);
            }
        }
        if self.anthropic {
            body["max_tokens"] = json!(max_output);
        }
        if streaming && !self.anthropic {
            body["stream_options"] = json!({"include_usage":true});
        }
        body
    }
    fn request(&self, body: &Value) -> reqwest::RequestBuilder {
        self.authorize(self.client.post(&self.url)).json(body)
    }

    /// The provider's own credentials; the gateway token travels separately.
    fn authorize(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if self.anthropic {
            req.header("x-api-key", &self.key)
                .header("anthropic-version", "2023-06-01")
        } else if self.zai {
            req.bearer_auth(&self.key)
        } else {
            req.bearer_auth(&self.key)
                .header("HTTP-Referer", "https://duolify.online")
                .header("X-Title", "Duolify")
        }
    }
    /// One upstream chat request: through the gateway unless the caller sent this attempt
    /// direct. Behind a gateway every failure on either leg is a sanitized `GatewayError`, never
    /// a URL or an upstream reason phrase. Without one this is the plain direct request.
    async fn send(
        &self,
        route: &Route,
        input: &str,
        streaming: bool,
        max_output: u32,
    ) -> Result<(reqwest::Response, Leg)> {
        let body = self.body_model(route, &route.model, input, streaming, max_output);
        self.send_body(body, route.direct).await
    }

    async fn send_body(&self, body: Value, direct: bool) -> Result<(reqwest::Response, Leg)> {
        let (response, leg) = self.send_unchecked(&body, direct).await?;
        let response = if leg == Leg::Plain {
            response
                .error_for_status()
                .map_err(reqwest::Error::without_url)?
        } else {
            llm_gateway::check(response, leg.via_gateway()).await?
        };
        Ok((response, leg))
    }

    async fn send_unchecked(&self, body: &Value, direct: bool) -> Result<(reqwest::Response, Leg)> {
        let Some(gateway) = &self.gateway else {
            let response = self
                .request(body)
                .send()
                .await
                .map_err(reqwest::Error::without_url)?;
            return Ok((response, Leg::Plain));
        };
        let via_gateway = !direct;
        let request = if via_gateway {
            gateway.request()
        } else {
            self.client.post(&self.url)
        };
        let response = self
            .authorize(request)
            .json(body)
            .send()
            .await
            .map_err(|error| llm_gateway::send_error(&error, via_gateway))?;
        let leg = if via_gateway {
            Leg::Gateway
        } else {
            Leg::Direct
        };
        Ok((response, leg))
    }
}

/// Which way one chat request went.
#[derive(Clone, Copy, PartialEq)]
enum Leg {
    /// No gateway configured: the request and its errors are exactly as without CF-01.
    Plain,
    Gateway,
    /// Behind a gateway, an attempt the caller sent direct.
    Direct,
}

impl Leg {
    fn via_gateway(self) -> bool {
        self == Self::Gateway
    }
}

/// Map the provider's response to a fixed description. Its free text can echo any part
/// of the request, including credentials or prompts, so it only selects known categories.
fn tool_provider_error(status: u16, body: &Value, zai: bool) -> ToolProviderError {
    let error = body.get("error").unwrap_or(body);
    let code = error["code"]
        .as_u64()
        .and_then(|code| u16::try_from(code).ok())
        .or_else(|| error["code"].as_str()?.parse().ok());
    let message = error["message"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let request_validation = matches!(status, 400 | 422)
        && (!zai || matches!(code, None | Some(1210 | 1213 | 1214 | 1261)));
    let field = [
        ("tool_call_id", "Rejected tool result ID in history"),
        ("arguments", "Rejected function arguments in history"),
        ("tool_calls", "Rejected assistant tool calls in history"),
        ("messages", "Rejected chat messages"),
    ]
    .into_iter()
    .find(|(field, _)| message.contains(field));
    let invalid_history = request_validation && (field.is_some() || code == Some(1261));
    let message = match (status, code, field) {
        (_, _, Some((_, description))) if invalid_history => description,
        (_, Some(1261), _) if zai => "Prompt too long",
        (_, Some(1301), _) if zai => "Provider safety check rejected the request",
        (_, Some(1210 | 1213 | 1214), _) if zai => "Invalid or missing request parameter",
        (401 | 403, _, _) => "Provider authorization failed",
        (429, _, _) => "Provider rate or quota limit",
        (500..=599, _, _) => "Provider service failed",
        (400..=499, _, _) => "Provider rejected the request",
        _ => "Provider returned an error response",
    };
    ToolProviderError {
        status: Some(status),
        code,
        message,
        invalid_history,
    }
}

async fn tool_error_body(mut response: reqwest::Response) -> Value {
    let mut bytes = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        if bytes.len() + chunk.len() > 16 * 1024 {
            return Value::Null;
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).unwrap_or_default()
}

/// OpenRouter answers audio on its own path under the same API root as chat completions.
fn audio_url(chat_url: &str, endpoint: &str) -> String {
    let root = chat_url.find("/api/").map_or(chat_url, |i| &chat_url[..i]);
    format!("{}{endpoint}", root.trim_end_matches('/'))
}

/// A two or three letter lowercase code, else unknown: the value is logged and counted, so
/// provider free text never passes through.
fn language_code(value: &Value) -> String {
    value
        .as_str()
        .map(|l| l.trim().to_lowercase())
        .filter(|l| (2..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_lowercase()))
        .unwrap_or_default()
}

#[async_trait]
impl LlmProvider for HttpProvider {
    fn name(&self) -> &'static str {
        if self.anthropic {
            "anthropic"
        } else if self.zai {
            "zai"
        } else {
            "openrouter"
        }
    }
    fn base_url(&self) -> String {
        let url = self.url.as_str();
        url.strip_suffix("/chat/completions").unwrap_or(url).into()
    }
    async fn complete(&self, model: &str, input: &str) -> Result<Completion> {
        self.complete_bounded(model, input, 4096).await
    }
    async fn complete_bounded(
        &self,
        model: &str,
        input: &str,
        max_output: u32,
    ) -> Result<Completion> {
        let route = Route {
            model: model.into(),
            ..Route::default()
        };
        self.complete_route(&route, input, max_output).await
    }
    async fn stream(&self, model: &str, input: &str) -> Result<CompletionStream> {
        let route = Route {
            model: model.into(),
            ..Route::default()
        };
        self.stream_route(&route, input).await
    }
    async fn complete_tools(
        &self,
        route: &Route,
        messages: &[Value],
        tools: &[Value],
        max_output: u32,
    ) -> Result<ToolTurn> {
        anyhow::ensure!(!self.anthropic, "chat-completions route required for tools");
        let mut body = self.body_model(route, &route.model, "", false, max_output);
        body["messages"] = json!(messages);
        body["tools"] = json!(tools);
        body["tool_choice"] = json!("auto");
        if !self.zai {
            body["provider"]["require_parameters"] = json!(true);
        }
        let (response, leg) = self.send_unchecked(&body, route.direct).await?;
        let status = response.status();
        if !status.is_success() {
            return Err(tool_provider_error(
                status.as_u16(),
                &tool_error_body(response).await,
                self.zai,
            )
            .into());
        }
        let mut value = if leg == Leg::Plain {
            response
                .json::<Value>()
                .await
                .map_err(reqwest::Error::without_url)?
        } else {
            llm_gateway::json(response, leg.via_gateway()).await?
        };
        if value.get("error").is_some()
            || value.get("code").is_some() && value.get("choices").is_none()
        {
            return Err(tool_provider_error(status.as_u16(), &value, self.zai).into());
        }
        let choice = value
            .get_mut("choices")
            .and_then(|choices| choices.get_mut(0))
            .context("tool completion has no choice")?;
        let message = choice
            .get_mut("message")
            .map(Value::take)
            .unwrap_or_default();
        let finish_reason = choice["finish_reason"].as_str().map(|reason| match reason {
            "stop" => ToolFinishReason::Stop,
            "tool_calls" => ToolFinishReason::ToolCalls,
            "length" => ToolFinishReason::TokenLimit,
            "model_context_window_exceeded" => ToolFinishReason::ContextLimit,
            "sensitive" => ToolFinishReason::Sensitive,
            "network_error" => ToolFinishReason::NetworkError,
            _ => ToolFinishReason::ProviderError,
        });
        let usage = &value["usage"];
        let count = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
        let input = count(&usage["prompt_tokens"]);
        let output = count(&usage["completion_tokens"]);
        let cached = count(&usage["prompt_tokens_details"]["cached_tokens"])
            .unwrap_or(0)
            .min(input.unwrap_or(0));
        Ok(ToolTurn {
            message,
            finish_reason,
            usage: Completion {
                provider: self.name().into(),
                model: value["model"].as_str().unwrap_or(&route.model).into(),
                input_tokens: input.unwrap_or(0) - cached,
                output_tokens: billed_output(
                    output.unwrap_or(0),
                    count(&usage["completion_tokens_details"]["reasoning_tokens"]).unwrap_or(0),
                ),
                cache_read_tokens: cached,
                usage_unavailable: input.is_none() || output.is_none(),
                transport: leg
                    .via_gateway()
                    .then_some(engine_core::LlmTransport::Gateway),
                ..Completion::default()
            },
        })
    }

    async fn complete_route(
        &self,
        route: &Route,
        input: &str,
        max_output: u32,
    ) -> Result<Completion> {
        // OpenRouter's `reasoning` is one request-level setting while chain members differ in
        // reasoning support (GLM cannot disable it), so the chain runs as sequential
        // single-model requests, each with its own effort.
        if let Some(chain) = self.chain(route) {
            let mut last = None;
            for sub in chain {
                match self.complete_route(&sub, input, max_output).await {
                    Ok(done) => return Ok(done),
                    Err(e) if GatewayError::is_terminal(&e) => return Err(e),
                    Err(e) => last = Some(e),
                }
            }
            return Err(last.context("empty model chain")?);
        }
        let model = route.model.as_str();
        let value = match self.send(route, input, false, max_output).await? {
            (response, Leg::Plain) => response.json::<Value>().await?,
            (response, leg) => llm_gateway::json(response, leg.via_gateway()).await?,
        };
        if let Some(reason) = truncation_reason(&value, self.anthropic) {
            tracing::warn!(model, reason, "provider output truncated");
        }
        let (text, usage) = if self.anthropic {
            (&value["content"][0]["text"], &value["usage"])
        } else {
            (&value["choices"][0]["message"]["content"], &value["usage"])
        };
        // A null answer that reports usage still consumed tokens: keep it as an empty answer so
        // the bounded runner rejects and prices the attempt instead of losing its cost.
        let text = match text.as_str() {
            Some(t) => t.to_string(),
            None if usage.get("completion_tokens").is_some()
                || usage.get("output_tokens").is_some() =>
            {
                String::new()
            }
            None => anyhow::bail!("missing completion text"),
        };
        let count = |key: &str| {
            usage[key]
                .as_u64()
                .and_then(|v| u32::try_from(v).ok())
                .unwrap_or(0)
        };
        Ok(Completion {
            text,
            usage_unavailable: [
                if self.anthropic {
                    "input_tokens"
                } else {
                    "prompt_tokens"
                },
                if self.anthropic {
                    "output_tokens"
                } else {
                    "completion_tokens"
                },
            ]
            .into_iter()
            .any(|key| {
                usage[key]
                    .as_u64()
                    .and_then(|v| u32::try_from(v).ok())
                    .is_none()
            }),
            provider: self.name().into(),
            // Fallbacks change the serving model; billing follows the model that served.
            model: value["model"]
                .as_str()
                .filter(|m| !m.is_empty())
                .unwrap_or(model)
                .into(),
            input_tokens: count(if self.anthropic {
                "input_tokens"
            } else {
                "prompt_tokens"
            })
            .saturating_sub(if self.anthropic {
                0
            } else {
                usage["prompt_tokens_details"]["cached_tokens"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .unwrap_or(0)
            }),
            output_tokens: billed_output(
                count(if self.anthropic {
                    "output_tokens"
                } else {
                    "completion_tokens"
                }),
                usage["completion_tokens_details"]["reasoning_tokens"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .unwrap_or(0),
            ),
            cache_write_tokens: if self.anthropic {
                count("cache_creation_input_tokens")
            } else {
                0
            },
            cache_read_tokens: if self.anthropic {
                count("cache_read_input_tokens")
            } else {
                usage["prompt_tokens_details"]["cached_tokens"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .unwrap_or(0)
            },
            transport: None,
        })
    }
    async fn stream_route(&self, route: &Route, input: &str) -> Result<CompletionStream> {
        if let Some(chain) = self.chain(route) {
            let mut last = None;
            for sub in chain {
                match self.stream_route(&sub, input).await {
                    Ok(done) => return Ok(done),
                    Err(e) if GatewayError::is_terminal(&e) => return Err(e),
                    Err(e) => last = Some(e),
                }
            }
            return Err(last.context("empty model chain")?);
        }
        let (response, leg) = self
            .send(
                route,
                input,
                true,
                route.stream_output_tokens.unwrap_or(4096),
            )
            .await?;
        // A gateway that answers JSON in place of a stream reports its own error.
        if leg.via_gateway()
            && response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.starts_with("application/json"))
        {
            llm_gateway::json(response, true).await?;
            return Err(GatewayError::Unavailable(GatewayReason::Unavailable).into());
        }
        Ok(response_stream(
            response,
            self.anthropic,
            self.name(),
            route.model.clone(),
            leg,
        ))
    }
    fn has_gateway(&self) -> bool {
        self.gateway.is_some()
    }
    /// OpenRouter `POST /api/v1/audio/transcriptions`: base64 audio, data collection denied and
    /// zero data retention required (ADR 0021). One model per request; the caller owns fallback.
    async fn transcribe(
        &self,
        route: &Route,
        model: &str,
        audio: &[u8],
        container: &str,
        language: Option<&str>,
    ) -> Result<engine_core::transcribe::Transcription> {
        use base64::Engine as _;
        if self.anthropic {
            bail!("the direct Anthropic route has no transcription endpoint");
        }
        // Transcription stays on OpenRouter whatever serves the text tasks (ADR 0030).
        let (key, url) = if self.zai {
            let (key, url) = self
                .audio
                .as_ref()
                .context("transcription needs OPENROUTER_API_KEY")?;
            (key.as_str(), url.as_str())
        } else {
            (self.key.as_str(), self.url.as_str())
        };
        let endpoint = route
            .endpoint
            .as_deref()
            .context("transcription route has no endpoint")?;
        let mut body = json!({
            "model": model,
            "input_audio": {
                "data": base64::engine::general_purpose::STANDARD.encode(audio),
                "format": container,
            },
            "response_format": "verbose_json",
            "temperature": 0,
            "provider": {"data_collection": "deny"},
        });
        if route.zdr {
            body["provider"]["zdr"] = json!(true);
        }
        if let Some(language) = language {
            body["language"] = json!(language);
        }
        let response = self
            .client
            .post(audio_url(url, endpoint))
            .bearer_auth(key)
            .header("HTTP-Referer", "https://duolify.online")
            .header("X-Title", "Duolify")
            .json(&body)
            .send()
            .await
            .map_err(|e| anyhow::anyhow!("transcription request failed: {}", e.without_url()))?;
        let status = response.status();
        if !status.is_success() {
            return Err(engine_core::transcribe::HttpStatus(status.as_u16()).into());
        }
        let value: Value = response.json().await.context("transcription response")?;
        let text = value["text"]
            .as_str()
            .context("transcription response has no text")?
            .to_string();
        let usage = &value["usage"];
        let cost = usage["cost"]
            .as_f64()
            .filter(|c| c.is_finite() && *c >= 0.0);
        Ok(engine_core::transcribe::Transcription {
            text,
            language: language_code(&value["language"]),
            seconds: usage["seconds"].as_f64().unwrap_or_default(),
            cost_nanos: cost.map_or(0, |c| (c * 1e9).round() as u64),
            cost_reported: cost.is_some(),
            confidence: value["confidence"]
                .as_f64()
                .filter(|c| c.is_finite() && (0.0..=1.0).contains(c)),
            model: model.into(),
        })
    }
}
/// The SSE parser for one chat stream. Behind a gateway, errors are sanitized categories and the
/// gateway leg also reads the gateway's own error shape.
fn response_stream(
    response: reqwest::Response,
    anthropic: bool,
    name: &'static str,
    model: String,
    leg: Leg,
) -> CompletionStream {
    let via_gateway = leg.via_gateway();
    // Served model and reasoning tokens arrive in chunks; share them with the usage event.
    let served = std::sync::Arc::new(std::sync::Mutex::new((None::<String>, 0_u32)));
    let output = stream::unfold(
        (
            Box::pin(response.bytes_stream()),
            Vec::<u8>::new(),
            false,
            None::<u32>,
            None::<u32>,
            0_u32,
            0_u32,
            false,
        ),
        move |(
            mut bytes,
            mut buffer,
            mut done,
            mut input,
            mut output,
            mut write,
            mut read,
            mut emitted,
        )| {
            let model = model.clone();
            let served = served.clone();
            async move {
                loop {
                    if let Some(pos) = buffer.iter().position(|b| *b == b'\n') {
                        let line = match String::from_utf8(buffer.drain(..=pos).collect()) {
                            Ok(s) => s,
                            Err(e) => {
                                return Some((
                                    Err(decode_error(leg, e)),
                                    (bytes, buffer, true, input, output, write, read, emitted),
                                ));
                            }
                        };
                        if let Some(data) = line.trim().strip_prefix("data:") {
                            let data = data.trim();
                            if data == "[DONE]" {
                                done = true;
                                continue;
                            }
                            let v: Value = match serde_json::from_str(data) {
                                Ok(v) => v,
                                Err(e) => {
                                    return Some((
                                        Err(decode_error(leg, e)),
                                        (bytes, buffer, true, input, output, write, read, emitted),
                                    ));
                                }
                            };
                            let gateway_error = via_gateway
                                && v["errors"].as_array().is_some_and(|e| !e.is_empty());
                            if v["type"] == "error" || !v["error"].is_null() || gateway_error {
                                let error = match llm_gateway::classify(
                                    reqwest::StatusCode::OK,
                                    &v,
                                    via_gateway,
                                ) {
                                    Some(error) => error.into(),
                                    None => anyhow::anyhow!("provider stream error"),
                                };
                                return Some((
                                    Err(error),
                                    (bytes, buffer, true, input, output, write, read, true),
                                ));
                            }
                            let count = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
                            if anthropic {
                                if let Some(n) =
                                    count(&v["message"]["usage"]["cache_creation_input_tokens"])
                                {
                                    write = n
                                }
                                if let Some(n) =
                                    count(&v["message"]["usage"]["cache_read_input_tokens"])
                                {
                                    read = n
                                }
                                if let Some(n) = count(&v["message"]["usage"]["input_tokens"]) {
                                    input = Some(n);
                                }
                                if let Some(n) = count(&v["usage"]["output_tokens"]) {
                                    output = Some(n);
                                }
                                if v["type"] == "message_stop" {
                                    done = true;
                                }
                            } else {
                                if let Some(n) =
                                    count(&v["usage"]["prompt_tokens_details"]["cached_tokens"])
                                {
                                    read = n
                                }
                                if let Some(n) = count(&v["usage"]["prompt_tokens"]) {
                                    input = Some(n);
                                }
                                if let Some(n) = count(&v["usage"]["completion_tokens"]) {
                                    output = Some(n);
                                }
                                if let Some(n) = count(
                                    &v["usage"]["completion_tokens_details"]["reasoning_tokens"],
                                ) {
                                    served.lock().unwrap().1 = n;
                                }
                                if let Some(m) = v["model"].as_str().filter(|m| !m.is_empty()) {
                                    served.lock().unwrap().0 = Some(m.to_owned());
                                }
                            }
                            let delta = if anthropic {
                                v["delta"]["text"].as_str()
                            } else {
                                v["choices"][0]["delta"]["content"].as_str()
                            };
                            if let Some(text) = delta {
                                return Some((
                                    Ok(StreamEvent::Delta(text.to_owned())),
                                    (bytes, buffer, done, input, output, write, read, emitted),
                                ));
                            }
                        }
                    } else if done {
                        if emitted {
                            return None;
                        }
                        emitted = true;
                        let usage = Completion {
                            text: String::new(),
                            provider: name.into(),
                            model: {
                                let guard = served.lock().unwrap();
                                guard.0.clone().unwrap_or(model)
                            },
                            input_tokens: if anthropic {
                                input.unwrap_or(0)
                            } else {
                                input.unwrap_or(0).saturating_sub(read)
                            },
                            output_tokens: billed_output(
                                output.unwrap_or(0),
                                served.lock().unwrap().1,
                            ),
                            cache_write_tokens: write,
                            cache_read_tokens: read,
                            usage_unavailable: input.is_none() || output.is_none(),
                            transport: None,
                        };
                        return Some((
                            Ok(StreamEvent::Usage(usage)),
                            (bytes, buffer, done, input, output, write, read, emitted),
                        ));
                    } else {
                        match bytes.next().await {
                            Some(Ok(b)) => buffer.extend_from_slice(&b),
                            Some(Err(e)) => {
                                let e = match leg {
                                    Leg::Plain => e.into(),
                                    _ => llm_gateway::send_error(&e, via_gateway).into(),
                                };
                                return Some((
                                    Err(e),
                                    (bytes, buffer, true, input, output, write, read, true),
                                ));
                            }
                            None => {
                                return Some((
                                    Err(if via_gateway {
                                        GatewayError::Unavailable(GatewayReason::TransportError)
                                            .into()
                                    } else {
                                        anyhow::anyhow!("provider stream ended before completion")
                                    }),
                                    (bytes, Vec::new(), true, input, output, write, read, true),
                                ));
                            }
                        }
                    }
                }
            }
        },
    );
    Box::pin(output)
}
/// An undecodable SSE line. Behind a gateway it is a sanitized transport failure, gateway-side
/// on the gateway leg so the caller may send its next attempt direct.
fn decode_error(leg: Leg, error: impl Into<anyhow::Error>) -> anyhow::Error {
    match leg {
        Leg::Plain => error.into(),
        Leg::Gateway => GatewayError::Unavailable(GatewayReason::TransportError).into(),
        Leg::Direct => GatewayError::Transport.into(),
    }
}
/// Reasoning tokens bill as output. OpenAI-style `completion_tokens` already includes them;
/// if a provider reports more reasoning than completion tokens they must be reported separately.
fn billed_output(completion: u32, reasoning: u32) -> u32 {
    if reasoning > completion {
        completion.saturating_add(reasoning)
    } else {
        completion
    }
}
/// Deterministic mock backend behind the production route identity: the configured provider
/// name (`LLM_PROVIDER`) and the same per-task model ids as live, so a quote the API builds for
/// live is the quote mock mode accepts. Only the transport differs.
pub struct RouteMock(pub &'static str);
#[async_trait]
impl LlmProvider for RouteMock {
    fn name(&self) -> &'static str {
        self.0
    }
    fn is_fixture(&self) -> bool {
        true
    }
    async fn transcribe(
        &self,
        route: &Route,
        model: &str,
        audio: &[u8],
        container: &str,
        language: Option<&str>,
    ) -> Result<engine_core::transcribe::Transcription> {
        engine_core::MockProvider
            .transcribe(route, model, audio, container, language)
            .await
    }
    async fn complete(&self, model: &str, input: &str) -> Result<Completion> {
        let mut c = engine_core::MockProvider.complete(model, input).await?;
        c.provider = self.0.into();
        Ok(c)
    }
    async fn stream(&self, model: &str, input: &str) -> Result<CompletionStream> {
        let name = self.0;
        let inner = engine_core::MockProvider.stream(model, input).await?;
        Ok(Box::pin(inner.map(move |event| {
            event.map(|e| match e {
                StreamEvent::Usage(mut u) => {
                    u.provider = name.into();
                    StreamEvent::Usage(u)
                }
                other => other,
            })
        })))
    }
}

/// OpenRouter chat completions; its audio endpoints share the API root.
const OPENROUTER_CHAT_URL: &str = "https://openrouter.ai/api/v1/chat/completions";

/// The engine's router for `mode` (`mock` or `live`) and the LLM provider in the environment
/// (`LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_REASONING_EFFORT`; ADR 0030).
pub fn router(mode: &str) -> Result<engine_core::ProviderRouter> {
    router_with(mode, &engine_core::LlmConfig::from_env()?)
}

pub fn router_with(
    mode: &str,
    cfg: &engine_core::LlmConfig,
) -> Result<engine_core::ProviderRouter> {
    use std::sync::Arc;
    match mode {
        "mock" => {
            let name = cfg.provider.name();
            let mut router = engine_core::ProviderRouter::new(
                Arc::new(RouteMock(name)),
                Arc::new(RouteMock(name)),
            )?;
            router.models = router.models.with_llm(cfg);
            Ok(router)
        }
        "live" => {
            let key = |k: &str| std::env::var(k).ok();
            let (router, key) = router_live(
                cfg,
                key(cfg.provider.key_var()),
                key("OPENROUTER_API_KEY"),
                GatewayConfig::from_env(cfg.provider)?,
                false,
            )?;
            install_skill_router(cfg.provider, key);
            Ok(router)
        }
        other => bail!("unknown provider mode: '{other}'"),
    }
}

/// Live router for a promotable eval run: the configured provider and model only (`LlmConfig`).
/// Every text task retries its own model instead of falling back to another, a Z.ai route has
/// no OpenRouter audio key, and redirects fail the attempt. Both live providers install their
/// skill router. The Decisions fast guard stays part of the OpenRouter route (ADR 0025).
pub fn eval_router(cfg: &engine_core::LlmConfig) -> Result<engine_core::ProviderRouter> {
    // Eval runs never use the AI Gateway: the evidence covers the configured route itself.
    let (router, key) = router_live(
        cfg,
        std::env::var(cfg.provider.key_var()).ok(),
        None,
        None,
        true,
    )?;
    install_skill_router(cfg.provider, key);
    Ok(router)
}

#[cfg(test)]
fn eval_router_with(
    cfg: &engine_core::LlmConfig,
    key: Option<String>,
) -> Result<engine_core::ProviderRouter> {
    Ok(router_live(cfg, key, None, None, true)?.0)
}

/// The app's live router from explicit keys and gateway (`router_with("live")` reads them from
/// the environment and also installs the configured skill router).
pub fn router_from(
    cfg: &engine_core::LlmConfig,
    key: Option<String>,
    openrouter: Option<String>,
    gateway: Option<GatewayConfig>,
) -> Result<engine_core::ProviderRouter> {
    Ok(router_live(cfg, key, openrouter, gateway, false)?.0)
}

/// Live router from explicit keys: `key` is the selected provider's key, `openrouter` the
/// OpenRouter key (transcription on a Z.ai engine; optional there), `gateway` the optional AI
/// Gateway for chat completions. `pinned` builds the eval route (`eval_router`), which never
/// uses a gateway. Returns the router and the validated provider key.
fn router_live(
    cfg: &engine_core::LlmConfig,
    key: Option<String>,
    openrouter: Option<String>,
    gateway: Option<GatewayConfig>,
    pinned: bool,
) -> Result<(engine_core::ProviderRouter, String)> {
    use std::sync::Arc;
    let nonempty = |v: Option<String>| v.filter(|v| !v.trim().is_empty());
    let var = cfg.provider.key_var();
    let key = nonempty(key).with_context(|| format!("{var} missing or empty"))?;
    let url = cfg.chat_url();
    let provider = match cfg.provider {
        engine_core::LlmProviderKind::Zai => {
            let audio = nonempty(openrouter).map(|k| (k, OPENROUTER_CHAT_URL.to_string()));
            HttpProvider::zai(key.clone(), url, audio)
        }
        engine_core::LlmProviderKind::OpenRouter => HttpProvider::openrouter(key.clone(), url),
    };
    let provider: Arc<dyn engine_core::LlmProvider> = Arc::new(if pinned {
        anyhow::ensure!(gateway.is_none(), "eval routes never use the AI Gateway");
        provider.without_redirects()
    } else {
        provider.with_gateway(gateway)?
    });
    let mut router = engine_core::ProviderRouter::new(provider.clone(), provider)?;
    router.models = router.models.with_llm(cfg);
    if pinned {
        router.models = router.models.without_model_fallbacks();
    }
    Ok((router, key))
}

fn install_skill_router(provider: engine_core::LlmProviderKind, key: String) {
    state::install_from_env(provider);
    match provider {
        engine_core::LlmProviderKind::Zai => {
            engine_core::router::install(std::sync::Arc::new(
                zai_skill_router::ZaiSkillRouter::new(key, zai_skill_router::ENDPOINT.into()),
            ));
        }
        engine_core::LlmProviderKind::OpenRouter => install_decisions(key),
    }
}

/// The OpenRouter Decisions skill router and fast input guard (ADR 0025).
fn install_decisions(openrouter: String) {
    use std::sync::Arc;
    engine_core::router::install(Arc::new(decisions::DecisionsRouter::new(
        openrouter.clone(),
        decisions::ENDPOINT.into(),
        decisions::ROUTER_MODEL.into(),
    )));
    engine_core::guard::install_fast(Arc::new(decisions::DecisionsGuard::new(
        openrouter,
        decisions::ENDPOINT.into(),
        // `EVAL_GUARD_MODEL` swaps the fast guard model for one comparison run (engine-eval
        // stamps such a report as `model_override`, never promotable).
        std::env::var("EVAL_GUARD_MODEL")
            .ok()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| decisions::GUARD_MODEL.into()),
    )));
}

#[cfg(test)]
mod truncation_tests {
    use super::*;

    #[test]
    fn identifies_provider_output_limits() {
        assert_eq!(
            truncation_reason(&json!({"choices":[{"finish_reason":"length"}]}), false),
            Some("finish_reason=length")
        );
        assert_eq!(
            truncation_reason(&json!({"stop_reason":"max_tokens"}), true),
            Some("stop_reason=max_tokens")
        );
        assert_eq!(
            truncation_reason(&json!({"choices":[{"finish_reason":"stop"}]}), false),
            None
        );
    }
}

#[cfg(test)]
mod zai_tests {
    use super::*;
    use engine_core::{LlmConfig, Models};

    fn body(p: &HttpProvider, route: &Route) -> (reqwest::Request, Value) {
        let req = p
            .request(&p.body_model(route, &route.model, "{\"task\":\"chat\"}", false, 300))
            .build()
            .unwrap();
        let body = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap()).unwrap();
        (req, body)
    }

    #[test]
    fn zai_request_sends_reasoning_effort_and_no_openrouter_fields() {
        let cfg = LlmConfig::from_lookup(|_| None).unwrap();
        let models = Models::embedded().unwrap().with_llm(&cfg);
        let p = HttpProvider::zai("k".into(), cfg.chat_url(), None);
        assert_eq!(p.name(), "zai");
        let route = models.tasks["course_screen"].attempt_route(false);
        let (req, body) = body(&p, &route);
        assert_eq!(
            req.url().as_str(),
            "https://api.z.ai/api/paas/v4/chat/completions"
        );
        assert_eq!(req.headers()["authorization"], "Bearer k");
        assert!(req.headers().get("HTTP-Referer").is_none());
        assert_eq!(body["model"], "glm-5.3-flash");
        assert_eq!(body["reasoning_effort"], "low");
        assert_eq!(body["max_tokens"], 300);
        // Z.ai rejects a disabled `thinking`; OpenRouter-only fields are never sent.
        for field in ["thinking", "reasoning", "provider"] {
            assert!(body.get(field).is_none(), "{field} in {body}");
        }
        assert!(body["response_format"].is_object());
    }

    #[test]
    fn zai_maps_none_effort_to_low_for_glm() {
        let p = HttpProvider::zai("k".into(), "http://x/chat/completions".into(), None);
        let route = Route {
            model: "glm-5.3-flash".into(),
            reasoning: [("glm-5.3-flash".to_string(), "none".to_string())].into(),
            ..Route::default()
        };
        assert_eq!(body(&p, &route).1["reasoning_effort"], "low");
    }

    #[test]
    fn openrouter_request_is_unchanged() {
        let models = Models::embedded().unwrap();
        let p = HttpProvider::openrouter("k".into(), LlmConfig::openrouter().chat_url());
        assert_eq!(p.name(), "openrouter");
        let (req, body) = body(&p, &models.tasks["chat"].attempt_route(false));
        assert_eq!(
            req.url().as_str(),
            "https://openrouter.ai/api/v1/chat/completions"
        );
        assert_eq!(body["model"], "tencent/hy4-flash");
        assert_eq!(body["reasoning"], json!({"effort":"none"}));
        assert_eq!(body["provider"]["data_collection"], "deny");
        assert!(body.get("reasoning_effort").is_none());
    }

    #[tokio::test]
    async fn zai_transcription_without_openrouter_key_fails_closed() {
        let models = Models::embedded().unwrap();
        let p = HttpProvider::zai(
            "k".into(),
            "http://127.0.0.1:9/chat/completions".into(),
            None,
        );
        let route = models.tasks["transcribe"].attempt_route(false);
        let err = p
            .transcribe(&route, &route.model, &[1, 2], "wav", None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("OPENROUTER_API_KEY"), "{err}");
    }

    #[test]
    fn mock_router_serves_the_configured_identity() {
        let zai = router_with("mock", &LlmConfig::from_lookup(|_| None).unwrap()).unwrap();
        assert_eq!(zai.primary.name(), "zai");
        assert_eq!(zai.fallback.name(), "zai");
        assert_eq!(zai.models.tasks["lesson"].model, "glm-5.3-flash");
        let or = router_with("mock", &LlmConfig::openrouter()).unwrap();
        assert_eq!(or.primary.name(), "openrouter");
        assert_eq!(or.models.tasks["lesson"].model, "tencent/hy4-flash");
    }

    fn text_tasks(r: &engine_core::ProviderRouter) -> Vec<&engine_core::Model> {
        r.models
            .tasks
            .values()
            .filter(|m| m.endpoint.is_none())
            .collect()
    }

    #[test]
    fn eval_router_pins_every_text_task_to_the_configured_model() {
        let cfg = LlmConfig::from_lookup(|_| None).unwrap();
        let r = eval_router_with(&cfg, Some("z".into())).unwrap();
        assert_eq!((r.primary.name(), r.fallback.name()), ("zai", "zai"));
        for m in text_tasks(&r) {
            assert_eq!(m.model, "glm-5.3-flash");
            assert_eq!(m.fallback_model, "glm-5.3-flash");
            assert_eq!(m.fallback_models, vec!["glm-5.3-flash".to_string()]);
        }
        // OpenRouter on models.toml: each task retries its own primary, never a fallback model.
        let r = eval_router_with(&LlmConfig::openrouter(), Some("o".into())).unwrap();
        assert_eq!(r.primary.name(), "openrouter");
        for m in text_tasks(&r) {
            assert_eq!(m.fallback_model, m.model);
            assert_eq!(m.fallback_models, vec![m.model.clone()]);
        }
        let err = eval_router_with(&cfg, None).err().unwrap();
        assert!(err.to_string().contains("ZAI_API_KEY"), "{err}");
    }

    #[test]
    fn eval_router_members_report_the_configured_endpoint() {
        let cfg = LlmConfig::from_lookup(|k| {
            (k == "LLM_BASE_URL").then(|| "https://proxy.example/v4/".into())
        })
        .unwrap();
        let r = eval_router_with(&cfg, Some("z".into())).unwrap();
        assert_eq!(r.primary.base_url(), "https://proxy.example/v4");
        assert_eq!(r.fallback.base_url(), cfg.base_url);
        let r = eval_router_with(&LlmConfig::openrouter(), Some("o".into())).unwrap();
        assert_eq!(r.primary.base_url(), "https://openrouter.ai/api/v1");
    }

    /// `duolify-eval --judge` runs the judge on the eval router's `chat` task: on the default
    /// route that is Z.ai `glm-5.3-flash`, never OpenRouter.
    #[test]
    fn the_eval_judge_stays_on_zai_by_default() {
        let cfg = LlmConfig::from_lookup(|_| None).unwrap();
        let r = eval_router_with(&cfg, Some("z".into())).unwrap();
        let judge = r.models.tasks["chat"].primary_route();
        assert_eq!(
            (r.primary.name(), r.fallback.name(), judge.model.as_str()),
            ("zai", "zai", "glm-5.3-flash")
        );
        assert!(judge.fallbacks.iter().all(|m| m == "glm-5.3-flash"));
        assert_eq!(r.primary.base_url(), "https://api.z.ai/api/paas/v4");
    }

    #[tokio::test]
    async fn eval_router_never_calls_openrouter_audio_on_zai() {
        let cfg = LlmConfig::from_lookup(|_| None).unwrap();
        let r = eval_router_with(&cfg, Some("z".into())).unwrap();
        let route = r.models.tasks["transcribe"].attempt_route(false);
        let err = r
            .primary
            .transcribe(&route, &route.model, &[1, 2], "wav", None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("OPENROUTER_API_KEY"), "{err}");
    }

    #[tokio::test]
    async fn eval_router_refuses_redirects_the_app_router_follows() {
        use wiremock::{Mock, MockServer, ResponseTemplate, matchers};
        let server = MockServer::start().await;
        Mock::given(matchers::path("/v4/chat/completions"))
            .respond_with(ResponseTemplate::new(307).insert_header(
                "location",
                format!("{}/other/chat/completions", server.uri()),
            ))
            .mount(&server)
            .await;
        Mock::given(matchers::path("/other/chat/completions"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "model": "other-model",
                "choices": [{"message": {"content": "hi"}}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1}
            })))
            .mount(&server)
            .await;
        let base = format!("{}/v4", server.uri());
        let cfg = LlmConfig::from_lookup(|k| (k == "LLM_BASE_URL").then(|| base.clone())).unwrap();
        let route = Route {
            model: "glm-5.3-flash".into(),
            ..Route::default()
        };
        let (app, _) = router_live(&cfg, Some("z".into()), None, None, false).unwrap();
        let served = app.primary.complete_route(&route, "x", 10).await.unwrap();
        assert_eq!(served.model, "other-model");
        let pinned = eval_router_with(&cfg, Some("z".into())).unwrap();
        let err = pinned
            .primary
            .complete_route(&route, "x", 10)
            .await
            .unwrap_err();
        assert!(format!("{err:#}").contains("redirect"), "{err:#}");
    }

    #[test]
    fn live_router_requires_the_selected_provider_key() {
        // `router_live` takes keys explicitly so the test never reads the real environment.
        let cfg = LlmConfig::from_lookup(|_| None).unwrap();
        let err = router_live(&cfg, None, None, None, false).err().unwrap();
        assert!(err.to_string().contains("ZAI_API_KEY"), "{err}");
        // A Z.ai key does not serve the OpenRouter text route.
        let err = router_live(
            &LlmConfig::openrouter(),
            Some(" ".into()),
            Some("z".into()),
            None,
            false,
        )
        .err()
        .unwrap();
        assert!(err.to_string().contains("OPENROUTER_API_KEY"), "{err}");
        let (live, key) = router_live(&cfg, Some("z".into()), None, None, false).unwrap();
        assert_eq!(key, "z");
        assert_eq!(live.primary.name(), "zai");
        assert_eq!(live.models.tasks["chat"].model, "glm-5.3-flash");
    }
}

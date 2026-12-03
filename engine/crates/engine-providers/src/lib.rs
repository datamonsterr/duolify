pub mod decisions;
pub mod elevenlabs;
mod llm_gateway;
pub mod openrouter_tts;
pub mod state;
use anyhow::{Context, Result, bail};
use async_trait::async_trait;
use engine_core::{
    Completion, CompletionStream, GatewayBudget, GatewayCacheStatus, GatewayReason, LlmProvider,
    LlmTransport, LlmTransportError, Route, StreamEvent,
};
use futures::{StreamExt, stream};
pub use llm_gateway::GatewayConfig;
use llm_gateway::{Gateway, GatewayFailure};
use serde_json::{Value, json};
use std::{future::Future, time::Duration};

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
    /// Routes chat completions through the AI Gateway, with a bounded direct fallback to `url`.
    /// `None` leaves the provider unchanged.
    pub fn with_gateway(mut self, config: Option<GatewayConfig>) -> Result<Self> {
        if let Some(config) = config {
            if self.anthropic {
                bail!("the direct Anthropic route has no AI Gateway");
            }
            self.gateway = Some(Gateway::new(config)?);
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
    /// Single-model routes for a fallback chain; `None` when the route is already one model.
    fn chain(&self, route: &Route) -> Option<Vec<Route>> {
        if self.anthropic || route.fallbacks.is_empty() {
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
    fn request(
        &self,
        route: &Route,
        input: &str,
        streaming: bool,
        max_output: u32,
    ) -> reqwest::RequestBuilder {
        self.request_model(route, &route.model, input, streaming, max_output)
    }
    /// One request for one model id; the reasoning effort is looked up per model.
    fn request_model(
        &self,
        route: &Route,
        model: &str,
        input: &str,
        streaming: bool,
        max_output: u32,
    ) -> reqwest::RequestBuilder {
        let body = self.body_model(route, model, input, streaming, max_output);
        self.authorize(self.client.post(&self.url)).json(&body)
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
            messages.push(json!({"role":"assistant","content":repair.previous}));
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
    /// One chat attempt through the gateway, then at most one direct retry of the same body,
    /// only for a gateway-side failure before any output, within the route's attempt budget.
    async fn via_gateway<T, F, Fut>(
        &self,
        gateway: &Gateway,
        route: &Route,
        body: &Value,
        parse: F,
    ) -> Result<(T, Option<LlmTransport>)>
    where
        F: Fn(reqwest::Response, bool) -> Fut,
        Fut: Future<Output = Result<T>>,
    {
        let public = route.gateway_cache_public;
        let budget = route.gateway_budget.unwrap_or(GatewayBudget {
            timeout: Duration::from_secs(30),
            may_retry_billable: true,
        });
        let started = tokio::time::Instant::now();
        let gateway_window = budget.timeout / 2;
        let response = llm_gateway::try_gateway(gateway_window, async {
            Ok(self
                .authorize(gateway.request(body, public))
                .json(body)
                .send()
                .await
                .map_err(reqwest::Error::without_url)?)
        })
        .await;
        let result = match response {
            Ok(response) => {
                let remaining = gateway_window.saturating_sub(started.elapsed());
                let cache = llm_gateway::cache_status(&response, public);
                match llm_gateway::check_gateway_response(response, remaining).await {
                    Ok(response) => {
                        llm_gateway::try_gateway(remaining, async {
                            Ok((parse(response, true).await?, LlmTransport::Gateway(cache)))
                        })
                        .await
                    }
                    Err(error) => Err((GatewayFailure::classify(&error), error)),
                }
            }
            Err(error) => Err(error),
        };
        match result {
            Ok((value, transport)) => Ok((value, Some(transport))),
            Err((failure, error)) => {
                let remaining = budget.timeout.saturating_sub(started.elapsed());
                if !remaining.is_zero()
                    && let Some(transport) =
                        failure.and_then(|failure| failure.fallback(self.name(), budget))
                {
                    let direct = async {
                        let response = self.request_body(body).send().await?.error_for_status()?;
                        parse(response, false).await
                    };
                    let result = tokio::time::timeout(remaining, direct)
                        .await
                        .unwrap_or_else(|_| Err(anyhow::anyhow!("direct LLM provider timeout")));
                    return with_transport(result, transport);
                }
                let cache = if public {
                    GatewayCacheStatus::Unknown
                } else {
                    GatewayCacheStatus::Bypass
                };
                with_transport(Err(error), LlmTransport::Gateway(cache))
            }
        }
    }
    fn request_body(&self, body: &Value) -> reqwest::RequestBuilder {
        self.authorize(self.client.post(&self.url)).json(body)
    }
}

fn with_transport<T>(
    result: Result<T>,
    transport: LlmTransport,
) -> Result<(T, Option<LlmTransport>)> {
    result
        .map(|value| (value, Some(transport)))
        .map_err(|source| LlmTransportError { transport, source }.into())
}

/// A JSON answer; through the gateway, a 200 that carries the gateway's own error is a failure.
async fn json_response(response: reqwest::Response, via_gateway: bool) -> Result<Value> {
    let value: Value = response.json().await?;
    if via_gateway
        && let Some(reason) = llm_gateway::classify_response(reqwest::StatusCode::OK, &value)
    {
        return Err(GatewayFailure::after_send(reason).into());
    }
    Ok(value)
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
                    Err(e) => last = Some(e),
                }
            }
            return Err(last.context("empty model chain")?);
        }
        let model = route.model.as_str();
        let (value, transport) = match &self.gateway {
            None => (
                self.request(route, input, false, max_output)
                    .send()
                    .await?
                    .error_for_status()?
                    .json::<Value>()
                    .await?,
                None,
            ),
            Some(gateway) => {
                let body = self.body_model(route, model, input, false, max_output);
                self.via_gateway(gateway, route, &body, json_response)
                    .await?
            }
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
            transport,
        })
    }
    async fn stream_route(&self, route: &Route, input: &str) -> Result<CompletionStream> {
        Ok(self.stream_route_with_transport(route, input).await?.0)
    }
    async fn stream_route_with_transport(
        &self,
        route: &Route,
        input: &str,
    ) -> Result<(CompletionStream, Option<LlmTransport>)> {
        if let Some(chain) = self.chain(route) {
            let mut last = None;
            for sub in chain {
                match self.stream_route_with_transport(&sub, input).await {
                    Ok(done) => return Ok(done),
                    Err(e) => last = Some(e),
                }
            }
            return Err(last.context("empty model chain")?);
        }
        let (anthropic, name, model) = (self.anthropic, self.name(), route.model.clone());
        let Some(gateway) = &self.gateway else {
            let response = self
                .request(route, input, true, route.stream_output_tokens.unwrap_or(4096))
                .send()
                .await?
                .error_for_status()?;
            return Ok((
                response_stream(response, anthropic, name, model, false),
                None,
            ));
        };
        let body = self.body_model(route, &route.model, input, true, route.stream_output_tokens.unwrap_or(4096));
        let (stream, transport) = self
            .via_gateway(gateway, route, &body, |response, via_gateway| {
                let model = model.clone();
                async move {
                    if via_gateway
                        && response
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|value| value.to_str().ok())
                            .is_some_and(|value| value.starts_with("application/json"))
                    {
                        json_response(response, true).await?;
                        bail!("gateway returned JSON in place of a provider stream");
                    }
                    let mut stream = response_stream(response, anthropic, name, model, via_gateway);
                    // Wait for the first visible event inside the attempt budget. Once it is
                    // returned, the stream has no retry path: an error after a delta ends it.
                    let first = stream
                        .next()
                        .await
                        .context("provider stream ended before completion")??;
                    Ok(Box::pin(stream::once(async { Ok(first) }).chain(stream))
                        as CompletionStream)
                }
            })
            .await?;
        let stream = stream.map(move |event| {
            event.map(|event| match event {
                StreamEvent::Usage(mut usage) => {
                    usage.transport = transport;
                    StreamEvent::Usage(usage)
                }
                other => other,
            })
        });
        Ok((Box::pin(stream), transport))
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
/// The SSE parser for one chat stream. `via_gateway` adds the gateway's error shapes and skips
/// empty deltas, so the first event that ends gateway fallback is visible output.
fn response_stream(
    response: reqwest::Response,
    anthropic: bool,
    name: &'static str,
    model: String,
    via_gateway: bool,
) -> CompletionStream {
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
                                    Err(e.into()),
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
                                        Err(e.into()),
                                        (bytes, buffer, true, input, output, write, read, emitted),
                                    ));
                                }
                            };
                            let gateway_error = via_gateway
                                && v["errors"].as_array().is_some_and(|e| !e.is_empty());
                            if v["type"] == "error" || !v["error"].is_null() || gateway_error {
                                let error = match via_gateway
                                    .then(|| {
                                        llm_gateway::classify_response(reqwest::StatusCode::OK, &v)
                                    })
                                    .flatten()
                                {
                                    Some(reason) => GatewayFailure::after_send(reason).into(),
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
                            if let Some(text) = delta.filter(|t| !via_gateway || !t.is_empty()) {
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
                                let e = if via_gateway { e.without_url() } else { e };
                                return Some((
                                    Err(e.into()),
                                    (bytes, buffer, true, input, output, write, read, true),
                                ));
                            }
                            None => {
                                return Some((
                                    Err(if via_gateway {
                                        GatewayFailure::after_send(GatewayReason::TransportError)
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
            let built = router_live(
                cfg,
                key(cfg.provider.key_var()),
                key("OPENROUTER_API_KEY"),
                GatewayConfig::from_env(cfg.provider)?,
                false,
            )?;
            if cfg.provider == engine_core::LlmProviderKind::OpenRouter {
                install_decisions(built.1.expect("openrouter key checked"));
            }
            Ok(built.0)
        }
        other => bail!("unknown provider mode: '{other}'"),
    }
}

/// Live router for a promotable eval run: the configured provider and model only (`LlmConfig`).
/// Every text task retries its own model instead of falling back to another, a Z.ai route has
/// no OpenRouter audio key, and redirects fail the attempt. The OpenRouter Decisions router and
/// fast guard stay part of an OpenRouter route (ADR 0025).
pub fn eval_router(cfg: &engine_core::LlmConfig) -> Result<engine_core::ProviderRouter> {
    let router = eval_router_with(cfg, std::env::var(cfg.provider.key_var()).ok())?;
    if cfg.provider == engine_core::LlmProviderKind::OpenRouter
        && let Ok(key) = std::env::var(cfg.provider.key_var())
    {
        install_decisions(key);
    }
    Ok(router)
}

fn eval_router_with(
    cfg: &engine_core::LlmConfig,
    key: Option<String>,
) -> Result<engine_core::ProviderRouter> {
    // Eval runs never use the AI Gateway: the evidence covers the configured route itself.
    Ok(router_live(cfg, key, None, None, true)?.0)
}

/// The app's live router from explicit keys and gateway (`router_with("live")` reads them from
/// the environment and also installs the OpenRouter Decisions router).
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
/// uses a gateway. Returns the router and, for the OpenRouter provider, its key.
fn router_live(
    cfg: &engine_core::LlmConfig,
    key: Option<String>,
    openrouter: Option<String>,
    gateway: Option<GatewayConfig>,
    pinned: bool,
) -> Result<(engine_core::ProviderRouter, Option<String>)> {
    use std::sync::Arc;
    let nonempty = |v: Option<String>| v.filter(|v| !v.trim().is_empty());
    let var = cfg.provider.key_var();
    let key = nonempty(key).with_context(|| format!("{var} missing or empty"))?;
    let url = cfg.chat_url();
    let (provider, decisions) = match cfg.provider {
        engine_core::LlmProviderKind::Zai => {
            let audio = nonempty(openrouter).map(|k| (k, OPENROUTER_CHAT_URL.to_string()));
            (HttpProvider::zai(key, url, audio), None)
        }
        engine_core::LlmProviderKind::OpenRouter => {
            (HttpProvider::openrouter(key.clone(), url), Some(key))
        }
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
    Ok((router, decisions))
}

/// The OpenRouter Decisions skill router and fast input guard (ADR 0025). Only an OpenRouter
/// text route installs them; on Z.ai the default skill sets and the chat classifier serve.
fn install_decisions(openrouter: String) {
    use std::sync::Arc;
    state::install_from_env();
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
            .request(route, "{\"task\":\"chat\"}", false, 300)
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
        let (live, decisions) = router_live(&cfg, Some("z".into()), None, None, false).unwrap();
        assert!(decisions.is_none());
        assert_eq!(live.primary.name(), "zai");
        assert_eq!(live.models.tasks["chat"].model, "glm-5.3-flash");
    }
}

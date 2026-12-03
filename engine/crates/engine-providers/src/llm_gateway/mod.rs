//! Cloudflare AI Gateway in front of the configured LLM text provider (CF-01, ADR 0026).
//!
//! `LLM_GATEWAY_URL` is the gateway root that stands in for `LLM_BASE_URL`: chat completions
//! are `<root>/chat/completions`. OpenRouter uses the built-in provider
//! (`.../v1/{account}/{gateway}/openrouter`), Z.ai a Custom Provider registered in the account
//! (`.../v1/{account}/{gateway}/custom-{slug}`). The gateway is transport only: the request body
//! and the provider's own `Authorization` header are the direct route's, the gateway token goes
//! in `cf-aig-authorization`, and attempt provenance stays `LLM_BASE_URL`.
use anyhow::{Context, Result, ensure};
use engine_core::{
    GatewayBudget, GatewayCacheStatus, GatewayReason, LlmProviderKind, LlmTransport,
};
use reqwest::{Client, RequestBuilder, Response, StatusCode, Url, header::HeaderValue};
use serde_json::Value;
use std::{future::Future, time::Duration};

#[cfg(test)]
mod tests;

const PUBLIC_CACHE_TTL: &str = "300";
const CACHE_KEY_VERSION: &[u8] = b"duolify:llm-gateway:1\0";
const CLOUDFLARE_GATEWAY_HOST: &str = "gateway.ai.cloudflare.com";

pub struct GatewayConfig {
    base: Url,
    authorization: Option<HeaderValue>,
}

impl GatewayConfig {
    /// `LLM_GATEWAY_URL` and `LLM_GATEWAY_TOKEN` for the configured provider; `None` (direct,
    /// exactly as without a gateway) when the URL is unset.
    pub fn from_env(provider: LlmProviderKind) -> Result<Option<Self>> {
        let read = |name| match std::env::var(name) {
            Ok(value) => Ok(Some(value)),
            Err(std::env::VarError::NotPresent) => Ok(None),
            Err(std::env::VarError::NotUnicode(_)) => anyhow::bail!("invalid UTF-8 in {name}"),
        };
        let url = read("LLM_GATEWAY_URL")?;
        let token = read("LLM_GATEWAY_TOKEN")?;
        Self::parse(provider, url.as_deref(), token.as_deref())
    }

    /// Errors never echo the URL or token: either may carry a credential.
    pub fn parse(
        provider: LlmProviderKind,
        url: Option<&str>,
        token: Option<&str>,
    ) -> Result<Option<Self>> {
        let url = url.map(str::trim).unwrap_or_default().trim_end_matches('/');
        let token = token.map(str::trim).filter(|token| !token.is_empty());
        if url.is_empty() {
            ensure!(
                token.is_none(),
                "LLM_GATEWAY_TOKEN requires LLM_GATEWAY_URL"
            );
            return Ok(None);
        }
        let base = Url::parse(url).ok().context("invalid LLM_GATEWAY_URL")?;
        let local = matches!(base.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        ensure!(
            (base.scheme() == "https" || (local && base.scheme() == "http"))
                && base.has_host()
                && !matches!(base.host_str(), Some("api.z.ai" | "openrouter.ai"))
                && base.username().is_empty()
                && base.password().is_none()
                && base.query().is_none()
                && base.fragment().is_none(),
            "invalid LLM_GATEWAY_URL: use an AI Gateway HTTPS root without credentials, query or fragment"
        );
        if base.host_str() == Some(CLOUDFLARE_GATEWAY_HOST) {
            let segments: Vec<_> = base.path_segments().into_iter().flatten().collect();
            let valid = match (provider, segments.as_slice()) {
                (LlmProviderKind::OpenRouter, ["v1", account, gateway, "openrouter"]) => {
                    !account.is_empty() && !gateway.is_empty()
                }
                (LlmProviderKind::Zai, ["v1", account, gateway, slug, ..]) => {
                    !account.is_empty()
                        && !gateway.is_empty()
                        && slug.strip_prefix("custom-").is_some_and(|s| !s.is_empty())
                }
                _ => false,
            };
            ensure!(
                valid,
                "invalid LLM_GATEWAY_URL: expected /v1/<account>/<gateway>/{}",
                match provider {
                    LlmProviderKind::OpenRouter => "openrouter",
                    LlmProviderKind::Zai => "custom-<slug> (an AI Gateway Custom Provider)",
                }
            );
        }
        let authorization = token
            .map(|token| {
                ensure!(
                    token.bytes().all(|byte| byte.is_ascii_graphic()),
                    "invalid LLM_GATEWAY_TOKEN"
                );
                let mut value = HeaderValue::from_str(&format!("Bearer {token}"))
                    .ok()
                    .context("invalid LLM_GATEWAY_TOKEN")?;
                value.set_sensitive(true);
                Ok::<_, anyhow::Error>(value)
            })
            .transpose()?;
        Ok(Some(Self {
            base,
            authorization,
        }))
    }

    pub(crate) fn chat_url(&self) -> Url {
        let mut url = self.base.clone();
        url.path_segments_mut()
            .expect("validated HTTP base URL")
            .pop_if_empty()
            .extend(["chat", "completions"]);
        url
    }
}

pub(crate) struct Gateway {
    config: GatewayConfig,
    /// No redirects and no client retries: one gateway request per attempt.
    client: Client,
}

impl Gateway {
    pub(crate) fn new(config: GatewayConfig) -> Result<Self> {
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()?;
        Ok(Self { config, client })
    }

    /// The gateway leg of one chat request, before the provider's own credentials are added.
    /// Logging is off and the gateway never retries; only a route marked public may be cached,
    /// under a key over the exact URL and body.
    pub(crate) fn request(&self, body: &Value, public: bool) -> RequestBuilder {
        let url = self.config.chat_url();
        let mut request = self
            .client
            .post(url.clone())
            .header("cf-aig-collect-log", "false")
            .header("cf-aig-max-attempts", "1")
            // Bill the provider key on the request, never Cloudflare Unified Billing.
            .header("cf-aig-no-wholesale", "true");
        if let Some(authorization) = &self.config.authorization {
            request = request.header("cf-aig-authorization", authorization);
        }
        if public {
            request
                .header("cf-aig-cache-key", cache_key(&url, body))
                .header("cf-aig-cache-ttl", PUBLIC_CACHE_TTL)
        } else {
            request.header("cf-aig-skip-cache", "true")
        }
    }
}

fn cache_key(url: &Url, body: &Value) -> String {
    use std::fmt::Write as _;
    let mut digest = ring::digest::Context::new(&ring::digest::SHA256);
    digest.update(CACHE_KEY_VERSION);
    digest.update(url.as_str().as_bytes());
    digest.update(b"\0");
    digest.update(body.to_string().as_bytes());
    let mut key = String::with_capacity(64);
    for byte in digest.finish().as_ref() {
        write!(key, "{byte:02x}").expect("writing to String cannot fail");
    }
    key
}

pub(crate) fn cache_status(response: &Response, public: bool) -> GatewayCacheStatus {
    if !public {
        return GatewayCacheStatus::Bypass;
    }
    match response
        .headers()
        .get("cf-aig-cache-status")
        .and_then(|value| value.to_str().ok())
    {
        Some("HIT") => GatewayCacheStatus::Hit,
        Some("MISS") => GatewayCacheStatus::Miss,
        _ => GatewayCacheStatus::Unknown,
    }
}

/// Gateway-side failures that justify one direct retry: timeouts, 5xx and the gateway's own
/// "provider unavailable" code (2005). Provider 4xx (auth, rate limit, bad request) never do.
pub(crate) fn classify_response(status: StatusCode, body: &Value) -> Option<GatewayReason> {
    if status == StatusCode::GATEWAY_TIMEOUT {
        return Some(GatewayReason::Timeout);
    }
    if status.is_server_error() {
        return Some(GatewayReason::Unavailable);
    }
    let unavailable = |error: &Value| error["code"].as_u64() == Some(2005);
    if (status == StatusCode::BAD_REQUEST || status.is_success())
        && (unavailable(&body["error"])
            || body["errors"]
                .as_array()
                .is_some_and(|errors| errors.iter().any(unavailable)))
    {
        return Some(GatewayReason::Unavailable);
    }
    None
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct GatewayFailure {
    reason: GatewayReason,
    /// The request may have reached the provider, so it may be billed.
    may_bill: bool,
}

impl GatewayFailure {
    pub(crate) fn after_send(reason: GatewayReason) -> Self {
        Self {
            reason,
            may_bill: true,
        }
    }

    #[cfg(test)]
    pub(crate) fn before_send(reason: GatewayReason) -> Self {
        Self {
            reason,
            may_bill: false,
        }
    }

    pub(crate) fn classify(error: &anyhow::Error) -> Option<Self> {
        if let Some(failure) = error.downcast_ref::<Self>() {
            return Some(*failure);
        }
        let error = error.downcast_ref::<reqwest::Error>()?;
        if error.is_connect() {
            return Some(Self {
                reason: if error.is_timeout() {
                    GatewayReason::Timeout
                } else {
                    GatewayReason::TransportError
                },
                may_bill: false,
            });
        }
        if error.is_timeout() {
            return Some(Self::after_send(GatewayReason::Timeout));
        }
        if error.is_body() || (error.is_request() && !error.is_builder()) {
            return Some(Self::after_send(GatewayReason::TransportError));
        }
        None
    }

    /// The direct retry, when the attempt budget allows it: a failure that may have billed
    /// retries only if the quote covers another attempt.
    pub(crate) fn fallback(self, provider: &str, budget: GatewayBudget) -> Option<LlmTransport> {
        if self.may_bill && !budget.may_retry_billable {
            return None;
        }
        let reason = match self.reason {
            GatewayReason::Timeout => "timeout",
            GatewayReason::Unavailable => "unavailable",
            GatewayReason::TransportError => "transport_error",
        };
        tracing::warn!(
            event = "llm_gateway_fallback",
            provider,
            transport_route = "direct",
            gateway_cache_status = "bypass",
            gateway_fallback = true,
            gateway_reason = reason,
            "retrying the LLM provider directly"
        );
        Some(LlmTransport::Direct {
            fallback_reason: Some(self.reason),
            gateway_may_bill: self.may_bill,
        })
    }
}

impl std::fmt::Display for GatewayFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self.reason {
            GatewayReason::Timeout => "gateway timeout",
            GatewayReason::Unavailable => "gateway service unavailable",
            GatewayReason::TransportError => "gateway transport error",
        })
    }
}

impl std::error::Error for GatewayFailure {}

pub(crate) async fn try_gateway<T>(
    timeout: Duration,
    operation: impl Future<Output = Result<T>>,
) -> std::result::Result<T, (Option<GatewayFailure>, anyhow::Error)> {
    match tokio::time::timeout(timeout, operation).await {
        Ok(Ok(result)) => Ok(result),
        Ok(Err(error)) => Err((GatewayFailure::classify(&error), error)),
        Err(_) => {
            let failure = GatewayFailure::after_send(GatewayReason::Timeout);
            Err((Some(failure), failure.into()))
        }
    }
}

/// A gateway-side failure, or a provider HTTP error with the status only (the body is a
/// diagnostic that may echo request content).
pub(crate) async fn check_gateway_response(
    response: Response,
    remaining: Duration,
) -> Result<Response> {
    let status = response.status();
    if let Some(reason) = classify_response(status, &Value::Null) {
        return Err(GatewayFailure::after_send(reason).into());
    }
    if status == StatusCode::BAD_REQUEST {
        // Only the numeric code can change retry policy. Discard the diagnostic body.
        let body = tokio::time::timeout(remaining, response.json())
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or(Value::Null);
        if let Some(reason) = classify_response(status, &body) {
            return Err(GatewayFailure::after_send(reason).into());
        }
        anyhow::bail!("provider answered HTTP {}", status.as_u16());
    }
    if !status.is_success() {
        anyhow::bail!("provider answered HTTP {}", status.as_u16());
    }
    Ok(response)
}

//! Cloudflare AI Gateway in front of the configured LLM text provider (CF-01, ADR 0026).
//!
//! `LLM_GATEWAY_URL` is the gateway root that stands in for `LLM_BASE_URL`: chat completions
//! are `<root>/chat/completions`. OpenRouter uses the built-in provider
//! (`.../v1/{account}/{gateway}/openrouter`), Z.ai a Custom Provider registered in the account
//! (`.../v1/{account}/{gateway}/custom-{slug}`). The gateway is transport only: the request body
//! and the provider's own `Authorization` header are the direct route's, the gateway token goes
//! in `cf-aig-authorization`, and attempt provenance stays `LLM_BASE_URL`. One call is one
//! upstream request; the bounded callers count it as an attempt and send the next one direct
//! after a gateway-side failure.
use anyhow::{Context, Result, ensure};
use engine_core::{GatewayError, GatewayReason, LlmProviderKind};
use reqwest::{Client, RequestBuilder, Response, StatusCode, Url, header::HeaderValue};
use serde_json::Value;
use std::ffi::OsString;

#[cfg(test)]
mod tests;

const CLOUDFLARE_GATEWAY_HOST: &str = "gateway.ai.cloudflare.com";

pub struct GatewayConfig {
    base: Url,
    authorization: Option<HeaderValue>,
}

impl GatewayConfig {
    /// `LLM_GATEWAY_URL` and `LLM_GATEWAY_TOKEN` for the configured provider; `None` (direct,
    /// exactly as without a gateway) when the URL is unset.
    pub fn from_env(provider: LlmProviderKind) -> Result<Option<Self>> {
        Self::from_vars(
            provider,
            std::env::var_os("LLM_GATEWAY_URL"),
            std::env::var_os("LLM_GATEWAY_TOKEN"),
        )
    }

    /// The token is decoded only when the URL enables the gateway; otherwise it is ignored.
    fn from_vars(
        provider: LlmProviderKind,
        url: Option<OsString>,
        token: Option<OsString>,
    ) -> Result<Option<Self>> {
        let url = url
            .map(|url| {
                url.into_string()
                    .ok()
                    .context("invalid UTF-8 in LLM_GATEWAY_URL")
            })
            .transpose()?;
        if url.as_deref().is_none_or(|url| url.trim().is_empty()) {
            return Ok(Self::disabled(token.is_some_and(|token| !token.is_empty())));
        }
        let token = token
            .map(|token| {
                token
                    .into_string()
                    .ok()
                    .context("invalid LLM_GATEWAY_TOKEN")
            })
            .transpose()?;
        Self::parse(provider, url.as_deref(), token.as_deref())
    }

    /// No gateway; a leftover token is ignored with a warning, so rollback is unsetting the URL.
    fn disabled(token_set: bool) -> Option<Self> {
        if token_set {
            tracing::warn!(
                event = "llm_gateway_disabled",
                "LLM_GATEWAY_TOKEN is set without LLM_GATEWAY_URL; calling LLM_BASE_URL directly"
            );
        }
        None
    }

    /// The environment path: only an HTTPS `gateway.ai.cloudflare.com` root whose provider
    /// segment matches `provider`, so a mis-set value cannot send the gateway token, the
    /// provider key or a prompt to another host. Unsetting the URL alone disables the gateway.
    /// Errors never echo the URL or token: either may carry a credential.
    pub fn parse(
        provider: LlmProviderKind,
        url: Option<&str>,
        token: Option<&str>,
    ) -> Result<Option<Self>> {
        let url = url.map(str::trim).unwrap_or_default();
        if url.is_empty() {
            return Ok(Self::disabled(
                token.is_some_and(|token| !token.trim().is_empty()),
            ));
        }
        let base = base_url(url)?;
        ensure!(
            base.scheme() == "https" && base.host_str() == Some(CLOUDFLARE_GATEWAY_HOST),
            "invalid LLM_GATEWAY_URL: use an https://{CLOUDFLARE_GATEWAY_HOST} root"
        );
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
        Ok(Some(Self::with_token(base, token)?))
    }

    /// Any HTTP(S) origin, never reached from the environment: tests point it at local fakes.
    pub fn for_origin(url: &str, token: Option<&str>) -> Result<Self> {
        Self::with_token(base_url(url)?, token)
    }

    fn with_token(base: Url, token: Option<&str>) -> Result<Self> {
        let authorization = token
            .map(str::trim)
            .filter(|token| !token.is_empty())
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
        Ok(Self {
            base,
            authorization,
        })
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

fn base_url(url: &str) -> Result<Url> {
    let base = Url::parse(url.trim().trim_end_matches('/'))
        .ok()
        .context("invalid LLM_GATEWAY_URL")?;
    ensure!(
        matches!(base.scheme(), "https" | "http")
            && base.has_host()
            && base.username().is_empty()
            && base.password().is_none()
            && base.query().is_none()
            && base.fragment().is_none(),
        "invalid LLM_GATEWAY_URL: use an HTTPS root without credentials, query or fragment"
    );
    Ok(base)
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

    pub(crate) fn client(&self) -> &Client {
        &self.client
    }

    /// The gateway leg of one chat request, before the provider's own credentials are added.
    /// Logging, gateway retries, Unified Billing and the cache are off for every request:
    /// caching waits for per-request verification that the input is public.
    pub(crate) fn request(&self) -> RequestBuilder {
        let request = self
            .client
            .post(self.config.chat_url())
            .header("cf-aig-collect-log", "false")
            .header("cf-aig-max-attempts", "1")
            .header("cf-aig-no-wholesale", "true")
            .header("cf-aig-skip-cache", "true");
        match &self.config.authorization {
            Some(authorization) => request.header("cf-aig-authorization", authorization),
            None => request,
        }
    }
}

/// The sanitized error for a non-success status. On the gateway leg, timeouts, 5xx and the
/// gateway's "provider unavailable" code 2005 are gateway-side; 429 is terminal on either leg.
pub(crate) fn classify(
    status: StatusCode,
    body: &Value,
    via_gateway: bool,
) -> Option<GatewayError> {
    let unavailable = |error: &Value| error["code"].as_u64() == Some(2005);
    let gateway_down = unavailable(&body["error"])
        || body["errors"]
            .as_array()
            .is_some_and(|errors| errors.iter().any(unavailable));
    if via_gateway {
        if status == StatusCode::GATEWAY_TIMEOUT {
            return Some(GatewayError::Unavailable(GatewayReason::Timeout));
        }
        if status.is_server_error()
            || ((status == StatusCode::BAD_REQUEST || status.is_success()) && gateway_down)
        {
            return Some(GatewayError::Unavailable(GatewayReason::Unavailable));
        }
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Some(GatewayError::RateLimited);
    }
    (!status.is_success()).then(|| GatewayError::Status(status.as_u16()))
}

/// A send failure as a category: never the URL.
pub(crate) fn send_error(error: &reqwest::Error, via_gateway: bool) -> GatewayError {
    match (via_gateway, error.is_timeout()) {
        (true, true) => GatewayError::Unavailable(GatewayReason::Timeout),
        (true, false) => GatewayError::Unavailable(GatewayReason::TransportError),
        (false, _) => GatewayError::Transport,
    }
}

/// The response when it succeeded, else its sanitized error. Only a gateway 400 body is read,
/// for its numeric code; any other body is a diagnostic that may echo request content.
pub(crate) async fn check(response: Response, via_gateway: bool) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body = if via_gateway && status == StatusCode::BAD_REQUEST {
        response.json().await.unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    Err(classify(status, &body, via_gateway)
        .unwrap_or(GatewayError::Status(status.as_u16()))
        .into())
}

/// A JSON answer; through the gateway, a 200 that carries the gateway's own error is a failure.
pub(crate) async fn json(response: Response, via_gateway: bool) -> Result<Value> {
    let value: Value = response.json().await.map_err(|error| {
        if via_gateway {
            GatewayError::Unavailable(GatewayReason::TransportError)
        } else {
            send_error(&error, false)
        }
    })?;
    if let Some(error) = classify(StatusCode::OK, &value, via_gateway) {
        return Err(error.into());
    }
    Ok(value)
}

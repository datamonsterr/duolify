//! Shared Engine PostHog transport. Callers construct and validate their event properties.
use anyhow::Result;
use serde_json::{Value, json};

pub const SYSTEM_OPERATIONAL_UUID: &str = "00000000-0000-4000-8000-000000000011";

pub async fn send(host: &str, key: &str, events: &[Value]) -> Result<bool> {
    if host.is_empty()
        || key.is_empty()
        || events.is_empty()
        || std::env::var("ANALYTICS_OPT_OUT").is_ok_and(|value| value.eq_ignore_ascii_case("true"))
    {
        return Ok(false);
    }
    let endpoint = format!("{}/batch", host.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()?;
    client
        .post(endpoint)
        .json(&json!({"api_key":key,"batch":events}))
        .send()
        .await
        .map_err(reqwest::Error::without_url)?
        .error_for_status()
        .map_err(reqwest::Error::without_url)?;
    Ok(true)
}

use super::{GatewayConfig, classify};
use engine_core::{GatewayError, GatewayReason, LlmProviderKind};
use reqwest::StatusCode;
use serde_json::json;

const ZAI: LlmProviderKind = LlmProviderKind::Zai;
const OPENROUTER: LlmProviderKind = LlmProviderKind::OpenRouter;

#[test]
fn unset_gateway_is_direct() {
    for kind in [ZAI, OPENROUTER] {
        for url in [None, Some(""), Some("  ")] {
            assert!(GatewayConfig::parse(kind, url, None).unwrap().is_none());
        }
        // Rollback is unsetting the URL alone: a leftover token only warns.
        assert!(
            GatewayConfig::parse(kind, None, Some("token"))
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn a_token_is_only_decoded_when_the_url_enables_the_gateway() {
    use std::{ffi::OsString, os::unix::ffi::OsStringExt};
    let not_utf8 = || Some(OsString::from_vec(vec![0xff, 0xfe]));
    for url in [None, Some(OsString::new())] {
        assert!(
            GatewayConfig::from_vars(ZAI, url, not_utf8())
                .unwrap()
                .is_none()
        );
    }
    let url = Some(OsString::from(
        "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai",
    ));
    let error = GatewayConfig::from_vars(ZAI, url, not_utf8())
        .err()
        .unwrap();
    assert!(error.to_string().contains("LLM_GATEWAY_TOKEN"));
}

#[test]
fn joins_the_chat_endpoint_under_each_provider_gateway_root() {
    let cases = [
        (
            ZAI,
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai///",
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai/chat/completions",
        ),
        // A custom provider whose base_url is the bare host keeps the provider path.
        (
            ZAI,
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai/api/paas/v4",
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai/api/paas/v4/chat/completions",
        ),
        (
            OPENROUTER,
            "https://gateway.ai.cloudflare.com/v1/a/g/openrouter/",
            "https://gateway.ai.cloudflare.com/v1/a/g/openrouter/chat/completions",
        ),
    ];
    for (kind, url, chat) in cases {
        let config = GatewayConfig::parse(kind, Some(url), Some("token"))
            .unwrap()
            .unwrap();
        assert_eq!(config.chat_url().as_str(), chat);
    }
}

#[test]
fn rejects_invalid_gateway_urls_without_echoing_secrets() {
    let invalid = [
        (ZAI, "definitely not a URL"),
        (ZAI, "ftp://gateway.ai.cloudflare.com/v1/a/g/custom-zai"),
        (ZAI, "http://gateway.ai.cloudflare.com/v1/a/g/custom-zai"),
        (
            ZAI,
            "https://user:secret@gateway.ai.cloudflare.com/v1/a/g/custom-zai",
        ),
        (
            ZAI,
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai?key=secret",
        ),
        (
            ZAI,
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai#secret",
        ),
        // The provider segment must match LLM_PROVIDER.
        (ZAI, "https://gateway.ai.cloudflare.com/v1/a/g/openrouter"),
        (ZAI, "https://gateway.ai.cloudflare.com/v1/a/g/custom-"),
        (ZAI, "https://gateway.ai.cloudflare.com/v1/a/g/compat"),
        (
            OPENROUTER,
            "https://gateway.ai.cloudflare.com/v1/a/g/custom-zai",
        ),
        (
            OPENROUTER,
            "https://gateway.ai.cloudflare.com/v1/a/g/openrouter/extra",
        ),
        (
            OPENROUTER,
            "https://gateway.ai.cloudflare.com/v1/a//openrouter",
        ),
        // Only Cloudflare's gateway host: the token, the provider key and the prompt never go
        // to another host from the environment.
        (ZAI, "https://api.z.ai/api/paas/v4"),
        (OPENROUTER, "https://openrouter.ai/api/v1"),
        (OPENROUTER, "https://gateway.example.com/v1/a/g/openrouter"),
        (
            ZAI,
            "https://gateway.ai.cloudflare.com.evil.test/v1/a/g/custom-zai",
        ),
        (ZAI, "http://127.0.0.1:9/v1/a/g/custom-zai"),
        (ZAI, "https://localhost/v1/a/g/custom-zai"),
    ];
    for (kind, url) in invalid {
        let error = GatewayConfig::parse(kind, Some(url), None)
            .err()
            .unwrap_or_else(|| panic!("{url} must be rejected"));
        assert!(error.to_string().contains("LLM_GATEWAY_URL"), "{error}");
        assert!(!error.to_string().contains("secret"), "{error}");
    }
    let url = Some("https://gateway.ai.cloudflare.com/v1/a/g/custom-zai");
    for token in ["has space", "new\nline", "ünïcode"] {
        let error = GatewayConfig::parse(ZAI, url, Some(token)).err().unwrap();
        assert!(error.to_string().contains("LLM_GATEWAY_TOKEN"));
        assert!(!error.to_string().contains(token));
    }
}

#[test]
fn local_origins_need_the_non_env_constructor() {
    let config =
        GatewayConfig::for_origin("http://127.0.0.1:9/v1/a/g/custom-zai/", Some("t")).unwrap();
    assert_eq!(
        config.chat_url().as_str(),
        "http://127.0.0.1:9/v1/a/g/custom-zai/chat/completions"
    );
    assert!(GatewayConfig::for_origin("http://u:secret@127.0.0.1:9", None).is_err());
}

#[test]
fn classifies_failures_into_sanitized_categories() {
    let unavailable = GatewayError::Unavailable(GatewayReason::Unavailable);
    let cases = [
        // Gateway leg: gateway-side failures move the next attempt direct.
        (502, json!(null), true, Some(unavailable)),
        (503, json!(null), true, Some(unavailable)),
        (
            504,
            json!(null),
            true,
            Some(GatewayError::Unavailable(GatewayReason::Timeout)),
        ),
        (
            400,
            json!({"error": {"code": 2005}}),
            true,
            Some(unavailable),
        ),
        (
            200,
            json!({"errors": [{"code": 2005}]}),
            true,
            Some(unavailable),
        ),
        (
            400,
            json!({"error": {"code": 2001}}),
            true,
            Some(GatewayError::Status(400)),
        ),
        (401, json!(null), true, Some(GatewayError::Status(401))),
        // 429 is terminal on either leg.
        (429, json!(null), true, Some(GatewayError::RateLimited)),
        (429, json!(null), false, Some(GatewayError::RateLimited)),
        // Direct leg: provider errors are only statuses.
        (502, json!(null), false, Some(GatewayError::Status(502))),
        (200, json!({"errors": [{"code": 2005}]}), false, None),
        (200, json!({"choices": []}), true, None),
    ];
    for (status, body, via_gateway, expected) in cases {
        let status = StatusCode::from_u16(status).unwrap();
        assert_eq!(
            classify(status, &body, via_gateway),
            expected,
            "{status} {body}"
        );
    }
}

#[test]
fn error_text_carries_no_url_or_reason_phrase() {
    let errors = [
        GatewayError::Unavailable(GatewayReason::Timeout),
        GatewayError::Unavailable(GatewayReason::Unavailable),
        GatewayError::Unavailable(GatewayReason::TransportError),
        GatewayError::RateLimited,
        GatewayError::Status(502),
        GatewayError::Transport,
    ];
    for error in errors {
        let text = error.to_string();
        assert!(!text.contains("http"), "{text}");
        assert!(!text.contains("Bad Gateway"), "{text}");
    }
    assert_eq!(
        GatewayError::Status(502).to_string(),
        "provider answered HTTP 502"
    );
}

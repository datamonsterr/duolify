use super::{GatewayConfig, GatewayFailure, cache_key, classify_response};
use engine_core::{GatewayBudget, GatewayReason, LlmProviderKind, LlmTransport};
use reqwest::{StatusCode, Url};
use serde_json::json;
use std::time::Duration;

const ZAI: LlmProviderKind = LlmProviderKind::Zai;
const OPENROUTER: LlmProviderKind = LlmProviderKind::OpenRouter;

#[test]
fn unset_gateway_is_direct() {
    for kind in [ZAI, OPENROUTER] {
        for url in [None, Some(""), Some("  ")] {
            assert!(GatewayConfig::parse(kind, url, None).unwrap().is_none());
        }
        // A token without a gateway is a misconfiguration, not a silent direct route.
        assert!(GatewayConfig::parse(kind, None, Some("token")).is_err());
    }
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
        (
            ZAI,
            "http://127.0.0.1:9/v1/a/g/custom-zai",
            "http://127.0.0.1:9/v1/a/g/custom-zai/chat/completions",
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
        // The provider's own API is not a gateway.
        (ZAI, "https://api.z.ai/api/paas/v4"),
        (OPENROUTER, "https://openrouter.ai/api/v1"),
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
fn only_unavailable_gateway_errors_trigger_a_direct_retry() {
    let cases = [
        (502, json!(null), Some(GatewayReason::Unavailable)),
        (503, json!(null), Some(GatewayReason::Unavailable)),
        (504, json!(null), Some(GatewayReason::Timeout)),
        (
            400,
            json!({"errors": [{"code": 2005}]}),
            Some(GatewayReason::Unavailable),
        ),
        (
            400,
            json!({"error": {"code": 2005}}),
            Some(GatewayReason::Unavailable),
        ),
        (
            200,
            json!({"error": {"code": 2005}}),
            Some(GatewayReason::Unavailable),
        ),
        (
            400,
            json!({"error": {"code": 400, "message": "request says 2005"}}),
            None,
        ),
        (400, json!({"errors": [{"code": 7003}]}), None),
        (401, json!({"errors": [{"code": 2009}]}), None),
        (403, json!({"errors": [{"code": 2049}]}), None),
        (424, json!({"errors": [{"code": 2016}]}), None),
        (429, json!({"errors": [{"code": 2003}]}), None),
        (302, json!(null), None),
    ];
    for (status, body, expected) in cases {
        assert_eq!(
            classify_response(StatusCode::from_u16(status).unwrap(), &body),
            expected,
            "{status} {body}"
        );
    }
}

#[test]
fn cache_key_is_bounded_and_covers_url_and_body() {
    let a =
        Url::parse("https://gateway.ai.cloudflare.com/v1/a/g/custom-zai/chat/completions").unwrap();
    let b =
        Url::parse("https://gateway.ai.cloudflare.com/v1/a/g/openrouter/chat/completions").unwrap();
    let body = json!({"model": "m", "messages": []});
    let key = cache_key(&a, &body);
    assert_eq!(key.len(), 64);
    assert!(key.bytes().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(key, cache_key(&a, &body));
    assert_ne!(key, cache_key(&b, &body));
    assert_ne!(key, cache_key(&a, &json!({"model": "m", "messages": [1]})));
}

#[test]
fn attempt_budget_bounds_the_direct_retry() {
    let budget = |may_retry_billable| GatewayBudget {
        timeout: Duration::from_secs(1),
        may_retry_billable,
    };
    let billed = GatewayFailure::after_send(GatewayReason::Timeout);
    assert_eq!(
        billed.fallback("zai", budget(true)),
        Some(LlmTransport::Direct {
            fallback_reason: Some(GatewayReason::Timeout),
            gateway_may_bill: true
        })
    );
    // The gateway may have reached the provider: no retry the quote cannot cover.
    assert_eq!(billed.fallback("zai", budget(false)), None);
    // Never reached the provider (connect failure): the retry cannot double-bill.
    let unsent = GatewayFailure::before_send(GatewayReason::TransportError);
    assert_eq!(
        unsent.fallback("openrouter", budget(false)),
        Some(LlmTransport::Direct {
            fallback_reason: Some(GatewayReason::TransportError),
            gateway_may_bill: false
        })
    );
}

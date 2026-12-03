//! CF-01: the configured LLM provider (Z.ai or OpenRouter) through a Cloudflare AI Gateway
//! against local fake servers: outbound path, credential separation, cache opt-in, the
//! identical payload on both routes, the bounded direct fallback and an unset gateway.
use engine_core::{
    GatewayBudget, GatewayCacheStatus, GatewayReason, LlmConfig, LlmProvider, LlmProviderKind,
    LlmTransport, Route, StreamEvent,
};
use engine_providers::{GatewayConfig, HttpProvider};
use futures::StreamExt;
use serde_json::{Value, json};
use std::time::Duration;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{method, path},
};

const ZAI_BASE: &str = "/api/paas/v4";
const ZAI_GATEWAY: &str = "/v1/account/gateway/custom-zai";
const OPENROUTER_BASE: &str = "/api/v1";
const OPENROUTER_GATEWAY: &str = "/v1/account/gateway/openrouter";
const CHAT: &str = "/chat/completions";

fn gateway_case(name: &str) -> Value {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../evals/fixtures/llm-gateway.json")).unwrap();
    cases[name].clone()
}

fn gateway_config(kind: LlmProviderKind, gateway: &MockServer) -> GatewayConfig {
    let prefix = match kind {
        LlmProviderKind::Zai => ZAI_GATEWAY,
        LlmProviderKind::OpenRouter => OPENROUTER_GATEWAY,
    };
    GatewayConfig::parse(
        kind,
        Some(&format!("{}{prefix}/", gateway.uri())),
        Some("gateway-token"),
    )
    .unwrap()
    .unwrap()
}

/// The provider exactly as `router_from` builds it, without the gateway.
fn direct_provider(kind: LlmProviderKind, direct: &MockServer) -> HttpProvider {
    match kind {
        LlmProviderKind::Zai => HttpProvider::zai(
            "zai-key".into(),
            format!("{}{ZAI_BASE}{CHAT}", direct.uri()),
            None,
        ),
        LlmProviderKind::OpenRouter => HttpProvider::openrouter(
            "openrouter-key".into(),
            format!("{}{OPENROUTER_BASE}{CHAT}", direct.uri()),
        ),
    }
}

fn gateway_provider(
    kind: LlmProviderKind,
    direct: &MockServer,
    gateway: &MockServer,
) -> HttpProvider {
    direct_provider(kind, direct)
        .with_gateway(Some(gateway_config(kind, gateway)))
        .unwrap()
}

fn gateway_chat(kind: LlmProviderKind) -> String {
    match kind {
        LlmProviderKind::Zai => format!("{ZAI_GATEWAY}{CHAT}"),
        LlmProviderKind::OpenRouter => format!("{OPENROUTER_GATEWAY}{CHAT}"),
    }
}

fn direct_chat(kind: LlmProviderKind) -> String {
    match kind {
        LlmProviderKind::Zai => format!("{ZAI_BASE}{CHAT}"),
        LlmProviderKind::OpenRouter => format!("{OPENROUTER_BASE}{CHAT}"),
    }
}

fn key(kind: LlmProviderKind) -> &'static str {
    match kind {
        LlmProviderKind::Zai => "Bearer zai-key",
        LlmProviderKind::OpenRouter => "Bearer openrouter-key",
    }
}

/// A task route as the engine builds it for `kind` (OpenRouter routes carry ZDR and the
/// structured-output requirement; Z.ai routes carry `reasoning_effort`).
fn task_route(kind: LlmProviderKind) -> Route {
    let cfg = match kind {
        LlmProviderKind::Zai => LlmConfig::from_lookup(|_| None).unwrap(),
        LlmProviderKind::OpenRouter => LlmConfig::openrouter(),
    };
    let models = engine_core::Models::embedded().unwrap().with_llm(&cfg);
    models.tasks["steer_screen"].attempt_route(false)
}

fn ok(content: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "model": "served-model",
        "choices": [{"message": {"content": content}}],
        "usage": {"prompt_tokens": 1, "completion_tokens": 2}
    }))
}

fn sse(events: &[Value], done: bool) -> ResponseTemplate {
    let mut body: String = events.iter().map(|e| format!("data: {e}\n\n")).collect();
    if done {
        body.push_str("data: [DONE]\n\n");
    }
    ResponseTemplate::new(200).set_body_raw(body, "text/event-stream")
}

const KINDS: [LlmProviderKind; 2] = [LlmProviderKind::Zai, LlmProviderKind::OpenRouter];

#[tokio::test]
async fn gateway_chat_separates_credentials_and_caches_only_explicit_public_routes() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let provider = gateway_provider(kind, &direct, &gateway);
        let public_case = gateway_case("public");
        let public_input = public_case["input"].as_str().unwrap();
        Mock::given(path(gateway_chat(kind)))
            .respond_with(ok("response").insert_header("cf-aig-cache-status", "HIT"))
            .expect(4)
            .mount(&gateway)
            .await;
        let private = task_route(kind);
        let public = Route {
            gateway_cache_public: true,
            ..task_route(kind)
        };
        let private_result = provider
            .complete_route(
                &private,
                gateway_case("private")["input"].as_str().unwrap(),
                200,
            )
            .await
            .unwrap();
        let public_result = provider
            .complete_route(&public, public_input, 200)
            .await
            .unwrap();
        assert_eq!(
            private_result.transport,
            Some(LlmTransport::Gateway(GatewayCacheStatus::Bypass))
        );
        assert_eq!(
            public_result.transport,
            Some(LlmTransport::Gateway(GatewayCacheStatus::Hit))
        );
        // Provenance stays the configured route, never the gateway.
        assert_eq!(private_result.provider, kind.name());
        assert_eq!(
            provider.base_url(),
            format!(
                "{}{}",
                direct.uri(),
                direct_chat(kind).trim_end_matches(CHAT)
            )
        );
        provider
            .complete_route(&public, public_input, 200)
            .await
            .unwrap();
        provider
            .complete_route(&public, public_input, 201)
            .await
            .unwrap();
        let requests = gateway.received_requests().await.unwrap();
        for request in &requests {
            assert_eq!(request.headers["authorization"], key(kind));
            assert_eq!(
                request.headers["cf-aig-authorization"],
                "Bearer gateway-token"
            );
            assert_eq!(request.headers["cf-aig-collect-log"], "false");
            assert_eq!(request.headers["cf-aig-max-attempts"], "1");
            assert_eq!(request.headers["cf-aig-no-wholesale"], "true");
        }
        assert_eq!(requests[0].headers["cf-aig-skip-cache"], "true");
        assert!(!requests[0].headers.contains_key("cf-aig-cache-ttl"));
        assert!(!requests[0].headers.contains_key("cf-aig-cache-key"));
        for request in &requests[1..] {
            assert!(!request.headers.contains_key("cf-aig-skip-cache"));
            assert_eq!(
                request.headers["cf-aig-cache-ttl"],
                public_case["expected_cache_ttl_seconds"].as_str().unwrap()
            );
            assert_eq!(request.headers["cf-aig-cache-key"].len(), 64);
        }
        assert_eq!(
            requests[1].headers["cf-aig-cache-key"],
            requests[2].headers["cf-aig-cache-key"]
        );
        assert_ne!(
            requests[2].headers["cf-aig-cache-key"],
            requests[3].headers["cf-aig-cache-key"]
        );
        assert!(direct.received_requests().await.unwrap().is_empty());
    }
}

#[tokio::test]
async fn gateway_sends_the_same_payload_as_the_direct_route() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ok("{}"))
            .mount(&gateway)
            .await;
        Mock::given(method("POST"))
            .respond_with(ok("{}"))
            .mount(&direct)
            .await;
        let route = task_route(kind);
        gateway_provider(kind, &direct, &gateway)
            .complete_route(&route, "same input", 300)
            .await
            .unwrap();
        direct_provider(kind, &direct)
            .complete_route(&route, "same input", 300)
            .await
            .unwrap();
        let via_gateway = gateway.received_requests().await.unwrap();
        let via_direct = direct.received_requests().await.unwrap();
        assert_eq!(via_gateway[0].url.path(), gateway_chat(kind));
        assert_eq!(via_direct[0].url.path(), direct_chat(kind));
        assert_eq!(via_gateway[0].body, via_direct[0].body);
        let body: Value = via_gateway[0].body_json().unwrap();
        match kind {
            LlmProviderKind::Zai => {
                assert!(body.get("provider").is_none());
                assert_eq!(body["reasoning_effort"], "low");
            }
            LlmProviderKind::OpenRouter => {
                assert_eq!(body["provider"]["data_collection"], "deny");
                assert_eq!(body["provider"]["require_parameters"], true);
            }
        }
    }
}

#[tokio::test]
async fn unset_gateway_sends_the_identical_direct_request() {
    for kind in KINDS {
        let direct = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ok("{}"))
            .mount(&direct)
            .await;
        let route = task_route(kind);
        let plain = direct_provider(kind, &direct);
        let unset = direct_provider(kind, &direct).with_gateway(None).unwrap();
        let a = plain.complete_route(&route, "x", 300).await.unwrap();
        let b = unset.complete_route(&route, "x", 300).await.unwrap();
        assert_eq!((a.transport, b.transport), (None, None));
        let sent = direct.received_requests().await.unwrap();
        assert_eq!(sent[0].body, sent[1].body);
        assert_eq!(sent[0].headers, sent[1].headers);
        assert!(
            sent[1]
                .headers
                .keys()
                .all(|name| !name.as_str().starts_with("cf-aig-"))
        );
    }
}

#[tokio::test]
async fn gateway_timeout_uses_only_the_reserved_direct_retry() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let provider = gateway_provider(kind, &direct, &gateway);
        Mock::given(path(gateway_chat(kind)))
            .respond_with(ok("slow").set_delay(Duration::from_secs(4)))
            .expect(2)
            .mount(&gateway)
            .await;
        Mock::given(path(direct_chat(kind)))
            .respond_with(ok("direct"))
            .expect(1)
            .mount(&direct)
            .await;
        let mut route = Route {
            gateway_budget: Some(GatewayBudget {
                timeout: Duration::from_secs(1),
                may_retry_billable: true,
            }),
            ..task_route(kind)
        };
        let result = provider.complete_route(&route, "test", 200).await.unwrap();
        assert_eq!(result.text, "direct");
        assert_eq!(
            result.transport,
            Some(LlmTransport::Direct {
                fallback_reason: Some(GatewayReason::Timeout),
                gateway_may_bill: true
            })
        );
        // No quote room for a second billable attempt: the gateway failure is final.
        route.gateway_budget.as_mut().unwrap().may_retry_billable = false;
        let error = provider
            .complete_route(&route, "test", 200)
            .await
            .unwrap_err();
        assert!(error.to_string().contains("timeout"));
    }
}

#[tokio::test]
async fn gateway_rejects_upstream_client_errors_and_never_follows_redirects() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let provider = gateway_provider(kind, &direct, &gateway);
        for response in [
            ResponseTemplate::new(400).set_body_json(json!({"error": {"code": 400}})),
            ResponseTemplate::new(429).set_body_json(json!({"errors": [{"code": 2003}]})),
            ResponseTemplate::new(307).insert_header("location", direct.uri().as_str()),
        ] {
            gateway.reset().await;
            Mock::given(path(gateway_chat(kind)))
                .respond_with(response)
                .expect(1)
                .mount(&gateway)
                .await;
            assert!(
                provider
                    .complete_route(&task_route(kind), "private note", 200)
                    .await
                    .is_err()
            );
            assert!(direct.received_requests().await.unwrap().is_empty());
        }
    }
}

#[tokio::test]
async fn stream_falls_back_before_the_first_delta_and_never_after_one() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let provider = gateway_provider(kind, &direct, &gateway);
        let before = gateway_case("stream_before_delta");
        Mock::given(path(gateway_chat(kind)))
            .respond_with(ResponseTemplate::new(
                before["gateway_status"].as_u64().unwrap() as u16,
            ))
            .up_to_n_times(1)
            .mount(&gateway)
            .await;
        Mock::given(path(direct_chat(kind)))
            .respond_with(sse(
                &[
                    json!({"choices":[{"delta":{"content":before["direct_delta"]}}]}),
                    json!({"usage":{"prompt_tokens":3,"completion_tokens":4}}),
                ],
                true,
            ))
            .mount(&direct)
            .await;
        let (stream, transport) = provider
            .stream_route_with_transport(&task_route(kind), "q")
            .await
            .unwrap();
        let expected = LlmTransport::Direct {
            fallback_reason: Some(GatewayReason::Unavailable),
            gateway_may_bill: true,
        };
        assert_eq!(transport, Some(expected));
        let events: Vec<_> = stream.collect().await;
        assert!(
            matches!(&events[0], Ok(StreamEvent::Delta(t)) if t == before["direct_delta"].as_str().unwrap())
        );
        assert!(
            matches!(events.last(), Some(Ok(StreamEvent::Usage(u))) if u.transport == Some(expected) && u.provider == kind.name())
        );
        assert_eq!(direct.received_requests().await.unwrap().len(), 1);

        // After a delta the gateway error ends the stream; nothing is replayed directly.
        let after = gateway_case("stream_after_delta");
        Mock::given(path(gateway_chat(kind)))
            .respond_with(sse(
                &[
                    json!({"choices":[{"delta":{"content":after["gateway_delta"]}}]}),
                    after["gateway_error"].clone(),
                ],
                false,
            ))
            .mount(&gateway)
            .await;
        let (stream, transport) = provider
            .stream_route_with_transport(&task_route(kind), "q")
            .await
            .unwrap();
        assert_eq!(
            transport,
            Some(LlmTransport::Gateway(GatewayCacheStatus::Bypass))
        );
        let events: Vec<_> = stream.collect().await;
        assert!(matches!(&events[0], Ok(StreamEvent::Delta(t)) if t == "The Moon reflects"));
        assert!(events.iter().any(Result::is_err));
        assert_eq!(direct.received_requests().await.unwrap().len(), 1);
    }
}

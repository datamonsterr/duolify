//! CF-01: the configured LLM provider (Z.ai or OpenRouter) through a Cloudflare AI Gateway
//! against local fake servers: outbound path, credential separation, no cache, the identical
//! payload on both legs, one upstream request per call, sanitized typed errors and an unset
//! gateway.
use engine_core::StreamEvent;
use engine_core::{GatewayError, GatewayReason, LlmConfig, LlmProvider, LlmProviderKind, Route};
use engine_providers::{GatewayConfig, HttpProvider};
use futures::StreamExt;
use serde_json::{Value, json};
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

/// A local fake gateway: only the non-env constructor accepts a non-Cloudflare origin.
fn gateway_config(kind: LlmProviderKind, gateway: &MockServer) -> GatewayConfig {
    let prefix = match kind {
        LlmProviderKind::Zai => ZAI_GATEWAY,
        LlmProviderKind::OpenRouter => OPENROUTER_GATEWAY,
    };
    let url = format!("{}{prefix}/", gateway.uri());
    assert!(GatewayConfig::parse(kind, Some(&url), Some("gateway-token")).is_err());
    GatewayConfig::for_origin(&url, Some("gateway-token")).unwrap()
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

fn direct_route(kind: LlmProviderKind) -> Route {
    Route {
        direct: true,
        ..task_route(kind)
    }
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
async fn gateway_chat_separates_credentials_and_never_caches() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let provider = gateway_provider(kind, &direct, &gateway);
        Mock::given(path(gateway_chat(kind)))
            .respond_with(ok("response"))
            .expect(1)
            .mount(&gateway)
            .await;
        let input = gateway_case("private")["input"]
            .as_str()
            .unwrap()
            .to_owned();
        let result = provider
            .complete_route(&task_route(kind), &input, 200)
            .await
            .unwrap();
        // The bounded caller labels the attempt; provenance stays the configured route.
        assert_eq!(result.transport, None);
        assert_eq!(result.provider, kind.name());
        assert!(provider.has_gateway());
        assert_eq!(
            provider.base_url(),
            format!(
                "{}{}",
                direct.uri(),
                direct_chat(kind).trim_end_matches(CHAT)
            )
        );
        let requests = gateway.received_requests().await.unwrap();
        let headers = &requests[0].headers;
        assert_eq!(headers["authorization"], key(kind));
        assert_eq!(headers["cf-aig-authorization"], "Bearer gateway-token");
        assert_eq!(headers["cf-aig-collect-log"], "false");
        assert_eq!(headers["cf-aig-max-attempts"], "1");
        assert_eq!(headers["cf-aig-no-wholesale"], "true");
        assert_eq!(headers["cf-aig-skip-cache"], "true");
        assert!(!headers.contains_key("cf-aig-cache-ttl"));
        assert!(!headers.contains_key("cf-aig-cache-key"));
        assert!(direct.received_requests().await.unwrap().is_empty());
    }
}

#[tokio::test]
async fn both_legs_send_the_same_payload_and_only_the_gateway_leg_has_cf_aig_headers() {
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
        let provider = gateway_provider(kind, &direct, &gateway);
        provider
            .complete_route(&task_route(kind), "same input", 300)
            .await
            .unwrap();
        provider
            .complete_route(&direct_route(kind), "same input", 300)
            .await
            .unwrap();
        let via_gateway = gateway.received_requests().await.unwrap();
        let via_direct = direct.received_requests().await.unwrap();
        assert_eq!((via_gateway.len(), via_direct.len()), (1, 1));
        assert_eq!(via_gateway[0].url.path(), gateway_chat(kind));
        assert_eq!(via_direct[0].url.path(), direct_chat(kind));
        assert_eq!(via_gateway[0].body, via_direct[0].body);
        assert_eq!(via_direct[0].headers["authorization"], key(kind));
        assert!(
            via_direct[0]
                .headers
                .keys()
                .all(|name| !name.as_str().starts_with("cf-aig-"))
        );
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
        assert!(!unset.has_gateway());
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
async fn every_call_is_one_upstream_request_with_a_typed_sanitized_error() {
    let unavailable = GatewayError::Unavailable(GatewayReason::Unavailable);
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let provider = gateway_provider(kind, &direct, &gateway);
        let cases = [
            (ResponseTemplate::new(502), unavailable),
            (
                ResponseTemplate::new(504),
                GatewayError::Unavailable(GatewayReason::Timeout),
            ),
            (
                ResponseTemplate::new(400).set_body_json(json!({"error": {"code": 2005}})),
                unavailable,
            ),
            (
                ResponseTemplate::new(200).set_body_json(json!({"errors": [{"code": 2005}]})),
                unavailable,
            ),
            (
                ResponseTemplate::new(429).set_body_json(json!({"errors": [{"code": 2003}]})),
                GatewayError::RateLimited,
            ),
            (
                ResponseTemplate::new(400).set_body_json(json!({"error": {"code": 400}})),
                GatewayError::Status(400),
            ),
            // A redirect is never followed: it is a status, not a request elsewhere.
            (
                ResponseTemplate::new(307).insert_header("location", direct.uri().as_str()),
                GatewayError::Status(307),
            ),
        ];
        for (response, expected) in cases {
            gateway.reset().await;
            Mock::given(path(gateway_chat(kind)))
                .respond_with(response)
                .expect(1)
                .mount(&gateway)
                .await;
            let error = provider
                .complete_route(&task_route(kind), "private note", 200)
                .await
                .unwrap_err();
            assert_eq!(GatewayError::of(&error), Some(&expected), "{error:#}");
            let text = format!("{error:#}");
            assert!(
                !text.contains("127.0.0.1") && !text.contains("http"),
                "{text}"
            );
            assert!(direct.received_requests().await.unwrap().is_empty());
        }
        // The direct leg: a provider 503 is a status, a 429 is terminal; no URL either way.
        for (status, expected) in [
            (503, GatewayError::Status(503)),
            (429, GatewayError::RateLimited),
        ] {
            direct.reset().await;
            Mock::given(path(direct_chat(kind)))
                .respond_with(ResponseTemplate::new(status))
                .expect(1)
                .mount(&direct)
                .await;
            let error = provider
                .complete_route(&direct_route(kind), "q", 200)
                .await
                .unwrap_err();
            assert_eq!(GatewayError::of(&error), Some(&expected));
            assert!(!format!("{error:#}").contains("Service Unavailable"));
        }
        // An unreachable gateway is a gateway-side transport failure without the URL.
        let unreachable = direct_provider(kind, &direct)
            .with_gateway(Some(
                GatewayConfig::for_origin("http://127.0.0.1:9/v1/a/g/custom-zai", None).unwrap(),
            ))
            .unwrap();
        let error = unreachable
            .complete_route(&task_route(kind), "q", 200)
            .await
            .unwrap_err();
        assert_eq!(
            GatewayError::of(&error),
            Some(&GatewayError::Unavailable(GatewayReason::TransportError))
        );
        assert!(!format!("{error:#}").contains("127.0.0.1"));
    }
}

#[tokio::test]
async fn a_stream_error_before_or_after_a_delta_is_one_request_and_never_replayed() {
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
        let error = provider
            .stream_route(&task_route(kind), "q")
            .await
            .err()
            .unwrap();
        assert_eq!(
            GatewayError::reason(&error),
            Some(GatewayReason::Unavailable)
        );
        assert!(direct.received_requests().await.unwrap().is_empty());

        // The caller's next attempt goes direct.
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
        let events: Vec<_> = provider
            .stream_route(&direct_route(kind), "q")
            .await
            .unwrap()
            .collect()
            .await;
        assert!(
            matches!(&events[0], Ok(StreamEvent::Delta(t)) if t == before["direct_delta"].as_str().unwrap())
        );
        assert!(
            matches!(events.last(), Some(Ok(StreamEvent::Usage(u))) if u.transport.is_none() && u.provider == kind.name())
        );

        // After a delta the gateway error ends the stream; nothing is replayed.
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
        let events: Vec<_> = provider
            .stream_route(&task_route(kind), "q")
            .await
            .unwrap()
            .collect()
            .await;
        assert!(matches!(&events[0], Ok(StreamEvent::Delta(t)) if t == "The Moon reflects"));
        assert!(events.iter().any(Result::is_err));
        assert_eq!(gateway.received_requests().await.unwrap().len(), 2);
        assert_eq!(direct.received_requests().await.unwrap().len(), 1);
    }
}

#[tokio::test]
async fn the_direct_leg_never_follows_a_redirect_behind_a_gateway() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let elsewhere = MockServer::start().await;
        Mock::given(path(direct_chat(kind)))
            .respond_with(
                ResponseTemplate::new(307).insert_header("location", elsewhere.uri().as_str()),
            )
            .expect(1)
            .mount(&direct)
            .await;
        let error = gateway_provider(kind, &direct, &gateway)
            .complete_route(&direct_route(kind), "private note", 200)
            .await
            .unwrap_err();
        assert_eq!(GatewayError::of(&error), Some(&GatewayError::Status(307)));
        assert!(elsewhere.received_requests().await.unwrap().is_empty());
    }
}

#[tokio::test]
async fn a_route_with_model_fallbacks_is_one_request_behind_a_gateway() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let cfg = match kind {
            LlmProviderKind::Zai => LlmConfig::from_lookup(|_| None).unwrap(),
            LlmProviderKind::OpenRouter => LlmConfig::openrouter(),
        };
        let route = engine_core::Models::embedded()
            .unwrap()
            .with_llm(&cfg)
            .tasks["setup_chat"]
            .primary_route();
        assert!(!route.fallbacks.is_empty());
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(400))
            .mount(&gateway)
            .await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(400))
            .mount(&direct)
            .await;
        let error = gateway_provider(kind, &direct, &gateway)
            .complete_route(&route, "q", 200)
            .await
            .unwrap_err();
        assert_eq!(GatewayError::of(&error), Some(&GatewayError::Status(400)));
        assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
        // Without a gateway the provider keeps main's sequential model chain.
        assert!(
            direct_provider(kind, &direct)
                .complete_route(&route, "q", 200)
                .await
                .is_err()
        );
        assert_eq!(
            direct.received_requests().await.unwrap().len(),
            1 + route.fallbacks.len()
        );
    }
}

#[tokio::test]
async fn an_undecodable_stream_line_is_a_sanitized_transport_failure() {
    for kind in KINDS {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        let garbage =
            ResponseTemplate::new(200).set_body_raw("data: {not json\n\n", "text/event-stream");
        Mock::given(method("POST"))
            .respond_with(garbage.clone())
            .mount(&gateway)
            .await;
        Mock::given(method("POST"))
            .respond_with(garbage)
            .mount(&direct)
            .await;
        let provider = gateway_provider(kind, &direct, &gateway);
        for (route, expected) in [
            (
                task_route(kind),
                GatewayError::Unavailable(GatewayReason::TransportError),
            ),
            (direct_route(kind), GatewayError::Transport),
        ] {
            let first = provider
                .stream_route(&route, "q")
                .await
                .unwrap()
                .next()
                .await
                .unwrap()
                .unwrap_err();
            assert_eq!(GatewayError::of(&first), Some(&expected));
        }
    }
}

#[tokio::test]
async fn tcp_gateway_failure_preserves_the_explicit_direct_fallback_models() {
    let gateway = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!(
        "http://{}{OPENROUTER_GATEWAY}",
        gateway.local_addr().unwrap()
    );
    let disconnect = tokio::spawn(async move {
        while let Ok((connection, _)) = gateway.accept().await {
            drop(connection);
        }
    });
    let direct = MockServer::start().await;
    Mock::given(path(direct_chat(LlmProviderKind::OpenRouter)))
        .and(wiremock::matchers::body_partial_json(
            json!({"model":"direct-primary"}),
        ))
        .respond_with(ResponseTemplate::new(503))
        .mount(&direct)
        .await;
    Mock::given(path(direct_chat(LlmProviderKind::OpenRouter)))
        .and(wiremock::matchers::body_partial_json(
            json!({"model":"direct-fallback"}),
        ))
        .respond_with(ok("direct answer"))
        .mount(&direct)
        .await;
    let provider = direct_provider(LlmProviderKind::OpenRouter, &direct)
        .with_gateway(Some(
            GatewayConfig::for_origin(&origin, Some("gateway-token")).unwrap(),
        ))
        .unwrap();
    let mut route = Route {
        model: "direct-primary".into(),
        fallbacks: vec!["direct-fallback".into()],
        ..task_route(LlmProviderKind::OpenRouter)
    };
    let err = provider.complete_route(&route, "q", 200).await.unwrap_err();
    assert_eq!(
        GatewayError::reason(&err),
        Some(GatewayReason::TransportError)
    );
    route.direct = true;
    let answer = provider.complete_route(&route, "q", 200).await.unwrap();
    assert_eq!(answer.text, "direct answer");
    let requests = direct.received_requests().await.unwrap();
    assert_eq!(requests.len(), 2);
    assert!(
        requests
            .iter()
            .all(|request| !request.headers.contains_key("cf-aig-authorization"))
    );
    disconnect.abort();
}

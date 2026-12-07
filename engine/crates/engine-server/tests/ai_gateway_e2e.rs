//! CF-01: the configured LLM provider (Z.ai by default, OpenRouter when selected) behind a
//! Cloudflare AI Gateway, driven over gRPC against local fake Gateway and provider servers.
use engine_core::{LlmConfig, promotion::Gate};
use engine_proto::{
    self as pb, chat_event::Event, engine_service_client::EngineServiceClient,
    engine_service_server::EngineServiceServer, llm_transport as transport,
};
use engine_providers::GatewayConfig;
use engine_server::Service;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::transport::{Channel, Server};
use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

const ZAI_BASE: &str = "/api/paas/v4";
const ZAI_GATEWAY: &str = "/v1/account/engine/custom-zai";
const OPENROUTER_BASE: &str = "/api/v1";
const OPENROUTER_GATEWAY: &str = "/v1/account/engine/openrouter";
const CHAT: &str = "/chat/completions";

fn gateway_case(name: &str) -> Value {
    let cases: Value =
        serde_json::from_str(include_str!("../../../../evals/fixtures/llm-gateway.json")).unwrap();
    cases[name].clone()
}

struct Route {
    provider: &'static str,
    base: &'static str,
    gateway: &'static str,
}
const ZAI: Route = Route {
    provider: "zai",
    base: ZAI_BASE,
    gateway: ZAI_GATEWAY,
};
const OPENROUTER: Route = Route {
    provider: "openrouter",
    base: OPENROUTER_BASE,
    gateway: OPENROUTER_GATEWAY,
};

/// Boots the Engine on the production live router assembly (`router_from`) for `route`, with
/// the gateway configured only when `gateway` is given.
async fn serve(
    route: &Route,
    direct: &MockServer,
    gateway: Option<&MockServer>,
) -> (EngineServiceClient<Channel>, tokio::task::JoinHandle<()>) {
    let base = format!("{}{}", direct.uri(), route.base);
    let cfg = LlmConfig::from_lookup(|k| match k {
        "LLM_PROVIDER" => Some(route.provider.into()),
        "LLM_BASE_URL" => Some(base.clone()),
        _ => None,
    })
    .unwrap();
    // A local fake gateway goes through the non-env constructor: the environment path only
    // accepts gateway.ai.cloudflare.com.
    let gateway = gateway.map(|server| {
        let url = format!("{}{}", server.uri(), route.gateway);
        GatewayConfig::for_origin(&url, Some("gateway-token")).unwrap()
    });
    let router = engine_providers::router_from(
        &cfg,
        Some(format!("{}-key", route.provider)),
        Some("openrouter-key".into()),
        gateway,
    )
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let service = EngineServiceServer::new(Service {
        router: Arc::new(router),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        promotion: Arc::new(Gate::for_tasks(&[
            "tutor_chat",
            "note_enrich",
            "transcribe",
            "course_brief_chat",
        ])),
    });
    let task = tokio::spawn(async move {
        Server::builder()
            .add_service(service)
            .serve_with_incoming(TcpListenerStream::new(listener))
            .await
            .unwrap();
    });
    let client = EngineServiceClient::connect(format!("http://{addr}"))
        .await
        .unwrap();
    (client, task)
}

fn chat(text: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(
        format!(
            "data: {}\n\ndata: {}\n\ndata: [DONE]\n\n",
            json!({"choices": [{"delta": {"content": text}}]}),
            json!({"usage": {"prompt_tokens": 10, "completion_tokens": 5}})
        ),
        "text/event-stream",
    )
}

async fn chat_events(client: &mut EngineServiceClient<Channel>) -> Vec<Event> {
    chat_request_events(client, pb::ChatRequest::default()).await
}

async fn chat_request_events(
    client: &mut EngineServiceClient<Channel>,
    request: pb::ChatRequest,
) -> Vec<Event> {
    let mut stream = client.chat(request).await.unwrap().into_inner();
    let mut events = Vec::new();
    while let Some(event) = stream.message().await.unwrap() {
        events.push(event.event.unwrap());
    }
    events
}

fn note(summary: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "choices": [{"message": {"content": json!({"summary": summary, "tags": [], "links": []}).to_string()}}],
        "usage": {"prompt_tokens": 20, "completion_tokens": 10}
    }))
}

async fn enrich(
    client: &mut EngineServiceClient<Channel>,
    max_attempts: u32,
) -> pb::EnrichNoteResponse {
    client
        .enrich_note(pb::EnrichNoteRequest {
            note: "Stars".into(),
            limits: Some(pb::UsageLimits {
                max_attempts,
                ..Default::default()
            }),
            ..Default::default()
        })
        .await
        .unwrap()
        .into_inner()
}

fn route_of(usage: &pb::Usage) -> Option<(transport::Route, transport::Reason)> {
    usage
        .llm_transport
        .as_ref()
        .map(|t| (t.route(), t.gateway_reason()))
}

#[tokio::test]
async fn zai_chat_runs_through_the_gateway_custom_provider_with_separate_credentials() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(chat("gateway reply"))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let events = chat_events(&mut client).await;
    assert!(
        matches!(events.as_slice(), [Event::Delta(text), Event::Usage(usage)]
        if text == "gateway reply" && usage.provider == "zai" && usage.model == "glm-5.3-flash"
            && !usage.fallback_used
            && usage.llm_transport.as_ref().is_some_and(|t| t.route() == transport::Route::Gateway
                && !t.gateway_fallback && t.gateway_reason() == transport::Reason::None
                && t.gateway_cache_status() == transport::CacheStatus::Bypass)),
        "{events:?}"
    );
    let sent = gateway.received_requests().await.unwrap();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].headers["authorization"], "Bearer zai-key");
    assert_eq!(
        sent[0].headers["cf-aig-authorization"],
        "Bearer gateway-token"
    );
    assert_eq!(sent[0].headers["cf-aig-collect-log"], "false");
    assert_eq!(sent[0].headers["cf-aig-skip-cache"], "true");
    let body: Value = sent[0].body_json().unwrap();
    assert_eq!(body["model"], "glm-5.3-flash");
    assert!(
        body.get("provider").is_none(),
        "no OpenRouter fields on Z.ai"
    );
    assert!(direct.received_requests().await.unwrap().is_empty());
    task.abort();
}

/// The gateway failure is the primary attempt; the direct request is the stream's one fallback.
#[tokio::test]
async fn openrouter_gateway_502_recovers_directly_before_the_first_delta() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    let case = gateway_case("stream_before_delta");
    let delta = case["direct_delta"].as_str().unwrap();
    Mock::given(path(format!("{OPENROUTER_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(
            case["gateway_status"].as_u64().unwrap() as u16,
        ))
        .mount(&gateway)
        .await;
    Mock::given(path(format!("{OPENROUTER_BASE}{CHAT}")))
        .respond_with(chat(delta))
        .mount(&direct)
        .await;
    let (mut client, task) = serve(&OPENROUTER, &direct, Some(&gateway)).await;
    let events = chat_events(&mut client).await;
    assert!(
        matches!(events.as_slice(), [Event::Attempt(failed), Event::Delta(text), Event::Usage(usage)]
        if failed.attempt == 1 && failed.usage_unavailable && !failed.delivered
            && failed.model == "tencent/hy4-flash" && failed.error_code == "provider_outage"
            && route_of(failed) == Some((transport::Route::Gateway, transport::Reason::None))
            && text == delta && usage.provider == "openrouter"
            && usage.model == "z-ai/glm-5.3-flash"
            && usage.llm_transport.as_ref().is_some_and(|t| t.gateway_fallback
                && t.route() == transport::Route::Direct
                && t.gateway_reason() == transport::Reason::Unavailable
                && t.gateway_cache_status() == transport::CacheStatus::Bypass)
            && usage.output_tokens == 5),
        "{events:?}"
    );
    let via_gateway = gateway.received_requests().await.unwrap();
    let via_direct = direct.received_requests().await.unwrap();
    assert_eq!(via_gateway.len(), 1);
    assert_eq!(via_direct.len(), 1);
    // The direct request is the fallback model's attempt: the same messages and privacy flags,
    // and only the gateway leg carries cf-aig headers.
    let (sent, body): (Value, Value) = (
        via_gateway[0].body_json().unwrap(),
        via_direct[0].body_json().unwrap(),
    );
    assert_eq!(sent["messages"], body["messages"]);
    assert_eq!(sent["provider"], body["provider"]);
    assert_eq!(body["provider"]["data_collection"], "deny");
    assert!(
        via_direct[0]
            .headers
            .keys()
            .all(|name| !name.as_str().starts_with("cf-aig-"))
    );
    task.abort();
}

#[tokio::test]
async fn zai_gateway_error_after_a_delta_never_replays_the_stream() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    let case = gateway_case("stream_after_delta");
    let delta = case["gateway_delta"].as_str().unwrap();
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(200).set_body_raw(
            format!(
                "data: {}\n\ndata: {}\n\n",
                json!({"choices":[{"delta":{"content":delta}}]}),
                case["gateway_error"]
            ),
            "text/event-stream",
        ))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let events = chat_events(&mut client).await;
    assert!(matches!(events.first(), Some(Event::Delta(text)) if text == delta));
    assert!(
        events
            .iter()
            .any(|event| matches!(event, Event::StreamError(_)))
    );
    assert!(direct.received_requests().await.unwrap().is_empty());
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    task.abort();
}

#[tokio::test]
async fn a_gateway_rate_limit_ends_the_chat_without_a_direct_request() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(429))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let status = client
        .chat(pb::ChatRequest::default())
        .await
        .expect_err("a rate limit ends the call");
    assert_eq!(status.code(), tonic::Code::ResourceExhausted);
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    assert!(direct.received_requests().await.unwrap().is_empty());
    task.abort();
}

#[tokio::test]
async fn a_one_attempt_quote_never_sends_a_second_upstream_request() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(502))
        .mount(&gateway)
        .await;
    Mock::given(path(format!("{ZAI_BASE}{CHAT}")))
        .respond_with(note("never sent"))
        .mount(&direct)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let reply = enrich(&mut client, 1).await;
    assert!(reply.unavailable);
    assert_eq!(reply.attempts.len(), 1);
    assert_eq!(reply.attempts[0].error_code, "provider_outage");
    assert_eq!(
        route_of(&reply.attempts[0]),
        Some((transport::Route::Gateway, transport::Reason::None))
    );
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    assert!(direct.received_requests().await.unwrap().is_empty());

    // With a second quoted attempt the retry goes direct, and it is reported as attempt 2.
    let reply = enrich(&mut client, 2).await;
    assert_eq!(reply.summary, "never sent");
    assert_eq!(
        reply.attempts.iter().map(|a| a.attempt).collect::<Vec<_>>(),
        [1, 2]
    );
    assert_eq!(
        route_of(&reply.attempts[1]),
        Some((transport::Route::Direct, transport::Reason::Unavailable))
    );
    assert!(
        reply.attempts[1]
            .llm_transport
            .as_ref()
            .unwrap()
            .gateway_fallback
    );
    assert_eq!(gateway.received_requests().await.unwrap().len(), 2);
    assert_eq!(direct.received_requests().await.unwrap().len(), 1);
    task.abort();
}

#[tokio::test]
async fn a_quoted_gateway_rate_limit_is_terminal() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(429))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let reply = enrich(&mut client, 3).await;
    assert!(reply.unavailable);
    assert_eq!(reply.attempts.len(), 1);
    assert_eq!(reply.attempts[0].error_code, "rate_limited");
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    assert!(direct.received_requests().await.unwrap().is_empty());
    task.abort();
}

/// Gateway disabled: the attempts the API settles and the analytics fields it emits are main's.
#[tokio::test]
async fn gateway_disabled_attempts_and_usage_equal_main() {
    let direct = MockServer::start().await;
    // An endpoint containing "429" must not change the classification of HTTP 503.
    let route = Route {
        base: "/429",
        ..ZAI
    };
    Mock::given(path(format!("{}{CHAT}", route.base)))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(1)
        .mount(&direct)
        .await;
    Mock::given(path(format!("{}{CHAT}", route.base)))
        .respond_with(note("A star note"))
        .mount(&direct)
        .await;
    let (mut client, task) = serve(&route, &direct, None).await;
    let reply = enrich(&mut client, 2).await;
    assert_eq!(reply.summary, "A star note");
    let attempts: Vec<_> = reply
        .attempts
        .iter()
        .map(|a| {
            (
                a.attempt,
                a.error_code.as_str(),
                a.fallback_used,
                a.delivered,
                a.input_tokens,
                a.output_tokens,
                a.llm_transport.is_some(),
            )
        })
        .collect();
    assert_eq!(
        attempts,
        [
            (1, "provider_outage", false, false, 0, 0, false),
            (2, "", true, true, 20, 10, false)
        ]
    );
    let usage = reply.usage.unwrap();
    assert_eq!((usage.input_tokens, usage.output_tokens), (20, 10));
    assert!(usage.llm_transport.is_none());
    task.abort();
}

#[tokio::test]
async fn gateway_disabled_uncommon_5xx_classifies_as_provider_outage() {
    for status in [501u16, 505, 599] {
        let direct = MockServer::start().await;
        Mock::given(path(format!("{ZAI_BASE}{CHAT}")))
            .respond_with(ResponseTemplate::new(status))
            .up_to_n_times(1)
            .mount(&direct)
            .await;
        Mock::given(path(format!("{ZAI_BASE}{CHAT}")))
            .respond_with(note("Recovered note"))
            .mount(&direct)
            .await;
        let (mut client, task) = serve(&ZAI, &direct, None).await;
        let reply = enrich(&mut client, 2).await;
        assert_eq!(reply.summary, "Recovered note", "status {status}");
        assert_eq!(reply.attempts.len(), 2, "status {status}");
        assert_eq!(
            reply.attempts[0].error_code, "provider_outage",
            "direct HTTP {status} should classify as provider_outage"
        );
        assert!(reply.attempts[1].delivered, "status {status}");
        task.abort();
    }
}

#[tokio::test]
async fn unset_gateway_calls_the_configured_route_directly_and_reports_no_transport() {
    for route in [&ZAI, &OPENROUTER] {
        let direct = MockServer::start().await;
        Mock::given(path(format!("{}{CHAT}", route.base)))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "choices": [{"message": {"content": json!({"summary": "A star note", "tags": [], "links": []}).to_string()}}],
                "usage": {"prompt_tokens": 20, "completion_tokens": 10}
            })))
            .mount(&direct)
            .await;
        let (mut client, task) = serve(route, &direct, None).await;
        let reply = client
            .enrich_note(pb::EnrichNoteRequest {
                note: "Stars".into(),
                ..Default::default()
            })
            .await
            .unwrap()
            .into_inner();
        assert_eq!(reply.summary, "A star note");
        assert!(reply.usage.iter().all(|u| u.llm_transport.is_none()));
        let sent = direct.received_requests().await.unwrap();
        assert_eq!(sent.len(), 1);
        assert!(
            sent[0]
                .headers
                .keys()
                .all(|name| !name.as_str().starts_with("cf-aig-"))
        );
        task.abort();
    }
}

#[tokio::test]
async fn transcription_stays_direct_with_zdr_when_the_gateway_is_configured() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    let case = gateway_case("transcription");
    Mock::given(path("/api/v1/audio/transcriptions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "text": "synthetic transcript", "usage": {"seconds": 1.0, "cost": 0.00001}
        })))
        .mount(&direct)
        .await;
    let (mut client, task) = serve(&OPENROUTER, &direct, Some(&gateway)).await;
    let audio: Vec<u8> = serde_json::from_value(case["audio_bytes"].clone()).unwrap();
    let transcription = client
        .transcribe(pb::TranscribeRequest {
            audio,
            container: "webm".into(),
            duration_ms: 1_000,
            purpose: "tutor".into(),
            ..Default::default()
        })
        .await
        .unwrap()
        .into_inner();
    assert_eq!(transcription.text, "synthetic transcript");
    let sent = direct.received_requests().await.unwrap();
    assert_eq!(sent.len(), 1);
    let body: Value = sent[0].body_json().unwrap();
    assert_eq!(body["provider"], case["provider"]);
    assert_eq!(body["input_audio"], case["input_audio"]);
    assert!(gateway.received_requests().await.unwrap().is_empty());
    task.abort();
}

#[tokio::test]
async fn a_course_brief_gateway_rate_limit_is_resource_exhausted() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(429))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let status = client
        .course_brief_chat(pb::CourseBriefChatRequest {
            brief: Some(pb::CourseBrief::default()),
            current_step: "topic".into(),
            answer: "Astronomy".into(),
            limits: Some(pb::CourseBriefLimits {
                input_tokens: 2000,
                output_tokens: 1000,
                attempt_timeout_ms: 3000,
                max_attempts: 3,
                max_cost_nanos: 2_100_000,
                input_nanos_per_token: 100,
                output_nanos_per_token: 500,
            }),
            ..Default::default()
        })
        .await
        .expect_err("a rate limit ends the call");
    assert_eq!(status.code(), tonic::Code::ResourceExhausted);
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    assert!(direct.received_requests().await.unwrap().is_empty());
    task.abort();
}

fn guarded_request() -> pb::ChatRequest {
    pb::ChatRequest {
        guarded_questions: vec![pb::GuardedQuestion {
            question_id: "q1".into(),
            prompt: "Which map feature shows directions?".into(),
            correct_choice: "Compass rose".into(),
            ..Default::default()
        }],
        ..quoted_request(2)
    }
}

fn quoted_request(max_attempts: u32) -> pb::ChatRequest {
    pb::ChatRequest {
        limits: Some(pb::UsageLimits {
            input_tokens: 8_000,
            output_tokens: 120,
            timeout_ms: 10_000,
            max_attempts,
            max_cost_nanos: 20_000,
            input_nanos: 1,
            output_nanos: 1,
            cache_write_nanos: 1,
            cache_read_nanos: 1,
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[tokio::test]
async fn guarded_gateway_failure_preserves_the_quote_and_reports_both_attempts() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(502))
        .mount(&gateway)
        .await;
    Mock::given(path(format!("{ZAI_BASE}{CHAT}")))
        .respond_with(chat("Think about direction."))
        .mount(&direct)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let events = chat_request_events(&mut client, guarded_request()).await;
    assert!(
        matches!(events.as_slice(), [Event::Attempt(failed), Event::Usage(usage), Event::Delta(text)]
        if failed.attempt == 1 && failed.usage_unavailable && !failed.delivered
            && route_of(failed) == Some((transport::Route::Gateway, transport::Reason::None))
            && usage.attempt == 2 && usage.delivered
            && route_of(usage) == Some((transport::Route::Direct, transport::Reason::Unavailable))
            && text == "Think about direction."),
        "{events:?}"
    );
    for server in [&gateway, &direct] {
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        let body: Value = requests[0].body_json().unwrap();
        assert_eq!(body["max_tokens"], 120);
    }
    task.abort();
}

#[tokio::test]
async fn guarded_gateway_rate_limit_records_one_terminal_attempt() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(429))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    let mut stream = client.chat(guarded_request()).await.unwrap().into_inner();
    let event = stream.message().await.unwrap().unwrap().event.unwrap();
    assert!(
        matches!(&event, Event::Usage(usage)
        if usage.attempt == 1 && usage.usage_unavailable && !usage.delivered
            && route_of(usage) == Some((transport::Route::Gateway, transport::Reason::None))),
        "{event:?}"
    );
    assert_eq!(
        stream.message().await.unwrap_err().code(),
        tonic::Code::ResourceExhausted
    );
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    assert!(direct.received_requests().await.unwrap().is_empty());
    task.abort();
}

#[tokio::test]
async fn quoted_chat_gateway_403_is_terminal() {
    let gateway = MockServer::start().await;
    let direct = MockServer::start().await;
    Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
        .respond_with(ResponseTemplate::new(403))
        .mount(&gateway)
        .await;
    let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
    if let Ok(response) = client.chat(quoted_request(2)).await {
        let mut stream = response.into_inner();
        while let Ok(Some(event)) = stream.message().await {
            assert!(!matches!(event.event, Some(Event::Delta(_))));
        }
    }
    assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
    assert!(direct.received_requests().await.unwrap().is_empty());
    task.abort();
}

#[tokio::test]
async fn quoted_chat_reports_each_failed_gateway_or_direct_attempt() {
    for max_attempts in [1, 2] {
        let gateway = MockServer::start().await;
        let direct = MockServer::start().await;
        Mock::given(path(format!("{ZAI_GATEWAY}{CHAT}")))
            .respond_with(ResponseTemplate::new(502))
            .mount(&gateway)
            .await;
        Mock::given(path(format!("{ZAI_BASE}{CHAT}")))
            .respond_with(ResponseTemplate::new(503))
            .mount(&direct)
            .await;
        let (mut client, task) = serve(&ZAI, &direct, Some(&gateway)).await;
        let mut stream = client
            .chat(quoted_request(max_attempts))
            .await
            .unwrap()
            .into_inner();
        for index in 1..=max_attempts {
            let event = stream.message().await.unwrap().unwrap().event.unwrap();
            let Event::Attempt(usage) = event else {
                panic!("expected accounting for the failed attempt, got {event:?}");
            };
            assert_eq!(usage.attempt, index);
            assert!(usage.usage_unavailable && !usage.delivered);
            let expected = if index == 1 {
                (transport::Route::Gateway, transport::Reason::None)
            } else {
                (transport::Route::Direct, transport::Reason::Unavailable)
            };
            assert_eq!(route_of(&usage), Some(expected));
        }
        assert_eq!(
            stream.message().await.unwrap_err().code(),
            tonic::Code::Unavailable
        );
        assert_eq!(gateway.received_requests().await.unwrap().len(), 1);
        assert_eq!(
            direct.received_requests().await.unwrap().len(),
            (max_attempts - 1) as usize
        );
        task.abort();
    }
}

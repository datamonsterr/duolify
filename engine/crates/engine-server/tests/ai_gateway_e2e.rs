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
    let gateway_url = gateway.map(|server| format!("{}{}", server.uri(), route.gateway));
    let gateway = GatewayConfig::parse(
        cfg.provider,
        gateway_url.as_deref(),
        gateway.map(|_| "gateway-token"),
    )
    .unwrap();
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
    let mut stream = client
        .chat(pb::ChatRequest::default())
        .await
        .unwrap()
        .into_inner();
    let mut events = Vec::new();
    while let Some(event) = stream.message().await.unwrap() {
        events.push(event.event.unwrap());
    }
    events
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
        matches!(events.as_slice(), [Event::Delta(text), Event::Usage(usage)]
        if text == delta && usage.provider == "openrouter"
            && usage.model == "tencent/hy4-flash" && !usage.fallback_used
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
    // The same ZDR payload on both routes; only the gateway leg carries cf-aig headers.
    assert_eq!(via_gateway[0].body, via_direct[0].body);
    let body: Value = via_direct[0].body_json().unwrap();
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

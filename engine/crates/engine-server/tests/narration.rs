use engine_proto::{
    self as pb, engine_service_client::EngineServiceClient,
    engine_service_server::EngineServiceServer,
};
use engine_server::Service;
use std::sync::Arc;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{Code, transport::Server};

async fn client() -> EngineServiceClient<tonic::transport::Channel> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = EngineServiceServer::new(Service {
        router: Arc::new(
            engine_providers::router_with("mock", &engine_core::LlmConfig::openrouter()).unwrap(),
        ),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        promotion: Default::default(),
    });
    tokio::spawn(async move {
        Server::builder()
            .add_service(server)
            .serve_with_incoming(TcpListenerStream::new(listener))
            .await
            .unwrap();
    });
    EngineServiceClient::connect(format!("http://{addr}"))
        .await
        .unwrap()
}

fn request(text: &str, resolve_only: bool) -> pb::SynthesizeNarrationRequest {
    pb::SynthesizeNarrationRequest {
        slide_id: "sky-1".into(),
        text: text.into(),
        language: "en".into(),
        voice_key: "default".into(),
        limits: Some(pb::UsageLimits {
            model: "eleven_flash_v2_5".into(),
            timeout_ms: 5000,
            max_attempts: 2,
            ..Default::default()
        }),
        resolve_only,
        ..Default::default()
    }
}

#[tokio::test]
async fn synthesizes_mock_audio_with_alignment_and_usage_over_grpc() {
    let mut c = client().await;
    let resolved = c
        .synthesize_narration(request("ignored", true))
        .await
        .unwrap()
        .into_inner();
    assert!(resolved.audio.is_empty());
    assert_eq!(resolved.voice_id, "mock-default-voice");
    assert!(resolved.settings_fingerprint.starts_with("fp1-"));

    let text = "The sky is a map.";
    let r = c
        .synthesize_narration(request(text, false))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(r.settings_fingerprint, resolved.settings_fingerprint);
    assert_eq!(r.characters as usize, text.chars().count());
    assert_eq!(r.alignment.unwrap().characters.len(), text.chars().count());
    assert_eq!(r.audio_bytes as usize, r.audio.len());
    assert!(r.duration_ms > 0);
    let usage = r.usage.unwrap();
    assert_eq!(
        (usage.component.as_str(), usage.provider.as_str()),
        ("audio", "elevenlabs")
    );
    assert_eq!(usage.narration_characters, r.characters);
}

#[tokio::test]
async fn rejects_missing_text_unknown_voice_and_foreign_model() {
    let mut c = client().await;
    let err = c
        .synthesize_narration(request("   ", false))
        .await
        .unwrap_err();
    assert_eq!(err.code(), Code::InvalidArgument);
    let mut unknown = request("Hello", false);
    unknown.voice_key = "other".into();
    assert_eq!(
        c.synthesize_narration(unknown).await.unwrap_err().code(),
        Code::FailedPrecondition
    );
    let mut foreign = request("Hello", false);
    foreign.limits.as_mut().unwrap().model = "another-model".into();
    assert_eq!(
        c.synthesize_narration(foreign).await.unwrap_err().code(),
        Code::FailedPrecondition
    );
}

#[tokio::test]
async fn an_approved_fixture_voice_resolves_to_its_own_voice_and_fingerprint() {
    let mut c = client().await;
    let default = c
        .synthesize_narration(request("ignored", true))
        .await
        .unwrap()
        .into_inner();
    let mut warm = request("ignored", true);
    warm.voice_key = "fixture-warm".into();
    let warm = c.synthesize_narration(warm).await.unwrap().into_inner();
    assert_eq!(warm.voice_id, "mock-fixture-warm-voice");
    assert_ne!(warm.settings_fingerprint, default.settings_fingerprint);
    let mut spoken = request("The sky is a map.", false);
    spoken.voice_key = "fixture-warm".into();
    let r = c.synthesize_narration(spoken).await.unwrap().into_inner();
    assert_eq!(r.voice_id, warm.voice_id);
    assert_eq!(r.settings_fingerprint, warm.settings_fingerprint);
    assert_eq!(r.alignment.unwrap().characters.len(), 17);
}

struct Down(
    std::sync::atomic::AtomicU32,
    fn() -> engine_core::narration::VendorFailure,
);
#[async_trait::async_trait]
impl engine_core::narration::SpeechProvider for Down {
    fn name(&self) -> &'static str {
        "down"
    }
    async fn synthesize(
        &self,
        _: &engine_core::narration::SpeechRequest,
    ) -> anyhow::Result<engine_core::narration::SpeechOutput> {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Err((self.1)().into())
    }
}

async fn client_with(
    speech: Arc<dyn engine_core::narration::SpeechProvider>,
) -> EngineServiceClient<tonic::transport::Channel> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = EngineServiceServer::new(Service {
        router: Arc::new(
            engine_providers::router_with("mock", &engine_core::LlmConfig::openrouter()).unwrap(),
        ),
        speech,
        promotion: Arc::new(engine_core::promotion::Gate::for_tasks(&[
            "lesson_narration",
        ])),
    });
    tokio::spawn(async move {
        Server::builder()
            .add_service(server)
            .serve_with_incoming(TcpListenerStream::new(listener))
            .await
            .unwrap();
    });
    EngineServiceClient::connect(format!("http://{addr}"))
        .await
        .unwrap()
}

#[tokio::test]
async fn vendor_failures_stay_inside_one_retry_and_map_to_fixed_statuses() {
    use engine_core::narration::VendorFailure;
    let cases: [(fn() -> VendorFailure, Code); 2] = [
        (|| VendorFailure::RateLimited, Code::ResourceExhausted),
        (
            || VendorFailure::Unavailable("status 503".into()),
            Code::Unavailable,
        ),
    ];
    for (failure, code) in cases {
        let down = Arc::new(Down(0.into(), failure));
        let mut c = client_with(down.clone()).await;
        let mut r = request("The sky is a map.", false);
        // The quote asks for more than the launch limits allow; the engine clamps it.
        r.limits = Some(pb::UsageLimits {
            model: "eleven_flash_v2_5".into(),
            timeout_ms: 120_000,
            max_attempts: 5,
            ..Default::default()
        });
        let err = c.synthesize_narration(r).await.unwrap_err();
        assert_eq!(err.code(), code);
        assert!(!err.message().contains("sky"));
        assert_eq!(down.0.load(std::sync::atomic::Ordering::SeqCst), 2);
    }
}

fn segment(text: &str, voice: &str, resolve_only: bool) -> pb::SynthesizeNarrationRequest {
    pb::SynthesizeNarrationRequest {
        segment_id: "sky-1__s0".into(),
        speaker_key: "guide".into(),
        voice_key: voice.into(),
        ..request(text, resolve_only)
    }
}

#[tokio::test]
async fn character_segments_use_allowlisted_voices_and_fall_back_without_provider_ids() {
    let mut c = client().await;
    let guide = c
        .synthesize_narration(segment("x", "voice-provisional-guide", true))
        .await
        .unwrap()
        .into_inner();
    let supporter = c
        .synthesize_narration(segment("x", "voice-provisional-supporter", true))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(guide.voice_id, "mock-character-guide-voice");
    assert_eq!(guide.voice_key, "voice-provisional-guide");
    assert_eq!(
        (guide.segment_id.as_str(), guide.speaker_key.as_str()),
        ("sky-1__s0", "guide")
    );
    assert_ne!(guide.settings_fingerprint, supporter.settings_fingerprint);
    assert_eq!(guide.voice_fallback_reason, "");
    for raw in ["mock-character-guide-voice", "clone-me"] {
        let r = c
            .synthesize_narration(segment("x", raw, true))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(r.voice_key, "default");
        assert_eq!(r.voice_id, "mock-default-voice");
        assert_eq!(r.voice_fallback_reason, "voice_unavailable");
        assert!(!r.voice_config_version.is_empty());
    }
    let text = "Look closely.";
    let r = c
        .synthesize_narration(segment(text, "voice-provisional-guide", false))
        .await
        .unwrap()
        .into_inner();
    let u = r.usage.unwrap();
    assert_eq!(
        (u.component.as_str(), u.narration_characters),
        ("audio", text.chars().count() as u32)
    );
    assert_eq!(r.alignment.unwrap().characters.len(), text.chars().count());
}

#[tokio::test]
async fn openrouter_tts_gates_models_and_dispatches_only_the_admitted_route() {
    use engine_providers::openrouter_tts::{Model, OpenRouterSpeech, SpeechRoutes};
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::method};
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(503))
        .expect(1)
        .mount(&server)
        .await;
    let routes = [Model::Kokoro, Model::Mai]
        .into_iter()
        .map(|model| OpenRouterSpeech::new(&server.uri(), None, "fixture-token", model).unwrap())
        .collect();
    let mut client = client_with(Arc::new(SpeechRoutes::new(
        Arc::new(engine_core::narration::MockSpeechProvider),
        routes,
    )))
    .await;
    let mut english = request("Look closely.", true);
    english.language = "EN-GB".into();
    english.limits = None;
    let selected = client
        .synthesize_narration(english.clone())
        .await
        .unwrap()
        .into_inner();
    assert_eq!(
        (
            &*selected.provider,
            &*selected.timing_source,
            &*selected.model_id
        ),
        ("openrouter", "estimated", Model::Kokoro.id())
    );
    assert_eq!(selected.fallback_models, [Model::Mai.id()]);
    for (language, vendor, model) in [
        ("vi-VN", "openrouter", Model::Mai.id()),
        ("ar", "elevenlabs", "eleven_flash_v2_5"),
    ] {
        let mut probe = english.clone();
        probe.language = language.into();
        let resolved = client
            .synthesize_narration(probe)
            .await
            .unwrap()
            .into_inner();
        assert_eq!((&*resolved.provider, &*resolved.model_id), (vendor, model));
    }
    let mut curated = english.clone();
    curated.voice_key = "fixture-warm".into();
    assert_eq!(
        client
            .synthesize_narration(curated)
            .await
            .unwrap()
            .into_inner()
            .provider,
        "elevenlabs"
    );

    english.resolve_only = false;
    english.limits = Some(pb::UsageLimits {
        provider: "openrouter".into(),
        model: selected.model_id,
        max_attempts: 1,
        ..Default::default()
    });
    assert_eq!(
        client
            .synthesize_narration(english.clone())
            .await
            .unwrap_err()
            .code(),
        Code::Unavailable
    );
    let limits = english.limits.as_mut().unwrap();
    limits.provider = "elevenlabs".into();
    limits.model = "eleven_flash_v2_5".into();
    let fallback = client
        .synthesize_narration(english)
        .await
        .unwrap()
        .into_inner();
    assert_eq!(fallback.usage.unwrap().provider, "elevenlabs");
}

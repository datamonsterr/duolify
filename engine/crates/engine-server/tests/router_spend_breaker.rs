//! End-to-end tests verifying that the production `Service::generate_lesson` path feeds
//! main-model spend into the router spend breaker (`Service::generate_lesson` ->
//! `engine_core::eval::run_bounded_formatted` -> `router::note_engine_spend`) for both the
//! OpenRouter and Z.ai Redis key namespaces, and that router-only spend above the $0.001 floor
//! still trips the breaker.

use anyhow::Result;
use async_trait::async_trait;
use engine_core::{
    Completion, CompletionStream, LlmConfig, LlmProvider, LlmProviderKind, ProviderRouter,
    router::{
        BREAKER_FLOOR_NANOS, Breaker, Candidate, DecisionCache, ROUTER_CALL_NANOS, RouterInput,
        SkillRouter,
    },
};
use engine_proto::{self as pb, engine_service_server::EngineService};
use engine_providers::state::{Kv, SharedState};
use engine_server::Service;
use futures::StreamExt;
use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        Arc, Mutex, OnceLock, RwLock,
        atomic::{AtomicUsize, Ordering},
    },
};
use tonic::Request;

#[derive(Clone, Default)]
struct MemKv {
    entries: Arc<Mutex<HashMap<String, String>>>,
}

impl MemKv {
    fn spend_by_prefix(&self, prefix: &str) -> u64 {
        let map = self.entries.lock().unwrap();
        map.iter()
            .filter(|(k, _)| k.starts_with(prefix))
            .map(|(_, v)| v.parse::<u64>().unwrap_or(0))
            .sum()
    }
}

#[async_trait]
impl Kv for MemKv {
    async fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(self.entries.lock().unwrap().get(key).cloned())
    }

    async fn set_ex(&self, key: &str, value: &str, _ttl_secs: u64) -> Result<()> {
        self.entries
            .lock()
            .unwrap()
            .insert(key.to_owned(), value.to_owned());
        Ok(())
    }

    async fn incr_ex(&self, key: &str, by: u64, _ttl_secs: u64) -> Result<u64> {
        let mut map = self.entries.lock().unwrap();
        let total = map
            .get(key)
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(0)
            + by;
        map.insert(key.to_owned(), total.to_string());
        Ok(total)
    }
}

struct SwitchableState {
    inner: RwLock<Arc<SharedState<MemKv>>>,
}

impl SwitchableState {
    fn new(provider: LlmProviderKind) -> (Self, MemKv) {
        let kv = MemKv::default();
        let state = Arc::new(SharedState::new(kv.clone(), provider));
        (
            Self {
                inner: RwLock::new(state),
            },
            kv,
        )
    }

    fn reset(&self, provider: LlmProviderKind) -> MemKv {
        let kv = MemKv::default();
        let state = Arc::new(SharedState::new(kv.clone(), provider));
        *self.inner.write().unwrap() = state;
        kv
    }

    fn current(&self) -> Arc<SharedState<MemKv>> {
        self.inner.read().unwrap().clone()
    }
}

#[async_trait]
impl DecisionCache for SwitchableState {
    async fn get(&self, key: &str) -> Option<Vec<String>> {
        self.current().get(key).await
    }

    async fn put(&self, key: String, ids: Vec<String>) {
        self.current().put(key, ids).await;
    }
}

#[async_trait]
impl Breaker for SwitchableState {
    async fn open(&self) -> bool {
        self.current().open().await
    }

    async fn record_router(&self, nanos: u64) {
        self.current().record_router(nanos).await;
    }

    async fn record_engine(&self, nanos: u64) {
        self.current().record_engine(nanos).await;
    }
}

struct CountingRouter {
    calls: AtomicUsize,
}

impl CountingRouter {
    fn new() -> Self {
        Self {
            calls: AtomicUsize::new(0),
        }
    }

    fn reset(&self) {
        self.calls.store(0, Ordering::SeqCst);
    }

    fn count(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

#[async_trait]
impl SkillRouter for CountingRouter {
    async fn decide(
        &self,
        _input: &RouterInput,
        candidates: &[Candidate],
    ) -> Result<BTreeMap<String, f64>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(candidates.iter().map(|c| (c.id.clone(), 0.0)).collect())
    }
}

struct Harness {
    state: Arc<SwitchableState>,
    router: Arc<CountingRouter>,
    lock: tokio::sync::Mutex<()>,
}

fn harness() -> &'static Harness {
    static HARNESS: OnceLock<Harness> = OnceLock::new();
    HARNESS.get_or_init(|| {
        let (state, _) = SwitchableState::new(LlmProviderKind::Zai);
        let state = Arc::new(state);
        let router = Arc::new(CountingRouter::new());
        engine_core::router::install(router.clone());
        engine_core::router::install_state(state.clone(), state.clone());
        Harness {
            state,
            router,
            lock: tokio::sync::Mutex::new(()),
        }
    })
}

struct MeteredProvider {
    inner: Arc<dyn LlmProvider>,
    input_tokens: u32,
    output_tokens: u32,
}

#[async_trait]
impl LlmProvider for MeteredProvider {
    fn name(&self) -> &'static str {
        self.inner.name()
    }

    fn is_fixture(&self) -> bool {
        self.inner.is_fixture()
    }

    async fn complete(&self, model: &str, input: &str) -> Result<Completion> {
        let mut c = self.inner.complete(model, input).await?;
        c.input_tokens = self.input_tokens;
        c.output_tokens = self.output_tokens;
        Ok(c)
    }

    async fn stream(&self, model: &str, input: &str) -> Result<CompletionStream> {
        self.inner.stream(model, input).await
    }
}

fn service(cfg: &LlmConfig) -> Service {
    let base = engine_providers::router_with("mock", cfg).unwrap();
    let wrap = |inner: Arc<dyn LlmProvider>| -> Arc<dyn LlmProvider> {
        Arc::new(MeteredProvider {
            inner,
            input_tokens: 600,
            output_tokens: 2_000,
        })
    };
    Service {
        router: Arc::new(ProviderRouter {
            models: base.models,
            primary: wrap(base.primary),
            fallback: wrap(base.fallback),
        }),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        promotion: Default::default(),
    }
}

fn limits_for(svc: &Service) -> pb::UsageLimits {
    let route = svc.router.models.tasks.get("lesson").unwrap();
    pb::UsageLimits {
        input_tokens: 18_000,
        output_tokens: 14_000,
        timeout_ms: 10_000,
        max_attempts: 2,
        max_cost_nanos: 500_000_000,
        input_nanos: 150,
        output_nanos: 500,
        cache_write_nanos: 150,
        cache_read_nanos: 30,
        provider: svc.router.primary.name().into(),
        fallback_provider: svc.router.fallback.name().into(),
        model: route.model.clone(),
        fallback_model: route.fallback_model.clone(),
        ..Default::default()
    }
}

async fn run_lesson(svc: &Service, id: &str, title: &str, goal: &str) -> (String, String) {
    use pb::generate_lesson_event::Event;

    let mut stream = svc
        .generate_lesson(Request::new(pb::GenerateLessonRequest {
            lesson: Some(pb::LessonRef {
                lesson_id: id.into(),
                title: title.into(),
                goal: goal.into(),
                plan: None,
            }),
            limits: Some(limits_for(svc)),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();

    let mut delivered = false;
    let mut prompt_mode = String::new();
    let mut router_source = String::new();
    while let Some(event) = stream.next().await {
        match event.unwrap().event {
            Some(Event::Attempt(usage)) => {
                prompt_mode = usage.prompt_mode;
                router_source = usage.router_source;
            }
            Some(Event::Lesson(lesson)) => {
                assert!(!lesson.slides.is_empty() && !lesson.test.is_empty());
                delivered = true;
            }
            _ => {}
        }
    }
    assert!(delivered, "lesson {id} must be delivered");
    (prompt_mode, router_source)
}

async fn assert_healthy_spend_keeps_breaker_closed(
    provider: LlmProviderKind,
    cfg: LlmConfig,
    router_prefix: &str,
    engine_prefix: &str,
) {
    let h = harness();
    let _guard = h.lock.lock().await;
    let kv = h.state.reset(provider);
    h.router.reset();

    let svc = service(&cfg);
    // 115 * 9_000 = 1_035_000 > BREAKER_FLOOR_NANOS (1_000_000), strictly past 111 lessons.
    let lesson_count = 115usize;
    assert!(
        (lesson_count as u64) * ROUTER_CALL_NANOS > BREAKER_FLOOR_NANOS,
        "test must exceed the $0.001 breaker floor"
    );

    for i in 0..lesson_count {
        let (mode, source) = run_lesson(
            &svc,
            &format!("lesson-{i}"),
            &format!("Unique Topic {i}"),
            &format!("Explain unique concept {i} clearly"),
        )
        .await;
        assert_eq!(mode, "routed", "lesson {i} must use routed mode");
        assert_eq!(
            source, "model",
            "lesson {i} must not trip the router spend breaker"
        );
    }

    assert_eq!(h.router.count(), lesson_count);
    let router_spend = kv.spend_by_prefix(router_prefix);
    let engine_spend = kv.spend_by_prefix(engine_prefix);
    assert_eq!(router_spend, (lesson_count as u64) * ROUTER_CALL_NANOS);
    assert!(router_spend > BREAKER_FLOOR_NANOS);
    assert!(
        engine_spend >= router_spend * 100,
        "production lesson spend ({engine_spend}) must keep router spend ({router_spend}) within 1%"
    );
    assert!(
        !engine_core::router::shared_breaker().open().await,
        "breaker must stay closed with healthy main-model spend"
    );
}

fn zai_config() -> LlmConfig {
    LlmConfig::from_lookup(|_| None).expect("default zai config")
}

#[tokio::test]
async fn production_lesson_spend_keeps_zai_router_breaker_closed_past_111_lessons() {
    assert_healthy_spend_keeps_breaker_closed(
        LlmProviderKind::Zai,
        zai_config(),
        "duolify:zai:router:spend:",
        "duolify:zai:engine:spend:",
    )
    .await;
}

#[tokio::test]
async fn production_lesson_spend_keeps_openrouter_router_breaker_closed_past_111_lessons() {
    assert_healthy_spend_keeps_breaker_closed(
        LlmProviderKind::OpenRouter,
        LlmConfig::openrouter(),
        "duolify:router:spend:",
        "duolify:engine:spend:",
    )
    .await;
}

#[tokio::test]
async fn router_only_spend_above_floor_trips_breaker_on_production_lesson_path() {
    let h = harness();
    let _guard = h.lock.lock().await;

    for (provider, cfg) in [
        (LlmProviderKind::Zai, zai_config()),
        (LlmProviderKind::OpenRouter, LlmConfig::openrouter()),
    ] {
        let _kv = h.state.reset(provider);
        h.router.reset();

        // 112 router calls with zero main-model spend crosses the $0.001 floor (1_008_000 > 1_000_000).
        let breaker = engine_core::router::shared_breaker();
        for _ in 0..112 {
            breaker.record_router(ROUTER_CALL_NANOS).await;
        }
        assert!(
            breaker.open().await,
            "router-only spend above $0.001 floor must open breaker for {provider:?}"
        );

        let svc = service(&cfg);
        let (mode, source) = run_lesson(
            &svc,
            "lesson-after-trip",
            "Breaker Tripped Topic",
            "Explain fallback when router spend breaker is open",
        )
        .await;
        assert_eq!(mode, "routed");
        assert_eq!(source, "breaker");
        assert_eq!(
            h.router.count(),
            0,
            "open breaker must skip calling the skill router for {provider:?}"
        );
    }
}

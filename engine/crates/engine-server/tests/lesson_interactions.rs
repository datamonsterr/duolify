//! Post-acceptance interaction-card pass integration tests (KR-2 Option A):
//! - Fail-open delivery when card generation fails (invalid output, provider error, or unpromoted)
//! - Card pass runs outside the learner's charged envelope (attempts & cost unchanged)
use engine_core::{
    Completion, CompletionStream, LlmProvider, ProviderRouter, Route, promotion::Gate,
};
use engine_proto::{self as pb, engine_service_server::EngineService};
use engine_server::Service;
use futures::StreamExt;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use tonic::Request;

struct Scripted {
    replies: Mutex<VecDeque<Result<String, &'static str>>>,
    routes: Mutex<Vec<Route>>,
}

#[tonic::async_trait]
impl LlmProvider for Scripted {
    fn name(&self) -> &'static str {
        "mock"
    }
    async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
        unreachable!("routed calls only")
    }
    async fn complete_route(&self, route: &Route, _: &str, _: u32) -> anyhow::Result<Completion> {
        self.routes.lock().unwrap().push(route.clone());
        match self.replies.lock().unwrap().pop_front() {
            Some(Ok(text)) => Ok(Completion {
                text,
                provider: "mock".into(),
                model: route.model.clone(),
                input_tokens: 120,
                output_tokens: 80,
                ..Completion::default()
            }),
            Some(Err(msg)) => anyhow::bail!("{msg}"),
            None => anyhow::bail!("unexpected extra call"),
        }
    }
    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<CompletionStream> {
        anyhow::bail!("unused")
    }
}

fn accepted_lesson_json() -> String {
    serde_json::json!({
        "title": "Stars",
        "slides": [{
            "slide_id": "s1",
            "html": "<div id=\"root\"><p data-slot=\"body\">Stars shine by fusion.</p></div>",
            "regions": [{"slot": "body", "role": "explanation", "description": "Stars shine by fusion.", "start_ms": 0, "end_ms": 0}],
            "narration": "Stars shine by nuclear fusion.",
            "topic_ids": ["stars"],
            "duration_ms": 3000
        }],
        "test": [{
            "question_id": "q1",
            "topic_id": "stars",
            "prompt": "What powers stars?",
            "choices": ["Fusion", "Reflection"],
            "answer_index": 0,
            "explanation": "Fusion powers stars."
        }],
        "variant_pool": [{
            "topic_id": "stars",
            "variants": [{
                "question_id": "v1",
                "topic_id": "stars",
                "variant_of": "q1",
                "prompt": "Which reaction produces starlight?",
                "choices": ["Reflection", "Fusion"],
                "answer_index": 1,
                "explanation": "Nuclear fusion produces starlight."
            }]
        }]
    })
    .to_string()
}

fn tight_learner_limits() -> pb::UsageLimits {
    // Exact 1-attempt worst-case cost (8000*1250 + 14000*5000 = 80_000_000 nanos): enough for 1
    // lesson attempt, NOT enough for an extra attempt inside the learner envelope.
    pb::UsageLimits {
        input_tokens: 8000,
        output_tokens: 14000,
        timeout_ms: 5000,
        max_attempts: 1,
        max_cost_nanos: 80_000_000,
        input_nanos: 1000,
        output_nanos: 5000,
        cache_write_nanos: 1250,
        cache_read_nanos: 100,
        provider: "mock".into(),
        fallback_provider: "mock".into(),
        model: "tencent/hy4-flash".into(),
        fallback_model: "z-ai/glm-5.3-flash".into(),
        ..Default::default()
    }
}

fn run_svc(replies: Vec<Result<String, &'static str>>) -> (Service, Arc<Scripted>) {
    let p = Arc::new(Scripted {
        replies: Mutex::new(VecDeque::from(replies)),
        routes: Mutex::new(Vec::new()),
    });
    let svc = Service {
        router: Arc::new(ProviderRouter::new(p.clone(), p.clone()).unwrap()),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        promotion: Default::default(),
    };
    (svc, p)
}

async fn collect_lesson(svc: &Service, limits: pb::UsageLimits) -> (pb::Lesson, Vec<pb::Usage>) {
    let mut stream = svc
        .generate_lesson(Request::new(pb::GenerateLessonRequest {
            limits: Some(limits),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    let mut lesson = None;
    let mut billed = Vec::new();
    while let Some(ev) = stream.next().await {
        match ev.unwrap().event {
            Some(pb::generate_lesson_event::Event::Attempt(u)) => billed.push(u),
            Some(pb::generate_lesson_event::Event::Lesson(l)) => lesson = Some(l),
            _ => {}
        }
    }
    (lesson.expect("lesson delivered"), billed)
}

#[tokio::test]
async fn card_pass_runs_outside_learner_envelope_and_keeps_billed_attempts_unchanged() {
    let cards = serde_json::to_string(&engine_core::lessontest::interactions::sample(1)).unwrap();
    let (svc_ok, p_ok) = run_svc(vec![Ok(accepted_lesson_json()), Ok(cards)]);
    let (lesson_ok, billed_ok) = collect_lesson(&svc_ok, tight_learner_limits()).await;

    assert_eq!(lesson_ok.interactions.len(), 3);
    assert!(lesson_ok.interactions_unavailable_reason.is_empty());
    // Both lesson + card pass ran on the provider, yet only the single lesson attempt is billed.
    assert_eq!(p_ok.routes.lock().unwrap().len(), 2);
    assert_eq!(billed_ok.len(), 1);
    assert_eq!(billed_ok[0].input_tokens, 120);
    assert_eq!(billed_ok[0].output_tokens, 80);

    // Card route used temperature 0.0 and strict lesson_interactions schema.
    {
        let routes = p_ok.routes.lock().unwrap();
        let card_route = &routes[1];
        assert_eq!(card_route.temperature, Some(0.0));
        assert_eq!(
            card_route.response_format.as_ref().unwrap()["json_schema"]["name"],
            "lesson_interactions"
        );
    }

    // When the card pass fails open, billed attempts remain identical.
    let (svc_fail, _) = run_svc(vec![
        Ok(accepted_lesson_json()),
        Ok("{}".into()),
        Ok("{}".into()),
    ]);
    let (lesson_fail, billed_fail) = collect_lesson(&svc_fail, tight_learner_limits()).await;
    assert!(lesson_fail.interactions.is_empty());
    assert_eq!(
        lesson_fail.interactions_unavailable_reason,
        "invalid_output"
    );
    assert_eq!(billed_fail.len(), billed_ok.len());
    assert_eq!(billed_fail[0].input_tokens, billed_ok[0].input_tokens);
    assert_eq!(billed_fail[0].output_tokens, billed_ok[0].output_tokens);
}

#[tokio::test]
async fn card_pass_provider_error_delivers_lesson_without_interactions() {
    let (svc, p) = run_svc(vec![
        Ok(accepted_lesson_json()),
        Err("upstream 503"),
        Err("upstream 503"),
    ]);
    let (lesson, billed) = collect_lesson(&svc, tight_learner_limits()).await;
    assert_eq!(lesson.slides.len(), 1);
    assert!(lesson.interactions.is_empty());
    assert_eq!(lesson.interactions_unavailable_reason, "provider_error");
    assert_eq!(billed.len(), 1);
    assert_eq!(p.routes.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn unpromoted_lesson_interactions_fails_open_while_lesson_slides_delivers() {
    struct LiveMock {
        replies: Mutex<VecDeque<String>>,
    }
    #[tonic::async_trait]
    impl LlmProvider for LiveMock {
        fn name(&self) -> &'static str {
            "openrouter"
        }
        async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
            unreachable!()
        }
        async fn complete_route(
            &self,
            route: &Route,
            _: &str,
            _: u32,
        ) -> anyhow::Result<Completion> {
            Ok(Completion {
                text: self.replies.lock().unwrap().pop_front().unwrap(),
                provider: "openrouter".into(),
                model: route.model.clone(),
                input_tokens: 100,
                output_tokens: 50,
                ..Completion::default()
            })
        }
        async fn stream(&self, _: &str, _: &str) -> anyhow::Result<CompletionStream> {
            anyhow::bail!("unused")
        }
    }

    let p = Arc::new(LiveMock {
        replies: Mutex::new(VecDeque::from([accepted_lesson_json()])),
    });
    let svc = Service {
        router: Arc::new(ProviderRouter::new(p.clone(), p.clone()).unwrap()),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        // Only lesson_slides is promoted, not lesson_interactions.
        promotion: Arc::new(Gate::for_tasks(&["lesson_slides"])),
    };
    let mut lim = tight_learner_limits();
    lim.provider = "openrouter".into();
    lim.fallback_provider = "openrouter".into();
    let (lesson, billed) = collect_lesson(&svc, lim).await;
    assert_eq!(lesson.slides.len(), 1);
    assert!(lesson.interactions.is_empty());
    assert_eq!(lesson.interactions_unavailable_reason, "not_promoted");
    assert_eq!(billed.len(), 1);
}

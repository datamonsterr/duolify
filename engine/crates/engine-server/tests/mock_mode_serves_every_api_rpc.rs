//! Deterministic (mock provider) mode must serve a valid answer for every model-backed RPC the
//! API calls: the full-stack flow suite and CI run on it. The mock picks its fixture from the
//! request; a prompt that merely mentions another task's words must not get that task's fixture.
use engine_proto::{self as pb, engine_service_server::EngineService};
use engine_server::Service;
use futures::StreamExt;
use std::sync::Arc;
use tonic::Request;

fn service() -> Service {
    Service {
        router: Arc::new(
            engine_providers::router_with("mock", &engine_core::LlmConfig::openrouter()).unwrap(),
        ),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        promotion: Default::default(),
    }
}

fn limits(output_tokens: u32) -> pb::UsageLimits {
    pb::UsageLimits {
        input_tokens: 18000,
        output_tokens,
        timeout_ms: 10000,
        max_attempts: 2,
        max_cost_nanos: 500_000_000,
        input_nanos: 2000,
        output_nanos: 10000,
        cache_write_nanos: 2500,
        cache_read_nanos: 100,
        provider: "openrouter".into(),
        fallback_provider: "openrouter".into(),
        model: "tencent/hy4-flash".into(),
        fallback_model: "z-ai/glm-5.3-flash".into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn generate_lesson_delivers_a_lesson_that_passes_production_validation() {
    use pb::generate_lesson_event::Event;
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};

    let zai = MockServer::start().await;
    Mock::given(path("/chat/completions"))
        .respond_with(ResponseTemplate::new(503))
        .expect(1)
        .mount(&zai)
        .await;
    engine_core::router::install(Arc::new(
        engine_providers::zai_skill_router::ZaiSkillRouter::new(
            "test-key".into(),
            format!("{}/chat/completions", zai.uri()),
        ),
    ));
    // The lesson prompt names `variants` (LESSON_SHAPE); it must still get the lesson fixture.
    let mut stream = service()
        .generate_lesson(Request::new(pb::GenerateLessonRequest {
            lesson: Some(pb::LessonRef {
                lesson_id: "l-1".into(),
                title: "Stars".into(),
                goal: "explain why stars shine".into(),
                plan: None,
            }),
            limits: Some(limits(14000)),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    let mut lesson = None;
    let mut events = Vec::new();
    let mut saw_default = false;
    while let Some(event) = stream.next().await {
        let event = event.unwrap();
        events.push(
            format!("{:?}", event.event)
                .chars()
                .take(80)
                .collect::<String>(),
        );
        match event.event {
            Some(Event::Attempt(usage)) => {
                assert_eq!(usage.router_source, "default");
                saw_default = true;
            }
            Some(Event::Lesson(l)) => lesson = Some(l),
            _ => {}
        }
    }
    assert!(saw_default);
    let lesson = lesson.unwrap_or_else(|| panic!("no lesson delivered: {events:?}"));
    assert!(!lesson.slides.is_empty() && !lesson.test.is_empty());
    // Slide regions: every Slide declares them and its html pins each region to its slot.
    if engine_core::regions::config().emit {
        for slide in &lesson.slides {
            assert!(!slide.regions.is_empty(), "{}", slide.slide_id);
            assert!(slide.html.contains("<style data-duolify-regions>"));
            for r in &slide.regions {
                let b = r.r#box.as_ref().unwrap();
                assert!(b.x >= 0.0 && b.y >= 0.0 && b.x + b.w <= 1.0 && b.y + b.h <= 1.0);
                assert_ne!(r.role, pb::RegionRole::Unspecified as i32);
                assert!(
                    slide
                        .html
                        .contains(&format!("data-slot=\"{}\"", r.region_id))
                );
                assert!(!r.description.is_empty());
            }
            engine_core::slide::validate(&slide.html, &[]).unwrap();
        }
    }
}

#[tokio::test]
async fn generate_retry_variants_delivers_variants() {
    let r = service()
        .generate_retry_variants(Request::new(pb::GenerateRetryVariantsRequest {
            source: Some(pb::Question {
                question_id: "q1".into(),
                topic_id: "top-stars".into(),
                prompt: "What kind of object makes its own light?".into(),
                choices: vec!["Self-luminous star".into(), "Planet".into(), "Comet".into()],
                answer_index: 0,
                explanation: "Stars make their own light by fusion.".into(),
                variant_of: String::new(),
            }),
            limits: Some(limits(2000)),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    assert!(!r.unavailable, "{r:?}");
    assert!(!r.variants.is_empty());
}

#[tokio::test]
async fn the_safety_screens_answer_in_mock_mode() {
    let s = service();
    let steer = s
        .screen_instruction(Request::new(pb::ScreenInstructionRequest {
            text: "More examples about pointers".into(),
            course_topic: "Go".into(),
        }))
        .await
        .unwrap()
        .into_inner();
    assert!(steer.allowed, "{steer:?}");
    let course = s
        .screen_course(Request::new(pb::ScreenCourseRequest {
            sample_json: r#"{"title":"Go basics","lessons":[{"title":"Slices"}]}"#.into(),
            sampled_lessons: 1,
            limits: Some(limits(200)),
        }))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(course.verdict, "pass", "{course:?}");
    let review = s
        .screen_review(Request::new(pb::ScreenReviewRequest {
            text: "Clear examples, thanks.".into(),
            // The review screen's own envelope (sharing::screen_review).
            limits: Some(pb::UsageLimits {
                input_tokens: 4000,
                max_cost_nanos: 20_000_000,
                ..limits(300)
            }),
        }))
        .await
        .unwrap()
        .into_inner();
    assert_eq!(review.verdict, "pass", "{review:?}");
}

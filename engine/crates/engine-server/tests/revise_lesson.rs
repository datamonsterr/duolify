//! CB13: ReviseLesson writes one complete new Lesson from an explicit base under platform bounds.
//! Requests outside the allowlist or without a base or bounds are refused before any provider call.
use engine_proto::{self as pb, engine_service_server::EngineService};
use engine_server::Service;
use futures::StreamExt;
use std::sync::Arc;
use tonic::{Code, Request};

fn service() -> Service {
    Service {
        router: Arc::new(engine_providers::router("mock").unwrap()),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        promotion: Default::default(),
    }
}

/// Platform-funded bounds: no quoted route, every limit set.
fn platform_limits() -> pb::UsageLimits {
    pb::UsageLimits {
        input_tokens: 24_000,
        output_tokens: 16_000,
        timeout_ms: 20_000,
        max_attempts: 2,
        max_cost_nanos: 500_000_000,
        input_nanos: 2000,
        output_nanos: 10000,
        cache_write_nanos: 2500,
        cache_read_nanos: 100,
        ..Default::default()
    }
}

fn lesson_ref() -> pb::LessonRef {
    pb::LessonRef {
        lesson_id: "l-1".into(),
        title: "Stars".into(),
        goal: "explain why stars shine".into(),
        plan: None,
    }
}

async fn base_lesson() -> pb::Lesson {
    let mut stream = service()
        .generate_lesson(Request::new(pb::GenerateLessonRequest {
            lesson: Some(lesson_ref()),
            limits: Some(platform_limits()),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    while let Some(event) = stream.next().await {
        if let Some(pb::generate_lesson_event::Event::Lesson(l)) = event.unwrap().event {
            return l;
        }
    }
    panic!("no base lesson");
}

fn request(base: Option<pb::Lesson>, chips: &[&str], feedback: &str) -> pb::ReviseLessonRequest {
    pb::ReviseLessonRequest {
        lesson: Some(lesson_ref()),
        limits: Some(platform_limits()),
        base,
        chips: chips.iter().map(|c| (*c).to_owned()).collect(),
        feedback: feedback.into(),
        ..Default::default()
    }
}

#[tokio::test]
async fn revision_delivers_a_complete_lesson_with_test_and_retry_pool() {
    let base = base_lesson().await;
    let mut stream = service()
        .revise_lesson(Request::new(request(
            Some(base.clone()),
            &["short", "quiz"],
            "keep it kind",
        )))
        .await
        .unwrap()
        .into_inner();
    let mut lesson = None;
    let mut attempts = 0;
    while let Some(event) = stream.next().await {
        match event.unwrap().event {
            Some(pb::revise_lesson_event::Event::Lesson(l)) => lesson = Some(l),
            Some(pb::revise_lesson_event::Event::Attempt(_)) => attempts += 1,
            _ => {}
        }
    }
    let lesson = lesson.expect("a revised lesson");
    assert!(!lesson.slides.is_empty() && !lesson.test.is_empty());
    // The fixture revision differs from its base, as the API's "revision changed nothing" gate needs.
    assert_ne!(lesson.slides[0].narration, base.slides[0].narration);
    assert!(
        lesson.test.iter().all(|q| lesson
            .variant_pool
            .iter()
            .any(|p| p.topic_id == q.topic_id && !p.variants.is_empty())),
        "every tested topic keeps a retry pool"
    );
    assert!(attempts >= 1, "usage is reported for the free-limit ledger");
}

#[tokio::test]
async fn invalid_requests_are_refused_before_any_provider_call() {
    let base = base_lesson().await;
    for (name, req) in [
        ("unknown chip", request(Some(base.clone()), &["loud"], "")),
        (
            "repeated chip",
            request(Some(base.clone()), &["short", "short"], ""),
        ),
        ("nothing asked", request(Some(base.clone()), &[], "  ")),
        ("no base", request(None, &["short"], "")),
        (
            "oversized feedback",
            request(Some(base.clone()), &[], &"x".repeat(2001)),
        ),
    ] {
        let err = service()
            .revise_lesson(Request::new(req))
            .await
            .err()
            .unwrap_or_else(|| panic!("{name} accepted"));
        assert_eq!(err.code(), Code::InvalidArgument, "{name}");
    }
    // Unbounded platform work is refused too.
    let mut unbounded = request(Some(base), &["short"], "");
    unbounded.limits = Some(pb::UsageLimits::default());
    let err = service()
        .revise_lesson(Request::new(unbounded))
        .await
        .err()
        .expect("unbounded request accepted");
    assert_eq!(err.code(), Code::InvalidArgument);
}

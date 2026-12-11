//! CB19: the builder's model routes are `primary -> fallback -> structured error`. `course_plan`
//! and the `lesson` route ReviseLesson runs on both name the same chain in `models.toml`; a forced
//! primary failure is served by the fallback, and a double failure is the typed unavailable result
//! (no Lesson, no plan, a closed error code per attempt, never provider text).
use engine_core::{Completion, CompletionStream, LlmProvider, ProviderRouter};
use engine_proto::{self as pb, engine_service_server::EngineService};
use engine_server::Service;
use futures::StreamExt;
use std::sync::Arc;
use tonic::Request;

const SECRET: &str = "upstream-secret-detail-9f31";

/// A provider that always fails with provider-specific text that must never reach a caller.
struct Down;

#[async_trait::async_trait]
impl LlmProvider for Down {
    fn name(&self) -> &'static str {
        "down"
    }
    async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
        anyhow::bail!("{SECRET}")
    }
    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<CompletionStream> {
        anyhow::bail!("{SECRET}")
    }
}

fn service(primary_down: bool, fallback_down: bool) -> Service {
    let pick = |down: bool| -> Arc<dyn LlmProvider> {
        if down {
            Arc::new(Down)
        } else {
            Arc::new(engine_providers::RouteMock("zai"))
        }
    };
    Service {
        router: Arc::new(ProviderRouter::new(pick(primary_down), pick(fallback_down)).unwrap()),
        speech: Arc::new(engine_core::narration::MockSpeechProvider),
        // A non-fixture router needs promotion evidence; this test is about the chain, not the gate.
        promotion: Arc::new(engine_core::promotion::Gate::for_tasks(
            &engine_core::promotion::LAUNCH_TASKS,
        )),
    }
}

fn plan_request() -> pb::PlanCourseRequest {
    pb::PlanCourseRequest {
        session_id: "session-1".into(),
        plan_revision: 1,
        estimate_policy_version: 1,
        lesson_count: 14,
        brief: Some(pb::CourseBrief {
            topic: "Astronomy".into(),
            goal: "Read the night sky".into(),
            include_topics: "Planets, Stars".into(),
            skip_topics: "Astrology".into(),
            lesson_length: "5".into(),
            brief_schema_version: 2,
            duration: "1m".into(),
            days_per_week: 4,
            character_selection: Some(pb::course_brief::CharacterSelection::PlainNarration(true)),
            ..Default::default()
        }),
        limits: Some(pb::CourseBriefLimits {
            input_tokens: 16000,
            output_tokens: 8000,
            attempt_timeout_ms: 60000,
            max_attempts: 2,
            max_cost_nanos: 20_000_000,
            input_nanos_per_token: 100,
            output_nanos_per_token: 400,
        }),
    }
}

#[tokio::test]
async fn plan_primary_failure_is_served_by_the_fallback() {
    let r = service(true, false)
        .plan_course(Request::new(plan_request()))
        .await
        .unwrap()
        .into_inner();
    assert!(!r.unavailable);
    assert_eq!(r.units.iter().map(|u| u.lessons.len()).sum::<usize>(), 14);
    assert_eq!(r.attempts.len(), 2);
    assert!(!r.attempts[0].succeeded && !r.attempts[0].fallback_used);
    assert!(r.attempts[1].succeeded && r.attempts[1].fallback_used);
}

#[tokio::test]
async fn plan_double_failure_is_the_typed_unavailable_result() {
    let r = service(true, true)
        .plan_course(Request::new(plan_request()))
        .await
        .unwrap()
        .into_inner();
    assert!(r.unavailable);
    assert!(r.units.is_empty() && r.rationale.is_empty());
    assert_eq!(r.attempts.len(), 2);
    for a in &r.attempts {
        assert!(!a.succeeded);
        let usage = a.usage.as_ref().unwrap();
        assert!(!usage.error_code.is_empty() && !usage.error_code.contains(SECRET));
    }
    assert!(
        !format!("{r:?}").contains(SECRET),
        "no provider text reaches the caller"
    );
}

fn limits() -> pb::UsageLimits {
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
    let mut stream = service(false, false)
        .generate_lesson(Request::new(pb::GenerateLessonRequest {
            lesson: Some(lesson_ref()),
            limits: Some(limits()),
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

/// (lesson, attempts, unavailable) of one ReviseLesson call.
async fn revise(svc: &Service, base: pb::Lesson) -> (Option<pb::Lesson>, Vec<pb::Usage>, bool) {
    let mut stream = svc
        .revise_lesson(Request::new(pb::ReviseLessonRequest {
            lesson: Some(lesson_ref()),
            limits: Some(limits()),
            base: Some(base),
            chips: vec!["short".into(), "quiz".into()],
            feedback: "keep it kind".into(),
            ..Default::default()
        }))
        .await
        .unwrap()
        .into_inner();
    let (mut lesson, mut attempts, mut unavailable) = (None, vec![], false);
    while let Some(event) = stream.next().await {
        match event.unwrap().event {
            Some(pb::revise_lesson_event::Event::Lesson(l)) => lesson = Some(l),
            Some(pb::revise_lesson_event::Event::Attempt(a)) => attempts.push(a),
            Some(pb::revise_lesson_event::Event::Unavailable(u)) => unavailable = u,
            _ => {}
        }
    }
    (lesson, attempts, unavailable)
}

#[tokio::test]
async fn revision_primary_failure_is_served_by_the_fallback() {
    let (lesson, attempts, unavailable) = revise(&service(true, false), base_lesson().await).await;
    let lesson = lesson.expect("the fallback delivers the revision");
    assert!(!unavailable);
    assert!(!lesson.slides.is_empty() && !lesson.test.is_empty());
    assert_eq!(attempts.len(), 2);
    assert!(!attempts[0].delivered && !attempts[0].fallback_used);
    assert!(attempts[1].delivered && attempts[1].fallback_used);
}

#[tokio::test]
async fn revision_double_failure_is_the_typed_unavailable_result() {
    let (lesson, attempts, unavailable) = revise(&service(true, true), base_lesson().await).await;
    assert!(lesson.is_none() && unavailable);
    assert_eq!(attempts.len(), 2);
    for a in &attempts {
        assert!(!a.delivered);
        assert!(
            !a.error_code.is_empty() && !a.error_code.contains(SECRET),
            "{a:?}"
        );
    }
    assert!(!format!("{attempts:?}").contains(SECRET));
}

//! CB05: the PlanCourse RPC over the mock provider.
use engine_proto::{
    self as pb, engine_service_client::EngineServiceClient,
    engine_service_server::EngineServiceServer,
};
use engine_server::Service;
use std::sync::Arc;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{Code, transport::Server};

fn limits() -> pb::CourseBriefLimits {
    pb::CourseBriefLimits {
        input_tokens: 16000,
        output_tokens: 8000,
        attempt_timeout_ms: 60000,
        max_attempts: 2,
        max_cost_nanos: 20_000_000,
        input_nanos_per_token: 100,
        output_nanos_per_token: 400,
    }
}

fn request(
    duration: &str,
    days: u32,
    lessons: u32,
    include: &str,
    skip: &str,
) -> pb::PlanCourseRequest {
    pb::PlanCourseRequest {
        session_id: "session-1".into(),
        plan_revision: 1,
        estimate_policy_version: 1,
        lesson_count: lessons,
        brief: Some(pb::CourseBrief {
            topic: "Astronomy".into(),
            goal: "Read the night sky".into(),
            include_topics: include.into(),
            skip_topics: skip.into(),
            lesson_length: "5".into(),
            brief_schema_version: 2,
            duration: duration.into(),
            days_per_week: days,
            character_selection: Some(pb::course_brief::CharacterSelection::PlainNarration(true)),
            ..Default::default()
        }),
        limits: Some(limits()),
    }
}

async fn client() -> EngineServiceClient<tonic::transport::Channel> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = EngineServiceServer::new(Service {
        router: Arc::new(engine_providers::router("mock").unwrap()),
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

#[tokio::test]
async fn builder_plan_matches_schedule() {
    let mut c = client().await;
    for (duration, days, lessons, attempts) in [
        ("2w", 1, 6, 1),
        ("1m", 4, 14, 1),
        // Plans of 30 or more lessons use one provider call for each section.
        ("ongoing", 7, 50, 2),
        ("3m", 7, 76, 2),
    ] {
        let r = c
            .plan_course(request(
                duration,
                days,
                lessons,
                "Planets, Stars",
                "Astrology",
            ))
            .await
            .unwrap()
            .into_inner();
        assert!(!r.unavailable, "{duration}/{days}");
        let total: usize = r.units.iter().map(|u| u.lessons.len()).sum();
        assert_eq!(total as u32, lessons, "{duration}/{days}");
        assert_eq!(r.lesson_count, lessons);
        assert!((1..=3).contains(&r.rationale.len()));
        assert!(r.units.iter().any(|u| u.title == "Planets"));
        assert_eq!(r.attempts.len(), attempts);
        assert!(r.attempts.iter().all(|attempt| attempt.succeeded));
        assert!(!format!("{r:?}").to_lowercase().contains("astrology"));
    }
}

#[tokio::test]
async fn plan_refuses_mismatched_or_invalid_requests() {
    let mut c = client().await;
    for bad in [
        request("1m", 4, 13, "", ""),
        request("1m", 8, 14, "", ""),
        request("1y", 4, 14, "", ""),
        pb::PlanCourseRequest {
            estimate_policy_version: 2,
            ..request("1m", 4, 14, "", "")
        },
        pb::PlanCourseRequest {
            limits: None,
            ..request("1m", 4, 14, "", "")
        },
        pb::PlanCourseRequest {
            limits: Some(pb::CourseBriefLimits {
                max_attempts: 3,
                ..limits()
            }),
            ..request("1m", 4, 14, "", "")
        },
        pb::PlanCourseRequest {
            session_id: String::new(),
            ..request("1m", 4, 14, "", "")
        },
    ] {
        let status = c.plan_course(bad).await.unwrap_err();
        assert_eq!(status.code(), Code::InvalidArgument);
    }
}

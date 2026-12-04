//! CF-01 attempt accounting behind an AI Gateway: every upstream request is one bounded attempt,
//! a gateway-side failure only moves the next attempt direct, and a gateway 429 is terminal.
use super::*;
use crate::{
    Completion, GatewayError, GatewayReason, LlmProvider, LlmTransport, ProviderRouter, Route,
    StreamEvent,
};
use async_trait::async_trait;
use futures::StreamExt;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

enum Step {
    Fail(GatewayError),
    Hang,
    Answer(&'static str),
}

/// A provider behind a gateway that records whether each request went direct.
struct Gatewayed {
    script: Mutex<VecDeque<Step>>,
    sent: Mutex<Vec<bool>>,
}

impl Gatewayed {
    fn new(script: Vec<Step>) -> Arc<Self> {
        Arc::new(Self {
            script: Mutex::new(script.into()),
            sent: Mutex::default(),
        })
    }
    fn sent(&self) -> Vec<bool> {
        self.sent.lock().unwrap().clone()
    }
    async fn next(&self, route: &Route) -> anyhow::Result<&'static str> {
        self.sent.lock().unwrap().push(route.direct);
        let step = self
            .script
            .lock()
            .unwrap()
            .pop_front()
            .expect("unscripted request");
        match step {
            Step::Fail(error) => Err(error.into()),
            Step::Hang => std::future::pending().await,
            Step::Answer(text) => Ok(text),
        }
    }
}

fn completion(text: &str) -> Completion {
    Completion {
        text: text.into(),
        provider: "zai".into(),
        model: "glm-5.3-flash".into(),
        input_tokens: 10,
        output_tokens: 10,
        ..Completion::default()
    }
}

#[async_trait]
impl LlmProvider for Gatewayed {
    fn name(&self) -> &'static str {
        "zai"
    }
    fn has_gateway(&self) -> bool {
        true
    }
    async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
        unreachable!("bounded callers use complete_route")
    }
    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<crate::CompletionStream> {
        unreachable!("bounded callers use stream_route")
    }
    async fn complete_route(&self, route: &Route, _: &str, _: u32) -> anyhow::Result<Completion> {
        Ok(completion(self.next(route).await?))
    }
    async fn stream_route(
        &self,
        route: &Route,
        _: &str,
    ) -> anyhow::Result<crate::CompletionStream> {
        let text = self.next(route).await?;
        Ok(Box::pin(futures::stream::iter([
            Ok(StreamEvent::Delta(text.into())),
            Ok(StreamEvent::Usage(completion(""))),
        ])))
    }
}

fn router(provider: &Arc<Gatewayed>) -> ProviderRouter {
    ProviderRouter::new(provider.clone(), provider.clone()).unwrap()
}

fn limits(max_attempts: u32, timeout_ms: u32) -> Limits {
    Limits {
        input_tokens: 1000,
        output_tokens: 500,
        timeout_ms,
        max_attempts,
        max_cost_nanos: 10_000_000,
        input_nanos: 100,
        output_nanos: 500,
        cache_write_nanos: 125,
        cache_read_nanos: 10,
        deadline_unix_ms: 0,
    }
}

const UNAVAILABLE: GatewayError = GatewayError::Unavailable(GatewayReason::Unavailable);

#[tokio::test]
async fn a_one_attempt_quote_never_sends_a_second_request_after_a_gateway_failure() {
    let provider = Gatewayed::new(vec![Step::Fail(UNAVAILABLE)]);
    let outcome = run_bounded(&router(&provider), "preview", "q", &limits(1, 5000), |_| {
        true
    })
    .await
    .unwrap();
    assert_eq!(provider.sent(), [false]);
    assert!(outcome.completion.is_none());
    assert_eq!(outcome.attempts.len(), 1);
    assert_eq!(outcome.attempts[0].transport, Some(LlmTransport::Gateway));
    assert_eq!(
        outcome.attempts[0].error_code.as_deref(),
        Some("provider_outage")
    );
}

#[tokio::test]
async fn a_gateway_failure_sends_the_next_bounded_attempt_direct() {
    let provider = Gatewayed::new(vec![Step::Fail(UNAVAILABLE), Step::Answer("ok")]);
    let outcome = run_bounded(&router(&provider), "preview", "q", &limits(2, 5000), |_| {
        true
    })
    .await
    .unwrap();
    assert_eq!(provider.sent(), [false, true]);
    let direct = Some(LlmTransport::Direct(GatewayReason::Unavailable));
    assert_eq!(outcome.attempts.len(), 2);
    assert_eq!(outcome.attempts[1].transport, direct);
    assert_eq!(outcome.completion.unwrap().transport, direct);
}

#[tokio::test]
async fn a_gateway_rate_limit_is_terminal() {
    let provider = Gatewayed::new(vec![Step::Fail(GatewayError::RateLimited)]);
    let outcome = run_bounded(&router(&provider), "preview", "q", &limits(2, 5000), |_| {
        true
    })
    .await
    .unwrap();
    assert_eq!(provider.sent(), [false]);
    assert_eq!(outcome.attempts.len(), 1);
    assert_eq!(
        outcome.attempts[0].error_code.as_deref(),
        Some("rate_limited")
    );
}

#[tokio::test]
async fn an_outer_timeout_on_the_gateway_leg_is_an_attempt_and_moves_the_next_direct() {
    let provider = Gatewayed::new(vec![Step::Hang, Step::Answer("ok")]);
    let outcome = run_bounded(&router(&provider), "preview", "q", &limits(2, 400), |_| {
        true
    })
    .await
    .unwrap();
    assert_eq!(provider.sent(), [false, true]);
    assert_eq!(outcome.attempts[0].error_code.as_deref(), Some("timeout"));
    assert!(outcome.attempts[0].usage_unavailable);
    assert_eq!(outcome.attempts[0].transport, Some(LlmTransport::Gateway));
    assert_eq!(
        outcome.attempts[1].transport,
        Some(LlmTransport::Direct(GatewayReason::Timeout))
    );
}

#[tokio::test]
async fn a_permanent_provider_error_through_the_gateway_is_terminal() {
    let provider = Gatewayed::new(vec![Step::Fail(GatewayError::Status(400))]);
    let outcome = run_bounded(&router(&provider), "preview", "q", &limits(2, 5000), |_| {
        true
    })
    .await
    .unwrap();
    assert_eq!(provider.sent(), [false]);
    assert_eq!(outcome.attempts.len(), 1);
    assert_eq!(outcome.attempts[0].transport, Some(LlmTransport::Gateway));
    assert!(outcome.completion.is_none());
}

#[tokio::test]
async fn stream_rate_limit_is_terminal_and_unavailable_falls_back_direct_before_a_delta() {
    let provider = Gatewayed::new(vec![Step::Fail(GatewayError::RateLimited)]);
    let limits = limits(2, 5000);
    let error = stream_bounded_routed(
        &router(&provider),
        "chat",
        "q",
        Some(&limits),
        Duration::from_secs(2),
        Duration::from_secs(2),
    )
    .await
    .err()
    .unwrap();
    assert!(GatewayError::of(&error).is_some_and(|e| *e == GatewayError::RateLimited));
    assert_eq!(provider.sent(), [false]);

    let provider = Gatewayed::new(vec![Step::Fail(UNAVAILABLE), Step::Answer("hi")]);
    let (stream, route) = stream_bounded_routed(
        &router(&provider),
        "chat",
        "q",
        Some(&limits),
        Duration::from_secs(2),
        Duration::from_secs(2),
    )
    .await
    .unwrap();
    let direct = Some(LlmTransport::Direct(GatewayReason::Unavailable));
    assert_eq!(provider.sent(), [false, true]);
    assert!(route.fallback_used);
    assert_eq!(route.transport, direct);
    let events: Vec<_> = stream.collect().await;
    assert!(
        events
            .iter()
            .any(|e| matches!(e, Ok(StreamEvent::Usage(u)) if u.transport == direct))
    );
}

#[tokio::test]
async fn router_complete_moves_direct_on_unavailable_and_stops_on_rate_limit() {
    let provider = Gatewayed::new(vec![Step::Fail(UNAVAILABLE), Step::Answer("ok")]);
    let c = router(&provider).complete("setup_chat", "q").await.unwrap();
    assert_eq!(provider.sent(), [false, true]);
    assert_eq!(
        c.transport,
        Some(LlmTransport::Direct(GatewayReason::Unavailable))
    );
    let provider = Gatewayed::new(vec![Step::Fail(GatewayError::RateLimited)]);
    assert!(router(&provider).complete("setup_chat", "q").await.is_err());
    assert_eq!(provider.sent(), [false]);
}

#[tokio::test]
async fn course_brief_attempts_follow_the_same_gateway_rules() {
    let limits = crate::courses::Limits {
        input_tokens: 4000,
        output_tokens: 100,
        attempt_timeout_ms: 2000,
        max_attempts: 3,
        max_cost_nanos: 10_000_000,
        input_nanos_per_token: 100,
        output_nanos_per_token: 500,
    };
    let limits = &limits;
    let run = |provider: Arc<Gatewayed>| async move {
        let outcome = crate::courses::process(
            &router(&provider),
            crate::courses::Brief::default(),
            "topic",
            "Moon",
            false,
            false,
            limits,
        )
        .await
        .unwrap();
        (provider.sent(), outcome)
    };
    let (sent, outcome) = run(Gatewayed::new(vec![Step::Fail(GatewayError::RateLimited)])).await;
    assert_eq!(sent, [false]);
    assert!(outcome.result.is_none());
    // Terminal and typed, with its attempt kept.
    assert!(outcome.rate_limited);
    assert_eq!(outcome.attempts.len(), 1);
    let (sent, outcome) = run(Gatewayed::new(vec![
        Step::Fail(UNAVAILABLE),
        Step::Answer("{\"is_vague\":false}"),
    ]))
    .await;
    assert_eq!(sent, [false, true]);
    assert!(outcome.result.is_some());
}

#[tokio::test]
async fn a_gateway_stalled_before_headers_hits_the_first_token_timer_and_is_settled() {
    let provider = Gatewayed::new(vec![Step::Hang, Step::Answer("hi")]);
    let limits = limits(2, 5000);
    let (stream, route) = stream_bounded_routed(
        &router(&provider),
        "chat",
        "q",
        Some(&limits),
        Duration::from_millis(300),
        Duration::from_secs(2),
    )
    .await
    .unwrap();
    assert_eq!(provider.sent(), [false, true]);
    assert_eq!(
        route.transport,
        Some(LlmTransport::Direct(GatewayReason::Timeout))
    );
    // The stalled gateway request is a possibly billed attempt the API settles ahead of the reply.
    let failed = route.failed.expect("failed gateway attempt");
    assert_eq!(
        (failed.attempt, failed.usage_unavailable, failed.delivered),
        (1, true, false)
    );
    assert_eq!(failed.error_code.as_deref(), Some("timeout"));
    assert_eq!(failed.transport, Some(LlmTransport::Gateway));
    assert!(failed.worst_case_nanos > 0);
    let events: Vec<_> = stream.collect().await;
    assert!(matches!(&events[0], Ok(StreamEvent::Delta(t)) if t == "hi"));
}

#[tokio::test]
async fn a_one_attempt_stream_quote_never_falls_back_after_a_gateway_failure() {
    let provider = Gatewayed::new(vec![Step::Fail(UNAVAILABLE)]);
    let error = stream_bounded_routed(
        &router(&provider),
        "chat",
        "q",
        Some(&limits(1, 5000)),
        Duration::from_secs(2),
        Duration::from_secs(2),
    )
    .await
    .err()
    .unwrap();
    assert_eq!(
        GatewayError::reason(&error),
        Some(GatewayReason::Unavailable)
    );
    assert_eq!(provider.sent(), [false]);
}

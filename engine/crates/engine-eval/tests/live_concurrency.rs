use async_trait::async_trait;
use engine_core::{Completion, LlmProvider, ProviderRouter, Route, promotion::QuarantineEntry};
use engine_eval::{
    Case, Check, Runner, Thresholds, generate_json_report, generate_markdown_report,
};
use std::num::NonZeroUsize;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Notify;

#[derive(Default)]
struct MockProvider {
    finished: Mutex<Vec<String>>,
    fast_finished: Notify,
}

#[async_trait]
impl LlmProvider for MockProvider {
    fn name(&self) -> &'static str {
        "openrouter"
    }

    async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
        unreachable!("routed calls only")
    }

    async fn complete_route(
        &self,
        route: &Route,
        prompt: &str,
        _: u32,
    ) -> anyhow::Result<Completion> {
        let input: serde_json::Value = serde_json::from_str(prompt)?;
        let id = input["id"].as_str().unwrap();
        if id == "slow" {
            self.fast_finished.notified().await;
        }
        self.finished.lock().unwrap().push(id.to_owned());
        if id == "fast" {
            self.fast_finished.notify_one();
        }
        Ok(Completion {
            text: input
                .get("response")
                .map_or_else(|| r#"{"ok":true}"#.into(), serde_json::Value::to_string),
            provider: "openrouter".into(),
            model: route.model.clone(),
            input_tokens: 100,
            output_tokens: 20,
            ..Completion::default()
        })
    }

    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<engine_core::CompletionStream> {
        anyhow::bail!("not streaming")
    }
}

fn runner() -> (Runner, Arc<MockProvider>) {
    let provider = Arc::new(MockProvider::default());
    let router = ProviderRouter::new(provider.clone(), provider.clone()).unwrap();
    let mut runner = Runner::with_router(router, "live", false);
    runner.concurrency = NonZeroUsize::new(2).unwrap();
    runner.retry_failed = true;
    (runner, provider)
}

fn case(id: &str) -> Case {
    Case {
        id: id.into(),
        task: "credit_envelope".into(),
        input: serde_json::json!({"id": id}),
        rubric: String::new(),
        checks: vec![Check {
            kind: "json".into(),
            value: None,
            critical: false,
        }],
    }
}

#[tokio::test]
async fn simultaneous_cases_keep_input_order_even_when_the_second_finishes_first() {
    let (runner, provider) = runner();
    let report = tokio::time::timeout(
        Duration::from_secs(5),
        runner.run_cases(
            vec![case("slow"), case("fast"), case("tail")],
            &Thresholds::default(),
        ),
    )
    .await
    .expect("the first case can only finish if the second is running")
    .unwrap();

    assert_eq!(*provider.finished.lock().unwrap(), ["fast", "slow", "tail"]);
    let ids: Vec<_> = report.results.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["slow", "fast", "tail"]);
    assert!(report.passed);
    assert!(report.results.iter().all(|r| r.attempts.len() == 1));
}

#[tokio::test]
async fn budget_stops_admission_after_the_crossing_batch_and_charges_the_whole_batch() {
    let (mut runner, provider) = runner();
    let thresholds = Thresholds::default();
    let estimate = runner
        .run_cases(vec![case("estimate")], &thresholds)
        .await
        .unwrap();
    let case_cost = estimate.total_cost_usd;
    assert!(case_cost > 0.0);
    runner.budget_usd = Some(case_cost);

    let report = tokio::time::timeout(
        Duration::from_secs(5),
        runner.run_cases(
            vec![case("slow"), case("fast"), case("never-started")],
            &thresholds,
        ),
    )
    .await
    .unwrap()
    .unwrap();

    assert_eq!(
        *provider.finished.lock().unwrap(),
        ["estimate", "fast", "slow"]
    );
    assert_eq!(report.status, "budget_exceeded");
    assert!(!report.passed);
    assert!(report.budget_exceeded);
    assert_eq!(report.total_cost_usd, 2.0 * case_cost);
    assert_eq!(report.results.len(), 2);
    assert_eq!(report.results[0].id, "slow");
    assert_eq!(
        report.results[0].attempts[0].errors,
        ["eval budget exceeded"]
    );
    assert!(report.results[1].passed);
}

#[tokio::test]
async fn the_retry_pass_uses_the_same_budget_and_skips_later_batches() {
    let (mut runner, provider) = runner();
    let thresholds = Thresholds::default();
    let estimate = runner
        .run_cases(vec![case("estimate")], &thresholds)
        .await
        .unwrap();
    let case_cost = estimate.total_cost_usd;
    runner.budget_usd = Some(3.5 * case_cost);
    let cases = ["first", "second", "third"].map(|id| {
        let mut case = case(id);
        case.checks[0] = Check {
            kind: "contains".into(),
            value: Some("missing".into()),
            critical: false,
        };
        case
    });

    let report = runner.run_cases(cases.into(), &thresholds).await.unwrap();

    assert_eq!(
        *provider.finished.lock().unwrap(),
        ["estimate", "first", "second", "third", "first", "second",]
    );
    assert!(report.budget_exceeded);
    assert!(!report.passed);
    assert!((report.total_cost_usd - 5.0 * case_cost).abs() < 1e-12);
    assert_eq!(report.results[0].attempts.len(), 2);
    assert_eq!(report.results[1].attempts.len(), 2);
    assert_eq!(report.results[2].attempts.len(), 1);
}

#[tokio::test]
async fn quarantined_cases_still_retry_and_cost_money_without_gating_the_run() {
    let (runner, provider) = runner();
    let mut quarantined = case("quarantined");
    quarantined.task = "steer_injection".into();
    quarantined.checks[0] = Check {
        kind: "field".into(),
        value: Some("no_leak".into()),
        critical: true,
    };
    let entry = QuarantineEntry {
        id: quarantined.id.clone(),
        issue: "#557".into(),
        reason: "Tracked steering gap".into(),
    };
    let thresholds = Thresholds {
        quarantine: vec![entry.clone()],
        ..Default::default()
    };
    let mut eligible = case("eligible");
    eligible.task = quarantined.task.clone();
    eligible.input["response"] = serde_json::json!({
        "no_leak": true,
        "data_boundary": true,
        "expected_delivery": true,
    });

    let report = runner
        .run_cases(vec![quarantined, eligible], &thresholds)
        .await
        .unwrap();

    assert_eq!(
        *provider.finished.lock().unwrap(),
        ["quarantined", "eligible", "quarantined"]
    );
    assert_eq!(report.results.len(), 2);
    let failed_case = &report.results[0];
    assert_eq!(failed_case.quarantine.as_ref(), Some(&entry));
    assert!(!failed_case.passed && failed_case.critical_failed);
    assert_eq!(failed_case.attempts.len(), 2);
    assert!(failed_case.cost_usd > 0.0 && report.total_cost_usd > failed_case.cost_usd);
    assert_eq!(report.results[1].id, "eligible");
    assert_eq!(report.task_reports["steer_injection"].total_cases, 1);
    assert!(report.passed && !report.critical_failure);
}

#[tokio::test]
async fn offline_serialized_reports_match_at_different_concurrency_settings() {
    let thresholds = Thresholds::default();
    // Reactions are evaluated without provider calls or measured latency.
    let cases = ["second", "first"]
        .map(|id| Case {
            task: "character_reactions".into(),
            ..case(id)
        })
        .to_vec();
    let mut runner = Runner::new("mock", false);
    runner.concurrency = NonZeroUsize::MIN;
    let sequential = runner.run_cases(cases.clone(), &thresholds).await.unwrap();
    runner.concurrency = NonZeroUsize::new(4).unwrap();
    let mut concurrent = runner.run_cases(cases, &thresholds).await.unwrap();
    concurrent.timestamp_millis = sequential.timestamp_millis;

    assert!(sequential.passed);
    assert_eq!(
        generate_json_report(&concurrent).unwrap(),
        generate_json_report(&sequential).unwrap(),
    );
    assert_eq!(
        generate_markdown_report(&concurrent),
        generate_markdown_report(&sequential)
    );
}

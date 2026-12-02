//! Promotable eval runs are pinned to the configured LLM route (`LlmConfig`): every attempt
//! records its provider and served model, an attempt served by anything else fails the run, and
//! the evidence-exempt audio tasks never make a live call.
use async_trait::async_trait;
use engine_core::promotion::{LlmRoute, Provenance};
use engine_core::{Completion, LlmConfig, LlmProvider, ProviderRouter, Route};
use engine_eval::{Case, EvalReport, Runner, Thresholds, skip_exempt_cases};
use std::sync::Arc;

/// Answers every call as `provider`, served by `model` (or the requested model).
struct Serving {
    provider: &'static str,
    model: Option<&'static str>,
}

#[async_trait]
impl LlmProvider for Serving {
    fn name(&self) -> &'static str {
        self.provider
    }
    async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
        unreachable!()
    }
    async fn complete_route(&self, route: &Route, _: &str, _: u32) -> anyhow::Result<Completion> {
        Ok(Completion {
            text: "{}".into(),
            provider: self.provider.into(),
            model: self.model.map_or_else(|| route.model.clone(), Into::into),
            input_tokens: 10,
            output_tokens: 5,
            ..Completion::default()
        })
    }
    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<engine_core::CompletionStream> {
        anyhow::bail!("not streaming")
    }
}

fn zai() -> LlmConfig {
    LlmConfig::from_lookup(|_| None).unwrap()
}

fn case(id: &str, task: &str) -> Case {
    Case {
        id: id.into(),
        task: task.into(),
        input: serde_json::json!({}),
        rubric: String::new(),
        checks: vec![],
    }
}

async fn run(provider: &'static str, model: Option<&'static str>) -> EvalReport {
    let serving = Arc::new(Serving { provider, model });
    let mut router = ProviderRouter::new(serving.clone(), serving).unwrap();
    router.models = router.models.with_llm(&zai());
    let mut runner = Runner::with_router(router, "live", false);
    runner.llm_route = Some(LlmRoute::configured(&zai()).unwrap());
    runner
        .run_cases(vec![case("c", "credit_envelope")], &Thresholds::default())
        .await
        .unwrap()
}

fn drift(report: &EvalReport) -> bool {
    report.results[0]
        .errors
        .iter()
        .any(|e| e.contains("route drift"))
}

#[tokio::test]
async fn a_run_on_the_configured_route_records_per_attempt_provenance() {
    let report = run("zai", None).await;
    assert_eq!(
        report.llm_route,
        Some(LlmRoute::configured(&zai()).unwrap())
    );
    assert_eq!(
        report.results[0].provenance,
        Some(vec![Provenance {
            provider: "zai".into(),
            model: "glm-5.3-flash".into()
        }])
    );
    assert!(!drift(&report), "{:?}", report.results[0].errors);
    assert!(!report.critical_failure);
}

#[tokio::test]
async fn an_attempt_served_by_another_model_fails_the_run() {
    let report = run("zai", Some("glm-4.5-air")).await;
    assert!(drift(&report), "{:?}", report.results[0].errors);
    assert!(report.results[0].critical_failed);
    assert!(report.critical_failure && !report.passed);
}

#[tokio::test]
async fn an_attempt_served_by_another_provider_fails_the_run() {
    let report = run("openrouter", None).await;
    assert!(drift(&report), "{:?}", report.results[0].errors);
    assert!(report.critical_failure && !report.passed);
}

#[test]
fn exempt_audio_cases_are_skipped_whatever_credentials_exist() {
    // No environment input: the skip never depends on OpenRouter or ElevenLabs keys.
    let (kept, skipped) = skip_exempt_cases(vec![
        case("t1", "transcribe"),
        case("t2", "transcribe"),
        case("n1", "lesson_narration"),
        case("p1", "course_preview"),
    ]);
    assert_eq!(
        kept.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["p1"]
    );
    assert_eq!(
        skipped,
        [
            ("lesson_narration".to_string(), 1),
            ("transcribe".to_string(), 2)
        ]
        .into()
    );
}

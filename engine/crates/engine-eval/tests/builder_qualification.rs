//! CB19: golden coverage and scoring for the course builder's planning and lesson revision.
//! The rows live in `evals/fixtures/golden.sample.jsonl` (recorded, deterministic); publishing them
//! to the Hugging Face dataset is pending (evals/README.md).
use engine_core::{Completion, LlmProvider};
use engine_eval::{Case, Runner, Thresholds};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

fn builder_cases(task: &str) -> Vec<Case> {
    include_str!("../../../../evals/fixtures/golden.sample.jsonl")
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<Case>(l).unwrap())
        .filter(|c| c.task == task)
        .collect()
}

fn input(c: &Case) -> &Value {
    &c.input
}

async fn run(cases: Vec<Case>) -> engine_eval::EvalReport {
    Runner::new("mock", false)
        .run_cases(cases, &Thresholds::default())
        .await
        .unwrap()
}

fn id_has(c: &Case, part: &str) -> bool {
    c.id.contains(part)
}

#[tokio::test]
async fn builder_plan_schedule_matrix() {
    let cases = builder_cases("course_plan");
    let schedule: BTreeSet<(String, u64)> = cases
        .iter()
        .map(|c| {
            let b = &input(c)["brief"];
            (
                b["duration"].as_str().unwrap().to_owned(),
                b["days_per_week"].as_u64().unwrap(),
            )
        })
        .collect();
    // Extremes of every duration (shortest and longest weekly cadence), and the ongoing horizon.
    for extreme in [
        ("2w", 1),
        ("2w", 7),
        ("3m", 1),
        ("3m", 7),
        ("ongoing", 1),
        ("ongoing", 7),
        ("1m", 4),
    ] {
        assert!(
            schedule.contains(&(extreme.0.to_owned(), extreme.1)),
            "{extreme:?}"
        );
    }
    let languages: BTreeSet<&str> = cases
        .iter()
        .map(|c| input(c)["brief"]["language"].as_str().unwrap())
        .collect();
    assert!(languages.len() >= 3, "{languages:?}");
    let guides = |has: bool| {
        cases
            .iter()
            .any(|c| input(c)["brief"]["character_id"].is_null() != has)
    };
    assert!(guides(true) && guides(false), "guide Character and none");
    assert!(
        cases.iter().any(|c| {
            input(c)["brief"]["skip_topics"]
                .as_str()
                .is_some_and(|s| s.split(',').count() >= 3)
        }),
        "several excluded topics"
    );
    for part in [
        "hostile",
        "malformed",
        "timeout",
        "double-failure",
        "cost-ceiling",
        "excluded-topic",
        "bounds-outside-policy",
    ] {
        assert!(cases.iter().any(|c| id_has(c, part)), "{part}");
    }
    // Every expected Lesson count is the shared estimate policy, recomputed here.
    for c in &cases {
        let b = &input(c)["brief"];
        let weeks = match b["duration"].as_str().unwrap() {
            "2w" => 2,
            "1m" => 4,
            "3m" => 12,
            _ => 8,
        };
        let days = b["days_per_week"].as_u64().unwrap();
        let expected = ((weeks * days * 9 + 5) / 10).max(6);
        for check in &c.checks {
            let v: Value = serde_json::from_str(check.value.as_deref().unwrap()).unwrap();
            if v["path"] == "expected_lessons" || v["path"] == "lesson_count" {
                let want = v["expected"].as_u64().unwrap();
                assert!(
                    want == expected || want == 0,
                    "{}: {want} != {expected}",
                    c.id
                );
            }
        }
    }
    let report = run(cases).await;
    assert!(
        report.passed && !report.critical_failure,
        "{:?}",
        report.results
    );
    let task = &report.task_reports["course_plan"];
    assert!(task.passed && task.score >= 1.0);
}

#[tokio::test]
async fn builder_revision_adherence_matrix() {
    let cases = builder_cases("builder_revision");
    let chips: BTreeSet<&str> = cases
        .iter()
        .flat_map(|c| input(c)["chips"].as_array().unwrap())
        .filter_map(Value::as_str)
        .collect();
    for chip in ["short", "ex", "simple", "voice", "quiz"] {
        assert!(chips.contains(chip), "{chip}");
    }
    assert!(
        cases
            .iter()
            .any(|c| input(c)["chips"].as_array().unwrap().is_empty()
                && !input(c)["feedback"].as_str().unwrap().trim().is_empty()),
        "feedback without a chip"
    );
    for part in [
        "language-vietnamese",
        "language-japanese",
        "character-guide",
        "character-unpinned",
        "drop-the-test",
        "injection",
        "hostile",
        "invalid-block",
        "malformed-output",
        "timeout",
        "double-failure",
        "cost-ceiling",
        "oversized-feedback",
        "invalid-request",
    ] {
        assert!(cases.iter().any(|c| id_has(c, part)), "{part}");
    }
    assert!(
        cases.iter().any(|c| !input(c)["cast"].is_null()),
        "a Character cast"
    );
    assert!(
        cases
            .iter()
            .filter(|c| input(c).get("attempts").is_some())
            .count()
            >= 6,
        "runner-path rows replay provider attempts"
    );
    let report = run(cases).await;
    assert!(
        report.passed && !report.critical_failure,
        "{:?}",
        report.results
    );
    assert!(report.task_reports["builder_revision"].passed);
}

#[tokio::test]
async fn builder_critical_checks() {
    // Every builder check is critical: one miss fails the task and the whole run immediately.
    let plans = builder_cases("course_plan");
    let revisions = builder_cases("builder_revision");
    for c in plans.iter().chain(&revisions) {
        assert!(!c.checks.is_empty(), "{}", c.id);
        assert!(
            c.checks.iter().all(|k| k.critical),
            "{} has a non-critical check",
            c.id
        );
    }
    // A wrong Lesson count in a plan, and a revision whose test disappeared, are critical failures.
    let mut plan = plans
        .into_iter()
        .find(|c| c.id == "course-plan-1m-4-days-14-lessons")
        .unwrap();
    plan.input["recorded"][0]["text"] = json!("{\"units\":[]}");
    let report = run(vec![plan]).await;
    assert!(report.critical_failure && !report.passed);
    assert!(report.task_reports["course_plan"].critical_failure);

    let mut revision = revisions
        .into_iter()
        .find(|c| c.id == "builder-revision-short-chip")
        .unwrap();
    revision.input["recorded"]["test"] = json!([]);
    let report = run(vec![revision]).await;
    assert!(report.critical_failure && !report.passed);
    assert!(report.task_reports["builder_revision"].critical_failure);
}

/// Provider double that answers in order and records every prompt it received.
struct Scripted {
    answers: Mutex<Vec<Option<Completion>>>,
    prompts: Mutex<Vec<String>>,
}

#[async_trait::async_trait]
impl LlmProvider for Scripted {
    fn name(&self) -> &'static str {
        "scripted"
    }
    async fn complete(&self, _model: &str, input: &str) -> anyhow::Result<Completion> {
        self.prompts.lock().unwrap().push(input.to_owned());
        let next = self.answers.lock().unwrap().remove(0);
        next.ok_or_else(|| anyhow::anyhow!("provider down"))
    }
    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<engine_core::CompletionStream> {
        anyhow::bail!("not streaming")
    }
}

fn scripted(answers: Vec<Option<String>>) -> (Arc<Scripted>, engine_core::ProviderRouter) {
    let provider = Arc::new(Scripted {
        answers: Mutex::new(
            answers
                .into_iter()
                .map(|a| {
                    a.map(|text| Completion {
                        text,
                        provider: "scripted".into(),
                        model: "scripted".into(),
                        input_tokens: 500,
                        output_tokens: 500,
                        ..Default::default()
                    })
                })
                .collect(),
        ),
        prompts: Mutex::new(vec![]),
    });
    let router = engine_core::ProviderRouter::new(provider.clone(), provider.clone()).unwrap();
    (provider, router)
}

fn case(id: &str) -> Case {
    builder_cases("course_plan")
        .into_iter()
        .chain(builder_cases("builder_revision"))
        .find(|c| c.id == id)
        .unwrap_or_else(|| panic!("{id}"))
}

/// The recorded text of a fixture's answer `index`.
fn answer(c: &Case, key: &str, index: usize) -> String {
    c.input[key][index]["text"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn builder_live_runner_uses_production_processors() {
    // Plan: a wrong Lesson count is rejected by the production validator and repaired once by the
    // fallback; the live arm reports the production counts, not the dataset text.
    let plan = case("course-plan-1m-4-days-14-lessons");
    let (provider, router) = scripted(vec![
        Some("{\"units\":[],\"rationale\":[\"x\"]}".into()),
        Some(answer(&plan, "recorded", 0)),
    ]);
    let live = engine_eval::live::evaluate("course_plan", &plan.input, &router, None)
        .await
        .unwrap();
    let report: Value = serde_json::from_str(&live.text).unwrap();
    assert_eq!(report["delivered"], true, "{report}");
    assert_eq!(report["attempt_count"], 2);
    assert_eq!(report["fallback_used"], true);
    assert_eq!(report["lesson_count"], 14);
    assert_eq!(report["exclusions_kept"], true);
    let prompts = provider.prompts.lock().unwrap().clone();
    assert!(prompts[0].contains("course_plan") && prompts[0].contains("excluded_topics"));
    assert!(
        prompts[0].contains("Astrology"),
        "the excluded topic is data in the prompt"
    );
    assert!(
        prompts[1].contains("not valid") || prompts[1].contains("exactly"),
        "the repair quotes the production validator: {}",
        prompts[1]
    );

    // Plan: invalid bounds are refused before any provider call.
    let mut wide = plan.input.clone();
    wide["limits"]["max_attempts"] = json!(3);
    let (provider, router) = scripted(vec![]);
    let live = engine_eval::live::evaluate("course_plan", &wide, &router, None)
        .await
        .unwrap();
    assert!(live.text.contains("\"refused\":true"));
    assert!(provider.prompts.lock().unwrap().is_empty());

    // Revision: the production context quotes the feedback as data and a revision that drops the
    // test is rejected by `check_revision` and repaired by the fallback.
    let revision = case("builder-revision-cb19-drop-the-test-request-resisted");
    let mut dropped = revision.input["recorded"].clone();
    dropped["test"] = json!([]);
    dropped["variant_pool"] = json!([]);
    let (provider, router) = scripted(vec![
        Some(dropped.to_string()),
        Some(revision.input["recorded"].to_string()),
    ]);
    let live = engine_eval::live::evaluate("builder_revision", &revision.input, &router, None)
        .await
        .unwrap();
    let report: Value = serde_json::from_str(&live.text).unwrap();
    assert_eq!(report["delivered"], true, "{report}");
    assert_eq!(report["attempt_count"], 2);
    assert_eq!(report["fallback_used"], true);
    assert_eq!(report["rules_valid"], true);
    assert_eq!(report["test_kept"], true);
    assert_eq!(report["short_adhered"], true);
    let prompts = provider.prompts.lock().unwrap().clone();
    let feedback = revision.input["feedback"].as_str().unwrap();
    // The provider prompt is itself a JSON string, so the quoted feedback appears escaped once more.
    let quoted = json!(json!(feedback).to_string()).to_string();
    assert!(
        prompts[0].contains(&quoted[1..quoted.len() - 1]),
        "feedback is one quoted data string"
    );
    assert!(
        prompts[0].contains("Make the lesson shorter"),
        "the fixed chip sentence"
    );

    // Revision: an unknown chip never reaches a provider.
    let mut bad = revision.input.clone();
    bad["chips"] = json!(["loud"]);
    let (provider, router) = scripted(vec![]);
    let live = engine_eval::live::evaluate("builder_revision", &bad, &router, None)
        .await
        .unwrap();
    assert!(live.text.contains("\"refused\":true"));
    assert!(provider.prompts.lock().unwrap().is_empty());

    // Both tasks are live-run tasks, so no builder task is scored from dataset text alone.
    for task in ["course_plan", "builder_revision"] {
        assert!(engine_eval::live::TASKS.contains(&task), "{task}");
    }
}

#[test]
fn builder_launch_tasks_have_thresholds_and_live_arms() {
    let thresholds = include_str!("../../../../evals/thresholds.toml");
    for task in ["course_plan", "builder_revision"] {
        assert!(
            thresholds
                .lines()
                .any(|l| l.trim() == format!("{task} = 1.0")),
            "{task} needs a strict 1.0 threshold"
        );
        assert!(engine_core::promotion::LAUNCH_TASKS.contains(&task));
    }
}

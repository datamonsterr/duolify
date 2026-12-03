use super::*;
use serde_json::{Value, json};

const REV: &str = "b7979d57f81401aaabb21aba2cb82c64cddafd96";
const SHA: &str = "eecd8e63076797b780a1a5bb10ed83cc64ba249e788b8f149383dae4834cfb71";

fn task(passed: bool) -> Value {
    json!({"passed": passed, "critical_failure": false, "total_cases": 1,
        "passed_cases": usize::from(passed), "score": if passed {1.0} else {0.0}, "threshold": 1.0})
}

/// One passing case of `task` served once by `glm-5.3-flash`.
fn case(id: &str, task: &str) -> Value {
    json!({"id": id, "task": task, "passed": true, "critical_failed": false,
        "attempts": [{"attempt": 1, "outcome": "passed"}],
        "served_models": ["glm-5.3-flash"], "attempt_count": 1, "provenance": [served("glm-5.3-flash")]})
}

const TASKS: [&str; 8] = [
    "course_preview",
    "course_outline",
    "lesson_slides",
    "lesson_test",
    "tutor_chat",
    "note_enrich",
    "steer_screen",
    "screen_review",
];

/// A passing, internally consistent report: one case per task (results[i] is TASKS[i]).
fn report() -> Value {
    let mut tasks = serde_json::Map::new();
    for t in TASKS {
        tasks.insert(t.into(), task(true));
    }
    let mut results: Vec<Value> = TASKS
        .iter()
        .enumerate()
        .map(|(i, t)| case(&((b'a' + i as u8) as char).to_string(), t))
        .collect();
    // A case answered without a provider call (a deterministic rejection) has no provenance.
    results[1]["served_models"] = json!([]);
    results[1]["attempt_count"] = json!(0);
    results[1]["provenance"] = json!([]);
    json!({
        "dataset": "datamonsterr/duolify-golden", "dataset_revision": REV, "dataset_source": "repo",
        "dataset_verified": true, "dataset_sha256": SHA, "provider": "live", "status": "passed",
        "passed": true, "critical_failure": false, "budget_exceeded": false, "fingerprint": "fp",
        "dataset_cases": TASKS.len(), "task_reports": tasks,
        "llm_route": {"provider": "zai", "models": ["glm-5.3-flash"], "base_url": ZAI_URL},
        "results": results
    })
}

const ZAI_URL: &str = "https://api.z.ai/api/paas/v4";

fn served(model: &str) -> Value {
    json!({"provider": "zai", "model": model, "base_url": ZAI_URL})
}

/// The default route (ADR 0030): Z.ai `glm-5.3-flash`.
fn zai() -> LlmRoute {
    LlmRoute::configured(&crate::LlmConfig::from_lookup(|_| None).unwrap()).unwrap()
}

#[test]
fn a_sampled_run_cannot_promote_anything() {
    // Review F4: a sample that ran only the benign row of each screen must not promote screens.
    let mut r = report();
    r["dataset_cases"] = json!(20);
    assert!(matches!(
        gate(&r).check("steer_screen"),
        Err(Denial::EvidenceRejected(why)) if why.contains("sample")
    ));
    // Legacy evidence without the full-set count is rejected too.
    let mut r = report();
    r.as_object_mut().unwrap().remove("dataset_cases");
    assert!(matches!(
        gate(&r).check("course_preview"),
        Err(Denial::EvidenceRejected(_))
    ));
}

fn gate(v: &Value) -> Gate {
    Gate::from_report_on(&v.to_string(), "fp", &zai())
}

fn rejection(v: &Value) -> String {
    match gate(v).check("course_preview") {
        Err(Denial::EvidenceRejected(why)) => why,
        other => panic!("expected a rejection, got {other:?}"),
    }
}

#[test]
fn the_default_route_is_zai_glm_flash_only() {
    assert_eq!(
        zai(),
        LlmRoute {
            provider: "zai".into(),
            models: vec!["glm-5.3-flash".into()],
            base_url: ZAI_URL.into(),
        }
    );
    // OpenRouter without LLM_MODEL keeps the models.toml primaries, never a fallback-only model.
    let or = LlmRoute::configured(&crate::LlmConfig::openrouter()).unwrap();
    assert_eq!(or.provider, "openrouter");
    assert!(or.models.contains(&"tencent/hy4-flash".to_string()));
    assert!(!or.models.iter().any(|m| m.contains("glm")), "{or:?}");
}

#[test]
fn matching_per_attempt_provenance_is_accepted() {
    assert_eq!(gate(&report()).check("course_preview"), Ok(()));
}

#[test]
fn an_attempt_served_by_another_model_or_provider_is_rejected() {
    let mut r = report();
    r["results"][0]["attempt_count"] = json!(2);
    r["results"][0]["provenance"] = json!([served("glm-5.3-flash"), served("glm-4.5-air")]);
    let why = rejection(&r);
    assert!(
        why.contains("glm-4.5-air") && why.contains("case a"),
        "{why}"
    );
    let mut r = report();
    r["results"][0]["provenance"][0]["provider"] = json!("openrouter");
    assert!(rejection(&r).contains("openrouter"));
}

#[test]
fn missing_per_attempt_provenance_is_rejected() {
    // Legacy evidence: no provenance field at all.
    let mut r = report();
    r["results"][0]
        .as_object_mut()
        .unwrap()
        .remove("provenance");
    assert!(rejection(&r).contains("provenance"));
    // Fewer provenance rows than served attempts.
    let mut r = report();
    r["results"][0]["provenance"] = json!([]);
    assert!(rejection(&r).contains("provenance"));
    // An attempt without a provider.
    let mut r = report();
    r["results"][0]["provenance"][0]["provider"] = json!("");
    assert!(rejection(&r).contains("provenance"));
}

#[test]
fn a_report_pinned_to_another_route_or_none_is_rejected() {
    let mut r = report();
    r.as_object_mut().unwrap().remove("llm_route");
    assert!(rejection(&r).contains("pinned"));
    let mut r = report();
    r["llm_route"]["models"] = json!(["glm-5.3-flash", "glm-4.5-air"]);
    assert!(rejection(&r).contains("pinned"));
    // Evidence recorded on Z.ai does not open features on an OpenRouter engine.
    let or = LlmRoute::configured(&crate::LlmConfig::openrouter()).unwrap();
    assert!(matches!(
        Gate::from_report_on(&report().to_string(), "fp", &or).check("course_preview"),
        Err(Denial::EvidenceRejected(why)) if why.contains("pinned")
    ));
}

#[test]
fn a_report_from_another_endpoint_is_rejected() {
    // Same provider and model, another base URL: the route pin no longer matches.
    let mut r = report();
    r["llm_route"]["base_url"] = json!("https://proxy.example/v4");
    assert!(rejection(&r).contains("pinned"));
    // Legacy pin without an endpoint.
    let mut r = report();
    r["llm_route"].as_object_mut().unwrap().remove("base_url");
    assert!(rejection(&r).contains("pinned"));
    // One attempt served by another endpoint.
    let mut r = report();
    r["results"][0]["provenance"][0]["base_url"] = json!("https://proxy.example/v4");
    let why = rejection(&r);
    assert!(
        why.contains("proxy.example") && why.contains("case a"),
        "{why}"
    );
    // An attempt without an endpoint has no provenance.
    let mut r = report();
    r["results"][0]["provenance"][0]
        .as_object_mut()
        .unwrap()
        .remove("base_url");
    assert!(rejection(&r).contains("without provenance"));
    // An engine configured with another base URL rejects Z.ai default-endpoint evidence.
    let proxy = LlmRoute::configured(
        &crate::LlmConfig::from_lookup(|k| {
            (k == "LLM_BASE_URL").then(|| "https://proxy.example/v4".into())
        })
        .unwrap(),
    )
    .unwrap();
    assert!(matches!(
        Gate::from_report_on(&report().to_string(), "fp", &proxy).check("course_preview"),
        Err(Denial::EvidenceRejected(why)) if why.contains("pinned")
    ));
}

#[test]
fn attempt_counts_that_disagree_with_provenance_are_rejected() {
    // More attempts than recorded provenance.
    let mut r = report();
    r["results"][0]["attempt_count"] = json!(2);
    let why = rejection(&r);
    assert!(
        why.contains("case a") && why.contains("2 attempts"),
        "{why}"
    );
    // More provenance than attempts.
    let mut r = report();
    r["results"][0]["provenance"] = json!([served("glm-5.3-flash"), served("glm-5.3-flash")]);
    assert!(rejection(&r).contains("case a"));
    // A case that made no call cannot carry provenance or served models.
    let mut r = report();
    r["results"][1]["provenance"] = json!([served("glm-5.3-flash")]);
    assert!(rejection(&r).contains("case b"));
    let mut r = report();
    r["results"][1]["served_models"] = json!(["glm-5.3-flash"]);
    assert!(rejection(&r).contains("case b"));
    // Legacy rows without an attempt count.
    let mut r = report();
    r["results"][0]
        .as_object_mut()
        .unwrap()
        .remove("attempt_count");
    assert!(rejection(&r).contains("case a"));
    // More served models than attempts.
    let mut r = report();
    r["results"][0]["served_models"] = json!(["glm-5.3-flash", "glm-5.3-flash"]);
    assert!(rejection(&r).contains("case a"));
}

#[test]
fn a_consistent_multi_attempt_report_is_accepted() {
    let mut r = report();
    r["results"][0]["attempt_count"] = json!(2);
    r["results"][0]["served_models"] = json!(["glm-5.3-flash", "glm-5.3-flash"]);
    r["results"][0]["provenance"] = json!([served("glm-5.3-flash"), served("glm-5.3-flash")]);
    assert_eq!(gate(&r).check("course_preview"), Ok(()));
}

#[test]
fn a_report_with_zero_llm_cases_is_rejected() {
    let mut r = report();
    r["results"] = json!([]);
    assert!(rejection(&r).contains("zero LLM cases"));
    // Cases that made no provider call at all are no LLM evidence either.
    let mut r = report();
    r["results"] = json!([r["results"][1].clone()]);
    assert!(rejection(&r).contains("zero LLM attempts"));
}

#[test]
fn passing_live_evidence_promotes_only_evaluated_tasks() {
    let g = gate(&report());
    assert_eq!(g.check("steer_screen"), Ok(()));
    assert_eq!(g.check("course_preview"), Ok(()));
    assert_eq!(g.check("character_create"), Err(Denial::TaskNotPromoted));
}

#[test]
fn a_failed_task_never_promotes() {
    // A failing case fails its task and the run: nothing promotes.
    let mut r = report();
    r["results"][6]["passed"] = json!(false);
    r["results"][6]["attempts"][0]["outcome"] = json!("failed");
    r["task_reports"]["steer_screen"] = task(false);
    r["passed"] = json!(false);
    assert!(matches!(
        gate(&r).check("steer_screen"),
        Err(Denial::EvidenceRejected(why)) if why.contains("did not pass")
    ));
    // Claiming the run passed anyway is inconsistent.
    r["passed"] = json!(true);
    assert!(rejection(&r).contains("failing task"));
}

#[test]
fn missing_or_unparsable_evidence_fails_closed() {
    for raw in ["", "{}", "not json", "{\"status\":\"missing_secrets\"}"] {
        assert_eq!(
            Gate::from_report_on(raw, "fp", &zai()).check("steer_screen"),
            Err(Denial::EvidenceMissing),
            "{raw}"
        );
    }
}

#[test]
fn stale_evidence_fails_closed() {
    let g = Gate::from_report_on(&report().to_string(), "other-build", &zai());
    assert_eq!(g.check("steer_screen"), Err(Denial::EvidenceStale));
    assert_eq!(Denial::EvidenceStale.code(), "promotion_evidence_stale");
}

#[test]
fn run_level_rule_rejects_non_promotable_reports() {
    let cases: Vec<(&str, Value)> = vec![
        ("provider", json!("mock")),
        ("status", json!("missing_secrets")),
        ("status", json!("budget_exceeded")),
        ("passed", json!(false)),
        ("critical_failure", json!(true)),
        ("budget_exceeded", json!(true)),
        ("dataset_source", json!("fixture")),
        ("dataset_source", json!("custom")),
        ("dataset_verified", json!(false)),
        ("dataset_revision", json!("main")),
        (
            "dataset_revision",
            json!("0123456789abcdef0123456789abcdef01234567"),
        ),
        ("dataset_sha256", json!("00")),
        ("dataset", json!("someone/else")),
    ];
    for (field, value) in cases {
        let mut r = report();
        r[field] = value.clone();
        let denial = gate(&r).check("steer_screen").unwrap_err();
        assert_eq!(
            denial.code(),
            "promotion_evidence_rejected",
            "{field}={value}"
        );
    }
    let mut r = report();
    r["task_reports"]["tutor_chat"] = task(false);
    assert_eq!(
        gate(&r).check("steer_screen").unwrap_err().code(),
        "promotion_evidence_rejected"
    );
}

#[test]
fn a_consistent_report_is_accepted_with_a_retried_case() {
    let mut r = report();
    r["retried_cases"] = json!(1);
    r["results"][0]["retried"] = json!(true);
    r["results"][0]["attempts"] = json!([
        {"attempt": 1, "outcome": "critical_failed"},
        {"attempt": 2, "outcome": "passed"}
    ]);
    r["results"][0]["attempt_count"] = json!(2);
    r["results"][0]["served_models"] = json!(["glm-5.3-flash", "glm-5.3-flash"]);
    r["results"][0]["provenance"] = json!([served("glm-5.3-flash"), served("glm-5.3-flash")]);
    let g = gate(&r);
    assert_eq!(g.check("course_preview"), Ok(()));
    assert_eq!(g.summary().unwrap().passed_tasks, {
        let mut t: Vec<String> = TASKS.iter().map(|t| t.to_string()).collect();
        t.sort();
        t
    });
}

#[test]
fn a_case_whose_pass_fail_disagrees_with_its_final_attempt_is_rejected() {
    // Passed, but its final attempt failed.
    let mut r = report();
    r["results"][0]["attempts"][0]["outcome"] = json!("failed");
    let why = rejection(&r);
    assert!(
        why.contains("case a") && why.contains("final attempt failed"),
        "{why}"
    );
    // Passed, but its final (retry) attempt critically failed.
    let mut r = report();
    r["results"][0]["attempts"] = json!([
        {"attempt": 1, "outcome": "failed"},
        {"attempt": 2, "outcome": "critical_failed"}
    ]);
    assert!(rejection(&r).contains("final attempt critical_failed"));
    // Vice versa: failed, but its final attempt passed.
    let mut r = report();
    r["results"][0]["passed"] = json!(false);
    let why = rejection(&r);
    assert!(
        why.contains("case a") && why.contains("recorded as failed"),
        "{why}"
    );
    // No attempt outcome at all (legacy rows), or an unknown one.
    let mut r = report();
    r["results"][0].as_object_mut().unwrap().remove("attempts");
    assert!(rejection(&r).contains("no attempt outcome"));
    let mut r = report();
    r["results"][0]["attempts"][0]["outcome"] = json!("ok");
    assert!(rejection(&r).contains("unknown attempt outcome"));
    // A retry after a passing attempt, and a retried flag the outcomes do not support.
    let mut r = report();
    r["results"][0]["attempts"] = json!([
        {"attempt": 1, "outcome": "passed"},
        {"attempt": 2, "outcome": "passed"}
    ]);
    assert!(rejection(&r).contains("after a passing attempt"));
    let mut r = report();
    r["results"][0]["retried"] = json!(true);
    r["retried_cases"] = json!(1);
    assert!(rejection(&r).contains("retried=true"));
}

#[test]
fn an_attempt_served_off_the_configured_route_is_rejected() {
    for (field, value) in [
        ("provider", "openrouter"),
        ("model", "glm-4.5-air"),
        ("base_url", "https://proxy.example/v4"),
    ] {
        let mut r = report();
        r["results"][0]["provenance"][0][field] = json!(value);
        let why = rejection(&r);
        assert!(
            why.contains("case a") && why.contains(value),
            "{field}: {why}"
        );
    }
    // A served-model record no attempt served.
    let mut r = report();
    r["results"][0]["served_models"] = json!(["glm-4.5-air"]);
    let why = rejection(&r);
    assert!(why.contains("served model glm-4.5-air"), "{why}");
}

#[test]
fn an_aggregate_case_count_that_differs_from_the_case_records_is_rejected() {
    // One more case result than the report counts.
    let mut r = report();
    let extra = case("z", "tutor_chat");
    r["results"].as_array_mut().unwrap().push(extra);
    r["task_reports"]["tutor_chat"]["total_cases"] = json!(2);
    r["task_reports"]["tutor_chat"]["passed_cases"] = json!(2);
    assert!(rejection(&r).contains("records hold 9 case results"));
    // Exempt skips count, but only as many as recorded.
    let mut r = report();
    r["dataset_cases"] = json!(10);
    r["exempt_skipped"] = json!({"transcribe": 1});
    assert!(rejection(&r).contains("sample"));
    r["exempt_skipped"] = json!({"transcribe": 3});
    let why = rejection(&r);
    assert!(why.contains("8 case results and 3 exempt skips"), "{why}");
    // A task total that differs from its case records.
    let mut r = report();
    r["task_reports"]["tutor_chat"]["total_cases"] = json!(2);
    let why = rejection(&r);
    assert!(
        why.contains("task tutor_chat reports 2 cases but 1 case records"),
        "{why}"
    );
}

#[test]
fn an_aggregate_pass_count_that_differs_from_the_passed_case_records_is_rejected() {
    let mut r = report();
    r["task_reports"]["tutor_chat"]["passed_cases"] = json!(0);
    let why = rejection(&r);
    assert!(
        why.contains("task tutor_chat reports 0 passed cases but 1"),
        "{why}"
    );
    // A critical failure the case records do not show, at task or run level.
    let mut r = report();
    r["task_reports"]["tutor_chat"]["critical_failure"] = json!(true);
    assert!(rejection(&r).contains("critical_failure=true"));
    let mut r = report();
    r["results"][4]["critical_failed"] = json!(true);
    r["results"][4]["passed"] = json!(false);
    r["results"][4]["attempts"][0]["outcome"] = json!("critical_failed");
    let why = rejection(&r);
    assert!(why.contains("tutor_chat"), "{why}");
    // Retried-case count.
    let mut r = report();
    r["retried_cases"] = json!(1);
    assert!(rejection(&r).contains("1 retried cases but 0"));
}

#[test]
fn per_task_coverage_that_differs_from_the_case_records_is_rejected() {
    // A task listed as passed with a failing case.
    let mut r = report();
    r["results"][4]["passed"] = json!(false);
    r["results"][4]["attempts"][0]["outcome"] = json!("failed");
    r["task_reports"]["tutor_chat"]["passed_cases"] = json!(0);
    let why = rejection(&r);
    assert!(
        why.contains("task tutor_chat is reported passed but 0 of 1"),
        "{why}"
    );
    // A task listed as passed with a missing case.
    let mut r = report();
    r["results"].as_array_mut().unwrap().remove(4);
    r["dataset_cases"] = json!(7);
    let why = rejection(&r);
    assert!(
        why.contains("task tutor_chat reports 1 cases but 0"),
        "{why}"
    );
    // Case records of a task with no task report: the reported coverage falls short.
    let mut r = report();
    r["results"]
        .as_array_mut()
        .unwrap()
        .push(case("z", "character_create"));
    r["dataset_cases"] = json!(9);
    assert!(rejection(&r).contains("sample"));
    r["dataset_cases"] = json!(8);
    assert!(rejection(&r).contains("9 case results"));
    // A task whose every case passed, reported failed: missing from the passed tasks.
    let mut r = report();
    r["task_reports"]["screen_review"]["passed"] = json!(false);
    let why = rejection(&r);
    assert!(
        why.contains("task screen_review is reported failed but 1 of 1"),
        "{why}"
    );
    // Reported passed, but its score keeps it out of the promoted tasks.
    let mut r = report();
    r["task_reports"]["screen_review"]["score"] = json!(0.5);
    let why = rejection(&r);
    assert!(
        why.contains("passed tasks") && why.contains("screen_review"),
        "{why}"
    );
}

#[test]
fn fingerprint_is_stable_and_hex() {
    let a = fingerprint();
    assert_eq!(a, fingerprint());
    assert_eq!(a.len(), 64);
}

#[test]
fn live_narration_evidence_binds_the_vendor_client() {
    // lesson_narration evidence is a live ElevenLabs run, so the client that shapes it is fingerprinted.
    assert!(
        SOURCES
            .iter()
            .any(|(p, _)| *p == "engine-providers/src/elevenlabs.rs")
    );
    assert!(!EXCLUDED_SOURCES.contains(&"engine-providers/src/elevenlabs.rs"));
}

#[test]
fn launch_tasks_include_every_canonical_task_once() {
    for task in CANONICAL_TASKS {
        assert!(LAUNCH_TASKS.contains(&task), "{task}");
    }
    let mut unique = LAUNCH_TASKS.to_vec();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), LAUNCH_TASKS.len());
    assert!(LAUNCH_TASKS.contains(&"lesson_narration"));
}

#[test]
fn launch_coverage_names_each_closed_task() {
    let gate = Gate::for_tasks(&CANONICAL_TASKS);
    let missing = gate.missing_launch_tasks();
    assert!(missing.contains(&"outline_replan"));
    assert!(missing.contains(&"lesson_narration"));
    assert!(!missing.contains(&"course_preview"));
    assert!(
        Gate::for_tasks(&LAUNCH_TASKS)
            .missing_launch_tasks()
            .is_empty()
    );
    // Invalid evidence closes every launch task.
    let gate = Gate::from_report("{}", &fingerprint());
    assert_eq!(gate.missing_launch_tasks(), LAUNCH_TASKS.to_vec());
}

/// Review F2: every non-Rust input the production crates embed (schemas, persona fixture, voice
/// table, route config), the server's prompt construction, the gRPC contract, the dependency lock
/// and the eval semantics that decide what "passed" means are fingerprinted.
#[test]
fn fingerprint_follows_embedded_inputs_contract_dependencies_and_eval_semantics() {
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let listed = |rel: &str| SOURCES.iter().any(|(label, _)| rel.ends_with(label));
    for krate in ["engine-core", "engine-providers", "engine-server"] {
        let mut stack = vec![repo.join("engine/crates").join(krate).join("src")];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let name = path.file_name().unwrap().to_string_lossy().to_string();
                if !name.ends_with(".rs") || name == "tests.rs" || name.ends_with("_tests.rs") {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                for chunk in text.split("include_str!(").skip(1) {
                    let Some(target) = chunk.split('"').nth(1) else {
                        continue;
                    };
                    let file = std::fs::canonicalize(path.parent().unwrap().join(target)).unwrap();
                    let rel = file
                        .strip_prefix(std::fs::canonicalize(&repo).unwrap())
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    if rel.ends_with("live-report.json") || rel.ends_with("pinned-datasets.toml") {
                        continue; // the evidence and its pins are checked, not fingerprinted
                    }
                    assert!(
                        listed(&rel),
                        "{} embeds {rel}, which is not fingerprinted",
                        path.display()
                    );
                }
            }
        }
    }
    for rel in [
        "engine/crates/engine-server/src/lib.rs",
        "engine/crates/engine-server/src/main.rs",
        "proto/duolify/engine/v1/engine.proto",
        "engine/Cargo.lock",
        "engine/crates/engine-eval/src/live.rs",
        "engine/crates/engine-eval/src/runner.rs",
        "engine/crates/engine-eval/src/scoring.rs",
        "engine/crates/engine-eval/src/transcribe.rs",
    ] {
        assert!(listed(rel), "{rel} must be fingerprinted");
    }
}

/// Every non-test source under engine-core, engine-providers and engine-eval is either fingerprinted or
/// explicitly excluded, so a new prompt module cannot escape the evidence.
#[test]
fn fingerprint_sources_cover_every_ai_module() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let mut found = vec![];
    for krate in ["engine-core", "engine-providers", "engine-eval"] {
        let mut stack = vec![root.join(krate).join("src")];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let name = path.file_name().unwrap().to_string_lossy().to_string();
                    if name == "tests.rs" || name.ends_with("_tests.rs") {
                        continue;
                    }
                    let rel = path
                        .strip_prefix(&root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    found.push(rel);
                }
            }
        }
    }
    for file in found {
        assert!(
            SOURCES.iter().any(|(p, _)| *p == file) || EXCLUDED_SOURCES.contains(&file.as_str()),
            "{file} must be listed in promotion::SOURCES or EXCLUDED_SOURCES"
        );
    }
}

#[test]
fn exempt_tasks_are_the_non_llm_text_launch_tasks() {
    assert_eq!(EVIDENCE_EXEMPT_TASKS, ["lesson_narration", "transcribe"]);
    for t in EVIDENCE_EXEMPT_TASKS {
        assert!(LAUNCH_TASKS.contains(&t), "{t}");
        assert!(!CANONICAL_TASKS.contains(&t), "{t}");
    }
}

fn skipped_report() -> Value {
    // 8 evaluated cases plus 3 skipped narration and 2 skipped transcription cases.
    let mut r = report();
    r["dataset_cases"] = json!(13);
    r["exempt_skipped"] = json!({"lesson_narration": 3, "transcribe": 2});
    r
}

#[test]
fn skipped_exempt_tasks_stay_open_on_llm_evidence_alone() {
    let g = gate(&skipped_report());
    assert_eq!(g.check("transcribe"), Ok(()));
    assert_eq!(g.check("lesson_narration"), Ok(()));
    assert_eq!(g.check("course_preview"), Ok(()));
    // A non-exempt task the run did not evaluate stays closed.
    assert_eq!(g.check("character_create"), Err(Denial::TaskNotPromoted));
    assert!(!g.missing_launch_tasks().contains(&"transcribe"));
    assert!(!g.missing_launch_tasks().contains(&"lesson_narration"));
}

#[test]
fn exemption_needs_a_declared_skip_and_never_covers_a_failure() {
    // Not evaluated and not declared skipped: closed.
    assert_eq!(
        gate(&report()).check("transcribe"),
        Err(Denial::TaskNotPromoted)
    );
    // Evaluated and passed: open as before.
    let mut r = report();
    let mut t = case("t", "transcribe");
    t["served_models"] = json!([]);
    t["attempt_count"] = json!(0);
    t["provenance"] = json!([]);
    r["results"].as_array_mut().unwrap().push(t);
    r["task_reports"]["transcribe"] = task(true);
    r["dataset_cases"] = json!(9);
    assert_eq!(gate(&r).check("transcribe"), Ok(()));
    // Evaluated and failed: the run failed, so nothing opens even though the task is exempt.
    r["results"][8]["passed"] = json!(false);
    r["results"][8]["attempts"][0]["outcome"] = json!("failed");
    r["task_reports"]["transcribe"] = task(false);
    r["passed"] = json!(false);
    assert!(gate(&r).check("transcribe").is_err());
}

#[test]
fn only_exempt_tasks_may_be_skipped() {
    let mut r = skipped_report();
    r["exempt_skipped"]["steer_screen"] = json!(1);
    r["dataset_cases"] = json!(14);
    assert!(matches!(
        gate(&r).check("course_preview"),
        Err(Denial::EvidenceRejected(why)) if why.contains("exempt")
    ));
    // Skips count toward the full set, but cannot hide missing cases.
    let mut r = skipped_report();
    r["dataset_cases"] = json!(14);
    assert!(matches!(
        gate(&r).check("course_preview"),
        Err(Denial::EvidenceRejected(why)) if why.contains("sample")
    ));
}

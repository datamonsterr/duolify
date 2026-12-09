use super::*;
use serde_json::{Value, json};

const DATASET: &str = "datamonsterr/duolify-golden";
const REV: &str = "feaa2173b5e4f735dd3cf9256ff2cbf38bb52d48";
const SHA: &str = "b95632d9d179442bd6dd312b6502c4b742a3341bf4932c44b9f7295f74450991";
/// results[0] (course_preview) and results[1] (course_outline, no provider call) of `report()`.
const CASE_A: &str = "case live-preview-go-beginner";
const CASE_B: &str = "case live-outline-spanish-a2";

/// A task report over `total` cases, `passed` of which passed.
fn task_report(total: usize, passed: usize) -> Value {
    json!({"passed": total >= 1 && passed == total, "critical_failure": false, "total_cases": total,
        "passed_cases": passed, "score": if passed == total {1.0} else {0.0}, "threshold": 1.0})
}

/// One passing case of `task` served once by `glm-5.3-flash`.
fn case(id: &str, task: &str) -> Value {
    json!({"id": id, "task": task, "passed": true, "critical_failed": false,
        "attempts": [{"attempt": 1, "outcome": "passed"}],
        "served_models": ["glm-5.3-flash"], "attempt_count": 1, "provenance": [served("glm-5.3-flash")]})
}

fn quarantine_entry(id: &str) -> Option<Value> {
    match id {
        "live-lesson-quality-french-passe-compose-fr" => Some(
            json!({"id":id,"issue":"#557","reason":"Tracked quality gap; collect two passing live runs before removal."}),
        ),
        "live-lesson-quality-sql-where" => Some(
            json!({"id":id,"issue":"#557","reason":"Tracked quality gap; collect two passing live runs before removal."}),
        ),
        "live-outline-plan-algebra-equations" => Some(
            json!({"id":id,"issue":"#557","reason":"Tracked quality gap; collect two passing live runs before removal."}),
        ),
        _ => None,
    }
}

fn pinned() -> Vec<PinnedCase> {
    pinned_cases(DATASET, REV).expect("the golden copy of the pinned revision is embedded")
}

/// A passing, internally consistent report covering every pinned case exactly once: each LLM
/// case passes on one attempt, each evidence-exempt case is a recorded skip.
fn report() -> Value {
    let (exempt, llm): (Vec<_>, Vec<_>) = pinned()
        .into_iter()
        .partition(|c| EVIDENCE_EXEMPT_TASKS.contains(&c.task.as_str()));
    let mut totals = BTreeMap::<String, usize>::new();
    for c in &llm {
        if quarantine_entry(&c.id).is_some() {
            continue;
        }
        *totals.entry(c.task.clone()).or_default() += 1;
    }
    let mut skipped = BTreeMap::<String, usize>::new();
    for c in &exempt {
        *skipped.entry(c.task.clone()).or_default() += 1;
    }
    let tasks: serde_json::Map<String, Value> = totals
        .iter()
        .map(|(t, n)| (t.clone(), task_report(*n, *n)))
        .collect();
    let mut results: Vec<Value> = llm
        .iter()
        .map(|c| {
            let mut row = case(&c.id, &c.task);
            if let Some(quarantine) = quarantine_entry(&c.id) {
                row["quarantine"] = quarantine;
            }
            row
        })
        .collect();
    assert_eq!(results[0]["task"], "course_preview");
    assert_eq!(results[1]["task"], "course_outline");
    // A case answered without a provider call (a deterministic rejection) has no provenance.
    results[1]["served_models"] = json!([]);
    results[1]["attempt_count"] = json!(0);
    results[1]["provenance"] = json!([]);
    let exempt_cases: Vec<Value> = exempt
        .iter()
        .map(|c| json!({"id": c.id, "task": c.task}))
        .collect();
    json!({
        "dataset": DATASET, "dataset_revision": REV, "dataset_source": "repo",
        "dataset_verified": true, "dataset_sha256": SHA, "provider": "live", "status": "passed",
        "passed": true, "critical_failure": false, "budget_exceeded": false, "fingerprint": "fp",
        "dataset_cases": llm.len() + exempt.len(), "task_reports": tasks,
        "exempt_skipped": skipped, "exempt_cases": exempt_cases,
        "llm_route": {"provider": "zai", "models": ["glm-5.3-flash"], "base_url": ZAI_URL},
        "results": results
    })
}

/// Index of the first case result of `task`.
fn idx(r: &Value, task: &str) -> usize {
    r["results"]
        .as_array()
        .unwrap()
        .iter()
        .position(|c| c["task"] == task)
        .unwrap()
}

/// Cases `task` reports in `r`.
fn total(r: &Value, task: &str) -> usize {
    r["task_reports"][task]["total_cases"].as_u64().unwrap() as usize
}

/// Tasks `report()` evaluates (and so promotes), sorted.
fn llm_tasks() -> Vec<String> {
    report()["task_reports"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect()
}

/// `verify_report` over `r` exactly as the embedded check reads it, on the Z.ai route.
fn verify(r: &Value) -> Result<BTreeSet<String>, String> {
    let report: Report = serde_json::from_value(r.clone()).unwrap();
    verify_report(&zai(), report.llm_route.as_ref(), &records(&report))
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
    r["dataset_cases"] = json!(281);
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
fn quarantined_critical_failure_is_recorded_but_not_a_promotion_failure() {
    let mut r = report();
    let i = r["results"]
        .as_array()
        .unwrap()
        .iter()
        .position(|case| case["id"] == "live-lesson-quality-french-passe-compose-fr")
        .expect("quarantined golden row is pinned");
    r["results"][i]["passed"] = json!(false);
    r["results"][i]["critical_failed"] = json!(true);
    r["results"][i]["attempts"][0]["outcome"] = json!("critical_failed");
    assert_eq!(gate(&r).check("course_preview"), Ok(()));
}

#[test]
fn a_report_cannot_add_a_quarantine_or_use_an_untyped_quarantine_object() {
    let mut extra = report();
    extra["results"][0]["quarantine"] = json!({
        "id": "case live-preview-go-beginner", "issue": "#999", "reason": "self declared"
    });
    assert!(rejection(&extra).contains("quarantine"));

    let mut malformed = report();
    malformed["results"][0]["quarantine"] = json!({});
    assert!(matches!(
        gate(&malformed).check("course_preview"),
        Err(Denial::EvidenceMissing)
    ));

    let mut missing = report();
    let index = missing["results"]
        .as_array()
        .unwrap()
        .iter()
        .position(|case| case["id"] == "live-lesson-quality-sql-where")
        .unwrap();
    missing["results"][index]
        .as_object_mut()
        .unwrap()
        .remove("quarantine");
    assert!(verify(&missing).unwrap_err().contains("quarantine entries"));
}

#[test]
fn an_attempt_served_by_another_model_or_provider_is_rejected() {
    let mut r = report();
    r["results"][0]["attempt_count"] = json!(2);
    r["results"][0]["provenance"] = json!([served("glm-5.3-flash"), served("glm-4.5-air")]);
    let why = rejection(&r);
    assert!(why.contains("glm-4.5-air") && why.contains(CASE_A), "{why}");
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
        why.contains("proxy.example") && why.contains(CASE_A),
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
    assert!(why.contains(CASE_A) && why.contains("2 attempts"), "{why}");
    // More provenance than attempts.
    let mut r = report();
    r["results"][0]["provenance"] = json!([served("glm-5.3-flash"), served("glm-5.3-flash")]);
    assert!(rejection(&r).contains(CASE_A));
    // A case that made no call cannot carry provenance or served models.
    let mut r = report();
    r["results"][1]["provenance"] = json!([served("glm-5.3-flash")]);
    assert!(rejection(&r).contains(CASE_B));
    let mut r = report();
    r["results"][1]["served_models"] = json!(["glm-5.3-flash"]);
    assert!(rejection(&r).contains(CASE_B));
    // Legacy rows without an attempt count.
    let mut r = report();
    r["results"][0]
        .as_object_mut()
        .unwrap()
        .remove("attempt_count");
    assert!(rejection(&r).contains(CASE_A));
    // More served models than attempts.
    let mut r = report();
    r["results"][0]["served_models"] = json!(["glm-5.3-flash", "glm-5.3-flash"]);
    assert!(rejection(&r).contains(CASE_A));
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
    assert!(rejection(&r).contains("sample"));
    // Cases that made no provider call at all are no LLM evidence either.
    let mut r = report();
    r["results"] = json!([r["results"][1].clone()]);
    assert!(rejection(&r).contains("sample"));
}

#[test]
fn passing_live_evidence_promotes_only_evaluated_tasks() {
    let g = gate(&report());
    assert_eq!(g.check("steer_screen"), Ok(()));
    assert_eq!(g.check("course_preview"), Ok(()));
    assert_eq!(g.check("character_create"), Ok(()));
    assert_eq!(g.check("unknown_task"), Err(Denial::TaskNotPromoted));
}

#[test]
fn a_failed_task_never_promotes() {
    // A failing case fails its task and the run: nothing promotes.
    let mut r = report();
    let i = idx(&r, "steer_screen");
    r["results"][i]["passed"] = json!(false);
    r["results"][i]["attempts"][0]["outcome"] = json!("failed");
    let n = total(&r, "steer_screen");
    r["task_reports"]["steer_screen"] = task_report(n, n - 1);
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
    let n = total(&r, "tutor_chat");
    r["task_reports"]["tutor_chat"] = task_report(n, n - 1);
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
    assert_eq!(g.summary().unwrap().passed_tasks, llm_tasks());
}

#[test]
fn a_case_whose_pass_fail_disagrees_with_its_final_attempt_is_rejected() {
    // Passed, but its final attempt failed.
    let mut r = report();
    r["results"][0]["attempts"][0]["outcome"] = json!("failed");
    let why = rejection(&r);
    assert!(
        why.contains(CASE_A) && why.contains("final attempt failed"),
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
        why.contains(CASE_A) && why.contains("recorded as failed"),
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
            why.contains(CASE_A) && why.contains(value),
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
    // Fewer cases counted than the records hold.
    let mut r = report();
    r["dataset_cases"] = json!(279);
    let why = rejection(&r);
    assert!(
        why.contains(
            "report counts 279 cases but its records hold 228 case results and 52 exempt skips"
        ),
        "{why}"
    );
    // Exempt skips count, but only as many as recorded.
    let mut r = report();
    r["exempt_skipped"]["transcribe"] = json!(48);
    assert!(rejection(&r).contains("sample"));
    r["exempt_skipped"]["transcribe"] = json!(50);
    let why = rejection(&r);
    assert!(
        why.contains("task transcribe reports 50 exempt skips but 49 exempt case records"),
        "{why}"
    );
    // A task total that differs from its case records.
    let mut r = report();
    let n = total(&r, "tutor_chat");
    r["task_reports"]["tutor_chat"]["total_cases"] = json!(n + 1);
    let why = rejection(&r);
    assert!(
        why.contains(&format!(
            "task tutor_chat reports {} cases but {n} case records",
            n + 1
        )),
        "{why}"
    );
}

#[test]
fn an_aggregate_pass_count_that_differs_from_the_passed_case_records_is_rejected() {
    let mut r = report();
    r["task_reports"]["tutor_chat"]["passed_cases"] = json!(0);
    let why = rejection(&r);
    let n = total(&r, "tutor_chat");
    assert!(
        why.contains(&format!("task tutor_chat reports 0 passed cases but {n}")),
        "{why}"
    );
    // A critical failure the case records do not show, at task or run level.
    let mut r = report();
    r["task_reports"]["tutor_chat"]["critical_failure"] = json!(true);
    assert!(rejection(&r).contains("critical_failure=true"));
    let mut r = report();
    let i = idx(&r, "tutor_chat");
    r["results"][i]["critical_failed"] = json!(true);
    r["results"][i]["passed"] = json!(false);
    r["results"][i]["attempts"][0]["outcome"] = json!("critical_failed");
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
    let i = idx(&r, "tutor_chat");
    let n = total(&r, "tutor_chat");
    r["results"][i]["passed"] = json!(false);
    r["results"][i]["attempts"][0]["outcome"] = json!("failed");
    r["task_reports"]["tutor_chat"]["passed_cases"] = json!(n - 1);
    let why = rejection(&r);
    assert!(
        why.contains(&format!(
            "task tutor_chat is reported passed but {} of {n}",
            n - 1
        )),
        "{why}"
    );
    // Case records of a task with no task report: the reported coverage falls short.
    let mut r = report();
    r["task_reports"]
        .as_object_mut()
        .unwrap()
        .remove("character_create");
    assert!(rejection(&r).contains("sample"));
    // A task whose every case passed, reported failed: missing from the passed tasks.
    let mut r = report();
    r["task_reports"]["screen_review"]["passed"] = json!(false);
    let n = total(&r, "screen_review");
    let why = rejection(&r);
    assert!(
        why.contains(&format!(
            "task screen_review is reported failed but {n} of {n}"
        )),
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
        // The golden copy whose case ids promotion must cover.
        "evals/datasets/duolify-golden/golden.jsonl",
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

#[test]
fn skipped_exempt_tasks_stay_open_on_llm_evidence_alone() {
    let g = gate(&report());
    assert_eq!(g.check("transcribe"), Ok(()));
    assert_eq!(g.check("lesson_narration"), Ok(()));
    assert_eq!(g.check("course_preview"), Ok(()));
    assert_eq!(
        g.summary().unwrap().exempt_tasks,
        ["lesson_narration", "transcribe"]
    );
    assert!(!g.missing_launch_tasks().contains(&"transcribe"));
    assert!(!g.missing_launch_tasks().contains(&"lesson_narration"));
}

/// `report()` with one transcribe case evaluated (and passed, without a provider call) instead
/// of skipped. Returns the report and that case's result index.
fn evaluated_transcribe() -> (Value, usize) {
    let mut r = report();
    let exempt = r["exempt_cases"].as_array_mut().unwrap();
    let at = exempt
        .iter()
        .position(|c| c["task"] == "transcribe")
        .unwrap();
    let t = exempt.remove(at);
    let mut c = case(t["id"].as_str().unwrap(), "transcribe");
    c["served_models"] = json!([]);
    c["attempt_count"] = json!(0);
    c["provenance"] = json!([]);
    let results = r["results"].as_array_mut().unwrap();
    results.push(c);
    let i = results.len() - 1;
    r["exempt_skipped"]["transcribe"] = json!(48);
    r["task_reports"]["transcribe"] = task_report(1, 1);
    (r, i)
}

#[test]
fn exemption_never_covers_a_failure() {
    // Evaluated and passed: open as before.
    let (mut r, i) = evaluated_transcribe();
    assert_eq!(gate(&r).check("transcribe"), Ok(()));
    // Evaluated and failed: the run failed, so nothing opens even though the task is exempt.
    r["results"][i]["passed"] = json!(false);
    r["results"][i]["attempts"][0]["outcome"] = json!("failed");
    r["task_reports"]["transcribe"] = task_report(1, 0);
    r["passed"] = json!(false);
    assert!(gate(&r).check("transcribe").is_err());
}

#[test]
fn only_exempt_tasks_may_be_skipped() {
    let mut r = report();
    r["exempt_skipped"]["steer_screen"] = json!(1);
    r["dataset_cases"] = json!(281);
    assert!(matches!(
        gate(&r).check("course_preview"),
        Err(Denial::EvidenceRejected(why)) if why.contains("exempt")
    ));
    // Skips count toward the full set, but cannot hide missing cases.
    let mut r = report();
    r["dataset_cases"] = json!(281);
    assert!(matches!(
        gate(&r).check("course_preview"),
        Err(Denial::EvidenceRejected(why)) if why.contains("sample")
    ));
}

// Coverage of the pinned case set: every case id of the pinned golden revision appears exactly
// once, as a case result or (evidence-exempt tasks only) a recorded skip.

#[test]
fn the_pinned_case_set_is_the_digest_verified_golden_copy() {
    let cases = pinned();
    assert_eq!(cases.len(), 280);
    let ids: BTreeSet<&str> = cases.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids.len(), cases.len(), "pinned case ids are unique");
    assert_eq!(cases.iter().filter(|c| c.task == "transcribe").count(), 49);
    // Every embedded golden copy hashes to its pin; other pinned revisions have no known set.
    for (dataset, revision, _) in PINNED_GOLDEN {
        assert!(
            pinned_cases(dataset, revision).is_some(),
            "{dataset}@{revision}"
        );
    }
    assert!(pinned_cases(DATASET, "b7979d57f81401aaabb21aba2cb82c64cddafd96").is_none());
    assert!(
        pinned_cases(
            "duolify-fixtures/e10-04",
            "0123456789abcdef0123456789abcdef01234567"
        )
        .is_none()
    );
}

#[test]
fn complete_unique_coverage_of_the_pinned_cases_is_accepted() {
    let r = report();
    assert_eq!(
        verify(&r).unwrap().into_iter().collect::<Vec<_>>(),
        llm_tasks()
    );
    assert_eq!(gate(&r).check("course_preview"), Ok(()));
    // An exempt case may be evaluated instead of skipped: still each id exactly once.
    let (r, _) = evaluated_transcribe();
    assert!(verify(&r).is_ok());
    assert_eq!(gate(&r).check("transcribe"), Ok(()));
}

#[test]
fn a_duplicate_case_id_is_rejected() {
    // A case result recorded twice, with aggregates that agree with the duplicate.
    let mut r = report();
    let course_preview_cases = total(&r, "course_preview");
    let dup = r["results"][0].clone();
    r["results"].as_array_mut().unwrap().push(dup);
    r["task_reports"]["course_preview"] =
        task_report(course_preview_cases + 1, course_preview_cases + 1);
    r["dataset_cases"] = json!(281);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains(CASE_A) && why.contains("more than once"),
        "{why}"
    );
    assert_eq!(rejection(&r), why);
    // An exempt skip recorded twice.
    let mut r = report();
    let dup = r["exempt_cases"][0].clone();
    let id = dup["id"].as_str().unwrap().to_string();
    let task = dup["task"].as_str().unwrap().to_string();
    r["exempt_cases"].as_array_mut().unwrap().push(dup);
    let n = r["exempt_skipped"][&task].as_u64().unwrap();
    r["exempt_skipped"][&task] = json!(n + 1);
    r["dataset_cases"] = json!(281);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains(&format!("case {id} is recorded more than once")),
        "{why}"
    );
    assert_eq!(rejection(&r), why);
    // One id both evaluated and skipped.
    let (mut r, i) = evaluated_transcribe();
    let id = r["results"][i]["id"].clone();
    r["exempt_cases"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": id, "task": "transcribe"}));
    r["exempt_skipped"]["transcribe"] = json!(49);
    r["dataset_cases"] = json!(281);
    let why = verify(&r).unwrap_err();
    assert!(why.contains("more than once"), "{why}");
    assert_eq!(rejection(&r), why);
}

#[test]
fn a_missing_pinned_case_is_rejected() {
    // A tutor_chat case dropped, with aggregates and the case count that agree with the gap.
    let mut r = report();
    let i = idx(&r, "tutor_chat");
    let gone = r["results"].as_array_mut().unwrap().remove(i);
    let n = total(&r, "tutor_chat");
    r["task_reports"]["tutor_chat"] = task_report(n - 1, n - 1);
    r["dataset_cases"] = json!(279);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains(&format!(
            "pinned case {} has no record",
            gone["id"].as_str().unwrap()
        )),
        "{why}"
    );
    assert_eq!(rejection(&r), why);
}

#[test]
fn an_extra_case_id_is_rejected() {
    let mut r = report();
    r["results"]
        .as_array_mut()
        .unwrap()
        .push(case("not-a-pinned-case", "tutor_chat"));
    let n = total(&r, "tutor_chat");
    r["task_reports"]["tutor_chat"] = task_report(n + 1, n + 1);
    r["dataset_cases"] = json!(281);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains("case not-a-pinned-case is not in the pinned case set"),
        "{why}"
    );
    assert_eq!(rejection(&r), why);
    // An unknown id among the exempt skips.
    let mut r = report();
    r["exempt_cases"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "not-a-pinned-case", "task": "transcribe"}));
    r["exempt_skipped"]["transcribe"] = json!(50);
    r["dataset_cases"] = json!(281);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains("case not-a-pinned-case is not in the pinned case set"),
        "{why}"
    );
    assert_eq!(rejection(&r), why);
}

#[test]
fn a_missing_exempt_case_is_rejected() {
    // A transcribe skip dropped, with the skip count and case count that agree with the gap.
    let mut r = report();
    let gone = r["exempt_cases"].as_array_mut().unwrap().pop().unwrap();
    assert_eq!(gone["task"], "transcribe");
    r["exempt_skipped"]["transcribe"] = json!(48);
    r["dataset_cases"] = json!(279);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains(&format!(
            "pinned case {} has no record",
            gone["id"].as_str().unwrap()
        )),
        "{why}"
    );
    assert_eq!(rejection(&r), why);
    // Legacy evidence: skips counted per task but not recorded per case.
    let mut r = report();
    r.as_object_mut().unwrap().remove("exempt_cases");
    let why = verify(&r).unwrap_err();
    assert!(why.contains("has no record"), "{why}");
    assert_eq!(rejection(&r), why);
}

#[test]
fn a_case_recorded_under_another_task_or_skipped_without_exemption_is_rejected() {
    let mut r = report();
    r["results"][0]["task"] = json!("tutor_chat");
    r["task_reports"]["course_preview"] = task_report(0, 0);
    let n = total(&r, "tutor_chat");
    r["task_reports"]["tutor_chat"] = task_report(n + 1, n + 1);
    let why = verify(&r).unwrap_err();
    assert!(
        why.contains(CASE_A) && why.contains("pinned as course_preview"),
        "{why}"
    );
    // A non-exempt case recorded as a skip.
    let mut r = report();
    let i = idx(&r, "steer_screen");
    let c = r["results"].as_array_mut().unwrap().remove(i);
    let n = total(&r, "steer_screen");
    r["task_reports"]["steer_screen"] = task_report(n - 1, n - 1);
    r["exempt_cases"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": c["id"], "task": "steer_screen"}));
    let why = verify(&r).unwrap_err();
    assert!(why.contains("not evidence-exempt"), "{why}");
}

#[test]
fn a_revision_without_a_known_case_set_is_rejected() {
    // Pinned in the repository, but no golden copy of that revision is embedded.
    let mut r = report();
    r["dataset_revision"] = json!("b7979d57f81401aaabb21aba2cb82c64cddafd96");
    r["dataset_sha256"] = json!("eecd8e63076797b780a1a5bb10ed83cc64ba249e788b8f149383dae4834cfb71");
    let why = verify(&r).unwrap_err();
    assert!(why.contains("no known case set"), "{why}");
    assert_eq!(rejection(&r), why);
}

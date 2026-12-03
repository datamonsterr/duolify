//! E10-06 e2e (eval CLI process): recording promotion evidence for a deployed engine.
//! `promote` accepts only a live, pinned, verified, passing report of this build; `--data
//! <file> --revision <rev>` runs a local copy of a pinned revision only when its bytes match the pin.
mod common;

use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;

const REV: &str = "d902ce8cfacc2abf8d585930e2a15d471515b07a";
const SHA: &str = "202ac078afc07c9adf1f74eb289c458215088acb005a12538c6051abb7e79ed5";

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "eval-promote-{name}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn golden_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../evals/datasets/duolify-golden/golden.jsonl")
}

const ZAI_URL: &str = "https://api.z.ai/api/paas/v4";

/// A passing, consistent live report: one case per task (results[4] is `tutor_chat`), each
/// served once on the default Z.ai route.
fn live_report(fingerprint: &str) -> Value {
    let mut tasks = serde_json::Map::new();
    let mut results = Vec::new();
    for (i, t) in engine_eval::CANONICAL_TASKS
        .iter()
        .chain(["steer_screen", "screen_review"].iter())
        .enumerate()
    {
        tasks.insert(
            (*t).into(),
            json!({"task": t, "model": "glm-5.3-flash", "score": 1.0, "threshold": 1.0,
            "passed": true, "critical_failure": false, "total_cases": 1, "passed_cases": 1,
            "deterministic_score": 1.0, "judge_score": null}),
        );
        results.push(json!({
            "id": if i == 0 { "a".to_string() } else { format!("case-{i}") },
            "task": t, "passed": true, "critical_failed": false,
            "deterministic_passed": true, "judge_passed": null, "errors": [],
            "attempts": [{"attempt": 1, "outcome": "passed", "cost_usd": 0.0}],
            "served_models": ["glm-5.3-flash"], "attempt_count": 1,
            "provenance": [{"provider": "zai", "model": "glm-5.3-flash", "base_url": ZAI_URL}]
        }));
    }
    json!({
        "timestamp_millis": 1, "dataset": "datamonsterr/duolify-golden", "dataset_revision": REV,
        "dataset_source": "repo", "dataset_verified": true, "dataset_sha256": SHA,
        "fingerprint": fingerprint, "dataset_cases": results.len(), "prompt_revision": "test",
        "provider": "live", "budget_usd": 0.5, "total_cost_usd": 0.002, "budget_exceeded": false,
        "status": "passed", "live_promoted": true, "passed": true, "critical_failure": false,
        "task_reports": tasks,
        "llm_route": {"provider": "zai", "models": ["glm-5.3-flash"], "base_url": ZAI_URL},
        "results": results
    })
}

fn promote(report: &Value, dir: &Path) -> (std::process::Output, PathBuf) {
    promote_with(report, dir, None)
}

/// `duolify-eval promote` on the default route, or with `LLM_BASE_URL` set to `base_url`.
fn promote_with(
    report: &Value,
    dir: &Path,
    base_url: Option<&str>,
) -> (std::process::Output, PathBuf) {
    let input = dir.join("report.json");
    let out = dir.join("evidence.json");
    std::fs::write(&input, report.to_string()).unwrap();
    let mut cmd = Command::new(common::eval_bin());
    cmd.arg("promote")
        .arg(&input)
        .arg(&out)
        .env_remove("LLM_PROVIDER")
        .env_remove("LLM_MODEL")
        .env_remove("LLM_BASE_URL");
    if let Some(url) = base_url {
        cmd.env("LLM_BASE_URL", url);
    }
    let output = cmd.output().unwrap();
    (output, out)
}

#[test]
fn promote_rejects_drift_missing_provenance_and_zero_case_reports() {
    let fp = engine_core::promotion::fingerprint();
    let mut drift = live_report(&fp);
    drift["results"][0]["provenance"][0]["model"] = json!("glm-4.5-air");
    let mut missing = live_report(&fp);
    missing["results"][0]
        .as_object_mut()
        .unwrap()
        .remove("provenance");
    let mut unpinned = live_report(&fp);
    unpinned.as_object_mut().unwrap().remove("llm_route");
    let mut empty = live_report(&fp);
    empty["results"] = json!([]);
    let mut endpoint = live_report(&fp);
    endpoint["llm_route"]["base_url"] = json!("https://proxy.example/v4");
    let mut attempt_endpoint = live_report(&fp);
    attempt_endpoint["results"][0]["provenance"][0]["base_url"] = json!("https://proxy.example/v4");
    let mut count = live_report(&fp);
    count["results"][0]["attempt_count"] = json!(2);
    let mut provider = live_report(&fp);
    provider["results"][0]["provenance"][0]["provider"] = json!("openrouter");
    let mut final_failed = live_report(&fp);
    final_failed["results"][0]["attempts"][0]["outcome"] = json!("failed");
    let mut final_passed = live_report(&fp);
    final_passed["results"][0]["passed"] = json!(false);
    let mut case_count = live_report(&fp);
    case_count["results"].as_array_mut().unwrap().pop();
    let mut pass_count = live_report(&fp);
    pass_count["task_reports"]["tutor_chat"]["passed_cases"] = json!(0);
    let mut failing_task = live_report(&fp);
    failing_task["results"][4]["passed"] = json!(false);
    failing_task["results"][4]["attempts"][0]["outcome"] = json!("failed");
    failing_task["task_reports"]["tutor_chat"]["passed_cases"] = json!(0);
    let mut unlisted = live_report(&fp);
    unlisted["task_reports"]["screen_review"]["passed"] = json!(false);
    for (name, report, why) in [
        ("provider", provider, "openrouter"),
        ("final-failed", final_failed, "final attempt failed"),
        ("final-passed", final_passed, "recorded as failed"),
        ("case-count", case_count, "report counts 8 cases"),
        ("pass-count", pass_count, "0 passed cases but 1"),
        (
            "failing-task",
            failing_task,
            "tutor_chat is reported passed but 0 of 1",
        ),
        (
            "unlisted-task",
            unlisted,
            "screen_review is reported failed but 1 of 1",
        ),
        ("endpoint", endpoint, "pinned"),
        ("attempt-endpoint", attempt_endpoint, "proxy.example"),
        ("count", count, "1 of 2 attempts"),
        ("drift", drift, "glm-4.5-air"),
        ("missing", missing, "provenance"),
        ("unpinned", unpinned, "pinned"),
        ("empty", empty, "zero LLM cases"),
    ] {
        let dir = temp(name);
        let (output, out) = promote(&report, &dir);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success(), "{name} promoted");
        assert!(stderr.contains(why), "{name}: {stderr}");
        assert!(!out.exists(), "{name} wrote evidence");
    }
}

#[test]
fn promote_rejects_evidence_recorded_on_another_endpoint_than_configured() {
    let dir = temp("other-endpoint");
    let fp = engine_core::promotion::fingerprint();
    let (output, out) = promote_with(&live_report(&fp), &dir, Some("https://proxy.example/v4"));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "promoted on another endpoint");
    assert!(stderr.contains("pinned"), "{stderr}");
    assert!(!out.exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn promote_records_a_passing_live_report_of_this_build_as_engine_evidence() {
    let dir = temp("ok");
    let fp = engine_core::promotion::fingerprint();
    let (output, out) = promote(&live_report(&fp), &dir);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let evidence = std::fs::read_to_string(&out).unwrap();
    let gate = engine_core::promotion::Gate::from_report(&evidence, &fp);
    assert_eq!(gate.check("steer_screen"), Ok(()));
    assert!(gate.check("character_create").is_err());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn promote_refuses_mock_missing_secret_failed_and_foreign_build_reports() {
    let fp = engine_core::promotion::fingerprint();
    let mut cases: Vec<(&str, Value)> = vec![];
    let mut r = live_report(&fp);
    r["provider"] = json!("mock");
    cases.push(("mock", r));
    let mut r = live_report(&fp);
    r["status"] = json!("missing_secrets");
    r["provider"] = json!("none");
    cases.push(("missing_secrets", r));
    let mut r = live_report(&fp);
    r["critical_failure"] = json!(true);
    cases.push(("critical", r));
    let mut r = live_report(&fp);
    r["dataset_source"] = json!("custom");
    r["dataset_verified"] = json!(false);
    cases.push(("custom data", r));
    cases.push(("other build", live_report("0".repeat(64).as_str())));
    for (name, report) in cases {
        let dir = temp("refuse");
        let (output, out) = promote(&report, &dir);
        assert!(!output.status.success(), "{name} must be refused");
        assert!(!out.exists(), "{name} must not write evidence");
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Synthetic pinned double (`duolify-fixtures/e10-04` in pinned-datasets.toml).
const FIXTURE_DATASET: &str = r#"{"id":"preview-1","task":"course_preview","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
{"id":"outline-1","task":"course_outline","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
{"id":"lesson-1","task":"lesson_slides","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
{"id":"test-1","task":"lesson_test","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
{"id":"chat-1","task":"tutor_chat","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
{"id":"note-1","task":"note_enrich","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
"#;
const FIXTURE_REV: &str = "0123456789abcdef0123456789abcdef01234567";
const FIXTURE_SHA: &str = "e5bcda9d5a4b84a383f24271af9f763ffb38dc51625ec2e1a00daa3feb947f89";

#[test]
fn pinned_local_copy_is_verified_and_recorded_as_repo_source() {
    let dir = temp("pinned");
    let data = dir.join("golden.jsonl");
    std::fs::write(&data, FIXTURE_DATASET).unwrap();
    let output = Command::new(common::eval_bin())
        .args(["--provider", "mock", "--data"])
        .arg(&data)
        .args([
            "--dataset",
            "duolify-fixtures/e10-04",
            "--revision",
            FIXTURE_REV,
            "--reports",
        ])
        .arg(dir.join("reports"))
        .env_remove("EVAL_SAMPLE_LIMIT")
        .env_remove("EVAL_BUDGET_USD")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success(),
        "{stdout} {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(stdout.contains("verified from"), "{stdout}");
    let report = std::fs::read_dir(dir.join("reports"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .find(|p| p.extension().is_some_and(|e| e == "json"))
        .expect("report written");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(report).unwrap()).unwrap();
    assert_eq!(v["dataset_source"], "repo");
    assert_eq!(v["dataset_verified"], true);
    assert_eq!(v["dataset_revision"], FIXTURE_REV);
    assert_eq!(v["dataset_sha256"], FIXTURE_SHA);
    assert_eq!(v["fingerprint"], engine_core::promotion::fingerprint());
    // A mock run is never promotable, whatever its dataset.
    assert_eq!(v["live_promoted"], false);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_tampered_local_copy_is_refused_before_any_case_runs() {
    let dir = temp("tampered");
    let data = dir.join("golden.jsonl");
    let mut bytes = std::fs::read(golden_path()).unwrap();
    bytes.extend_from_slice(b"\n");
    std::fs::write(&data, bytes).unwrap();
    let output = Command::new(common::eval_bin())
        .args(["--provider", "mock", "--data"])
        .arg(&data)
        .args(["--revision", REV, "--reports"])
        .arg(dir.join("reports"))
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("integrity failure"));
    assert!(!dir.join("reports").exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn evidence_subcommand_reports_the_embedded_state() {
    let output = Command::new(common::eval_bin())
        .arg("evidence")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("promotion evidence"));
}

#[test]
fn require_launch_fails_exactly_when_committed_evidence_leaves_a_launch_task_closed() {
    let output = Command::new(common::eval_bin())
        .args(["evidence", "--require-launch"])
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let covered = engine_core::promotion::Gate::embedded()
        .missing_launch_tasks()
        .is_empty();
    assert_eq!(output.status.success(), covered, "{stdout}");
    if !covered {
        assert!(stdout.contains("::error::"), "{stdout}");
        assert!(stdout.contains("mise run engine:eval-golden"), "{stdout}");
        assert!(stdout.contains("mise run engine:promote"), "{stdout}");
    }
}

#[test]
fn launch_evidence_rejects_stale_and_partial_evidence_with_the_refresh_commands() {
    use engine_core::promotion::{Gate, LAUNCH_TASKS};
    // Stale: a valid report of another build.
    let stale = Gate::from_report(
        &live_report("0".repeat(64).as_str()).to_string(),
        &engine_core::promotion::fingerprint(),
    );
    let err = engine_eval::launch_evidence(&stale).unwrap_err();
    assert!(err.contains("promotion_evidence_stale"), "{err}");
    assert!(err.contains("mise run engine:eval-golden"), "{err}");
    assert!(err.contains("mise run engine:promote"), "{err}");
    // Partial: valid for this build, but launch tasks without live cases stay closed.
    let fp = engine_core::promotion::fingerprint();
    let partial = Gate::from_report_on(
        &live_report(&fp).to_string(),
        &fp,
        &engine_core::promotion::LlmRoute::configured(
            &engine_core::LlmConfig::from_lookup(|_| None).unwrap(),
        )
        .unwrap(),
    );
    let err = engine_eval::launch_evidence(&partial).unwrap_err();
    assert!(
        err.contains("lesson_narration") && err.contains("outline_replan"),
        "{err}"
    );
    // Complete.
    assert!(engine_eval::launch_evidence(&Gate::for_tasks(&LAUNCH_TASKS)).is_ok());
}

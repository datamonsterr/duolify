mod common;

use std::process::Command;

#[test]
fn draft_mock_pipeline_runs_free_and_offline() {
    let temp_dir = std::env::temp_dir().join(format!(
        "eval-e2e-draft-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let data_file = temp_dir.join("cases.jsonl");
    let thresholds_file = temp_dir.join("thresholds.toml");
    let reports_dir = temp_dir.join("reports");

    let cases = r#"{"id":"preview-1","task":"course_preview","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
{"id":"outline-1","task":"course_outline","input":{"topic":"Coffee"},"rubric":"Pass","checks":[{"kind":"json"}]}
"#;
    std::fs::write(&data_file, cases).unwrap();

    let thresholds = r#"minimum_score = 1.0
[tasks]
course_preview = 1.0
course_outline = 1.0
"#;
    std::fs::write(&thresholds_file, thresholds).unwrap();

    let bin = common::eval_bin();
    let output = Command::new(bin)
        .arg("--mode")
        .arg("draft")
        .arg("--data")
        .arg(&data_file)
        .arg("--thresholds")
        .arg(&thresholds_file)
        .arg("--reports")
        .arg(&reports_dir)
        .output()
        .expect("failed to execute duolify-eval");

    assert!(
        output.status.success(),
        "draft mock pipeline must succeed, stdout: {}, stderr: {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );

    // Verify report artifact was created in reports_dir
    let report_files: Vec<_> = std::fs::read_dir(&reports_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(
        report_files.len(),
        1,
        "must produce exactly one JSON report artifact"
    );

    let report_content = std::fs::read_to_string(&report_files[0]).unwrap();
    let report_json: serde_json::Value = serde_json::from_str(&report_content).unwrap();
    assert_eq!(report_json["passed"], true);
    assert_eq!(report_json["provider"], "mock");
    assert_eq!(report_json["total_cost_usd"], 0.0);

    let _ = std::fs::remove_dir_all(temp_dir);
}

#[test]
fn missing_secret_ready_pipeline_reports_explicit_status_keeps_ci_ok_and_disables_promotion() {
    let temp_dir = std::env::temp_dir().join(format!(
        "eval-e2e-missing-secrets-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let reports_dir = temp_dir.join("reports");
    let thresholds_file = temp_dir.join("thresholds.toml");
    std::fs::write(&thresholds_file, "minimum_score = 1.0\n").unwrap();

    let bin = common::eval_bin();
    // Run in ready pipeline mode with missing / empty credentials
    let output = Command::new(bin)
        .arg("--mode")
        .arg("ready")
        .arg("--thresholds")
        .arg(&thresholds_file)
        .arg("--reports")
        .arg(&reports_dir)
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("OPENROUTER_API_KEY")
        .env_remove("HF_TOKEN")
        .env(
            "HF_GOLDEN_REVISION",
            "0123456789abcdef0123456789abcdef01234567",
        )
        .output()
        .expect("failed to execute duolify-eval");

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    // Must exit with code 0 to keep ci-ok aggregate passing in CI
    assert!(
        output.status.success(),
        "ready mode with missing secrets must exit 0 to preserve ci-ok aggregate, stdout: {stdout}, stderr: {stderr}"
    );

    // Must explicitly log missing-secret status and notice
    assert!(
        stdout.contains("missing-secret")
            || stdout.contains("missing credentials")
            || stdout.contains("missing_secrets")
            || stderr.contains("missing-secret")
            || stderr.contains("missing credentials")
            || stderr.contains("missing_secrets"),
        "must log explicit missing-secret status. stdout: {stdout}, stderr: {stderr}"
    );

    // Verify report artifact exists with 90-day retention contract
    let report_files: Vec<_> = std::fs::read_dir(&reports_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(
        report_files.len(),
        1,
        "must produce JSON report artifact for missing secrets"
    );

    let report_content = std::fs::read_to_string(&report_files[0]).unwrap();
    let report_json: serde_json::Value = serde_json::from_str(&report_content).unwrap();
    assert_eq!(report_json["status"], "missing_secrets");
    assert_eq!(report_json["provider"], "none");
    assert_eq!(report_json["dataset_revision"], "none");
    assert_eq!(
        report_json["passed"], false,
        "must NOT fabricate a live pass"
    );
    assert_eq!(
        report_json["live_promoted"], false,
        "feature activation must remain disabled"
    );

    let _ = std::fs::remove_dir_all(temp_dir);
}

#[test]
fn budget_exceeded_live_fixture_pipeline_stops_at_budget_and_fails() {
    let temp_dir = std::env::temp_dir().join(format!(
        "eval-e2e-budget-exceeded-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let data_file = temp_dir.join("cases.jsonl");
    let thresholds_file = temp_dir.join("thresholds.toml");
    let reports_dir = temp_dir.join("reports");

    // 5 cases, each costing some budget
    let mut cases = String::new();
    for i in 1..=5 {
        cases.push_str(&format!(
            r#"{{"id":"case-{i}","task":"course_preview","input":{{"topic":"Coffee {i}"}},"rubric":"Pass","checks":[{{"kind":"json"}}]}}"#
        ));
        cases.push('\n');
    }
    std::fs::write(&data_file, cases).unwrap();
    std::fs::write(&thresholds_file, "minimum_score = 0.5\n").unwrap();

    let bin = common::eval_bin();
    // Run with very low eval budget: $0.000001 (1000 nanos), so first or second case exceeds it
    let output = Command::new(bin)
        .arg("--provider")
        .arg("mock")
        .arg("--data")
        .arg(&data_file)
        .arg("--thresholds")
        .arg(&thresholds_file)
        .arg("--reports")
        .arg(&reports_dir)
        .arg("--budget")
        .arg("0.000001")
        .output()
        .expect("failed to execute duolify-eval");

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    assert!(
        !output.status.success(),
        "budget exceeded eval must fail, stdout: {stdout}, stderr: {stderr}"
    );

    assert!(
        stdout.contains("budget") || stderr.contains("budget"),
        "stdout or stderr must indicate budget exceeded. stdout: {stdout}, stderr: {stderr}"
    );

    // Verify report artifact exists and marks budget_exceeded
    let report_files: Vec<_> = std::fs::read_dir(&reports_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(report_files.len(), 1, "must produce JSON report artifact");

    let report_content = std::fs::read_to_string(&report_files[0]).unwrap();
    let report_json: serde_json::Value = serde_json::from_str(&report_content).unwrap();
    assert_eq!(report_json["budget_exceeded"], true);
    assert_eq!(report_json["passed"], false);

    let _ = std::fs::remove_dir_all(temp_dir);
}

#[test]
fn secret_check_not_skipped_when_eval_data_path_is_set_for_live_run() {
    let temp_dir = std::env::temp_dir().join(format!(
        "eval-e2e-data-path-secrets-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let data_file = temp_dir.join("cases.jsonl");
    let thresholds_file = temp_dir.join("thresholds.toml");
    let reports_dir = temp_dir.join("reports");

    std::fs::write(&data_file, "{\"id\":\"case-1\",\"task\":\"course_preview\",\"input\":{\"topic\":\"Coffee\"},\"rubric\":\"Pass\",\"checks\":[{\"kind\":\"json\"}]}\n").unwrap();
    std::fs::write(&thresholds_file, "minimum_score = 1.0\n").unwrap();

    let bin = common::eval_bin();
    let output = Command::new(bin)
        .arg("--mode")
        .arg("ready")
        .arg("--provider")
        .arg("live")
        .arg("--data")
        .arg(&data_file)
        .arg("--thresholds")
        .arg(&thresholds_file)
        .arg("--reports")
        .arg(&reports_dir)
        .env_remove("ANTHROPIC_API_KEY")
        .env_remove("OPENROUTER_API_KEY")
        .env_remove("HF_TOKEN")
        .output()
        .expect("failed to execute duolify-eval");

    assert!(output.status.success());
    let report_files: Vec<_> = std::fs::read_dir(&reports_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(report_files.len(), 1);
    let report_content = std::fs::read_to_string(&report_files[0]).unwrap();
    let report_json: serde_json::Value = serde_json::from_str(&report_content).unwrap();
    assert_eq!(report_json["status"], "missing_secrets");
    assert_eq!(report_json["provider"], "none");
    assert_eq!(report_json["dataset_revision"], "none");

    let _ = std::fs::remove_dir_all(temp_dir);
}

#[test]
fn missing_hf_golden_revision_reports_missing_config_status() {
    let temp_dir = std::env::temp_dir().join(format!(
        "eval-e2e-missing-config-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let thresholds_file = temp_dir.join("thresholds.toml");
    let reports_dir = temp_dir.join("reports");
    std::fs::write(&thresholds_file, "minimum_score = 1.0\n").unwrap();

    let bin = common::eval_bin();
    let output = Command::new(bin)
        .arg("--mode")
        .arg("ready")
        .arg("--provider")
        .arg("live")
        .arg("--thresholds")
        .arg(&thresholds_file)
        .arg("--reports")
        .arg(&reports_dir)
        .env("ANTHROPIC_API_KEY", "test-key")
        .env("OPENROUTER_API_KEY", "test-key")
        .env("HF_TOKEN", "test-token")
        .env_remove("HF_GOLDEN_REVISION")
        .output()
        .expect("failed to execute duolify-eval");

    assert!(output.status.success());
    let report_files: Vec<_> = std::fs::read_dir(&reports_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
        .collect();
    assert_eq!(report_files.len(), 1);
    let report_content = std::fs::read_to_string(&report_files[0]).unwrap();
    let report_json: serde_json::Value = serde_json::from_str(&report_content).unwrap();
    assert_eq!(report_json["status"], "missing_config");
    assert_eq!(report_json["provider"], "none");
    assert_eq!(report_json["dataset_revision"], "none");
    assert_eq!(report_json["passed"], false);
    assert_eq!(report_json["live_promoted"], false);

    let _ = std::fs::remove_dir_all(temp_dir);
}

#[test]
fn mode_draft_with_provider_live_must_error_not_override() {
    let bin = common::eval_bin();
    let output = Command::new(bin)
        .arg("--mode")
        .arg("draft")
        .arg("--provider")
        .arg("live")
        .output()
        .expect("failed to execute duolify-eval");

    assert!(
        !output.status.success(),
        "mode draft with provider live must fail"
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("draft") && stderr.contains("live"));
}

#[test]
fn non_mock_unknown_provider_must_error() {
    let bin = common::eval_bin();
    let output = Command::new(bin)
        .arg("--provider")
        .arg("some_unknown_provider")
        .output()
        .expect("failed to execute duolify-eval");

    assert!(!output.status.success(), "unknown provider must fail");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("unknown provider"));
}

#[test]
fn promotion_gate_cli_subcommand_verifies_report() {
    let bin = common::eval_bin();
    let temp_dir = std::env::temp_dir().join(format!("gate-test-{}", std::process::id()));
    std::fs::create_dir_all(&temp_dir).unwrap();

    let valid_report = pinned_valid_report();

    let valid_path = temp_dir.join("valid_report.json");
    std::fs::write(&valid_path, serde_json::to_string(&valid_report).unwrap()).unwrap();

    // Outcome 1: Report file absent exits non-zero
    let missing_path = temp_dir.join("nonexistent_report.json");
    let output_absent = Command::new(bin)
        .arg("gate")
        .arg(&missing_path)
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        !output_absent.status.success(),
        "gate check must exit non-zero when report file is absent"
    );

    // Outcome 2: Report status missing-secrets / missing-config exits 0 with explicit notice
    let mut secrets_report = valid_report.clone();
    secrets_report["status"] = "missing_secrets".into();
    let secrets_path = temp_dir.join("secrets_report.json");
    std::fs::write(
        &secrets_path,
        serde_json::to_string(&secrets_report).unwrap(),
    )
    .unwrap();

    let output_sec = Command::new(bin)
        .arg("gate")
        .arg(&secrets_path)
        .env_remove("ZAI_API_KEY")
        .env_remove("LLM_PROVIDER")
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        output_sec.status.success(),
        "gate check must exit 0 for missing_secrets report, stderr: {}",
        String::from_utf8_lossy(&output_sec.stderr)
    );
    let sec_stdout = String::from_utf8_lossy(&output_sec.stdout);
    assert!(
        sec_stdout
            .contains("live gate disabled: missing_secrets, feature activation stays disabled"),
        "stdout must contain explicit live gate disabled notice: {sec_stdout}"
    );

    let mut config_report = valid_report.clone();
    config_report["status"] = "missing_config".into();
    let config_path = temp_dir.join("config_report.json");
    std::fs::write(&config_path, serde_json::to_string(&config_report).unwrap()).unwrap();

    let output_cfg = Command::new(bin)
        .arg("gate")
        .arg(&config_path)
        .env_remove("ZAI_API_KEY")
        .env_remove("LLM_PROVIDER")
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        output_cfg.status.success(),
        "gate check must exit 0 for missing_config report, stderr: {}",
        String::from_utf8_lossy(&output_cfg.stderr)
    );
    let cfg_stdout = String::from_utf8_lossy(&output_cfg.stdout);
    assert!(
        cfg_stdout
            .contains("live gate disabled: missing_config, feature activation stays disabled"),
        "stdout must contain explicit live gate disabled notice: {cfg_stdout}"
    );

    // Outcome 2b: with the LLM key present, a report that evaluated no LLM case fails the gate.
    for path in [&secrets_path, &config_path] {
        let output = Command::new(bin)
            .arg("gate")
            .arg(path)
            .env("ZAI_API_KEY", "test-key")
            .env_remove("LLM_PROVIDER")
            .output()
            .unwrap();
        assert!(!output.status.success(), "{path:?}");
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains("zero LLM cases"), "{stderr}");
    }

    // Outcome 3: Status live exits non-zero unless every required task is present and passing with min coverage
    // 3a. Valid report exits 0
    let output_valid = Command::new(bin)
        .arg("gate")
        .arg(&valid_path)
        .env_remove("LLM_PROVIDER")
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        output_valid.status.success(),
        "gate check must pass for valid live report: {:?}",
        String::from_utf8_lossy(&output_valid.stderr)
    );
    let valid_stdout = String::from_utf8_lossy(&output_valid.stdout);
    assert!(valid_stdout.contains("promotion gate: PASSED"));

    // 3b. A report whose dataset digest differs from the repository pin fails the gate, as it
    // fails promote.
    let mut mismatched = valid_report.clone();
    mismatched["dataset_sha256"] = "0".repeat(64).into();
    let mismatched_path = temp_dir.join("digest_mismatch.json");
    std::fs::write(&mismatched_path, serde_json::to_vec(&mismatched).unwrap()).unwrap();
    let output = Command::new(bin)
        .arg("gate")
        .arg(&mismatched_path)
        .env_remove("LLM_PROVIDER")
        .output()
        .expect("failed to execute duolify-eval gate");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        !output.status.success(),
        "digest mismatch must fail the gate"
    );
    assert!(
        stderr.contains("dataset digest differs from the repository pin"),
        "{stderr}"
    );

    for verified in [None, Some(false)] {
        let mut unverified = valid_report.clone();
        unverified
            .as_object_mut()
            .unwrap()
            .remove("dataset_verified");
        if let Some(value) = verified {
            unverified["dataset_verified"] = value.into();
        }
        let unverified_path = temp_dir.join("unverified.json");
        std::fs::write(&unverified_path, serde_json::to_vec(&unverified).unwrap()).unwrap();
        let output = Command::new(bin)
            .arg("gate")
            .arg(unverified_path)
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("unverified"));
    }

    // 3b. Report missing a required canonical task exits non-zero
    let mut missing_task_report = valid_report.clone();
    missing_task_report["task_reports"]
        .as_object_mut()
        .unwrap()
        .remove("note_enrich");
    let missing_task_path = temp_dir.join("missing_task_report.json");
    std::fs::write(
        &missing_task_path,
        serde_json::to_string(&missing_task_report).unwrap(),
    )
    .unwrap();

    let output_missing_task = Command::new(bin)
        .arg("gate")
        .arg(&missing_task_path)
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        !output_missing_task.status.success(),
        "gate check must exit non-zero when task is missing"
    );

    // 3c. Report with zero coverage on a canonical task exits non-zero
    let mut zero_cov_report = valid_report.clone();
    zero_cov_report["task_reports"]["course_preview"]["total_cases"] = 0.into();
    let zero_cov_path = temp_dir.join("zero_cov_report.json");
    std::fs::write(
        &zero_cov_path,
        serde_json::to_string(&zero_cov_report).unwrap(),
    )
    .unwrap();

    let output_zero_cov = Command::new(bin)
        .arg("gate")
        .arg(&zero_cov_path)
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        !output_zero_cov.status.success(),
        "gate check must exit non-zero when task has zero coverage"
    );

    // 3d. Report with failing canonical task exits non-zero
    let mut failing_task_report = valid_report.clone();
    failing_task_report["task_reports"]["lesson_slides"]["passed"] = false.into();
    let failing_task_path = temp_dir.join("failing_task_report.json");
    std::fs::write(
        &failing_task_path,
        serde_json::to_string(&failing_task_report).unwrap(),
    )
    .unwrap();

    let output_failing = Command::new(bin)
        .arg("gate")
        .arg(&failing_task_path)
        .output()
        .expect("failed to execute duolify-eval gate");
    assert!(
        !output_failing.status.success(),
        "gate check must exit non-zero when task failed"
    );

    // 3e. Reports whose aggregates, case results and attempts disagree exit non-zero.
    let mut mismatches: Vec<(&str, serde_json::Value)> = Vec::new();
    let mut r = valid_report.clone();
    r["results"][0]["attempts"][0]["outcome"] = "failed".into();
    mismatches.push(("final attempt failed", r));
    let mut r = valid_report.clone();
    r["results"][0]["passed"] = false.into();
    mismatches.push(("recorded as failed", r));
    for (field, value) in [
        ("provider", "openrouter"),
        ("model", "glm-4.5-air"),
        ("base_url", "https://proxy.example/v4"),
    ] {
        let mut r = valid_report.clone();
        r["results"][0]["provenance"][0][field] = value.into();
        mismatches.push((value, r));
    }
    let mut r = valid_report.clone();
    r["dataset_cases"] = 89.into();
    mismatches.push(("report counts 89 cases", r));
    let tutor = |r: &serde_json::Value| {
        r["results"]
            .as_array()
            .unwrap()
            .iter()
            .position(|c| c["task"] == "tutor_chat")
            .unwrap()
    };
    let tutor_total = valid_report["task_reports"]["tutor_chat"]["total_cases"]
        .as_u64()
        .unwrap();
    let mut r = valid_report.clone();
    r["task_reports"]["tutor_chat"]["passed_cases"] = 0.into();
    mismatches.push(("0 passed cases but 7", r));
    let mut r = valid_report.clone();
    let i = tutor(&r);
    r["results"][i]["passed"] = false.into();
    r["results"][i]["attempts"][0]["outcome"] = "failed".into();
    r["task_reports"]["tutor_chat"]["passed_cases"] = (tutor_total - 1).into();
    mismatches.push(("tutor_chat is reported passed but 6 of 7", r));
    // Coverage of the pinned case set, each with aggregates that agree with the defect.
    let mut r = valid_report.clone();
    let dup = r["results"][0].clone();
    r["results"].as_array_mut().unwrap().push(dup);
    r["task_reports"]["course_preview"]["total_cases"] = 2.into();
    r["task_reports"]["course_preview"]["passed_cases"] = 2.into();
    r["dataset_cases"] = 91.into();
    mismatches.push((
        "case live-preview-go-beginner is recorded more than once",
        r,
    ));
    let mut r = valid_report.clone();
    let i = tutor(&r);
    let gone = r["results"].as_array_mut().unwrap().remove(i);
    r["task_reports"]["tutor_chat"]["total_cases"] = (tutor_total - 1).into();
    r["task_reports"]["tutor_chat"]["passed_cases"] = (tutor_total - 1).into();
    r["dataset_cases"] = 89.into();
    let missing = format!("pinned case {} has no record", gone["id"].as_str().unwrap());
    mismatches.push((missing.as_str(), r));
    let mut r = valid_report.clone();
    let mut extra = r["results"][tutor(&r)].clone();
    extra["id"] = "not-a-pinned-case".into();
    r["results"].as_array_mut().unwrap().push(extra);
    r["task_reports"]["tutor_chat"]["total_cases"] = (tutor_total + 1).into();
    r["task_reports"]["tutor_chat"]["passed_cases"] = (tutor_total + 1).into();
    r["dataset_cases"] = 91.into();
    mismatches.push(("case not-a-pinned-case is not in the pinned case set", r));
    let mut r = valid_report.clone();
    let gone = r["exempt_cases"].as_array_mut().unwrap().pop().unwrap();
    r["exempt_skipped"]["transcribe"] = 48.into();
    r["dataset_cases"] = 89.into();
    let missing_exempt = format!("pinned case {} has no record", gone["id"].as_str().unwrap());
    mismatches.push((missing_exempt.as_str(), r));
    for (needle, report) in mismatches {
        let path = temp_dir.join("mismatch_report.json");
        std::fs::write(&path, serde_json::to_string(&report).unwrap()).unwrap();
        let output = Command::new(bin)
            .arg("gate")
            .arg(&path)
            .env_remove("LLM_PROVIDER")
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!output.status.success(), "{needle}: gate passed");
        assert!(stderr.contains(needle), "{needle}: {stderr}");
    }

    let _ = std::fs::remove_dir_all(temp_dir);
}

/// A passing live report covering every case of the pinned golden revision exactly once: each
/// LLM case passes on one attempt served on the configured route, each evidence-exempt case is a
/// recorded skip, and the aggregates are what those records sum to.
fn pinned_valid_report() -> serde_json::Value {
    const DATASET: &str = "datamonsterr/duolify-golden";
    const REV: &str = "feaa2173b5e4f735dd3cf9256ff2cbf38bb52d48";
    const SHA: &str = "b95632d9d179442bd6dd312b6502c4b742a3341bf4932c44b9f7295f74450991";
    let cases = engine_core::promotion::pinned_cases(DATASET, REV).unwrap();
    let thresholds: engine_eval::Thresholds =
        toml::from_str(include_str!("../../../../evals/thresholds.toml")).unwrap();
    let mut report = serde_json::json!({
        "timestamp_millis": 1000, "dataset": DATASET, "dataset_revision": REV,
        "dataset_source": "hf", "dataset_verified": true, "dataset_sha256": SHA,
        "prompt_revision": "head",
        "provider": "live", "status": "passed", "live_promoted": true, "passed": true,
        "critical_failure": false, "budget_exceeded": false, "dataset_cases": cases.len(),
        "task_reports": {}, "exempt_skipped": {}, "exempt_cases": [],
        "llm_route": {"provider": "zai", "models": ["glm-5.3-flash"], "base_url": "https://api.z.ai/api/paas/v4"},
        "results": []
    });
    for c in cases {
        if engine_core::promotion::EVIDENCE_EXEMPT_TASKS.contains(&c.task.as_str()) {
            let n = report["exempt_skipped"][&c.task].as_u64().unwrap_or(0);
            report["exempt_skipped"][&c.task] = (n + 1).into();
            report["exempt_cases"]
                .as_array_mut()
                .unwrap()
                .push(serde_json::json!({"id": c.id, "task": c.task}));
            continue;
        }
        let quarantine = thresholds.quarantine_for(&c.id).cloned();
        if quarantine.is_none() {
            let n = report["task_reports"][&c.task]["total_cases"]
                .as_u64()
                .unwrap_or(0)
                + 1;
            report["task_reports"][&c.task] = serde_json::json!({
                "task": c.task, "model": "glm-5.3-flash", "score": 1.0, "threshold": 1.0,
                "passed": true, "critical_failure": false, "total_cases": n, "passed_cases": n,
                "deterministic_score": 1.0
            });
        }
        let mut result = serde_json::json!({
            "id": c.id, "task": c.task, "passed": true, "critical_failed": false,
            "deterministic_passed": true, "judge_passed": null, "errors": [],
            "attempts": [{"attempt": 1, "outcome": "passed", "cost_usd": 0.0}],
            "served_models": ["glm-5.3-flash"], "attempt_count": 1,
            "provenance": [{"provider": "zai", "model": "glm-5.3-flash", "base_url": "https://api.z.ai/api/paas/v4"}]
        });
        if let Some(quarantine) = quarantine {
            result["quarantine"] = serde_json::to_value(quarantine).unwrap();
        }
        report["results"].as_array_mut().unwrap().push(result);
    }
    report
}

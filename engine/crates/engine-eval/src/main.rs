use anyhow::{Context, Result, bail};
use engine_eval::{
    Case, EvalReport, Runner, TaskRegistry, Thresholds, budget_from_args, concurrency_from_args,
    emit_ai_cost_budget_alert, emit_eval_run_completed, fetch_dataset_with_mirror,
    generate_json_report, generate_markdown_report, is_pinned_commit, mode_from_args,
    sample_limit_from_args, select_cases,
};
use std::{fs::OpenOptions, io::Write, path::PathBuf};

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 2 && args[1] == "judge-calibrate" {
        return engine_eval::calibration::run(args.iter().any(|a| a == "--mock")).await;
    }
    if args
        .get(1)
        .is_some_and(|command| command == "studio-sample")
    {
        return engine_eval::studio_evidence::samples(&args[2..]).await;
    }
    if args.len() >= 2 && args[1] == "gate" {
        let report_path = args
            .get(2)
            .context("usage: duolify-eval gate <report.json>")?;
        let path = PathBuf::from(report_path);
        let resolved = if path.exists() {
            path
        } else if let Ok(cwd) = std::env::current_dir() {
            let candidate = cwd.join(&path);
            if candidate.exists() {
                candidate
            } else if let Some(parent) = cwd.parent() {
                let parent_candidate = parent.join(&path);
                if parent_candidate.exists() {
                    parent_candidate
                } else {
                    path
                }
            } else {
                path
            }
        } else {
            path
        };

        let content = std::fs::read_to_string(&resolved)
            .with_context(|| format!("failed to read report file at {}", resolved.display()))?;
        let report: EvalReport = serde_json::from_str(&content)
            .with_context(|| format!("failed to parse eval report at {}", resolved.display()))?;

        // With the configured LLM key present the run had to evaluate LLM cases (ADR 0030).
        let key_var = engine_core::LlmConfig::from_env()?.provider.key_var();
        let key_present = std::env::var(key_var).is_ok_and(|k| !k.trim().is_empty());
        if engine_eval::check_live_gate(&report, key_present)? {
            engine_core::promotion::verify_dataset_pin(
                &report.dataset,
                &report.dataset_revision,
                &report.dataset_sha256,
            )
            .map_err(|why| anyhow::anyhow!("promotion gate failed: {why}"))?;
            println!("promotion gate: PASSED ({})", resolved.display());
        } else {
            let reason = &report.status;
            println!("live gate disabled: {reason}, feature activation stays disabled");
        }
        return Ok(());
    }

    if args.len() >= 2 && args[1] == "parity-rows" {
        return engine_eval::parity::run_rows(&args);
    }
    if args.len() >= 2 && args[1] == "parity" {
        return engine_eval::parity::run(&args);
    }
    if args.len() >= 2 && args[1] == "compare" {
        return engine_eval::compare::run(&args);
    }
    if args.len() >= 2 && args[1] == "evidence" {
        return evidence_status(&args);
    }
    if args.len() >= 2 && args[1] == "promote" {
        return promote(&args);
    }
    let (mode, allow_missing_secrets) = mode_from_args(&args);
    let mut offline = args.iter().any(|a| a == "--offline") || mode.as_deref() == Some("draft");
    let explicit_provider = args
        .windows(2)
        .find(|a| a[0] == "--provider")
        .map(|a| a[1].as_str());
    if mode.as_deref() == Some("draft") {
        if let Some(p) = explicit_provider
            && p != "mock"
        {
            bail!(
                "--mode draft cannot be combined with --provider {p}; draft runs must use mock provider"
            );
        }
        offline = true;
    }
    let mut provider = explicit_provider.unwrap_or(if offline { "mock" } else { "live" });
    if mode.as_deref() == Some("draft") {
        offline = true;
        provider = "mock";
    }
    if provider != "mock" && provider != "live" {
        bail!("unknown provider: '{provider}'");
    }
    let judge = args.iter().any(|a| a == "--judge");
    if provider == "live" {
        engine_eval::overrides::refuse_openrouter_comparisons(
            &engine_core::LlmConfig::from_env()?,
            |k| std::env::var(k).ok(),
        )?;
    }

    let custom_data = args
        .windows(2)
        .find(|a| a[0] == "--data")
        .map(|a| a[1].clone())
        .or_else(|| std::env::var("EVAL_DATA_PATH").ok());

    let custom_thresholds = args
        .windows(2)
        .find(|a| a[0] == "--thresholds")
        .map(|a| a[1].clone())
        .or_else(|| std::env::var("EVAL_THRESHOLDS_PATH").ok());

    let custom_reports = args
        .windows(2)
        .find(|a| a[0] == "--reports")
        .map(|a| a[1].clone())
        .or_else(|| std::env::var("EVAL_REPORTS_DIR").ok());

    let limit = sample_limit_from_args(&args, std::env::var("EVAL_SAMPLE_LIMIT").ok().as_deref())?;
    let budget = budget_from_args(&args, std::env::var("EVAL_BUDGET_USD").ok().as_deref())?;
    let concurrency =
        concurrency_from_args(&args, std::env::var("EVAL_CONCURRENCY").ok().as_deref())?;
    let studio_summary = args.iter().any(|arg| arg == "--studio-summary");
    if studio_summary
        && provider == "live"
        && !budget.is_some_and(|usd| usd.is_finite() && usd > 0.0)
    {
        bail!("live Studio eval requires a positive and finite USD budget");
    }
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../evals");
    if custom_reports.is_none() {
        let default_reports = root.join("reports");
        let _ = std::fs::remove_file(default_reports.join("latest.json"));
        let _ = std::fs::remove_file(default_reports.join("latest.md"));
    }

    // Check ready pipeline mode with missing credentials or missing revision config
    let is_ready = mode.as_deref() == Some("ready") || allow_missing_secrets;
    if !offline && is_ready {
        let hf_rev_opt = std::env::var("HF_GOLDEN_REVISION")
            .ok()
            .filter(|r| !r.trim().is_empty());
        let needs_hf = custom_data.is_none();
        if needs_hf && hf_rev_opt.is_none() {
            println!(
                "::notice::Live sample evals skipped: HF_GOLDEN_REVISION missing; feature activation stays disabled without fabricating a live pass."
            );
            println!("eval status: missing_config; live promotion disabled");

            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let dataset = std::env::var("HF_GOLDEN_DATASET")
                .unwrap_or_else(|_| "datamonsterr/duolify-golden".into());

            let report = EvalReport {
                timestamp_millis: stamp,
                dataset,
                dataset_revision: "none".to_string(),
                dataset_source: "none".to_string(),
                dataset_verified: false,
                dataset_sha256: String::new(),
                fingerprint: String::new(),
                prompt_revision: std::env::var("PROMPT_REVISION")
                    .unwrap_or_else(|_| "git-head".to_string()),
                provider: "none".to_string(),
                budget_usd: budget,
                total_cost_usd: 0.0,
                budget_exceeded: false,
                status: "missing_config".to_string(),
                live_promoted: false,
                passed: false,
                critical_failure: false,
                dataset_cases: 0,
                preview_output_limit: None,
                retried_cases: 0,
                exempt_skipped: Default::default(),
                exempt_cases: Vec::new(),
                llm_route: None,
                task_reports: std::collections::BTreeMap::new(),
                results: Vec::new(),
            };

            let reports_dir = custom_reports
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| root.join("reports"));
            std::fs::create_dir_all(&reports_dir)?;

            let json_bytes = generate_json_report(&report)?;
            let md_text = generate_markdown_report(&report);

            std::fs::write(reports_dir.join(format!("{stamp}.json")), &json_bytes)?;
            std::fs::write(reports_dir.join(format!("{stamp}.md")), &md_text)?;
            if custom_reports.is_none() {
                let _ = std::fs::write(reports_dir.join("latest.json"), &json_bytes);
                let _ = std::fs::write(reports_dir.join("latest.md"), &md_text);
            }

            // Exit 0 to preserve ci-ok aggregate
            return Ok(());
        }

        // The LLM text provider's key (ADR 0030: ZAI_API_KEY by default, OPENROUTER_API_KEY when
        // LLM_PROVIDER=openrouter) is the only credential a live run needs: the evidence-exempt
        // `transcribe` and `lesson_narration` cases are always skipped in a live run.
        let llm_key_var = engine_core::LlmConfig::from_env()?.provider.key_var();
        let llm_key = std::env::var(llm_key_var).unwrap_or_default();
        let hf_token = std::env::var("HF_TOKEN").unwrap_or_default();
        let has_secrets = !llm_key.trim().is_empty() && (!needs_hf || !hf_token.is_empty());

        if !has_secrets {
            println!(
                "::notice::Live sample evals skipped: credentials unavailable ({llm_key_var}, HF_TOKEN); feature activation stays disabled without fabricating a live pass."
            );
            println!("eval status: missing_secrets; live promotion disabled");

            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            let dataset = std::env::var("HF_GOLDEN_DATASET")
                .unwrap_or_else(|_| "datamonsterr/duolify-golden".into());

            let report = EvalReport {
                timestamp_millis: stamp,
                dataset,
                dataset_revision: "none".to_string(),
                dataset_source: "none".to_string(),
                dataset_verified: false,
                dataset_sha256: String::new(),
                fingerprint: String::new(),
                prompt_revision: std::env::var("PROMPT_REVISION")
                    .unwrap_or_else(|_| "git-head".to_string()),
                provider: "none".to_string(),
                budget_usd: budget,
                total_cost_usd: 0.0,
                budget_exceeded: false,
                status: "missing_secrets".to_string(),
                live_promoted: false,
                passed: false,
                critical_failure: false,
                dataset_cases: 0,
                preview_output_limit: None,
                retried_cases: 0,
                exempt_skipped: Default::default(),
                exempt_cases: Vec::new(),
                llm_route: None,
                task_reports: std::collections::BTreeMap::new(),
                results: Vec::new(),
            };

            let reports_dir = custom_reports
                .as_ref()
                .map(PathBuf::from)
                .unwrap_or_else(|| root.join("reports"));
            std::fs::create_dir_all(&reports_dir)?;

            let json_bytes = generate_json_report(&report)?;
            let md_text = generate_markdown_report(&report);

            std::fs::write(reports_dir.join(format!("{stamp}.json")), &json_bytes)?;
            std::fs::write(reports_dir.join(format!("{stamp}.md")), &md_text)?;
            if custom_reports.is_none() {
                let _ = std::fs::write(reports_dir.join("latest.json"), &json_bytes);
                let _ = std::fs::write(reports_dir.join("latest.md"), &md_text);
            }

            // Exit 0 to preserve ci-ok aggregate
            return Ok(());
        }
    }

    // `--data <file> --revision <rev>` runs a local copy of a pinned revision: its bytes must
    // match the repository digest pin, so the run is as reproducible as an HF download.
    let pinned_revision = args
        .windows(2)
        .find(|a| a[0] == "--revision")
        .map(|a| a[1].clone());
    let pinned_dataset = args
        .windows(2)
        .find(|a| a[0] == "--dataset")
        .map(|a| a[1].clone())
        .unwrap_or_else(|| "datamonsterr/duolify-golden".into());
    let mut dataset_sha256 = String::new();
    let (data, dataset_name, dataset_revision, dataset_source, dataset_verified) =
        if let Some(path) = custom_data.clone() {
            let content = std::fs::read_to_string(&path)
                .with_context(|| format!("failed to read custom data file at {path}"))?;
            if let Some(revision) = &pinned_revision {
                dataset_sha256 =
                    engine_eval::verify_pinned_file(&pinned_dataset, revision, content.as_bytes())?;
                println!("dataset {pinned_dataset}@{revision} verified from {path}");
                (
                    content,
                    pinned_dataset.clone(),
                    revision.clone(),
                    "repo".to_string(),
                    true,
                )
            } else {
                (
                    content,
                    path,
                    "custom".to_string(),
                    "custom".to_string(),
                    false,
                )
            }
        } else if offline {
            let path = root.join("fixtures/golden.sample.jsonl");
            let mut content = std::fs::read_to_string(&path)
                .with_context(|| format!("failed to read sample fixtures at {:?}", path))?;
            let studio = root.join("fixtures/studio-generation.jsonl");
            content.push('\n');
            content.push_str(
                &std::fs::read_to_string(&studio)
                    .with_context(|| format!("failed to read Studio fixtures at {:?}", studio))?,
            );
            (
                content,
                "evals/fixtures/golden.sample.jsonl".to_string(),
                "sample".to_string(),
                "fixture".to_string(),
                false,
            )
        } else {
            let dataset = std::env::var("HF_GOLDEN_DATASET")
                .unwrap_or_else(|_| "datamonsterr/duolify-golden".into());
            let revision = std::env::var("HF_GOLDEN_REVISION")
                .context("HF_GOLDEN_REVISION must be set for live evaluation")?;
            if !is_pinned_commit(&revision) {
                bail!("dataset revision must be a pinned 40-character commit hash: '{revision}'");
            }
            let token = std::env::var("HF_TOKEN").unwrap_or_default();
            let cache_dir = std::env::var("EVAL_CACHE_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| root.join(".cache"));
            let base_url = std::env::var("HF_BASE_URL")
                .unwrap_or_else(|_| "https://huggingface.co".to_string());
            let mirror_url = std::env::var("HF_GOLDEN_MIRROR_URL")
                .or_else(|_| std::env::var("GOLDEN_MIRROR_URL"))
                .ok();

            let fetched = fetch_dataset_with_mirror(
                &base_url,
                mirror_url.as_deref(),
                &dataset,
                &revision,
                &token,
                &cache_dir,
            )
            .await?;
            dataset_sha256 = fetched.checksum.clone();
            (
                fetched.content,
                dataset,
                revision,
                fetched.source,
                fetched.verified,
            )
        };

    let mut cases = Vec::new();
    for line in data.lines().filter(|l| !l.trim().is_empty()) {
        cases.push(serde_json::from_str::<Case>(line)?);
    }

    if cases.is_empty() {
        bail!("golden set is empty");
    }

    // Feature gate verification: canonical tasks must be present in the full dataset
    let mut task_registry = TaskRegistry::default();
    task_registry.register_extension("variants");
    task_registry.register_extension("narration");
    task_registry.register_extension("screening");
    task_registry.register_extension("steering");

    // Only enforce full canonical task presence if evaluating the full standard dataset
    let is_custom_run = (args.iter().any(|a| a == "--data")
        || std::env::var("EVAL_DATA_PATH").is_ok())
        && dataset_source != "repo";
    if !is_custom_run {
        let present_tasks: Vec<String> = cases.iter().map(|c| c.task.clone()).collect();
        let missing = task_registry.missing_required_tasks(&present_tasks);
        if !missing.is_empty() {
            bail!(
                "feature gate failed: missing required cases for canonical tasks: {:?}",
                missing
            );
        }
    }

    let (cases, total) = select_cases(cases, limit);
    println!("selected {} of {total} cases", cases.len());

    if !is_custom_run {
        let selected_tasks: Vec<String> = cases.iter().map(|c| c.task.clone()).collect();
        let missing = task_registry.missing_required_tasks(&selected_tasks);
        if !missing.is_empty() {
            bail!(
                "sampled run violates minimum per-task coverage: missing canonical tasks {:?}",
                missing
            );
        }
    }

    let mut thresholds: Thresholds = if let Some(path) = custom_thresholds {
        let content = std::fs::read_to_string(&path)
            .with_context(|| format!("failed to read custom thresholds file at {path}"))?;
        toml::from_str(&content)?
    } else {
        let content = std::fs::read_to_string(root.join("thresholds.toml"))?;
        toml::from_str(&content)?
    };
    if is_custom_run
        && limit.is_some_and(|n| n > 0 && n < total)
        && cases
            .iter()
            .all(|case| matches!(case.task.as_str(), "studio_build" | "studio_selfcorrect"))
    {
        // A sampled Studio run still scores its cases, but cannot measure full-set gates.
        thresholds.studio = None;
    }

    let prompt_rev = std::env::var("PROMPT_REVISION").unwrap_or_else(|_| "git-head".to_string());

    let mut runner = Runner::new(provider, judge);
    runner.dataset_name = dataset_name;
    runner.dataset_revision = dataset_revision;
    runner.dataset_source = dataset_source;
    runner.dataset_verified = dataset_verified;
    runner.dataset_sha256 = dataset_sha256;
    runner.prompt_revision = prompt_rev;
    runner.budget_usd = budget;
    runner.concurrency = concurrency;
    runner.dataset_cases = Some(total);
    // Owner decision 2026-11-24: live runs re-run each failed case once. Offline stays single-shot.
    runner.retry_failed = provider != "mock";

    let report = runner.run_cases(cases, &thresholds).await?;
    if let Some(line) = report.retry_summary() {
        println!("retry: {line}");
    }

    let reports_dir = custom_reports
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("reports"));
    std::fs::create_dir_all(&reports_dir)?;

    let stamp = report.timestamp_millis;
    let json_bytes = generate_json_report(&report)?;
    let mut md_text = generate_markdown_report(&report);
    let summary = studio_summary
        .then(|| engine_eval::studio_evidence::summary(&report))
        .flatten();
    if let Some(summary) = &summary {
        md_text.push('\n');
        md_text.push_str(summary);
    }

    std::fs::write(reports_dir.join(format!("{stamp}.json")), &json_bytes)?;
    std::fs::write(reports_dir.join(format!("{stamp}.md")), &md_text)?;
    if custom_reports.is_none() {
        let _ = std::fs::write(reports_dir.join("latest.json"), &json_bytes);
        let _ = std::fs::write(reports_dir.join("latest.md"), &md_text);
    }
    if let Some(summary) = summary {
        println!("{summary}");
        if let Some(path) = std::env::var_os("GITHUB_STEP_SUMMARY") {
            OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)?
                .write_all(summary.as_bytes())?;
        }
    }

    // A live run with its LLM key that evaluated no LLM case is no evidence: fail, never skip.
    if provider == "live" && report.results.is_empty() {
        bail!("live eval evaluated zero LLM cases; the run is not evidence");
    }

    // Emit analytics for each evaluated task
    let (posthog_host, posthog_key) = resolve_posthog_config(
        std::env::var("POSTHOG_HOST").ok(),
        std::env::var("POSTHOG_API_KEY")
            .or_else(|_| std::env::var("POSTHOG_KEY"))
            .ok(),
    );
    if posthog_key.is_empty() {
        eprintln!("warning: eval analytics disabled: PostHog API key is empty or unset");
    }

    for (task, tr) in &report.task_reports {
        if let Err(err) = emit_eval_run_completed(
            &posthog_host,
            &posthog_key,
            task,
            tr.score,
            tr.threshold,
            tr.passed,
            &report.dataset_revision,
            &report.dataset_source,
            &report.provider,
            &report.status,
            report.budget_usd,
        )
        .await
        {
            eprintln!("warning: failed to emit eval_run_completed for {task}: {err}");
        }
        println!(
            "task {}: score {:.2} (threshold {:.2}) -> {}",
            task,
            tr.score,
            tr.threshold,
            if tr.passed { "PASS" } else { "FAIL" }
        );
    }

    if report.budget_exceeded {
        if let Err(err) = emit_ai_cost_budget_alert(
            &posthog_host,
            &posthog_key,
            "eval_run",
            report.total_cost_usd,
            budget.unwrap_or_default(),
        )
        .await
        {
            eprintln!("warning: failed to emit ai_cost_budget_alert: {err}");
        }
        eprintln!(
            "eval failed: evaluation budget exceeded (${:.6} >= ${:.6})",
            report.total_cost_usd,
            budget.unwrap_or_default()
        );
        bail!("budget exceeded");
    }

    if report.critical_failure {
        eprintln!("eval failed: deterministic critical check failed");
        bail!("critical check failure");
    }

    if !report.passed {
        eprintln!("eval failed: one or more tasks failed their threshold");
        bail!("score below threshold");
    }

    Ok(())
}

/// `duolify-eval promote <report.json> [out]`: records a live report as the promotion evidence
/// a deployed engine embeds (`evals/promotion/live-report.json`). It refuses any report that
/// fails the promotion gate or that another build produced, and prints the promoted tasks.
fn promote(args: &[String]) -> Result<()> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../evals");
    let input = args
        .get(2)
        .context("usage: duolify-eval promote <report.json> [out.json]")?;
    let out = args
        .get(3)
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("promotion/live-report.json"));
    let content = std::fs::read_to_string(input)
        .with_context(|| format!("failed to read report file at {input}"))?;
    let report: EvalReport = serde_json::from_str(&content)
        .with_context(|| format!("failed to parse eval report at {input}"))?;
    engine_eval::check_promotion_gate(&report)?;
    let current = engine_core::promotion::fingerprint();
    if report.fingerprint != current {
        bail!(
            "promotion refused: report fingerprint {} is not this build ({current}); rerun the live eval on this commit",
            report.fingerprint
        );
    }
    let gate = engine_core::promotion::Gate::from_report(&content, &current);
    let summary = gate
        .summary()
        .map_err(|d| anyhow::anyhow!("promotion refused: {} ({})", d.code(), d.detail()))?;
    std::fs::write(&out, content.as_bytes())?;
    println!(
        "promotion evidence recorded at {}: {}@{} promotes {:?}",
        out.display(),
        summary.dataset,
        summary.dataset_revision,
        summary.passed_tasks
    );
    Ok(())
}

/// `duolify-eval evidence [--require-launch]`: prints whether the embedded evidence is valid for
/// this build and promotes every launch task. Stale, missing or partial evidence is a warning,
/// and with `--require-launch` (ready pipeline) an error that fails the command.
fn evidence_status(args: &[String]) -> Result<()> {
    let strict = args.iter().any(|a| a == "--require-launch");
    match engine_eval::launch_evidence(&engine_core::promotion::Gate::embedded()) {
        Ok(message) => println!("{message}"),
        Err(message) if strict => {
            println!("::error::{message}");
            bail!("promotion evidence does not cover every launch task");
        }
        Err(message) => println!("::warning::{message}"),
    }
    Ok(())
}

const DEFAULT_POSTHOG_HOST: &str = "https://us.i.posthog.com";

/// Empty or whitespace-only values (e.g. unset GitHub secrets) count as unset.
fn resolve_posthog_config(host: Option<String>, key: Option<String>) -> (String, String) {
    let clean = |v: Option<String>| v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    (
        clean(host).unwrap_or_else(|| DEFAULT_POSTHOG_HOST.to_string()),
        clean(key).unwrap_or_default(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use engine_eval::{Case, SYSTEM_OPERATIONAL_UUID, Thresholds, emit_eval_run_completed};
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{method, path},
    };

    fn make_test_cases() -> Vec<Case> {
        ["c", "a", "b"]
            .into_iter()
            .map(|id| Case {
                id: id.into(),
                task: "course_preview".into(),
                input: serde_json::Value::Null,
                rubric: String::new(),
                checks: Vec::new(),
            })
            .collect()
    }

    #[test]
    fn posthog_config_treats_empty_values_as_unset() {
        let (h, k) = resolve_posthog_config(Some("  ".into()), Some("".into()));
        assert_eq!(h, DEFAULT_POSTHOG_HOST);
        assert_eq!(k, "");
        let (h, k) = resolve_posthog_config(Some("".into()), Some(" key ".into()));
        assert_eq!(h, DEFAULT_POSTHOG_HOST);
        assert_eq!(k, "key");
        let (h, _) = resolve_posthog_config(Some(" https://eu.i.posthog.com ".into()), None);
        assert_eq!(h, "https://eu.i.posthog.com");
        let (h, _) = resolve_posthog_config(None, None);
        assert_eq!(h, DEFAULT_POSTHOG_HOST);
    }

    #[test]
    fn budget_and_sample_selection_is_sorted_and_bounded() {
        for limit in [None, Some(0)] {
            let (selected, total) = select_cases(make_test_cases(), limit);
            assert_eq!(total, 3);
            assert_eq!(
                selected.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
                ["a", "b", "c"]
            );
        }
        let (selected, _) = select_cases(make_test_cases(), Some(2));
        assert_eq!(
            selected.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["a", "b"]
        );
        let (selected, _) = select_cases(make_test_cases(), Some(9));
        assert_eq!(
            selected.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["a", "b", "c"]
        );

        // sample_limit_from_args CLI precedence over env
        let args = vec!["bin".into(), "--limit".into(), "5".into()];
        let lim = sample_limit_from_args(&args, Some("10")).unwrap();
        assert_eq!(lim, Some(5));

        let args_no_limit = vec!["bin".into()];
        let lim_env = sample_limit_from_args(&args_no_limit, Some("10")).unwrap();
        assert_eq!(lim_env, Some(10));
    }

    #[test]
    fn threshold_boundaries_respect_task_specific_and_global_thresholds() {
        let toml_str = r#"
minimum_score = 0.75

[tasks]
course_preview = 0.90
lesson_test = 1.00
"#;
        let thresholds: Thresholds = toml::from_str(toml_str).unwrap();
        assert_eq!(thresholds.threshold_for("course_preview"), 0.90);
        assert_eq!(thresholds.threshold_for("preview"), 0.90); // alias check
        assert_eq!(thresholds.threshold_for("lesson_test"), 1.00);
        assert_eq!(thresholds.threshold_for("test"), 1.00); // alias check
        assert_eq!(thresholds.threshold_for("tutor_chat"), 0.75); // fallback
    }

    #[test]
    fn revision_checks_validate_dataset_naming_and_immutability() {
        let valid_dataset = "datamonsterr/duolify-golden";
        assert!(
            valid_dataset
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_/".contains(c))
        );

        let invalid_dataset = "datamonsterr/duolify;rm -rf";
        assert!(
            !invalid_dataset
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_/".contains(c))
        );

        let valid_sha1 = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
        let is_immutable = is_pinned_commit(valid_sha1);
        assert!(is_immutable);

        let branch_rev = "main";
        let is_branch_immutable = is_pinned_commit(branch_rev);
        assert!(!is_branch_immutable);
    }

    #[test]
    fn checksum_verification_computes_sha256_and_detects_mismatch() {
        use engine_eval::compute_sha256;
        let data = b"hello world\n";
        let computed = compute_sha256(data);
        assert_eq!(
            computed,
            "a948904f2f0f479b8f8197694b30184b0d2ed1c1cd2a1ec0fb85d299a192a447"
        );
        let mismatched = "0000000000000000000000000000000000000000000000000000000000000000";
        assert_ne!(computed, mismatched);
    }

    #[tokio::test]
    async fn eval_run_completed_emitter_fixtures_assert_uuid_common_props_and_no_private_text() {
        let mock_server = MockServer::start().await;

        Mock::given(method("POST"))
            .and(path("/batch"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&mock_server)
            .await;

        let sent = emit_eval_run_completed(
            &mock_server.uri(),
            "fake-posthog-key",
            "course_preview",
            1.0,
            1.0,
            true,
            "0123456789abcdef0123456789abcdef01234567",
            "mirror",
            "live",
            "passed",
            Some(5.0),
        )
        .await
        .unwrap();

        assert!(sent);

        let requests = mock_server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 1);
        let req = &requests[0];
        let body: serde_json::Value = serde_json::from_slice(&req.body).unwrap();

        let event = &body["batch"][0];
        assert_eq!(event["distinct_id"], SYSTEM_OPERATIONAL_UUID);
        assert_eq!(event["event"], "eval_run_completed");

        let props = &event["properties"];
        assert_eq!(props["task"], "course_preview");
        assert_eq!(props["score"], 1.0);
        assert_eq!(props["threshold"], 1.0);
        assert_eq!(props["passed"], true);
        assert_eq!(
            props["dataset_revision"],
            "0123456789abcdef0123456789abcdef01234567"
        );
        assert_eq!(props["dataset_source"], "mirror");
        assert_eq!(props["provider"], "live");
        assert_eq!(props["status"], "passed");
        assert_eq!(props["budget_usd"], 5.0);
        assert_eq!(props["source"], "engine");
        assert_eq!(props["platform"], "web");
        assert_eq!(props["app_version"], "development");

        // Assert strictly no private text exists in properties or payload
        let raw = body.to_string();
        assert!(!raw.contains("learner_text"));
        assert!(!raw.contains("prompt"));
        assert!(!raw.contains("completion"));
    }

    #[test]
    fn task_stratified_sample_selection_distributes_across_tasks() {
        let mut cases = Vec::new();
        for task in ["course_preview", "course_outline", "lesson_slides"] {
            for i in 1..=4 {
                cases.push(Case {
                    id: format!("{task}-{i}"),
                    task: task.to_string(),
                    input: serde_json::Value::Null,
                    rubric: String::new(),
                    checks: Vec::new(),
                });
            }
        }
        let (selected, total) = select_cases(cases, Some(6));
        assert_eq!(total, 12);
        assert_eq!(selected.len(), 6);
        let mut by_task = std::collections::HashMap::new();
        for c in &selected {
            *by_task.entry(c.task.clone()).or_insert(0) += 1;
        }
        assert_eq!(by_task.get("course_preview"), Some(&2));
        assert_eq!(by_task.get("course_outline"), Some(&2));
        assert_eq!(by_task.get("lesson_slides"), Some(&2));
    }

    #[test]
    fn promotion_gate_enforces_live_pass_and_rejects_missing_secrets() {
        use engine_eval::is_promotable;
        let report_mock = EvalReport {
            provider: "mock".to_string(),
            passed: true,
            ..Default::default()
        };
        assert!(!is_promotable(&report_mock, "course_preview"));

        let report_missing = EvalReport {
            provider: "live".to_string(),
            status: "missing_secrets".to_string(),
            passed: false,
            ..Default::default()
        };
        assert!(!is_promotable(&report_missing, "course_preview"));
    }

    #[test]
    fn budget_and_mode_argument_parsing() {
        let args = vec!["bin".into(), "--budget".into(), "12.50".into()];
        assert_eq!(budget_from_args(&args, None).unwrap(), Some(12.50));

        let args_env = vec!["bin".into()];
        assert_eq!(
            budget_from_args(&args_env, Some("5.25")).unwrap(),
            Some(5.25)
        );

        let args_ready = vec!["bin".into(), "--ready".into()];
        let (mode, _) = mode_from_args(&args_ready);
        assert_eq!(mode.as_deref(), Some("ready"));

        let args_mode_draft = vec!["bin".into(), "--mode".into(), "draft".into()];
        let (mode_d, _) = mode_from_args(&args_mode_draft);
        assert_eq!(mode_d.as_deref(), Some("draft"));
    }

    #[test]
    fn concurrency_argument_overrides_environment_and_requires_a_positive_integer() {
        let no_args = ["bin".into()];
        assert_eq!(concurrency_from_args(&no_args, None).unwrap().get(), 4);
        assert_eq!(concurrency_from_args(&no_args, Some("3")).unwrap().get(), 3);

        let sequential = ["bin".into(), "--concurrency".into(), "1".into()];
        assert_eq!(
            concurrency_from_args(&sequential, Some("8")).unwrap().get(),
            1
        );
        assert!(concurrency_from_args(&sequential[..2], None).is_err());
        assert!(concurrency_from_args(&no_args, Some("0")).is_err());
        assert!(concurrency_from_args(&no_args, Some("invalid")).is_err());
    }
}

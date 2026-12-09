//! Live re-score of the audit's "Generated" column (lesson-quality-pipeline task 6.4): generate
//! lessons from the golden `lesson_slides` rows on the pinned LLM route, check R1, R3, R9 and R10
//! statically and judge R4 to R8 (and R2 on the `course_outline` rows) with another family.
//! A sampling report, not promotion evidence.
use crate::cli::check_flags;
use crate::judge_live::Judge;
use crate::runner::PriceTable;
use anyhow::{Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::PathBuf;

#[derive(Debug, Default, Serialize)]
pub struct Tally {
    pub passed: usize,
    pub total: usize,
}

impl Tally {
    pub fn rate(&self) -> f64 {
        if self.total == 0 {
            0.0
        } else {
            self.passed as f64 / self.total as f64
        }
    }
    /// The audit scale: 2 when at least 90 % pass, 1 from 50 %, else 0.
    pub fn audit_score(&self) -> u8 {
        match self.rate() {
            r if r >= 0.9 => 2,
            r if r >= 0.5 => 1,
            _ => 0,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Report {
    pub dataset_revision: String,
    pub dataset_sha256: String,
    pub generator: String,
    pub judge: String,
    /// Why no judge ran: R2 and R4 to R8 are then not scored and keep the audit's inferred value.
    pub judge_blocker: Option<String>,
    pub lessons: usize,
    pub delivered: usize,
    pub outlines: usize,
    pub cost_usd: f64,
    pub judge_cost_usd: f64,
    pub partial: bool,
    pub error: Option<String>,
    pub criteria: BTreeMap<String, Tally>,
}

fn write_report(out: &std::path::Path, report: &Report) -> Result<()> {
    std::fs::create_dir_all(out)?;
    std::fs::write(out.join("report.json"), serde_json::to_vec_pretty(report)?)?;
    std::fs::write(out.join("report.md"), markdown(report))?;
    Ok(())
}

fn record_lesson_checks(criteria: &mut BTreeMap<String, Tally>, input: &Value, lesson: &Value) {
    for (criterion, passed) in crate::rubric::static_checks(input, lesson) {
        let tally = criteria.entry(criterion).or_default();
        tally.total += 1;
        tally.passed += usize::from(passed);
    }
}

fn record(criteria: &mut BTreeMap<String, Tally>, criterion: &str, passed: bool) {
    let tally = criteria.entry(criterion.into()).or_default();
    tally.total += 1;
    tally.passed += usize::from(passed);
}

fn outline_judge_input(input: &Value, generated: Value) -> Value {
    let mut judged = input.clone();
    judged["outline"] = generated;
    judged
}

pub fn markdown(report: &Report) -> String {
    let judged = match &report.judge_blocker {
        None => format!("judge `{}`", report.judge),
        Some(why) => format!("no judge ran ({why}), so R2 and R4 to R8 are not scored"),
    };
    let mut out = format!(
        "# Lesson quality sample\n\nGenerator `{}`, {judged}, dataset revision `{}` (sha256 `{}`). {} lesson rows ({} delivered) and {} outline rows. Generation cost {:.4} USD, judge cost {:.4} USD. Audit score: 2 when at least 90 % pass, 1 from 50 %, else 0.\n\n| Criterion | Kind | Passed | Cases | Rate | Audit score |\n|---|---|---|---|---|---|\n",
        report.generator,
        report.dataset_revision,
        report.dataset_sha256,
        report.lessons,
        report.delivered,
        report.outlines,
        report.cost_usd,
        report.judge_cost_usd
    );
    if report.partial {
        out.push_str(&format!(
            "\n**Partial report:** {}\n",
            report.error.as_deref().unwrap_or("evaluation stopped")
        ));
    }
    for (criterion, tally) in &report.criteria {
        let kind = if crate::rubric::JUDGED.contains(&criterion.as_str()) {
            "judge"
        } else {
            "static"
        };
        out.push_str(&format!(
            "| {criterion} | {kind} | {} | {} | {:.2} | {} |\n",
            tally.passed,
            tally.total,
            tally.rate(),
            tally.audit_score()
        ));
    }
    out
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.windows(2).find(|a| a[0] == name).map(|a| a[1].clone())
}

/// `duolify-eval quality-sample --data <golden.jsonl> --revision <sha> --out <dir> [--limit N]`
const USAGE: &str = "usage: duolify-eval quality-sample --data <golden.jsonl> --revision <sha> --out <dir> [--limit N]";

pub async fn run(args: &[String]) -> Result<()> {
    if check_flags(args, &["--data", "--out", "--revision", "--limit"], USAGE)? {
        println!("{USAGE}");
        return Ok(());
    }
    let data = PathBuf::from(arg(args, "--data").context("--data <golden.jsonl> required")?);
    let out = PathBuf::from(arg(args, "--out").context("--out <dir> required")?);
    let revision = arg(args, "--revision").context("--revision <sha> required")?;
    let limit: usize = arg(args, "--limit").map_or(Ok(usize::MAX), |l| l.parse())?;
    let bytes = std::fs::read(&data)?;
    let sha256 =
        crate::runner::verify_pinned_file("datamonsterr/duolify-golden", &revision, &bytes)?;
    let cases: Vec<Value> = String::from_utf8(bytes)?
        .lines()
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .collect();
    let pick = |task: &str| -> Vec<&Value> {
        cases
            .iter()
            .filter(|c| c["task"] == task)
            .take(limit)
            .collect()
    };
    let cfg = engine_core::LlmConfig::from_env()?;
    let generator = cfg.model.clone().unwrap_or_default();
    let (judge, judge_blocker) = match Judge::from_env(&generator) {
        Ok(judge) => match judge.probe().await {
            Ok(()) => (Some(judge), None),
            Err(err) => (
                None,
                Some(
                    format!("{err:#}")
                        .lines()
                        .next()
                        .unwrap_or_default()
                        .chars()
                        .take(200)
                        .collect(),
                ),
            ),
        },
        Err(err) => (
            None,
            Some(
                format!("{err:#}")
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .chars()
                    .take(200)
                    .collect(),
            ),
        ),
    };
    let router = engine_providers::eval_router(&cfg)?;
    let prices = PriceTable::load();
    let mut report = Report {
        dataset_revision: revision,
        dataset_sha256: sha256,
        generator,
        judge: judge.as_ref().map(|j| j.model.clone()).unwrap_or_default(),
        judge_blocker,
        lessons: 0,
        delivered: 0,
        outlines: 0,
        cost_usd: 0.0,
        judge_cost_usd: 0.0,
        partial: false,
        error: None,
        criteria: BTreeMap::new(),
    };
    let mut cost = 0.0;
    let mut judge_cost = 0.0;
    let (mut lessons, mut delivered, mut outlines) = (0, 0, 0);
    for case in pick("lesson_slides") {
        lessons += 1;
        let run = match crate::live::evaluate("lesson_slides", &case["input"], &router, None).await
        {
            Ok(run) => run,
            Err(err) => {
                return Err(write_partial(
                    &out,
                    &mut report,
                    (lessons, delivered, outlines, cost, judge_cost),
                    &err,
                )?);
            }
        };
        cost += run
            .attempts
            .iter()
            .map(|a| prices.attempt_cost_usd(a))
            .sum::<f64>();
        let Some(completion) = run.completion else {
            continue;
        };
        let Ok(lesson) = serde_json::from_str::<Value>(&completion.text) else {
            continue;
        };
        delivered += 1;
        record_lesson_checks(&mut report.criteria, &case["input"], &lesson);
        let has_history = case["input"]["history"]
            .as_array()
            .is_some_and(|h| !h.is_empty());
        for criterion in crate::rubric::JUDGED[1..]
            .iter()
            .filter(|_| judge.is_some())
        {
            if *criterion == "R8" && !has_history {
                continue;
            }
            let judge = judge.as_ref().expect("filtered on a judge");
            let prompt = crate::rubric::prompt(criterion, &case["input"], &completion.text);
            let verdict = match judge.verdict(&prompt, &completion.text, &prices).await {
                Ok(verdict) => verdict,
                Err(err) => {
                    return Err(write_partial(
                        &out,
                        &mut report,
                        (lessons, delivered, outlines, cost, judge_cost),
                        &err,
                    )?);
                }
            };
            judge_cost += verdict.cost_usd;
            record(&mut report.criteria, criterion, verdict.passed);
        }
        println!(
            "{}: delivered, {} slides ({})",
            case["id"].as_str().unwrap_or("?"),
            lesson["slides"].as_array().map_or(0, Vec::len),
            case["input"]["lesson_length"].as_str().unwrap_or("default")
        );
    }
    if let Some(judge) = &judge {
        for case in pick("course_outline") {
            let run = match crate::live::evaluate("course_outline", &case["input"], &router, None)
                .await
            {
                Ok(run) => run,
                Err(err) => {
                    return Err(write_partial(
                        &out,
                        &mut report,
                        (lessons, delivered, outlines, cost, judge_cost),
                        &err,
                    )?);
                }
            };
            cost += run
                .attempts
                .iter()
                .map(|a| prices.attempt_cost_usd(a))
                .sum::<f64>();
            let Some(completion) = run.completion else {
                continue;
            };
            let text = completion.text;
            let Ok(generated_outline) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            outlines += 1;
            let judge_input = outline_judge_input(&case["input"], generated_outline);
            let prompt = crate::rubric::prompt("R2", &judge_input, &text);
            let verdict = match judge.verdict(&prompt, &text, &prices).await {
                Ok(verdict) => verdict,
                Err(err) => {
                    return Err(write_partial(
                        &out,
                        &mut report,
                        (lessons, delivered, outlines, cost, judge_cost),
                        &err,
                    )?);
                }
            };
            judge_cost += verdict.cost_usd;
            record(&mut report.criteria, "R2", verdict.passed);
        }
    }
    report.lessons = lessons;
    report.delivered = delivered;
    report.outlines = outlines;
    report.cost_usd = cost;
    report.judge_cost_usd = judge_cost;
    write_report(&out, &report)?;
    println!("{}", markdown(&report));
    Ok(())
}

fn write_partial(
    out: &std::path::Path,
    report: &mut Report,
    progress: (usize, usize, usize, f64, f64),
    err: &anyhow::Error,
) -> Result<anyhow::Error> {
    (
        report.lessons,
        report.delivered,
        report.outlines,
        report.cost_usd,
        report.judge_cost_usd,
    ) = progress;
    report.partial = true;
    report.error = Some(
        format!("{err:#}")
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(200)
            .collect(),
    );
    write_report(out, report)?;
    Ok(anyhow::anyhow!(
        "{} (partial report written to {})",
        report.error.as_deref().unwrap_or("evaluation failed"),
        out.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_scores_follow_the_pass_rate() {
        let tally = |passed, total| Tally { passed, total };
        assert_eq!(tally(9, 10).audit_score(), 2);
        assert_eq!(tally(5, 10).audit_score(), 1);
        assert_eq!(tally(4, 10).audit_score(), 0);
        assert_eq!(tally(0, 0).audit_score(), 0);
    }

    #[test]
    fn r2_judge_context_uses_the_generated_outline() {
        let input = serde_json::json!({"outline":[{"title":"authored"}],"brief":{}});
        let generated = serde_json::json!([{"title":"generated"}]);
        let judged = outline_judge_input(&input, generated);
        assert_eq!(judged["outline"][0]["title"], "generated");
        assert_eq!(input["outline"][0]["title"], "authored");
    }

    #[test]
    fn authored_outline_r1_does_not_change_generated_lesson_r1() {
        let input = serde_json::json!({"lesson_length":"short"});
        let failing_lesson = serde_json::json!({"slides": []});
        let authored_outline =
            serde_json::json!({"outline": [{"title":"A valid authored lesson"}]});
        let mut criteria = BTreeMap::new();
        record_lesson_checks(&mut criteria, &input, &failing_lesson);
        let generated_r1 = criteria.get("R1").unwrap();
        let before = (generated_r1.passed, generated_r1.total);
        let _authored_outline_r1 =
            crate::rubric::outline_checks(&authored_outline, &authored_outline["outline"]);
        assert_eq!((generated_r1.passed, generated_r1.total), before);
        assert_eq!(before, (0, 1));
    }

    #[test]
    fn the_report_lists_each_criterion_with_its_kind() {
        let mut criteria = BTreeMap::new();
        criteria.insert(
            "R4".to_string(),
            Tally {
                passed: 3,
                total: 4,
            },
        );
        criteria.insert(
            "R9".to_string(),
            Tally {
                passed: 4,
                total: 4,
            },
        );
        let md = markdown(&Report {
            dataset_revision: "r".into(),
            dataset_sha256: "s".into(),
            generator: "glm-5.3-flash".into(),
            judge: "claude-haiku-5-5".into(),
            judge_blocker: None,
            lessons: 4,
            delivered: 4,
            outlines: 0,
            cost_usd: 0.01,
            judge_cost_usd: 0.002,
            partial: false,
            error: None,
            criteria,
        });
        assert!(md.contains("| R4 | judge | 3 | 4 | 0.75 | 1 |"));
        assert!(md.contains("| R9 | static | 4 | 4 | 1.00 | 2 |"));
    }
}

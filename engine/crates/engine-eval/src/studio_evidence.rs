use std::{collections::BTreeMap, fmt::Write as _, fs, path::Path};

use anyhow::{Context, Result, bail, ensure};
use engine_studio::{CourseDocument, Registry, compile_with_asset_origin};
use serde_json::{Value, json};

use crate::{Case, EvalReport, runner::PriceTable, studio};

const USAGE: &str = "usage: duolify-eval studio-sample [--report <report.json>] --out <dir> [--count 1..3] [--asset-origin <url>]";
const FIXTURES: &str = include_str!("../../../../evals/fixtures/studio-generation.jsonl");

pub fn summary(report: &EvalReport) -> Option<String> {
    let rows = studio_rows(report);
    let lessons: Vec<_> = rows
        .iter()
        .flat_map(|(case, row)| {
            row["lessons"]
                .as_array()
                .into_iter()
                .flatten()
                .map(move |lesson| (case.task.as_str(), lesson))
        })
        .collect();
    if lessons.is_empty() {
        return None;
    }

    let mut md = format!(
        "## Studio eval\n\nStatus `{}` · {} cases · {} Lessons\n\n| Check | Pass rate |\n| --- | --- |\n",
        report.status,
        rows.len(),
        lessons.len()
    );
    for (label, field) in [
        ("Valid first pass", "schema_valid_first_pass"),
        (
            "Valid after self-correction",
            "schema_valid_after_self_correct",
        ),
        ("Interaction pacing", "interaction_pacing"),
        ("Dialogue", "dialogue"),
        ("Callback", "callback"),
        ("Cast roles", "cast_roles"),
        ("Player render check", "render_check"),
    ] {
        let scores: Vec<_> = lessons
            .iter()
            .filter(|(task, _)| field != "schema_valid_first_pass" || *task == "studio_build")
            .filter_map(|(_, lesson)| lesson[field].as_bool())
            .collect();
        let passed = scores.iter().filter(|&&passed| passed).count();
        let rate = if scores.is_empty() {
            "—".into()
        } else {
            format!(
                "{:.1}% ({passed}/{})",
                100.0 * passed as f64 / scores.len() as f64,
                scores.len()
            )
        };
        writeln!(md, "| {label} | {rate} |").unwrap();
    }
    let render_skips: std::collections::BTreeSet<_> = lessons
        .iter()
        .filter_map(|(_, lesson)| lesson["render_check_note"].as_str())
        .collect();
    for note in render_skips {
        writeln!(md, "\nPlayer render check · {note}.").unwrap();
    }
    let percentile = |mut values: Vec<u64>, percentile: usize| {
        values.sort_unstable();
        let rank = (values.len() * percentile).div_ceil(100);
        rank.checked_sub(1)
            .map_or_else(|| "—".into(), |i| values[i].to_string())
    };
    let metric = |field: &str, rank| {
        percentile(
            lessons
                .iter()
                .filter_map(|(_, lesson)| lesson[field].as_u64())
                .collect(),
            rank,
        )
    };
    let turn_times: Vec<_> = lessons
        .iter()
        .flat_map(|(_, lesson)| lesson["model_turn_ms"].as_array().into_iter().flatten())
        .filter_map(Value::as_u64)
        .collect();
    write!(
        md,
        "\n| Metric | Value |\n| --- | --- |\n| Input tokens per Lesson p50 | {} |\n| Input tokens per Lesson p95 | {} |\n| Model turns per Lesson p95 | {} |\n| Tool calls p95 | {} |\n| Cost per Lesson (mean, including retries) | ${:.6} |\n| Lesson latency p50 (ms) | {} |\n| Model turn latency p50 (ms) | {} |\n| Model turn latency p95 (ms) | {} |\n\n",
        metric("input_tokens", 50),
        metric("input_tokens", 95),
        metric("model_turns", 95),
        metric("tool_calls", 95),
        report.total_cost_usd / lessons.len() as f64,
        metric("duration_ms", 50),
        percentile(turn_times.clone(), 50),
        percentile(turn_times, 95),
    ).unwrap();
    let mut stops = BTreeMap::<_, (usize, usize)>::new();
    for (_, lesson) in &lessons {
        if let Some(reason) = lesson["stop_reason"].as_str() {
            let (model_built, fallback) = stops.entry(reason).or_default();
            if lesson["fallback"] == true {
                *fallback += 1;
            } else {
                *model_built += 1;
            }
        }
    }
    if !stops.is_empty() {
        md.push_str("| Stop reason | Model-built | Fallback |\n| --- | --- | --- |\n");
        for (reason, (model_built, fallback)) in stops {
            writeln!(md, "| `{reason}` | {model_built} | {fallback} |").unwrap();
        }
        md.push('\n');
    }
    md.push_str("First-pass validity uses build cases. Callback coverage starts in Lesson 2. Fallback Lessons fail the model quality checks.\n");
    Some(md)
}

fn studio_rows(report: &EvalReport) -> Vec<(&crate::CaseResult, Value)> {
    report
        .results
        .iter()
        .filter(|case| studio::TASKS.contains(&case.task.as_str()))
        .filter_map(|case| Some((case, serde_json::from_str(&case.output).ok()?)))
        .collect()
}

pub async fn samples(args: &[String]) -> Result<()> {
    let mut report = None;
    let mut output = None;
    let mut count = 1;
    let mut origin = "http://127.0.0.1:8000";
    let mut args = args.iter().map(String::as_str);
    while let Some(flag) = args.next() {
        let value = args.next().context(USAGE)?;
        match flag {
            "--report" => report = Some(Path::new(value)),
            "--out" => output = Some(Path::new(value)),
            "--count" => count = value.parse::<usize>().context(USAGE)?,
            "--asset-origin" => origin = value,
            _ => bail!("{USAGE}"),
        }
    }
    ensure!((1..=3).contains(&count), "{USAGE}");
    let output = output.context(USAGE)?;
    let mut selected = Vec::new();
    if let Some(report) = report {
        let report: EvalReport = serde_json::from_slice(
            &fs::read(report).with_context(|| format!("Read {}", report.display()))?,
        )?;
        let mut rows = studio_rows(&report);
        rows.sort_by_key(|(case, _)| case.task != "studio_build");
        for (case, row) in rows {
            collect_lessons(&mut selected, count, &case.id, &report.provider, row)?;
            if selected.len() == count {
                break;
            }
        }
        ensure!(
            !selected.is_empty(),
            "The report contains no compiled Studio Lessons"
        );
    }

    if selected.len() < count {
        let router = engine_providers::router("mock")?;
        for line in FIXTURES.lines().filter(|line| !line.trim().is_empty()) {
            let case: Case = serde_json::from_str(line)?;
            let run =
                studio::evaluate(&case.task, &case.input, &router, false, &PriceTable::load())
                    .await?;
            collect_lessons(
                &mut selected,
                count,
                &case.id,
                "stub",
                serde_json::from_str(&run.text)?,
            )?;
            if selected.len() == count {
                break;
            }
        }
    }
    ensure!(
        selected.len() == count,
        "Could not find {count} Studio sample Lessons"
    );

    for (index, (document, provenance)) in selected.into_iter().enumerate() {
        let folder = if count == 1 {
            output.to_path_buf()
        } else {
            output.join(format!("{:02}", index + 1))
        };
        write_sample(&document, &provenance, &folder, origin)?;
        println!("Sample {} written to {}", index + 1, folder.display());
    }
    Ok(())
}

fn collect_lessons(
    selected: &mut Vec<(CourseDocument, Value)>,
    count: usize,
    case_id: &str,
    provider: &str,
    row: Value,
) -> Result<()> {
    let Some(document) = row.get("document") else {
        return Ok(());
    };
    let document: CourseDocument = serde_json::from_value(document.clone())?;
    for (index, lesson) in document
        .lessons
        .iter()
        .enumerate()
        .filter(|(index, _)| row["lessons"][*index]["compiled"] == true)
        .take(count - selected.len())
    {
        let mut sample = document.clone();
        sample.lessons = vec![lesson.clone()];
        sample.style_locks = vec![engine_studio::StyleLockEntry {
            from_lesson: 1,
            lock: document
                .effective_lock(index as u32 + 1)
                .context("Studio sample style lock")?
                .clone(),
        }];
        let provenance = json!({
            "provider":provider, "case_id":case_id, "lesson_id":lesson.id,
            "fallback":row["lessons"][index]["fallback"],
        });
        selected.push((sample, provenance));
    }
    Ok(())
}

fn write_sample(
    document: &CourseDocument,
    provenance: &Value,
    output: &Path,
    origin: &str,
) -> Result<()> {
    let mut bundle = compile_with_asset_origin(&json!(document), Registry::bundled()?, origin)
        .map_err(|failure| {
            anyhow::anyhow!("Studio sample compilation failed: {}", json!(failure))
        })?;
    let manifest: Value =
        serde_json::from_slice(&bundle.files[&bundle.report.lessons[0].manifest_key])?;
    let mut index = String::from(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Studio Lesson</title><ol>",
    );
    for (i, slide) in manifest["slides"]
        .as_array()
        .context("Studio sample Slides")?
        .iter()
        .enumerate()
    {
        let hash = slide["html_sha256"]
            .as_str()
            .context("Studio sample Slide hash")?;
        write!(
            index,
            "<li><a href=\"lessons/studio/html/{hash}.html\">Slide {}</a></li>",
            i + 1
        )?;
    }
    index.push_str("</ol></html>\n");
    bundle.files.insert("index.html".into(), index.into_bytes());
    bundle
        .files
        .insert("sample.json".into(), serde_json::to_vec_pretty(provenance)?);
    bundle.write_to(output)
}

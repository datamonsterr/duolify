//! ai-reliability delta "Lesson quality golden rows" (lesson-quality-pipeline task 6.4).
use serde_json::Value;
use std::collections::BTreeSet;

const GOLDEN: &str = include_str!("../../../../evals/datasets/duolify-golden/golden.jsonl");
const PINS: &str = include_str!("../../../../evals/pinned-datasets.toml");
/// The 199-case revision these rows extend, and the digest of its exact bytes.
const BASE_ROWS: usize = 246;
const BASE_SHA: &str = "5c5a16308b82dfdee0b35287c629e60785217c001a5457f45f83e15cafe5b2e3";

fn rows() -> Vec<Value> {
    GOLDEN
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect()
}

fn digest(text: &str) -> String {
    engine_eval::compute_sha256(text.as_bytes())
}

#[test]
fn earlier_rows_stay_byte_identical() {
    let prefix: String = GOLDEN.split_inclusive('\n').take(BASE_ROWS).collect();
    assert_eq!(digest(&prefix), BASE_SHA);
}

#[test]
fn the_new_revision_is_pinned_to_the_exact_golden_bytes() {
    let pins: toml::Table = toml::from_str(PINS).unwrap();
    let pinned = pins["datamonsterr/duolify-golden"].as_table().unwrap();
    assert!(
        pinned
            .values()
            .any(|v| v.as_str() == Some(digest(GOLDEN).as_str())),
        "pinned-datasets.toml has no digest for the committed golden.jsonl"
    );
}

#[test]
fn lq6_revision_pin_matches_the_exact_committed_dataset() {
    let pins: toml::Table = toml::from_str(PINS).unwrap();
    let digest = pins["datamonsterr/duolify-golden"].as_table().unwrap()
        ["feaa2173b5e4f735dd3cf9256ff2cbf38bb52d48"]
        .as_str().unwrap();
    assert_eq!(digest, engine_eval::compute_sha256(GOLDEN.as_bytes()));
}

#[test]
fn lesson_rows_cover_domains_lengths_locales_plans_and_history() {
    let lessons: Vec<_> = rows()
        .into_iter()
        .filter(|r| r["task"] == "lesson_slides")
        .collect();
    assert!(lessons.len() >= 30, "{} lesson_slides rows", lessons.len());
    let quality: Vec<_> = lessons
        .iter()
        .filter(|r| {
            r["id"]
                .as_str()
                .unwrap()
                .starts_with("live-lesson-quality-")
        })
        .collect();
    let lengths: BTreeSet<_> = quality
        .iter()
        .filter_map(|r| r["input"]["lesson_length"].as_str())
        .collect();
    assert_eq!(lengths, BTreeSet::from(["short", "medium", "long"]));
    let locales: BTreeSet<_> = lessons
        .iter()
        .filter_map(|r| r["input"]["learner"]["locale"].as_str())
        .filter(|l| *l != "en")
        .collect();
    assert!(locales.len() >= 3, "non-English locales: {locales:?}");
    assert!(
        quality
            .iter()
            .any(|r| r["input"]["lesson"]["plan"].is_object())
    );
    assert!(
        quality
            .iter()
            .any(|r| r["input"]["lesson"]["plan"].is_null())
    );
    assert!(quality.iter().any(|r| {
        r["input"]["history"]
            .as_array()
            .is_some_and(|h| !h.is_empty())
    }));
    assert!(quality.iter().any(|r| r["input"]["history"].is_null()));
    // Each length row has a critical slide_count check: the length's target plus or minus one.
    for row in &quality {
        let want: usize = match row["input"]["lesson_length"].as_str().unwrap() {
            "short" => 3,
            "medium" => 5,
            _ => 8,
        };
        let check = row["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| {
                c["value"]
                    .as_str()
                    .is_some_and(|v| v.contains("slide_count"))
            })
            .unwrap_or_else(|| panic!("{} has no slide_count check", row["id"]));
        assert_eq!(check["critical"], true);
        assert_eq!(check["kind"], "regex");
        let re = regex::Regex::new(check["value"].as_str().unwrap()).unwrap();
        for n in want - 1..=want + 1 {
            assert!(
                re.is_match(&format!("{{\"slide_count\":{n},\"x\":1}}")),
                "{} {n}",
                row["id"]
            );
        }
        for n in [want - 2, want + 2] {
            assert!(
                !re.is_match(&format!("{{\"slide_count\":{n},\"x\":1}}")),
                "{} {n}",
                row["id"]
            );
        }
    }
}

#[test]
fn planner_rows_are_confirmed_outlines_with_ids_and_a_brief() {
    let plans: Vec<_> = rows()
        .into_iter()
        .filter(|r| r["task"] == "course_outline")
        .collect();
    assert!(plans.len() >= 10, "{} course_outline rows", plans.len());
    let mut ids = BTreeSet::new();
    for row in &plans {
        assert!(
            ids.insert(row["id"].as_str().unwrap().to_owned()),
            "duplicate id"
        );
        let lessons: usize = row["input"]["outline"]
            .as_array()
            .unwrap()
            .iter()
            .map(|u| u["lessons"].as_array().unwrap().len())
            .sum();
        assert!(lessons >= 2, "{}", row["id"]);
        assert!(row["input"]["brief"]["topic"].is_string());
        assert!(row["input"]["profile"]["locale"].is_string());
    }
}

#[test]
fn every_row_id_is_unique() {
    let all = rows();
    let ids: BTreeSet<_> = all.iter().map(|r| r["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), all.len());
}

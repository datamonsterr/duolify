//! E10-06 live promotion gate for a deployed engine.
//!
//! A model-backed feature runs on a live (non-fixture) route only when the committed live eval
//! report (`evals/promotion/live-report.json`) passes the promotion rule for its task: a live
//! run on a pinned, digest-verified Golden set revision, no critical failure, inside budget,
//! every canonical task passing, and the feature's own task passing with at least one case.
//! The report also carries the fingerprint of what it evaluated (route config, thresholds and
//! the prompt/validator/provider sources). Any change to those makes the evidence stale and the
//! feature fails closed until a new live run is recorded. No environment variable can enable a
//! feature: evidence is embedded at build time.
//!
//! The run must also be pinned to the configured LLM route (`LlmConfig`: `LLM_PROVIDER`,
//! `LLM_BASE_URL`, `LLM_MODEL`) and record the provider, endpoint and served model of every
//! attempt, as many as the case reports; one attempt served by another provider, endpoint or
//! model, one without provenance, or a count that disagrees rejects the evidence. The report must
//! be internally consistent too (`verify_report`): each case's pass/fail matches its final gate
//! attempt's outcome, and the aggregates (case count, per-task totals and passes, critical
//! failures, retries, promoted tasks) equal what the per-case records sum to.
//!
//! Coverage is complete and unique: every case id of the pinned golden revision (`pinned_cases`,
//! the digest-verified golden copy embedded at build time) appears exactly once, as a case result
//! or, for an evidence-exempt task, as a recorded skip (`exempt_cases`). A duplicate, missing or
//! unknown id, or a revision without an embedded golden copy, rejects the evidence.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// The committed evidence, embedded at build time. `{}`-like placeholders mean "no evidence".
pub const EVIDENCE: &str = include_str!("../../../../../evals/promotion/live-report.json");
const PINS: &str = include_str!("../../../../../evals/pinned-datasets.toml");
/// The reviewed golden copy (`evals/datasets/duolify-golden/golden.jsonl`).
const GOLDEN: &str = include_str!("../../../../../evals/datasets/duolify-golden/golden.jsonl");

/// Golden copies embedded at build time, keyed by dataset and the pinned revision they are.
/// A report covers exactly the case ids of its revision's copy; a revision without one cannot
/// promote. Update the revision when the golden copy is re-pinned.
const PINNED_GOLDEN: &[(&str, &str, &str)] = &[(
    "datamonsterr/duolify-golden",
    "feaa2173b5e4f735dd3cf9256ff2cbf38bb52d48",
    GOLDEN,
)];

/// One case of a pinned golden revision.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct PinnedCase {
    pub id: String,
    pub task: String,
}

/// The cases of `dataset` at `revision`, in golden order, when this build embeds that
/// revision's golden copy and its bytes match the repository digest pin; `None` otherwise.
pub fn pinned_cases(dataset: &str, revision: &str) -> Option<Vec<PinnedCase>> {
    let (_, _, body) = PINNED_GOLDEN
        .iter()
        .find(|(d, r, _)| *d == dataset && *r == revision)?;
    let pins: HashMap<String, HashMap<String, String>> = toml::from_str(PINS).ok()?;
    let digest = ring::digest::digest(&ring::digest::SHA256, body.as_bytes());
    if !pins
        .get(dataset)?
        .get(revision)?
        .eq_ignore_ascii_case(&hex(digest.as_ref()))
    {
        return None;
    }
    body.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).ok())
        .collect()
}

/// An evidence-exempt case a live run skipped (`EVIDENCE_EXEMPT_TASKS`), recorded by id so the
/// report still covers every pinned case.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExemptCase {
    pub id: String,
    pub task: String,
}

/// Tasks the eval gate requires in every promotable run (engine-eval `CANONICAL_TASKS`).
pub const CANONICAL_TASKS: [&str; 6] = [
    "course_preview",
    "course_outline",
    "lesson_slides",
    "lesson_test",
    "tutor_chat",
    "note_enrich",
];

/// Every launch AI feature's task: the engine-server `GATED` tasks plus `lesson_narration`.
/// The ready pipeline fails when committed evidence does not promote all of them
/// (`duolify-eval evidence --require-launch`); engine-server tests keep the lists in step.
pub const LAUNCH_TASKS: [&str; 20] = [
    "course_preview",
    "course_outline",
    "lesson_slides",
    "lesson_interactions",
    "lesson_test",
    "tutor_chat",
    "note_enrich",
    "setup_chat",
    "course_brief_chat",
    "outline_chat_change",
    "outline_replan",
    "steer_screen",
    "character_screen",
    "course_screen",
    "screen_review",
    "character_create",
    "character_spec",
    "lesson_narration",
    "transcribe",
    "free_text_grade",
];

/// Launch tasks that are not LLM text tasks (ADR 0030): `transcribe` (OpenRouter ASR) and
/// `lesson_narration` (ElevenLabs TTS) did not change when the text tasks moved to Z.ai. Every
/// live eval skips their cases, whatever credentials are set (no ASR or TTS call in an eval run),
/// declaring them in `exempt_skipped`; they then stay open on the run's LLM evidence alone, as
/// they ran on the last evidence that evaluated them. A report that evaluates one still needs it
/// to pass.
pub const EVIDENCE_EXEMPT_TASKS: [&str; 2] = ["lesson_narration", "transcribe"];

/// Provider, endpoint and served model of one provider attempt, recorded per case by a live
/// eval run.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Provenance {
    pub provider: String,
    pub model: String,
    /// API root the attempt called (`LlmConfig::base_url`); empty when unknown.
    #[serde(default)]
    pub base_url: String,
}

/// The LLM route a promotable run is pinned to: the configured provider and the text models it
/// may call (`LLM_MODEL`, default `glm-5.3-flash` on Z.ai, is one model; OpenRouter without it
/// keeps the `models.toml` primaries and never a fallback-only model).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LlmRoute {
    pub provider: String,
    pub models: Vec<String>,
    /// API root (`LLM_BASE_URL`); empty in reports that predate it, which never match.
    #[serde(default)]
    pub base_url: String,
}

impl LlmRoute {
    pub fn configured(cfg: &crate::LlmConfig) -> anyhow::Result<Self> {
        let models: BTreeSet<String> = crate::Models::embedded()?
            .with_llm(cfg)
            .tasks
            .into_values()
            .filter(|m| m.endpoint.is_none())
            .map(|m| m.model)
            .collect();
        Ok(Self {
            provider: cfg.provider.name().into(),
            models: models.into_iter().collect(),
            base_url: cfg.base_url.clone(),
        })
    }

    /// The route of this process's `LlmConfig::from_env()`.
    pub fn from_env() -> anyhow::Result<Self> {
        Self::configured(&crate::LlmConfig::from_env()?)
    }

    pub fn allows(&self, a: &Provenance) -> bool {
        a.provider == self.provider && a.base_url == self.base_url && self.models.contains(&a.model)
    }
}

impl std::fmt::Display for LlmRoute {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{}/{} at {}",
            self.provider,
            self.models.join("|"),
            self.base_url
        )
    }
}

/// Gate attempt outcomes a case may record (`AttemptRecord::outcome` in engine-eval).
pub const ATTEMPT_OUTCOMES: [&str; 3] = ["passed", "failed", "critical_failed"];

/// One evaluated case as the consistency rule reads it.
pub struct CaseRecord<'a> {
    pub id: &'a str,
    pub task: &'a str,
    pub passed: bool,
    pub critical_failed: bool,
    /// True when the case failed first and passed on its one gate retry.
    pub retried: bool,
    /// Outcome of each gate attempt, in order (`ATTEMPT_OUTCOMES`): one, or two after a retry.
    pub outcomes: Vec<&'a str>,
    /// `None` when the report predates per-attempt provenance.
    pub provenance: Option<&'a [Provenance]>,
    /// Models the case reports as served (`served_models`), judge excluded.
    pub served_models: &'a [String],
    /// Provider attempts the case reports (`attempt_count`); provenance must record each one.
    pub attempt_count: usize,
    pub quarantine: Option<&'a QuarantineEntry>,
}

/// A reviewed quarantine entry from the compiled `evals/thresholds.toml`.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct QuarantineEntry {
    pub id: String,
    pub issue: String,
    pub reason: String,
}

#[derive(Deserialize)]
struct CompiledThresholds {
    #[serde(default)]
    quarantine: Vec<QuarantineEntry>,
}

/// Reject report or runner quarantine lists that differ from the reviewed compiled list.
pub fn verify_quarantine_entries<'a>(
    entries: impl IntoIterator<Item = &'a QuarantineEntry>,
) -> Result<(), String> {
    let expected: CompiledThresholds =
        toml::from_str(include_str!("../../../../../evals/thresholds.toml"))
            .map_err(|err| format!("compiled quarantine list is invalid: {err}"))?;
    let expected: BTreeMap<_, _> = expected
        .quarantine
        .into_iter()
        .map(|entry| (entry.id.clone(), entry))
        .collect();
    let mut actual = BTreeMap::new();
    for entry in entries {
        if actual.insert(entry.id.as_str(), entry).is_some() {
            return Err(format!("duplicate quarantined report id {}", entry.id));
        }
        if entry.id.trim().is_empty()
            || entry.issue.trim().is_empty()
            || entry.reason.trim().is_empty()
        {
            return Err(format!("quarantine entry {} is incomplete", entry.id));
        }
    }
    let actual: BTreeMap<_, _> = actual
        .into_iter()
        .map(|(id, entry)| (id, (entry.issue.as_str(), entry.reason.as_str())))
        .collect();
    let expected: BTreeMap<_, _> = expected
        .iter()
        .map(|(id, entry)| (id.as_str(), (entry.issue.as_str(), entry.reason.as_str())))
        .collect();
    if actual != expected {
        return Err(format!(
            "quarantine entries {actual:?} differ from compiled list {expected:?}"
        ));
    }
    Ok(())
}

/// Aggregate counts a report records for one task.
pub struct TaskTotals {
    pub total_cases: usize,
    pub passed_cases: usize,
    pub passed: bool,
    pub critical_failure: bool,
}

/// What the consistency rule reads from a report: its aggregates and its per-case records.
pub struct ReportRecords<'a> {
    /// Dataset and pinned revision the run evaluated; they select the case set to cover.
    pub dataset: &'a str,
    pub dataset_revision: &'a str,
    pub passed: bool,
    pub critical_failure: bool,
    /// Cases of the pinned revision (`dataset_cases`).
    pub dataset_cases: usize,
    /// Cases that passed only on the gate retry (`retried_cases`).
    pub retried_cases: usize,
    /// Evidence-exempt cases the run skipped, counted per task (`exempt_skipped`).
    pub exempt_skipped: BTreeMap<&'a str, usize>,
    /// The skipped evidence-exempt cases, one record each (`exempt_cases`).
    pub exempt_cases: &'a [ExemptCase],
    pub tasks: BTreeMap<&'a str, TaskTotals>,
    pub cases: Vec<CaseRecord<'a>>,
}

/// The promotion consistency rule shared by `duolify-eval gate`, `duolify-eval promote` and the
/// embedded evidence check. The run covers every case id of its pinned revision exactly once
/// (`verify_coverage`); it was pinned to `route`; every case's pass/fail matches the
/// outcome of its final gate attempt; every provider attempt, as many as the case reports, was
/// served by `route` (provider, model and endpoint) and its served models are those attempts;
/// the aggregates (case count, per-task totals, passes, critical failures, retries) equal what
/// the case records sum to. Thresholds are 1.0 (`evals/thresholds.toml`): a task passes only
/// when every one of its cases passed. Returns the tasks whose every case passed.
pub fn verify_report(
    route: &LlmRoute,
    pinned: Option<&LlmRoute>,
    report: &ReportRecords,
) -> Result<BTreeSet<String>, String> {
    match pinned {
        None => return Err("report was not pinned to an LLM route".into()),
        Some(p) if p != route => {
            return Err(format!(
                "report was pinned to {p}, not the configured LLM route {route}"
            ));
        }
        Some(_) => {}
    }
    let mut attempts = 0;
    let quarantine_entries: Vec<_> = report
        .cases
        .iter()
        .filter_map(|case| case.quarantine)
        .collect();
    let mut derived: BTreeMap<&str, (usize, usize, bool)> = BTreeMap::new();
    for case in &report.cases {
        let id = case.id;
        if case.quarantine.is_some_and(|entry| entry.id != id) {
            return Err(format!(
                "case {id} carries a quarantine entry for another id"
            ));
        }
        verify_outcomes(case)?;
        let list = case
            .provenance
            .ok_or_else(|| format!("case {id} has no per-attempt provenance"))?;
        if list.len() != case.attempt_count || case.served_models.len() > case.attempt_count {
            return Err(format!(
                "case {id} records provenance for {} of {} attempts ({} served)",
                list.len(),
                case.attempt_count,
                case.served_models.len()
            ));
        }
        for a in list {
            if a.provider.is_empty() || a.model.is_empty() || a.base_url.is_empty() {
                return Err(format!("case {id} has an attempt without provenance"));
            }
            if !route.allows(a) {
                return Err(format!(
                    "case {id} attempt served by {}/{} at {}, not the configured LLM route {route}",
                    a.provider, a.model, a.base_url
                ));
            }
        }
        // Served models are the provider attempts in order (the judge's attempt is not one).
        let mut models = list.iter().map(|a| a.model.as_str());
        if let Some(m) = case
            .served_models
            .iter()
            .find(|m| !models.any(|p| p == m.as_str()))
        {
            return Err(format!(
                "case {id} reports served model {m}, which no recorded attempt served"
            ));
        }
        attempts += list.len();
        if case.quarantine.is_none() {
            let t = derived.entry(case.task).or_default();
            t.0 += 1;
            t.1 += usize::from(case.passed);
            t.2 |= case.critical_failed;
        }
    }
    if report.cases.is_empty() {
        return Err("report evaluated zero LLM cases".into());
    }
    if attempts == 0 {
        return Err("report records zero LLM attempts".into());
    }
    verify_quarantine_entries(quarantine_entries.iter().copied())?;
    verify_coverage(report)?;
    let skipped = report.exempt_cases.len();
    let recorded = report.cases.len() + skipped;
    if recorded != report.dataset_cases {
        return Err(format!(
            "report counts {} cases but its records hold {} case results and {} exempt skips",
            report.dataset_cases,
            report.cases.len(),
            skipped
        ));
    }
    for (task, t) in &report.tasks {
        let (total, passed, critical) = derived.get(task).copied().unwrap_or_default();
        if t.total_cases != total {
            return Err(format!(
                "task {task} reports {} cases but {total} case records",
                t.total_cases
            ));
        }
        if t.passed_cases != passed {
            return Err(format!(
                "task {task} reports {} passed cases but {passed} passed case records",
                t.passed_cases
            ));
        }
        if t.critical_failure != critical {
            return Err(format!(
                "task {task} reports critical_failure={} but its case records say {critical}",
                t.critical_failure
            ));
        }
        let all_passed = total >= 1 && passed == total && !critical;
        if t.passed != all_passed {
            return Err(format!(
                "task {task} is reported {} but {passed} of {total} case records passed",
                if t.passed { "passed" } else { "failed" }
            ));
        }
    }
    if let Some(task) = derived.keys().find(|t| !report.tasks.contains_key(*t)) {
        return Err(format!("case records of task {task} have no task report"));
    }
    let any_critical = report
        .cases
        .iter()
        .any(|c| c.quarantine.is_none() && c.critical_failed);
    if report.critical_failure != any_critical {
        return Err(format!(
            "report critical_failure={} but its case records say {any_critical}",
            report.critical_failure
        ));
    }
    if report.passed && report.tasks.values().any(|t| !t.passed) {
        return Err("report passed with a failing task".into());
    }
    let retried = report.cases.iter().filter(|c| c.retried).count();
    if report.retried_cases != retried {
        return Err(format!(
            "report counts {} retried cases but {retried} case records were retried",
            report.retried_cases
        ));
    }
    Ok(derived
        .into_iter()
        .filter(|(_, (total, passed, critical))| *total >= 1 && passed == total && !critical)
        .map(|(task, _)| task.to_string())
        .collect())
}

/// Every case id of the report's pinned revision appears exactly once: as a case result under its
/// pinned task, or as a recorded skip of an evidence-exempt case. No duplicate, missing or extra
/// id; the per-task skip counts equal the skip records.
fn verify_coverage(report: &ReportRecords) -> Result<(), String> {
    let (dataset, rev) = (report.dataset, report.dataset_revision);
    let pinned = pinned_cases(dataset, rev)
        .ok_or_else(|| format!("revision {dataset}@{rev} has no known case set to cover"))?;
    let expected: BTreeMap<&str, &str> = pinned
        .iter()
        .map(|c| (c.id.as_str(), c.task.as_str()))
        .collect();
    let results = report.cases.iter().map(|c| (c.id, c.task, false));
    let skips = report
        .exempt_cases
        .iter()
        .map(|c| (c.id.as_str(), c.task.as_str(), true));
    let mut seen = BTreeSet::new();
    for (id, task, skipped) in results.chain(skips) {
        if !seen.insert(id) {
            return Err(format!("case {id} is recorded more than once"));
        }
        let Some(&pinned_task) = expected.get(id) else {
            return Err(format!(
                "case {id} is not in the pinned case set of {dataset}@{rev}"
            ));
        };
        if task != pinned_task {
            return Err(format!(
                "case {id} is recorded as task {task} but pinned as {pinned_task}"
            ));
        }
        if skipped && !EVIDENCE_EXEMPT_TASKS.contains(&task) {
            return Err(format!(
                "case {id} of task {task} was skipped, but {task} is not evidence-exempt"
            ));
        }
    }
    if let Some(id) = expected.keys().find(|id| !seen.contains(*id)) {
        return Err(format!(
            "pinned case {id} has no record (pinned case set of {dataset}@{rev})"
        ));
    }
    let mut skips = BTreeMap::<&str, usize>::new();
    for c in report.exempt_cases {
        *skips.entry(c.task.as_str()).or_default() += 1;
    }
    let declared: BTreeMap<&str, usize> = report
        .exempt_skipped
        .iter()
        .filter(|(_, n)| **n > 0)
        .map(|(t, n)| (*t, *n))
        .collect();
    if let Some(task) = declared
        .keys()
        .chain(skips.keys())
        .find(|t| declared.get(*t) != skips.get(*t))
    {
        return Err(format!(
            "task {task} reports {} exempt skips but {} exempt case records",
            declared.get(task).copied().unwrap_or(0),
            skips.get(task).copied().unwrap_or(0)
        ));
    }
    Ok(())
}

/// A case's pass/fail is the outcome of its final gate attempt; only a failed attempt is retried.
fn verify_outcomes(case: &CaseRecord) -> Result<(), String> {
    let id = case.id;
    let Some((last, earlier)) = case.outcomes.split_last() else {
        return Err(format!("case {id} records no attempt outcome"));
    };
    if case.outcomes.len() > 2 {
        return Err(format!(
            "case {id} records {} attempts; the gate retries a case once",
            case.outcomes.len()
        ));
    }
    if let Some(o) = case.outcomes.iter().find(|o| !ATTEMPT_OUTCOMES.contains(o)) {
        return Err(format!(
            "case {id} records an unknown attempt outcome {o:?}"
        ));
    }
    if case.passed && case.critical_failed {
        return Err(format!(
            "case {id} is recorded as passed with a critical failure"
        ));
    }
    let expected = if case.passed {
        "passed"
    } else if case.critical_failed {
        "critical_failed"
    } else {
        "failed"
    };
    if *last != expected {
        return Err(format!(
            "case {id} is recorded as {expected} but its final attempt {last}"
        ));
    }
    if earlier.contains(&"passed") {
        return Err(format!("case {id} was retried after a passing attempt"));
    }
    if case.retried != (!earlier.is_empty() && case.passed) {
        return Err(format!(
            "case {id} retried={} disagrees with its {} attempt outcome(s)",
            case.retried,
            case.outcomes.len()
        ));
    }
    Ok(())
}

/// Inputs that decide what a live run evaluated. Any byte change makes recorded evidence stale.
/// `fingerprint_sources_cover_every_ai_module` keeps this list complete.
pub const SOURCES: &[(&str, &str)] = &[
    (
        "engine/config/models.toml",
        include_str!("../../../../config/models.toml"),
    ),
    // The golden copy whose case ids a promotable report must cover (`pinned_cases`).
    ("evals/datasets/duolify-golden/golden.jsonl", GOLDEN),
    (
        "evals/thresholds.toml",
        include_str!("../../../../../evals/thresholds.toml"),
    ),
    // The closed CharacterSpec schema `character_create` maps into (characters::SCHEMA).
    (
        "services/api/internal/characters/schema/v1.json",
        include_str!("../../../../../services/api/internal/characters/schema/v1.json"),
    ),
    // The persona that replaces an invalid or suppressed Character (characters::publication_runtime).
    (
        "services/api/internal/characters/schema/original.fixture.json",
        include_str!(
            "../../../../../services/api/internal/characters/schema/original.fixture.json"
        ),
    ),
    // The gRPC contract whose Debug-rendered requests shape lesson prompts.
    (
        "proto/duolify/engine/v1/engine.proto",
        include_str!("../../../../../proto/duolify/engine/v1/engine.proto"),
    ),
    // Dependency versions (HTTP client, serde, prost) that shape requests and parsing.
    ("engine/Cargo.lock", include_str!("../../../../Cargo.lock")),
    // Server-side prompt and request construction (lesson context, Character segments).
    (
        "engine-server/src/lib.rs",
        include_str!("../../../engine-server/src/lib.rs"),
    ),
    (
        "engine-server/src/main.rs",
        include_str!("../../../engine-server/src/main.rs"),
    ),
    // The eval semantics that decide what a passing live case means.
    (
        "engine-eval/src/live.rs",
        include_str!("../../../engine-eval/src/live.rs"),
    ),
    (
        "engine-eval/src/narration_openrouter.rs",
        include_str!("../../../engine-eval/src/narration_openrouter.rs"),
    ),
    (
        "engine-eval/src/runner.rs",
        include_str!("../../../engine-eval/src/runner.rs"),
    ),
    (
        "engine-eval/src/scoring.rs",
        include_str!("../../../engine-eval/src/scoring.rs"),
    ),
    (
        "engine-eval/src/transcribe.rs",
        include_str!("../../../engine-eval/src/transcribe.rs"),
    ),
    (
        "engine-eval/src/tasks.rs",
        include_str!("../../../engine-eval/src/tasks.rs"),
    ),
    (
        "engine-eval/src/judge.rs",
        include_str!("../../../engine-eval/src/judge.rs"),
    ),
    (
        "engine-eval/src/rubric.rs",
        include_str!("../../../engine-eval/src/rubric.rs"),
    ),
    (
        "engine-eval/src/calibration.rs",
        include_str!("../../../engine-eval/src/calibration.rs"),
    ),
    (
        "services/api/internal/examples/content/javascript-essentials-v1.json",
        include_str!(
            "../../../../../services/api/internal/examples/content/javascript-essentials-v1.json"
        ),
    ),
    (
        "services/api/internal/examples/content/product-management-foundations-v1.json",
        include_str!(
            "../../../../../services/api/internal/examples/content/product-management-foundations-v1.json"
        ),
    ),
    (
        "engine-core/src/narration/voices.json",
        include_str!("../narration/voices.json"),
    ),
    ("engine-core/src/lib.rs", include_str!("../lib.rs")),
    (
        "engine-core/src/transcribe/mod.rs",
        include_str!("../transcribe/mod.rs"),
    ),
    (
        "engine-core/src/structured.rs",
        include_str!("../structured.rs"),
    ),
    ("engine-core/src/slide.rs", include_str!("../slide.rs")),
    // Slide region contract: slots, limits, prompt text, schema and validators.
    (
        "engine/config/regions.toml",
        include_str!("../../../../config/regions.toml"),
    ),
    ("engine-core/src/regions.rs", include_str!("../regions.rs")),
    // Input guard (ADR 0025): pre-filter, verdict contract and per-surface failure rules.
    (
        "engine-core/src/guard/mod.rs",
        include_str!("../guard/mod.rs"),
    ),
    (
        "engine-core/src/guard/classifier.rs",
        include_str!("../guard/classifier.rs"),
    ),
    // Skill router (ADR 0025): decides which skills a routed prompt loads.
    (
        "engine-core/src/router/mod.rs",
        include_str!("../router/mod.rs"),
    ),
    (
        "engine-providers/src/decisions.rs",
        include_str!("../../../engine-providers/src/decisions.rs"),
    ),
    (
        "engine-providers/src/zai_skill_router.rs",
        include_str!("../../../engine-providers/src/zai_skill_router.rs"),
    ),
    // Prompt skills (ADR 0025): the loader and every skill file shape what the model is asked.
    (
        "engine-core/src/skills/mod.rs",
        include_str!("../skills/mod.rs"),
    ),
    (
        "engine/config/skills/lesson_slides.toml",
        include_str!("../../../../config/skills/lesson_slides.toml"),
    ),
    (
        "engine/config/skills/tutor_chat.toml",
        include_str!("../../../../config/skills/tutor_chat.toml"),
    ),
    (
        "engine/config/skills/course_preview.toml",
        include_str!("../../../../config/skills/course_preview.toml"),
    ),
    (
        "engine/config/skills/outline_replan.toml",
        include_str!("../../../../config/skills/outline_replan.toml"),
    ),
    (
        "engine/config/skills/course_outline.toml",
        include_str!("../../../../config/skills/course_outline.toml"),
    ),
    (
        "engine/config/skills/outline_chat_change.toml",
        include_str!("../../../../config/skills/outline_chat_change.toml"),
    ),
    (
        "engine-core/src/courses/routed.rs",
        include_str!("../courses/routed.rs"),
    ),
    (
        "engine-core/src/accounts/mod.rs",
        include_str!("../accounts/mod.rs"),
    ),
    (
        "engine-core/src/characters/mod.rs",
        include_str!("../characters/mod.rs"),
    ),
    (
        "engine-core/src/characters/attributes.rs",
        include_str!("../characters/attributes.rs"),
    ),
    (
        "services/api/internal/characters/schema/v2.json",
        include_str!("../../../../../services/api/internal/characters/schema/v2.json"),
    ),
    (
        "services/api/internal/characters/schema/species.v2.json",
        include_str!("../../../../../services/api/internal/characters/schema/species.v2.json"),
    ),
    (
        "engine-core/src/characters/narrate.rs",
        include_str!("../characters/narrate.rs"),
    ),
    (
        "engine-core/src/chat/mod.rs",
        include_str!("../chat/mod.rs"),
    ),
    (
        "engine-core/src/chat/grade.rs",
        include_str!("../chat/grade.rs"),
    ),
    (
        "engine-core/src/chat/guard.rs",
        include_str!("../chat/guard.rs"),
    ),
    (
        "engine-core/src/chat/stream.rs",
        include_str!("../chat/stream.rs"),
    ),
    (
        "engine-core/src/chat/teach_back.rs",
        include_str!("../chat/teach_back.rs"),
    ),
    (
        "engine-core/src/courses/mod.rs",
        include_str!("../courses/mod.rs"),
    ),
    (
        "engine-core/src/courses/outline.rs",
        include_str!("../courses/outline.rs"),
    ),
    (
        "engine-core/src/credits/mod.rs",
        include_str!("../credits/mod.rs"),
    ),
    (
        "engine-core/src/eval/mod.rs",
        include_str!("../eval/mod.rs"),
    ),
    (
        "engine-core/src/lessontest/mod.rs",
        include_str!("../lessontest/mod.rs"),
    ),
    (
        "engine-core/src/lessontest/interactions.rs",
        include_str!("../lessontest/interactions.rs"),
    ),
    (
        "engine-core/src/lessontest/retry.rs",
        include_str!("../lessontest/retry.rs"),
    ),
    (
        "engine-core/src/lessontest/timeline.rs",
        include_str!("../lessontest/timeline.rs"),
    ),
    (
        "engine-core/src/narration/mod.rs",
        include_str!("../narration/mod.rs"),
    ),
    (
        "engine-core/src/notes/mod.rs",
        include_str!("../notes/mod.rs"),
    ),
    (
        "engine-core/src/sharing/mod.rs",
        include_str!("../sharing/mod.rs"),
    ),
    (
        "engine-core/src/sharing/missing.rs",
        include_str!("../sharing/missing.rs"),
    ),
    (
        "engine-core/src/steering/mod.rs",
        include_str!("../steering/mod.rs"),
    ),
    (
        "engine-core/src/steering/replan.rs",
        include_str!("../steering/replan.rs"),
    ),
    (
        "engine-providers/src/lib.rs",
        include_str!("../../../engine-providers/src/lib.rs"),
    ),
    (
        "engine-providers/src/llm_gateway/mod.rs",
        include_str!("../../../engine-providers/src/llm_gateway/mod.rs"),
    ),
    (
        "engine-providers/src/elevenlabs.rs",
        include_str!("../../../engine-providers/src/elevenlabs.rs"),
    ),
    (
        "engine-providers/src/openrouter_tts.rs",
        include_str!("../../../engine-providers/src/openrouter_tts.rs"),
    ),
    (
        "engine/config/narration-openrouter.json",
        include_str!("../../../../config/narration-openrouter.json"),
    ),
];

/// Source files that never shape a model call (backups, pricing tables, this gate itself).
pub const EXCLUDED_SOURCES: &[&str] = &[
    "engine-core/src/backup/mod.rs",
    "engine-core/src/pricing/mod.rs",
    "engine-core/src/promotion/mod.rs",
    // Redis cache and breaker for router decisions: they bound spend, never the prompt text.
    "engine-providers/src/state.rs",
    // engine-eval: command line, report writing and analytics rows decide nothing about whether a
    // case passed.
    "engine-eval/src/lib.rs",
    "engine-eval/src/main.rs",
    "engine-eval/src/report.rs",
    "engine-eval/src/analytics.rs",
    "engine-eval/src/compare.rs",
    // Lesson-quality sample tools score their own candidates, not promotion cases.
    "engine-eval/src/cli.rs",
    "engine-eval/src/judge_live.rs",
    "engine-eval/src/planner_ab.rs",
    "engine-eval/src/quality_sample.rs",
    // Guard parity harness: compares two guard arms, never decides a case.
    "engine-eval/src/parity.rs",
    // Comparison-run model overrides: stamp the report so it can never promote.
    "engine-eval/src/overrides.rs",
];

/// SHA-256 over the evaluated inputs, each framed by its path and length.
pub fn fingerprint() -> String {
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    for (path, body) in SOURCES {
        ctx.update(path.as_bytes());
        ctx.update(&[0]);
        ctx.update(&(body.len() as u64).to_be_bytes());
        ctx.update(body.as_bytes());
    }
    hex(ctx.finish().as_ref())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Typed reason a live feature is refused. `code()` is the stable wire reason.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Denial {
    /// No live report is recorded (or it cannot be parsed).
    EvidenceMissing,
    /// The report does not satisfy the run-level promotion rule.
    EvidenceRejected(String),
    /// The report evaluated a different route, threshold set or prompt source.
    EvidenceStale,
    /// The run passed, but this feature's task has no passing live case.
    TaskNotPromoted,
}

impl Denial {
    pub fn code(&self) -> &'static str {
        match self {
            Denial::EvidenceMissing => "promotion_evidence_missing",
            Denial::EvidenceRejected(_) => "promotion_evidence_rejected",
            Denial::EvidenceStale => "promotion_evidence_stale",
            Denial::TaskNotPromoted => "promotion_task_not_passed",
        }
    }
    pub fn detail(&self) -> String {
        match self {
            Denial::EvidenceRejected(why) => why.clone(),
            other => other.code().to_string(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct TaskReport {
    #[serde(default)]
    passed: bool,
    #[serde(default)]
    critical_failure: bool,
    #[serde(default)]
    total_cases: usize,
    #[serde(default)]
    passed_cases: usize,
    #[serde(default)]
    score: f64,
    #[serde(default)]
    threshold: f64,
}

/// The subset of engine-eval's `EvalReport` the gate reads; unknown fields are ignored.
#[derive(Debug, Deserialize)]
struct Report {
    dataset: String,
    dataset_revision: String,
    dataset_source: String,
    #[serde(default)]
    dataset_verified: bool,
    #[serde(default)]
    dataset_sha256: String,
    provider: String,
    status: String,
    passed: bool,
    critical_failure: bool,
    #[serde(default)]
    budget_exceeded: bool,
    #[serde(default)]
    fingerprint: String,
    /// Cases in the pinned revision before any `--limit` sampling (0 in legacy reports).
    #[serde(default)]
    dataset_cases: usize,
    /// Cases of `EVIDENCE_EXEMPT_TASKS` the run skipped, per task.
    #[serde(default)]
    exempt_skipped: BTreeMap<String, usize>,
    /// The skipped evidence-exempt cases, by id.
    #[serde(default)]
    exempt_cases: Vec<ExemptCase>,
    /// Cases that passed only on the gate retry.
    #[serde(default)]
    retried_cases: usize,
    task_reports: BTreeMap<String, TaskReport>,
    /// The LLM route the run was pinned to.
    #[serde(default)]
    llm_route: Option<LlmRoute>,
    #[serde(default)]
    results: Vec<CaseRow>,
}

#[derive(Debug, Deserialize)]
struct CaseRow {
    id: String,
    #[serde(default)]
    task: String,
    #[serde(default)]
    passed: bool,
    #[serde(default)]
    critical_failed: bool,
    #[serde(default)]
    retried: bool,
    /// Gate attempts with their outcome; legacy rows without them are rejected.
    #[serde(default)]
    attempts: Vec<AttemptRow>,
    #[serde(default)]
    served_models: Vec<String>,
    #[serde(default)]
    attempt_count: usize,
    #[serde(default)]
    provenance: Option<Vec<Provenance>>,
    #[serde(default)]
    quarantine: Option<QuarantineEntry>,
}

#[derive(Debug, Deserialize)]
struct AttemptRow {
    #[serde(default)]
    outcome: String,
}

/// Evidence state for one build. `Gate::check(task)` is the only way to enable a live feature.
#[derive(Debug, Clone)]
pub struct Gate {
    run: Result<Summary, Denial>,
}

#[derive(Debug, Clone)]
pub struct Summary {
    pub dataset: String,
    pub dataset_revision: String,
    pub passed_tasks: Vec<String>,
    /// Evidence-exempt tasks the run skipped; they stay open (`EVIDENCE_EXEMPT_TASKS`).
    pub exempt_tasks: Vec<String>,
    narration_models: Vec<String>,
}

impl Gate {
    /// Gate over the evidence embedded in this build, for the configured LLM route.
    pub fn embedded() -> Self {
        Self::from_report(EVIDENCE, &fingerprint())
    }

    /// Gate over a report and the fingerprint of the running build, for the LLM route this
    /// process is configured with (`LlmConfig::from_env`).
    pub fn from_report(report: &str, current_fingerprint: &str) -> Self {
        match LlmRoute::from_env() {
            Ok(route) => Self::from_report_on(report, current_fingerprint, &route),
            Err(e) => Self {
                run: Err(Denial::EvidenceRejected(format!(
                    "LLM route configuration is invalid: {e}"
                ))),
            },
        }
    }

    /// Gate over a report for an explicit configured LLM route.
    pub fn from_report_on(report: &str, current_fingerprint: &str, route: &LlmRoute) -> Self {
        Self {
            run: evaluate(report, current_fingerprint, PINS, route),
        }
    }

    /// A gate whose evidence was verified by the caller (test harnesses wiring stand-in
    /// providers). Production code uses `embedded()`; no runtime input reaches this.
    pub fn for_tasks(tasks: &[&str]) -> Self {
        Self {
            run: Ok(Summary {
                dataset: "verified-by-caller".into(),
                dataset_revision: String::new(),
                passed_tasks: tasks.iter().map(|t| t.to_string()).collect(),
                exempt_tasks: Vec::new(),
                narration_models: Vec::new(),
            }),
        }
    }

    /// Ok when `task` may run on a live route.
    pub fn check(&self, task: &str) -> Result<(), Denial> {
        let summary = self.run.as_ref().map_err(Clone::clone)?;
        if summary
            .passed_tasks
            .iter()
            .chain(&summary.exempt_tasks)
            .any(|t| t == task)
        {
            Ok(())
        } else {
            Err(Denial::TaskNotPromoted)
        }
    }

    /// OpenRouter speech needs model-specific audio and timing evidence on the pinned dataset.
    pub fn check_narration_model(&self, model: &str) -> Result<(), Denial> {
        self.check("lesson_narration")?;
        let summary = self.run.as_ref().map_err(Clone::clone)?;
        if summary.dataset == "verified-by-caller"
            || summary.narration_models.iter().any(|m| m == model)
        {
            Ok(())
        } else {
            Err(Denial::TaskNotPromoted)
        }
    }

    pub fn summary(&self) -> Result<&Summary, &Denial> {
        self.run.as_ref()
    }

    /// Launch tasks this evidence leaves closed on a live engine, in `LAUNCH_TASKS` order.
    pub fn missing_launch_tasks(&self) -> Vec<&'static str> {
        LAUNCH_TASKS
            .into_iter()
            .filter(|t| self.check(t).is_err())
            .collect()
    }
}

impl Default for Gate {
    fn default() -> Self {
        Self::embedded()
    }
}

/// Checks a report's dataset digest against the repository pin (`evals/pinned-datasets.toml`).
/// `duolify-eval gate` and `duolify-eval promote` (through `Gate`) both apply this check.
pub fn verify_dataset_pin(dataset: &str, revision: &str, sha256: &str) -> Result<(), String> {
    check_dataset_pin(PINS, dataset, revision, sha256)
}

fn check_dataset_pin(
    pins: &str,
    dataset: &str,
    revision: &str,
    sha256: &str,
) -> Result<(), String> {
    let pins: HashMap<String, HashMap<String, String>> =
        toml::from_str(pins).map_err(|_| "pins unreadable".to_string())?;
    match pins.get(dataset).and_then(|revs| revs.get(revision)) {
        Some(digest) if digest.eq_ignore_ascii_case(sha256) => Ok(()),
        Some(_) => Err("dataset digest differs from the repository pin".into()),
        None => Err("dataset revision is not pinned in the repository".into()),
    }
}

fn evaluate(
    raw: &str,
    current_fingerprint: &str,
    pins: &str,
    route: &LlmRoute,
) -> Result<Summary, Denial> {
    let report: Report = serde_json::from_str(raw).map_err(|_| Denial::EvidenceMissing)?;
    let reject = |why: &str| Err(Denial::EvidenceRejected(why.to_string()));
    if report.provider != "live" {
        return reject("provider is not live");
    }
    if report.status != "passed" || !report.passed {
        return reject("run did not pass");
    }
    if report.critical_failure {
        return reject("run has a critical failure");
    }
    if report.budget_exceeded {
        return reject("run exceeded its budget");
    }
    if !matches!(
        report.dataset_source.as_str(),
        "hf" | "mirror" | "cache" | "repo"
    ) {
        return reject("dataset source is not a pinned dataset");
    }
    if !report.dataset_verified {
        return reject("dataset bytes were not verified against the pin");
    }
    let is_hex = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    if !is_hex(&report.dataset_revision, 40) {
        return reject("dataset revision is not a 40-character commit");
    }
    check_dataset_pin(
        pins,
        &report.dataset,
        &report.dataset_revision,
        &report.dataset_sha256,
    )
    .map_err(Denial::EvidenceRejected)?;
    // A sample can skip every must-block row of a screen; only the whole pinned set promotes.
    if let Some(task) = report
        .exempt_skipped
        .keys()
        .find(|t| !EVIDENCE_EXEMPT_TASKS.contains(&t.as_str()))
    {
        return reject(&format!("skipped task {task} is not evidence-exempt"));
    }
    let evaluated: usize = report
        .task_reports
        .values()
        .map(|t| t.total_cases)
        .sum::<usize>()
        + report
            .results
            .iter()
            .filter(|case| case.quarantine.is_some())
            .count()
        + report.exempt_skipped.values().sum::<usize>();
    if report.dataset_cases == 0 || evaluated < report.dataset_cases {
        return reject("report is a sample, not every case of the pinned revision");
    }
    let passed_by_cases = verify_report(route, report.llm_route.as_ref(), &records(&report))
        .map_err(Denial::EvidenceRejected)?;
    if report.fingerprint != current_fingerprint {
        return Err(Denial::EvidenceStale);
    }
    let ok = |t: &TaskReport| {
        t.passed && !t.critical_failure && t.total_cases >= 1 && t.score >= t.threshold
    };
    for task in CANONICAL_TASKS {
        if !report.task_reports.get(task).is_some_and(ok) {
            return reject(&format!("canonical task {task} did not pass"));
        }
    }
    let passed_tasks: BTreeSet<String> = report
        .task_reports
        .iter()
        .filter(|(_, t)| ok(t))
        .map(|(name, _)| name.clone())
        .collect();
    // The promoted tasks are exactly those whose every case record passed.
    if passed_tasks != passed_by_cases {
        return reject(&format!(
            "passed tasks {passed_tasks:?} differ from the tasks whose case records all passed {passed_by_cases:?}"
        ));
    }
    Ok(Summary {
        dataset: report.dataset,
        dataset_revision: report.dataset_revision,
        passed_tasks: passed_tasks.into_iter().collect(),
        exempt_tasks: report
            .exempt_skipped
            .into_iter()
            .filter(|(task, _)| !report.task_reports.contains_key(task))
            .map(|(task, _)| task)
            .collect(),
        narration_models: report
            .results
            .into_iter()
            .filter(|r| {
                r.passed && r.task == "lesson_narration" && r.id.starts_with("openrouter-tts-live-")
            })
            .flat_map(|r| r.served_models)
            .collect(),
    })
}

/// What `verify_report` reads from a parsed report.
fn records(report: &Report) -> ReportRecords<'_> {
    ReportRecords {
        dataset: &report.dataset,
        dataset_revision: &report.dataset_revision,
        passed: report.passed,
        critical_failure: report.critical_failure,
        dataset_cases: report.dataset_cases,
        retried_cases: report.retried_cases,
        exempt_skipped: report
            .exempt_skipped
            .iter()
            .map(|(t, n)| (t.as_str(), *n))
            .collect(),
        exempt_cases: &report.exempt_cases,
        tasks: report
            .task_reports
            .iter()
            .map(|(task, t)| {
                let totals = TaskTotals {
                    total_cases: t.total_cases,
                    passed_cases: t.passed_cases,
                    passed: t.passed,
                    critical_failure: t.critical_failure,
                };
                (task.as_str(), totals)
            })
            .collect(),
        cases: report
            .results
            .iter()
            .map(|c| CaseRecord {
                id: &c.id,
                task: &c.task,
                passed: c.passed,
                critical_failed: c.critical_failed,
                retried: c.retried,
                outcomes: c.attempts.iter().map(|a| a.outcome.as_str()).collect(),
                provenance: c.provenance.as_deref(),
                served_models: &c.served_models,
                attempt_count: c.attempt_count,
                quarantine: c.quarantine.as_ref(),
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests;

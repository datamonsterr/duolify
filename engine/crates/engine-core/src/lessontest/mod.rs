//! Lesson and test validation rules.
use anyhow::{Result, bail};
use regex::Regex;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const MIN_CHOICES: usize = 2;
pub const MAX_CHOICES: usize = 6;
pub const MIN_DURATION_MS: u32 = 1000;
pub const MAX_DURATION_MS: u32 = 60000;

pub mod timeline;

pub fn validate_narration(narration: &str, duration_ms: u32) -> Result<()> {
    let trimmed = narration.trim();
    if trimmed.is_empty() {
        bail!("narration text must not be empty");
    }
    // Reject HTML tags or unspoken markup
    let tag_re = Regex::new(r"<[^>]+>").unwrap();
    if tag_re.is_match(trimmed) {
        bail!("narration text must not contain markup");
    }
    // Bound narration to at most 3.3 words per second.
    let word_count = trimmed.split_whitespace().count();
    let seconds = (duration_ms as f64) / 1000.0;
    if seconds > 0.0 {
        let words_per_sec = (word_count as f64) / seconds;
        if words_per_sec > 3.3 {
            bail!("narration length exceeds slide duration bounds");
        }
    }
    Ok(())
}

pub fn validate_slide(html: &str, duration_ms: u32, narration: &str) -> Result<()> {
    if !(MIN_DURATION_MS..=MAX_DURATION_MS).contains(&duration_ms) {
        bail!("duration_ms out of allowed bounds [1000, 60000]");
    }
    crate::slide::validate(html, &[]).map_err(|e| anyhow::anyhow!("{e}"))?;
    validate_narration(narration, duration_ms)?;
    Ok(())
}

pub fn validate_slide_topics(topic_ids: &[String]) -> Result<()> {
    if topic_ids.is_empty() {
        bail!("slide must teach at least one topic");
    }
    for t in topic_ids {
        if t.trim().is_empty() {
            bail!("topic_id cannot be empty");
        }
    }
    Ok(())
}

pub fn validate_question(
    prompt: &str,
    choices: &[String],
    answer_index: u32,
    explanation: &str,
) -> Result<()> {
    if prompt.trim().is_empty() {
        bail!("question prompt must not be empty");
    }
    if choices.len() < MIN_CHOICES || choices.len() > MAX_CHOICES {
        bail!("choices count must be between 2 and 6");
    }
    for (i, c) in choices.iter().enumerate() {
        if c.trim().is_empty() {
            bail!("choice {i} must not be empty");
        }
    }
    // Check for duplicates
    let mut unique = HashSet::new();
    for c in choices {
        let norm = c.trim().to_lowercase();
        if !unique.insert(norm) {
            bail!("choices must not contain duplicates");
        }
    }
    if (answer_index as usize) >= choices.len() {
        bail!("answer_index out of bounds");
    }
    if explanation.trim().is_empty() {
        bail!("explanation must not be empty");
    }
    Ok(())
}

pub fn validate_question_with_topic(
    topic_id: &str,
    prompt: &str,
    choices: &[String],
    answer_index: u32,
    explanation: &str,
) -> Result<()> {
    if topic_id.trim().is_empty() {
        bail!("question topic_id must not be empty");
    }
    validate_question(prompt, choices, answer_index, explanation)
}

pub fn normalize_answer(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect::<String>()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[allow(clippy::too_many_arguments)]
pub fn validate_variant(
    source_topic_id: &str,
    source_question_id: &str,
    source_prompt: &str,
    source_choices: &[String],
    source_answer_index: u32,
    variant_prompt: &str,
    variant_choices: &[String],
    variant_answer_index: u32,
    variant_explanation: &str,
    previous_variant_prompts: &[String],
) -> Result<()> {
    if source_topic_id.trim().is_empty() {
        bail!("source topic_id is empty");
    }
    if source_question_id.trim().is_empty() {
        bail!("source question_id is empty");
    }
    if variant_prompt.trim().is_empty() {
        bail!("variant prompt is empty");
    }
    if variant_prompt
        .trim()
        .eq_ignore_ascii_case(source_prompt.trim())
    {
        bail!("variant prompt must differ from source question");
    }
    let lower = variant_prompt.trim().to_lowercase();
    if lower.contains("(rephrased)") || lower.starts_with("in other words:") {
        bail!("variant must be a real paraphrase");
    }
    for prev in previous_variant_prompts {
        if variant_prompt.trim().eq_ignore_ascii_case(prev.trim()) {
            bail!("variant prompt is duplicate of previous variant");
        }
    }
    validate_question(
        variant_prompt,
        variant_choices,
        variant_answer_index,
        variant_explanation,
    )?;

    // Choices must differ in order or text
    if variant_choices == source_choices {
        bail!("variant choices order must differ from source question");
    }

    // Semantic equality check of the correct answers after normalization
    if (source_answer_index as usize) < source_choices.len()
        && (variant_answer_index as usize) < variant_choices.len()
    {
        let source_ans = normalize_answer(&source_choices[source_answer_index as usize]);
        let variant_ans = normalize_answer(&variant_choices[variant_answer_index as usize]);
        let source_tokens: HashSet<&str> = source_ans.split_whitespace().collect();
        let variant_tokens: HashSet<&str> = variant_ans.split_whitespace().collect();
        let common = source_tokens.intersection(&variant_tokens).count();
        if common == 0 && source_ans != variant_ans {
            // If neither exact match nor word overlap, check substring
            if !variant_ans.contains(&source_ans) && !source_ans.contains(&variant_ans) {
                bail!("variant correct answer must be semantically equal to source answer");
            }
        }
    }

    Ok(())
}

fn decorate_slide_error(slide: &serde_json::Value, err: &str) -> String {
    let html = slide["html"].as_str().unwrap_or_default();
    if err.contains("obfuscation") {
        let found = crate::slide::dangerous_match(html)
            .map(|m| format!(", found {m:?}"))
            .unwrap_or_default();
        format!("{err}{found}{SLIDE_HINT}")
    } else if err.contains("external URL") || err.contains("invalid URL") {
        let found = crate::slide::url_match(html)
            .map(|m| format!(", found {m:?}"))
            .unwrap_or_default();
        format!(
            "{err}{found} (slide html references no URL: draw figures as inline SVG, write text inline)"
        )
    } else if err.contains("narration length") {
        format!(
            "{err} (set each slide's duration_ms to at least 400 times its narration word count)"
        )
    } else {
        err.to_owned()
    }
}

fn validate_lesson_errors(v: &serde_json::Value, decorate: bool) -> Vec<String> {
    let Some(slides) = v["slides"].as_array() else {
        return vec!["missing slides array".into()];
    };
    if slides.is_empty() {
        return vec!["lesson must contain at least one slide".into()];
    }

    let mut errors = Vec::new();
    let mut taught_topics: HashSet<String> = HashSet::new();

    for s in slides {
        let html = s["html"].as_str().unwrap_or_default();
        let narration = s["narration"].as_str().unwrap_or_default();
        match s["duration_ms"].as_u64() {
            Some(n) => match u32::try_from(n) {
                Ok(duration_ms) => {
                    if let Err(e) = validate_slide(html, duration_ms, narration) {
                        let msg = e.to_string();
                        errors.push(if decorate {
                            decorate_slide_error(s, &msg)
                        } else {
                            msg
                        });
                    }
                }
                Err(_) => errors.push("duration_ms out of allowed bounds [1000, 60000]".into()),
            },
            None => {
                if let Err(e) = validate_slide(html, 3000, narration) {
                    let msg = e.to_string();
                    errors.push(if decorate {
                        decorate_slide_error(s, &msg)
                    } else {
                        msg
                    });
                }
            }
        }
        if let Err(e) = timeline::steps(s) {
            errors.push(format!("slide {}: {e}", s["slide_id"]));
        }

        let topic_ids: Vec<String> = s["topic_ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t.as_str().map(str::to_owned))
            .collect();
        if let Err(e) = validate_slide_topics(&topic_ids) {
            errors.push(e.to_string());
        } else {
            for t in topic_ids {
                taught_topics.insert(t);
            }
        }
    }

    let Some(test) = v["test"].as_array() else {
        errors.push("missing test array".into());
        return errors;
    };
    if test.is_empty() {
        errors.push("lesson must contain at least one test question".into());
        return errors;
    }

    let mut sorted_topics: Vec<&str> = taught_topics.iter().map(String::as_str).collect();
    sorted_topics.sort_unstable();

    let mut questions_by_topic: std::collections::HashMap<String, &serde_json::Value> =
        std::collections::HashMap::new();
    let mut questions_by_id: std::collections::HashMap<String, &serde_json::Value> =
        std::collections::HashMap::new();
    let mut question_ids = HashSet::new();
    for q in test {
        let id = q["question_id"].as_str().unwrap_or_default();
        if id.trim().is_empty() || !question_ids.insert(id.to_string()) {
            errors.push("source question_id must be nonempty and unique".into());
        } else {
            questions_by_id.insert(id.to_string(), q);
        }

        let topic_id = q["topic_id"].as_str().unwrap_or_default();
        if topic_id.trim().is_empty() {
            errors.push("question must have a non-empty topic_id".into());
        } else if !taught_topics.contains(topic_id) {
            errors.push(format!(
                "question topic '{topic_id}' is not taught by any slide in the lesson (slide topic_ids: {sorted_topics:?}); tag the slide that actually teaches the answer with this exact topic_id or use an unused matching taught topic_id in test and variant_pool"
            ));
        }

        let prompt = q["prompt"].as_str().unwrap_or_default();
        let choices: Vec<String> = q["choices"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| c.as_str().map(str::to_owned))
            .collect();
        let answer_index = q["answer_index"].as_u64().unwrap_or(0) as u32;
        let explanation = q["explanation"].as_str().unwrap_or_default();
        if let Err(e) = validate_question(prompt, &choices, answer_index, explanation) {
            let mut error = if id.trim().is_empty() {
                e.to_string()
            } else {
                format!("question {id:?}: {e}")
            };
            if decorate && error.contains("choices must not contain duplicates") {
                error.push_str(" (supply unique answer options and check that the marked choice answers the question, then copy those choices into its variant in a different order)");
            }
            errors.push(error);
        }

        if !topic_id.trim().is_empty() {
            if questions_by_topic.contains_key(topic_id) {
                errors.push(format!(
                    "each source question must have a distinct topic_id (duplicate {topic_id:?} on question {id:?}; slide topic_ids: {sorted_topics:?}; split into one distinct topic_id per question across slides, test, and variant_pool)"
                ));
            } else {
                questions_by_topic.insert(topic_id.to_string(), q);
            }
        }
    }

    // Validate variant pool if present
    if let Some(pool) = v["variant_pool"].as_array() {
        let mut pool_topics = HashSet::new();
        for tp in pool {
            let pool_topic = tp["topic_id"].as_str().unwrap_or_default();
            if !pool_topics.insert(pool_topic) {
                errors.push(format!(
                    "variant pool topic {pool_topic:?} is repeated; put all distinct variants of its source question in one pool entry"
                ));
            }
            if !taught_topics.contains(pool_topic) {
                errors.push(format!(
                    "variant pool topic '{pool_topic}' is not taught by any slide"
                ));
                continue;
            }
            let Some(default_source_q) = questions_by_topic.get(pool_topic).copied() else {
                errors.push(format!(
                    "variant pool topic '{pool_topic}' has no source question in test"
                ));
                continue;
            };

            if let Some(variants) = tp["variants"].as_array() {
                let mut prev_prompts: Vec<String> = Vec::new();
                let mut variant_ids = HashSet::new();
                for var in variants {
                    let id = var["question_id"].as_str().unwrap_or_default();
                    let source_q = var["variant_of"]
                        .as_str()
                        .and_then(|vof| questions_by_id.get(vof).copied())
                        .filter(|q| q["topic_id"].as_str() == Some(pool_topic))
                        .unwrap_or(default_source_q);
                    if id.trim().is_empty()
                        || question_ids.contains(id)
                        || !variant_ids.insert(id.to_string())
                        || var["topic_id"].as_str() != Some(pool_topic)
                        || var["variant_of"].as_str() != source_q["question_id"].as_str()
                    {
                        errors.push(format!(
                            "variant identity or topic linkage mismatch: variant {id:?} needs a new question_id not used by any test question or other variant, topic_id {pool_topic:?} and variant_of {:?}",
                            source_q["question_id"].as_str().unwrap_or_default()
                        ));
                        continue;
                    }
                    let source_prompt = source_q["prompt"].as_str().unwrap_or_default();
                    let source_choices: Vec<String> = source_q["choices"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|c| c.as_str().map(str::to_owned))
                        .collect();
                    let source_answer_index = source_q["answer_index"].as_u64().unwrap_or(0) as u32;

                    let v_prompt = var["prompt"].as_str().unwrap_or_default();
                    let v_choices: Vec<String> = var["choices"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|c| c.as_str().map(str::to_owned))
                        .collect();
                    let v_ans_idx = var["answer_index"].as_u64().unwrap_or(0) as u32;
                    let v_exp = var["explanation"].as_str().unwrap_or_default();

                    if let Err(e) = validate_variant(
                        pool_topic,
                        source_q["question_id"].as_str().unwrap_or_default(),
                        source_prompt,
                        &source_choices,
                        source_answer_index,
                        v_prompt,
                        &v_choices,
                        v_ans_idx,
                        v_exp,
                        &prev_prompts,
                    ) {
                        let mut msg = format!(
                            "variant {id} of {}: {e}; the source choices are {:?} with correct choice {:?}",
                            source_q["question_id"].as_str().unwrap_or_default(),
                            source_choices,
                            source_choices
                                .get(source_answer_index as usize)
                                .map(String::as_str)
                                .unwrap_or_default()
                        );
                        if decorate && msg.contains("semantically equal") {
                            msg.push_str(" (rewrite the prompt to test the same fact and reuse the source question's exact correct choice text in each variant)");
                        } else if decorate && msg.contains("choices must not contain duplicates") {
                            msg.push_str(" (give the source distinct choices and copy those exact strings once each in a different order for its variant)");
                        }
                        errors.push(msg);
                    }
                    prev_prompts.push(v_prompt.to_string());
                }
            }
        }
    }

    errors
}

pub fn validate_lesson(v: &serde_json::Value) -> Result<()> {
    let errors = validate_lesson_errors(v, false);
    if !errors.is_empty() {
        bail!("{}", errors.join("; "));
    }
    Ok(())
}

/// The JSON contract every generated lesson answers (`validate_lesson` enforces it).
pub const LESSON_SHAPE: &str = "Return JSON: title, slides (slide_id, html, narration, duration_ms, topic_ids), test, variant_pool (topic_id, variants). Teach one objective (plan objective over the lesson goal; goal only when no plan is present): open with recall or a hook, then concept, worked example, check, summary. Per concept, in order: concrete example, its diagram, then the rule (concreteness fading). One analogy with a \"Where it breaks: ...\" line; exactly one \"Rests on: A, B\" line (2-3 facts). Wrong choices use the plan's stored misconceptions (else common ones); explain every answer. Max 40 visible words per slide. Narration explains, not reads, slides; at least 330 ms per narration word. Slide html: one root id=\"root\", inline CSS only; no scripts, URLs, backslashes or HTML entities (e.g. &#160;; type the character); never the word fetch. duration_ms 3000-60000. Test: one question per taught topic_id, unique question_ids, 2 to 6 different choices. variant_pool: one variant per tested topic with a new question_id, variant_of=test question_id, a genuine paraphrase prompt, the exact source choice strings reordered (never reworded or re-inflected) and answer_index on the same correct text.";

/// Extra guidance for the repair turn when a slide trips the static safety check.
const SLIDE_HINT: &str = " (slide html must not contain HTML entities such as &amp;, &nbsp; or &#160; (type the character itself, a plain space for spacing), backslashes, the words fetch, WebSocket, EventSource, XMLHttpRequest, sendBeacon or importScripts, @import, or data:, javascript:, ftp: or ws: schemes)";

/// The trusted lesson prompt. `context` is the request data (outline, lesson, learner, history),
/// rendered by the caller; it stays data, below the rules.
pub fn lesson_prompt(context: &str) -> String {
    format!("{} Context (data): {context}", lesson_rules())
}

/// The always-on lesson rules, no data: the whole monolithic prompt before its context and the
/// core of a routed one (`skills`).
fn lesson_rules() -> String {
    format!(
        "Generate a Motion HTML lesson with taught topic_ids. lesson_length (default medium): short 3 slides/2 questions, medium 5 slides/3 questions, long 8 slides/5 questions. Questions: question_id, topic_id, prompt, choices, answer_index, explanation. {LESSON_SHAPE}{regions}{timeline}",
        regions = crate::regions::shape(),
        timeline = timeline::PROMPT,
    )
}

/// Skills decided by rule, never by the model: narration pacing always, then locale, cast and
/// learner level. (`steering_focus` is not a skill: steering already rides in the policy.)
pub const RULE_SKILLS: &[&str] = &[
    "narration_pacing",
    "language_practice",
    "character_cast",
    "age_band_tone",
];

/// Rule-decided skill ids for a routed lesson, in priority order.
pub fn lesson_skill_ids(locale: &str, has_cast: bool, level: &str) -> Vec<String> {
    let mut ids = vec!["narration_pacing".to_string()];
    if !locale.is_empty() && !locale.to_ascii_lowercase().starts_with("en") {
        ids.push("language_practice".to_string());
    }
    if has_cast {
        ids.push("character_cast".to_string());
    }
    if !level.trim().is_empty() {
        ids.push("age_band_tone".to_string());
    }
    ids
}

/// Rules, cache, decision model, then default set for a lesson. Never fails, never blocks
/// longer than the router timeout.
pub async fn select_lesson_skills(
    locale: &str,
    has_cast: bool,
    level: &str,
    title: &str,
    goal: &str,
    topic: &str,
) -> crate::router::Selection {
    let input = crate::router::RouterInput {
        task: "lesson_slides".into(),
        title: title.into(),
        goal: goal.into(),
        topic: topic.into(),
        level: level.into(),
        locale: locale.into(),
        flags: if has_cast {
            vec!["cast".into()]
        } else {
            vec![]
        },
    };
    let installed = crate::router::installed();
    let timeout = installed.map_or(crate::router::TIMEOUT, |r| r.timeout());
    crate::router::select(
        crate::skills::bundled(),
        "lesson_slides",
        lesson_skill_ids(locale, has_cast, level),
        RULE_SKILLS,
        &Default::default(),
        &input,
        installed,
        crate::router::shared_cache(),
        crate::router::shared_breaker(),
        timeout,
    )
    .await
}

/// The routed lesson prompt: `system` is the byte-stable core plus the picked skills, `user` the
/// context data (untrusted, so never in `system`). Same rules as `lesson_prompt`, in two parts.
pub fn routed_lesson_prompt(
    context: &str,
    ids: &[String],
) -> Result<crate::skills::Prompt, crate::skills::SkillError> {
    routed_lesson_prompt_in(crate::skills::bundled(), context, ids)
}

/// The bundled skills with `lesson_slides` forced to `routed`, for the evals' routed arm (kept
/// so the evals' routed arm does not depend on the shipped mode).
pub fn routed_eval_library() -> crate::skills::Library {
    let sources: Vec<(&str, String)> = crate::skills::BUNDLED
        .iter()
        .map(|(f, t)| {
            (
                *f,
                t.replace("prompt_mode = \"monolithic\"", "prompt_mode = \"routed\""),
            )
        })
        .collect();
    let refs: Vec<(&str, &str)> = sources.iter().map(|(f, t)| (*f, t.as_str())).collect();
    crate::skills::Library::from_sources(&refs).expect("bundled skills are valid")
}

/// `routed_lesson_prompt` against an explicit library (tests, evals).
pub fn routed_lesson_prompt_in(
    lib: &crate::skills::Library,
    context: &str,
    ids: &[String],
) -> Result<crate::skills::Prompt, crate::skills::SkillError> {
    lib.assemble(
        "lesson_slides",
        &lesson_rules(),
        ids,
        &format!("Context (data): {context}"),
    )
}

/// A request as compact JSON for a routed prompt: empty, zero and false values are dropped (they
/// carry no information and the prost `Debug` rendering spells every one out), and `limits` (the
/// quote's volatile token and price bounds) is not for the model. Keys keep their order.
pub fn compact_context(request: &serde_json::Value) -> String {
    fn strip(v: &mut serde_json::Value) -> bool {
        match v {
            serde_json::Value::Null => true,
            serde_json::Value::Bool(b) => !*b,
            serde_json::Value::Number(n) => n.as_f64() == Some(0.0),
            serde_json::Value::String(s) => s.is_empty(),
            serde_json::Value::Array(a) => {
                a.iter_mut().for_each(|x| {
                    strip(x);
                });
                a.is_empty()
            }
            serde_json::Value::Object(o) => {
                o.retain(|_, x| !strip(x));
                o.is_empty()
            }
        }
    }
    let mut v = request.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove("limits");
    }
    strip(&mut v);
    v.to_string()
}

/// The Course lesson length a request carries, `medium` when empty or unknown.
pub fn request_lesson_length(raw: &str) -> &'static str {
    match raw {
        "short" => "short",
        "long" => "long",
        _ => "medium",
    }
}

/// The allowlisted lesson prompt context, with only recent history.
pub fn lesson_context(
    request: &serde_json::Value,
    lesson_length: Option<&str>,
) -> serde_json::Value {
    let history = request["history"].as_array().cloned().unwrap_or_default();
    serde_json::json!({
        "outline": request["outline"], "lesson": request["lesson"], "learner": request["learner"],
        "history": &history[history.len().saturating_sub(5)..],
        "lesson_length": lesson_length.unwrap_or("medium")
    })
}

/// Visible plain text extracted from Slide HTML (styles, scripts and tags stripped, whitespace collapsed).
pub(crate) fn visible_text(html: &str) -> String {
    let style = Regex::new(r"(?is)<(?:style|script)\b[^>]*>.*?</(?:style|script)\s*>").unwrap();
    let tags = Regex::new(r"<[^>]*>").unwrap();
    let stripped = style.replace_all(html, " ");
    let visible = tags.replace_all(&stripped, " ");
    visible.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Heuristic quality signals only; these never reject a generated lesson.
pub fn quality_warnings(lesson: &serde_json::Value) -> Vec<&'static str> {
    let mut warnings = Vec::new();
    for slide in lesson["slides"].as_array().into_iter().flatten() {
        let html = slide["html"].as_str().unwrap_or_default();
        let visible = visible_text(html);
        let screen: Vec<String> = visible
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
            .collect();
        let narration = slide["narration"].as_str().unwrap_or_default();
        let spoken: Vec<String> = narration
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
            .collect();
        let duration = slide["duration_ms"].as_f64().unwrap_or(0.0);
        let wpm = spoken.len() as f64 * 60000.0 / duration.max(1.0);
        let overlap = spoken.iter().filter(|w| screen.contains(w)).count() as f64
            / spoken.len().max(1) as f64;
        for (bad, code) in [
            (screen.len() > 40, "visible_words"),
            (!(110.0..=200.0).contains(&wpm), "narration_wpm"),
            (overlap > 0.6, "narration_overlap"),
        ] {
            if bad && !warnings.contains(&code) {
                warnings.push(code);
            }
        }
    }
    warnings
}

/// The lesson request as prompt data: today's `Debug` rendering while `lesson_slides` is
/// monolithic (byte-identical prompts), compact JSON once the task is routed.
pub fn render_context<T: std::fmt::Debug + serde::Serialize>(context: &T) -> String {
    render_context_in(crate::skills::bundled(), context)
}

fn render_context_in<T: std::fmt::Debug + serde::Serialize>(
    lib: &crate::skills::Library,
    context: &T,
) -> String {
    if lib.mode("lesson_slides") == crate::skills::PromptMode::Routed
        && let Ok(v) = serde_json::to_value(context)
    {
        return compact_context(&v);
    }
    format!("{context:?}")
}

/// Narration pace the lesson prompt asks for (`LESSON_SHAPE`), enforced by `prepare_lesson`.
const MIN_MS_PER_WORD: u64 = 400;

/// Decodes unambiguous, safety-neutral HTML entities in a single pass.
/// Never decodes arbitrary numeric entities, never double-decodes `&amp;nbsp;`, and only decodes
/// `&lt;` before whitespace/digits so it cannot synthesize an HTML tag.
pub(crate) fn decode_html_entities(s: &str, allow_angle_brackets: bool) -> String {
    if !s.contains('&') {
        return s.to_owned();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after_amp = &rest[amp + 1..];
        let Some(semi) = after_amp.bytes().take(12).position(|b| b == b';') else {
            out.push('&');
            rest = after_amp;
            continue;
        };
        let entity = &after_amp[..semi];
        let after_semi = &after_amp[semi + 1..];
        let replacement = match entity.to_ascii_lowercase().as_str() {
            "nbsp" | "#160" | "#xa0" | "ensp" | "emsp" | "thinsp" => Some(" "),
            "gt" if allow_angle_brackets => Some(">"),
            "lt" if allow_angle_brackets
                && after_semi.as_bytes().first().is_none_or(|b| {
                    b.is_ascii_whitespace() || b.is_ascii_digit() || *b == b'='
                }) =>
            {
                Some("<")
            }
            "amp" => {
                let starts_entity = after_semi.starts_with('#')
                    || after_semi.find(';').is_some_and(|n| {
                        n > 0 && after_semi[..n].bytes().all(|b| b.is_ascii_alphabetic())
                    });
                (!starts_entity).then_some("&")
            }
            "mdash" | "#8212" | "#x2014" => Some("—"),
            "ndash" | "#8211" | "#x2013" => Some("–"),
            "rsquo" | "#8217" | "#x2019" => Some("’"),
            "lsquo" | "#8216" | "#x2018" => Some("‘"),
            "rdquo" | "#8221" | "#x201d" => Some("”"),
            "ldquo" | "#8220" | "#x201c" => Some("“"),
            "hellip" | "#8230" | "#x2026" => Some("…"),
            "bull" | "#8226" | "#x2022" => Some("•"),
            "middot" | "#183" | "#xb7" => Some("·"),
            "times" | "#215" | "#xd7" => Some("×"),
            "divide" | "#247" | "#xf7" => Some("÷"),
            "minus" | "#8722" | "#x2212" => Some("−"),
            "plusmn" | "#177" | "#xb1" => Some("±"),
            "deg" | "#176" | "#xb0" => Some("°"),
            "rarr" | "#8594" | "#x2192" => Some("→"),
            "larr" | "#8592" | "#x2190" => Some("←"),
            "harr" | "#8596" | "#x2194" => Some("↔"),
            "uarr" | "#8593" | "#x2191" => Some("↑"),
            "darr" | "#8595" | "#x2193" => Some("↓"),
            "le" | "#8804" | "#x2264" => Some("≤"),
            "ge" | "#8805" | "#x2265" => Some("≥"),
            "ne" | "#8800" | "#x2260" => Some("≠"),
            "approx" | "#8776" | "#x2248" => Some("≈"),
            "copy" | "#169" | "#xa9" => Some("©"),
            "reg" | "#174" | "#xae" => Some("®"),
            "trade" | "#8482" | "#x2122" => Some("™"),
            "sup2" | "#178" | "#xb2" => Some("²"),
            "sup3" | "#179" | "#xb3" => Some("³"),
            "frac12" | "#189" | "#xbd" => Some("½"),
            "frac14" | "#188" | "#xbc" => Some("¼"),
            "frac34" | "#190" | "#xbe" => Some("¾"),
            _ => None,
        };
        if let Some(ch) = replacement {
            out.push_str(ch);
            rest = after_semi;
        } else {
            out.push('&');
            rest = after_amp;
        }
    }
    out.push_str(rest);
    out
}

fn find_tag_end(bytes: &[u8], start: usize) -> Option<(usize, bool)> {
    let mut quote: Option<u8> = None;
    let mut last_non_ws = None;
    let mut idx = start;
    while idx < bytes.len() {
        let b = bytes[idx];
        match quote {
            Some(q) if b == q => {
                quote = None;
                last_non_ws = Some(b);
            }
            Some(_) => {}
            None if b == b'"' || b == b'\'' => {
                quote = Some(b);
                last_non_ws = Some(b);
            }
            None if b == b'>' => {
                return Some((idx + 1, last_non_ws == Some(b'/')));
            }
            None => {
                if !b.is_ascii_whitespace() {
                    last_non_ws = Some(b);
                }
            }
        }
        idx += 1;
    }
    None
}

fn find_raw_text_end(html: &str, start: usize, tag_name: &str) -> usize {
    let bytes = html.as_bytes();
    let needle_len = tag_name.len();
    let mut idx = start;
    while idx + 2 + needle_len < bytes.len() {
        if bytes[idx] == b'<'
            && bytes[idx + 1] == b'/'
            && bytes[idx + 2..idx + 2 + needle_len].eq_ignore_ascii_case(tag_name.as_bytes())
        {
            let after = bytes[idx + 2 + needle_len];
            if after == b'>' || after == b'/' || after.is_ascii_whitespace() {
                if let Some(gt) = bytes[idx + 2 + needle_len..]
                    .iter()
                    .position(|&b| b == b'>')
                {
                    return idx + 2 + needle_len + gt + 1;
                }
                return html.len();
            }
        }
        idx += 1;
    }
    html.len()
}

fn parse_tag_name(after_open: &str) -> &str {
    let end = after_open
        .bytes()
        .position(|b| !(b.is_ascii_alphanumeric() || b == b'-' || b == b':'))
        .unwrap_or(after_open.len());
    &after_open[..end]
}

fn skip_tag_kind(name: &str) -> Option<&'static str> {
    if name.eq_ignore_ascii_case("code") {
        Some("code")
    } else if name.eq_ignore_ascii_case("pre") {
        Some("pre")
    } else if name.eq_ignore_ascii_case("script") {
        Some("script")
    } else if name.eq_ignore_ascii_case("style") {
        Some("style")
    } else {
        None
    }
}

fn replace_fetch_in_segment(text: &str, out: &mut String) {
    static RE: std::sync::LazyLock<Regex> = std::sync::LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:fetch|fetches|fetched|fetching)\b").unwrap()
    });
    let mut last = 0;
    for m in RE.find_iter(text) {
        out.push_str(&text[last..m.start()]);
        let matched = m.as_str();
        let (lower, title, upper) = match matched.to_ascii_lowercase().as_str() {
            "fetch" => ("get", "Get", "GET"),
            "fetches" => ("gets", "Gets", "GETS"),
            "fetched" => ("got", "Got", "GOT"),
            "fetching" => ("getting", "Getting", "GETTING"),
            _ => {
                out.push_str(matched);
                last = m.end();
                continue;
            }
        };
        let replacement = if matched.bytes().all(|b| b.is_ascii_uppercase()) {
            upper
        } else if matched
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_uppercase)
            && matched[1..].bytes().all(|b| b.is_ascii_lowercase())
        {
            title
        } else {
            lower
        };
        out.push_str(replacement);
        last = m.end();
    }
    out.push_str(&text[last..]);
}

/// Rewrites whole-word `fetch` forms (`fetch`/`fetches`/`fetched`/`fetching`) to `get`/`gets`/`got`/`getting`
/// in slide HTML text nodes only, preserving tags (including quoted `>`), comments, and content
/// inside `<code>`, `<pre>`, `<script>`, and `<style>` elements (tracking nesting).
fn rewrite_fetch_in_html(html: &str) -> String {
    let has_fetch = html
        .as_bytes()
        .windows(5)
        .any(|w| w.eq_ignore_ascii_case(b"fetch"));
    if !has_fetch && !html.contains('&') {
        return html.to_owned();
    }
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut skip_stack: Vec<&'static str> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            match bytes.get(i + 1) {
                Some(b'!') => {
                    let end = if html[i..].starts_with("<!--") {
                        html[i + 4..]
                            .find("-->")
                            .map_or(html.len(), |p| i + 4 + p + 3)
                    } else {
                        find_tag_end(bytes, i + 2).map_or(html.len(), |(e, _)| e)
                    };
                    out.push_str(&html[i..end]);
                    i = end;
                    continue;
                }
                Some(b'/') => {
                    let end = find_tag_end(bytes, i + 2).map_or(html.len(), |(e, _)| e);
                    let name = parse_tag_name(&html[i + 2..end]);
                    if let Some(tag) = skip_tag_kind(name)
                        && let Some(pos) = skip_stack.iter().rposition(|t| *t == tag)
                    {
                        skip_stack.truncate(pos);
                    }
                    out.push_str(&html[i..end]);
                    i = end;
                    continue;
                }
                Some(b) if b.is_ascii_alphabetic() => {
                    let Some((end, self_closing)) = find_tag_end(bytes, i + 1) else {
                        out.push_str(&html[i..]);
                        break;
                    };
                    let name = parse_tag_name(&html[i + 1..end]);
                    out.push_str(&html[i..end]);
                    i = end;
                    if !self_closing {
                        if name.eq_ignore_ascii_case("script") || name.eq_ignore_ascii_case("style")
                        {
                            let raw_end = find_raw_text_end(html, i, name);
                            out.push_str(&html[i..raw_end]);
                            i = raw_end;
                        } else if let Some(tag) = skip_tag_kind(name) {
                            skip_stack.push(tag);
                        }
                    }
                    continue;
                }
                _ => {}
            }
        }
        let mut j = if bytes[i] == b'<' { i + 1 } else { i };
        while j < bytes.len() {
            if bytes[j] == b'<'
                && bytes
                    .get(j + 1)
                    .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'/' || *b == b'!')
            {
                break;
            }
            j += 1;
        }
        let decoded = decode_html_entities(&html[i..j], true);
        if skip_stack.is_empty() {
            replace_fetch_in_segment(&decoded, &mut out);
        } else {
            out.push_str(&decoded);
        }
        i = j;
    }
    out
}

struct SplitTopic {
    question_id: String,
    topic_id: String,
}

fn topic_words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// An omitted tag can be restored when a unique slide names the concept and has the
/// strongest overlap with the question. Never link a question by position or use an
/// unrelated taught ID as a fallback: topic recaps load the tagged slides verbatim.
fn attach_untaught_topics(lesson: &mut Value) -> bool {
    let (Some(slides), Some(test)) = (lesson["slides"].as_array(), lesson["test"].as_array())
    else {
        return false;
    };
    let taught: HashSet<String> = slides
        .iter()
        .filter_map(|slide| slide["topic_ids"].as_array())
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    let slide_words: Vec<_> = slides
        .iter()
        .map(|slide| {
            let visible = visible_text(slide["html"].as_str().unwrap_or_default());
            let spoken = slide["narration"].as_str().unwrap_or_default();
            topic_words(&format!("{visible} {spoken}"))
                .into_iter()
                .collect::<HashSet<_>>()
        })
        .collect();
    let mut additions = BTreeMap::new();
    for question in test {
        let Some(topic) = question["topic_id"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
        else {
            continue;
        };
        if taught.contains(topic) {
            continue;
        }
        let label = topic_words(topic);
        if label.is_empty() || !label.iter().any(|word| word.chars().count() >= 3) {
            continue;
        }
        let correct = question["answer_index"]
            .as_u64()
            .and_then(|i| usize::try_from(i).ok())
            .and_then(|i| question["choices"].get(i))
            .and_then(Value::as_str);
        let evidence: HashSet<String> = [question["explanation"].as_str(), correct]
            .into_iter()
            .flatten()
            .flat_map(topic_words)
            .filter(|word| word.chars().count() >= 4 && !label.contains(word))
            .collect();
        let mut best = None;
        let mut best_score = 0;
        for (index, words) in slide_words.iter().enumerate() {
            if !label.iter().all(|word| words.contains(word))
                || !slides[index]["topic_ids"].as_array().is_some_and(|ids| {
                    ids.iter()
                        .all(|id| id.as_str().is_some_and(|s| !s.trim().is_empty()))
                })
            {
                continue;
            }
            let score = words.intersection(&evidence).count();
            if score > best_score {
                best = Some(index);
                best_score = score;
            } else if score == best_score {
                best = None;
            }
        }
        // Multiple questions can share the missing ID. Only attach it if they
        // independently identify the same teaching slide.
        additions
            .entry(topic.to_owned())
            .and_modify(|previous| {
                if *previous != best {
                    *previous = None;
                }
            })
            .or_insert(best);
    }
    let slides = lesson["slides"]
        .as_array_mut()
        .expect("checked slide array");
    let mut changed = false;
    for (topic, index) in additions {
        let Some(index) = index else { continue };
        slides[index]["topic_ids"]
            .as_array_mut()
            .expect("checked topic array")
            .push(json!(topic));
        changed = true;
    }
    changed
}

/// Allow a spelling-only difference in retry metadata when variant_of uniquely identifies
/// the source. A pool spanning distinct sources still needs the duplicate-topic split.
fn align_variant_topics(lesson: &mut Value) -> bool {
    let Some(test) = lesson["test"].as_array() else {
        return false;
    };
    let mut sources = HashMap::new();
    for question in test {
        let (Some(id), Some(topic)) = (
            question["question_id"].as_str(),
            question["topic_id"].as_str(),
        ) else {
            return false;
        };
        if id.trim().is_empty() || sources.insert(id.to_owned(), topic.to_owned()).is_some() {
            return false;
        }
    }
    let known_topics: HashSet<String> = lesson["slides"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|slide| slide["topic_ids"].as_array())
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .chain(sources.values().cloned())
        .collect();
    let Some(pools) = lesson.get_mut("variant_pool").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut pool_spellings = HashMap::new();
    for pool in pools.iter() {
        if let Some(topic) = pool["topic_id"].as_str() {
            *pool_spellings.entry(topic_words(topic)).or_insert(0) += 1;
        }
    }
    let mut changed = false;
    for pool in pools {
        let (Some(original), Some(variants)) =
            (pool["topic_id"].as_str(), pool["variants"].as_array())
        else {
            continue;
        };
        let Some(topic) = variants
            .first()
            .and_then(|variant| sources.get(variant["variant_of"].as_str()?))
        else {
            continue;
        };
        let label = topic_words(topic);
        let same_spelling = |candidate: &str| {
            candidate == topic
                || (!known_topics.contains(candidate) && topic_words(candidate) == label)
        };
        if label.is_empty()
            || !same_spelling(original)
            || (original != topic && pool_spellings[&label] != 1)
            || !variants.iter().all(|variant| {
                variant["variant_of"]
                    .as_str()
                    .and_then(|id| sources.get(id))
                    == Some(topic)
                    && variant["topic_id"].as_str().is_some_and(same_spelling)
            })
        {
            continue;
        }
        changed |= original != topic;
        pool["topic_id"] = json!(topic);
        for variant in pool["variants"].as_array_mut().expect("checked variants") {
            changed |= variant["topic_id"] != *topic;
            variant["topic_id"] = json!(topic);
        }
    }
    changed
}

/// Drop repeated identical options only when the variant explicitly marked the source's
/// exact answer and two distinct choices remain. Source questions still require a rewrite
/// when they have duplicate choices.
fn dedupe_variant_choices(variant: &mut Value, correct: &Value) -> bool {
    let Some(choices) = variant["choices"].as_array() else {
        return false;
    };
    let Some(answer) = variant["answer_index"]
        .as_u64()
        .and_then(|i| usize::try_from(i).ok())
    else {
        return false;
    };
    if !correct.is_string() || choices.get(answer) != Some(correct) {
        return false;
    }
    let mut distinct = Vec::new();
    let mut normalized = HashSet::new();
    for choice in choices {
        let Some(text) = choice.as_str() else {
            return false;
        };
        if !distinct.contains(&choice) {
            if text.trim().is_empty() || !normalized.insert(text.trim().to_lowercase()) {
                return false;
            }
            distinct.push(choice);
        }
    }
    if distinct.len() < MIN_CHOICES
        || distinct.len() >= choices.len()
        || distinct.len() > MAX_CHOICES
    {
        return false;
    }
    let index = distinct
        .iter()
        .position(|choice| *choice == correct)
        .expect("answer retained");
    variant["choices"] = json!(distinct);
    variant["answer_index"] = json!(index);
    true
}

/// Keep the first source on the original topic. Give each later source a new ID and teach it on
/// every slide that already teaches the original. The plan is built before mutating provider JSON.
fn split_duplicate_question_topics(lesson: &mut Value) -> Option<()> {
    let test = lesson["test"].as_array()?;
    let taught: HashSet<&str> = lesson["slides"]
        .as_array()?
        .iter()
        .filter_map(|slide| slide["topic_ids"].as_array())
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let mut reserved: HashSet<String> = taught.iter().map(|topic| (*topic).to_owned()).collect();
    reserved.extend(
        test.iter()
            .filter_map(|question| question["topic_id"].as_str())
            .map(str::to_owned),
    );
    for pool in lesson["variant_pool"].as_array().into_iter().flatten() {
        reserved.extend(pool["topic_id"].as_str().map(str::to_owned));
        reserved.extend(
            pool["variants"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|variant| variant["topic_id"].as_str())
                .map(str::to_owned),
        );
    }

    let (mut seen_questions, mut seen_topics) = (HashSet::new(), HashSet::new());
    let mut splits: HashMap<String, Vec<SplitTopic>> = HashMap::new();
    for question in test {
        let id = question["question_id"].as_str()?;
        if id.trim().is_empty() || !seen_questions.insert(id) {
            return None;
        }
        let topic = question["topic_id"].as_str()?;
        if topic.trim().is_empty() || !taught.contains(topic) || seen_topics.insert(topic) {
            continue;
        }
        let slug = topic
            .split(|c: char| !c.is_ascii_alphanumeric())
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("-")
            .to_ascii_lowercase();
        let base = if slug.is_empty() { "topic" } else { &slug };
        let derived = (2..)
            .map(|suffix| format!("{base}-{suffix}"))
            .find(|id| reserved.insert(id.clone()))?;
        splits
            .entry(topic.to_owned())
            .or_default()
            .push(SplitTopic {
                question_id: id.to_owned(),
                topic_id: derived,
            });
    }
    if splits.is_empty() {
        return None;
    }
    if let Some(pools) = lesson.get("variant_pool") {
        lesson["variant_pool"] = Value::Array(split_variant_pools(pools.as_array()?, &splits)?);
    }

    for question in lesson["test"].as_array_mut()? {
        if let Some(split) = splits
            .get(question["topic_id"].as_str()?)
            .and_then(|topics| {
                topics
                    .iter()
                    .find(|split| question["question_id"] == split.question_id)
            })
        {
            question["topic_id"] = Value::String(split.topic_id.clone());
        }
    }
    for slide in lesson["slides"].as_array_mut()? {
        if let Some(topics) = slide.get_mut("topic_ids").and_then(Value::as_array_mut) {
            let mut seen = HashSet::new();
            let derived: Vec<Value> = topics
                .iter()
                .filter_map(Value::as_str)
                .filter(|topic| seen.insert(*topic))
                .filter_map(|topic| splits.get(topic))
                .flatten()
                .map(|split| Value::String(split.topic_id.clone()))
                .collect();
            topics.extend(derived);
        }
    }
    Some(())
}

/// A shared pool can contain variants of several sources. Partition it by `variant_of`, keeping
/// the pool and variant topic IDs in sync with their source questions.
fn split_variant_pools(
    pools: &[Value],
    splits: &HashMap<String, Vec<SplitTopic>>,
) -> Option<Vec<Value>> {
    let mut repaired = Vec::new();
    for pool in pools {
        let topic = pool["topic_id"].as_str().unwrap_or_default();
        let Some(sources) = splits.get(topic) else {
            repaired.push(pool.clone());
            continue;
        };
        let mut by_topic: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
        let (mut ids, mut prompts) = (HashSet::new(), HashSet::new());
        for variant in pool["variants"].as_array()? {
            // Splitting the pool must not hide an invalid link or a repeated ID or prompt.
            if variant["topic_id"].as_str() != Some(topic)
                || !ids.insert(variant["question_id"].as_str()?)
                || !prompts.insert(variant["prompt"].as_str()?.trim().to_lowercase())
            {
                return None;
            }
            let source_id = variant["variant_of"].as_str()?;
            let target = sources
                .iter()
                .find(|split| split.question_id == source_id)
                .map_or(topic, |split| split.topic_id.as_str());
            let mut variant = variant.clone();
            variant["topic_id"] = Value::String(target.to_owned());
            by_topic.entry(target).or_default().push(variant);
        }
        if by_topic.is_empty() {
            by_topic.insert(topic, Vec::new());
        }
        for (target, variants) in by_topic {
            let mut pool = pool.clone();
            pool["topic_id"] = Value::String(target.to_owned());
            pool["variants"] = Value::Array(variants);
            repaired.push(pool);
        }
    }
    Some(repaired)
}

/// Persistence stores only one retry pool per topic. Fold repeated rows only when their
/// variants all point to the same source and have unique identities and prompts.
fn merge_variant_pools(lesson: &mut Value) -> bool {
    let Some(pools) = lesson.get_mut("variant_pool").and_then(Value::as_array_mut) else {
        return false;
    };
    let mut merged: Vec<Value> = Vec::new();
    let mut positions: HashMap<String, usize> = HashMap::new();
    for pool in pools.iter() {
        let Some(topic) = pool["topic_id"].as_str().filter(|s| !s.trim().is_empty()) else {
            merged.push(pool.clone());
            continue;
        };
        let Some(&index) = positions.get(topic) else {
            positions.insert(topic.to_owned(), merged.len());
            merged.push(pool.clone());
            continue;
        };
        let (Some(first), Some(extra)) = (
            merged[index]["variants"].as_array(),
            pool["variants"].as_array(),
        ) else {
            return false;
        };
        let variants = first.iter().chain(extra);
        let source = variants
            .clone()
            .next()
            .and_then(|v| v["variant_of"].as_str());
        let mut ids = HashSet::new();
        let mut prompts = HashSet::new();
        if source.is_none_or(|s| s.trim().is_empty())
            || !variants.clone().all(|v| {
                v["topic_id"].as_str() == Some(topic)
                    && v["variant_of"].as_str() == source
                    && v["question_id"].as_str().is_some_and(|id| ids.insert(id))
                    && v["prompt"]
                        .as_str()
                        .is_some_and(|prompt| prompts.insert(prompt.trim().to_lowercase()))
            })
        {
            return false;
        }
        merged[index]["variants"] = Value::Array(variants.cloned().collect());
    }
    if merged.len() == pools.len() {
        return false;
    }
    *pools = merged;
    true
}

/// Deterministic fix-up before acceptance: omitted topic tags are attached to teaching slides,
/// and duplicate source question topic IDs are split across test, slides and retry pools.
/// Region metadata and timeline cues are aligned with the slide. Each slide's `duration_ms` is raised to 400 ms per
/// narration word (at most the 60 s slide maximum); unambiguous HTML entities in `slide.html` are
/// decoded to characters; whole-word `fetch`/`fetches`/`fetched`/`fetching` in `slide.html` text
/// nodes (outside tags, comments, and `<code>`/`<pre>`/`<script>`/`<style>`) are rewritten to
/// `get`/`gets`/`got`/`getting` preserving case shape; timeline steps whose `target` is not an
/// element id in the slide are dropped; a variant whose choices repeat its source question in the
/// same order is rotated with `reorder_choices` (the same rule the retry pool uses when it is
/// exhausted), so the correct text and answer stay identical; a variant whose choices are a
/// reordering of the source choices gets `answer_index` pointing at the source's correct text.
/// Everything else is left for `validate_lesson`; `None` means nothing changed.
pub fn prepare_lesson(text: &str) -> Option<String> {
    let mut v: serde_json::Value = serde_json::from_str(text).ok()?;
    let sources: std::collections::HashMap<String, (serde_json::Value, serde_json::Value)> =
        v["test"]
            .as_array()?
            .iter()
            .filter_map(|q| {
                let correct = q["choices"]
                    .get(q["answer_index"].as_u64()? as usize)?
                    .clone();
                Some((
                    q["question_id"].as_str()?.to_owned(),
                    (q["choices"].clone(), correct),
                ))
            })
            .collect();
    let mut changed = attach_untaught_topics(&mut v);
    changed |= align_variant_topics(&mut v);
    changed |= split_duplicate_question_topics(&mut v).is_some();
    changed |= merge_variant_pools(&mut v);
    // Speaking time is arithmetic, not judgement: raise each slide to the rate the prompt asks for.
    let slides = v
        .get_mut("slides")
        .and_then(serde_json::Value::as_array_mut);
    for slide in slides.into_iter().flatten() {
        if let Some(html) = slide.get("html").and_then(serde_json::Value::as_str) {
            let rewritten = rewrite_fetch_in_html(html);
            if rewritten != html {
                slide["html"] = serde_json::Value::String(rewritten);
                changed = true;
            }
        }
        // Anchor only a unique, unambiguous slot reference first. Then drop targets
        // that still do not resolve to an element id; all other timeline validation remains strict.
        changed |= timeline::anchor_slot_targets(slide);
        if slide
            .get("timeline")
            .is_some_and(serde_json::Value::is_array)
        {
            let ids = timeline::element_ids(slide["html"].as_str().unwrap_or_default());
            let slot_names = timeline::slot_names(slide["html"].as_str().unwrap_or_default());
            if let Some(steps) = slide
                .get_mut("timeline")
                .and_then(serde_json::Value::as_array_mut)
            {
                let before = steps.len();
                steps.retain(|step| {
                    step.get("target")
                        .and_then(serde_json::Value::as_str)
                        .is_none_or(|target| ids.contains(target) || slot_names.contains(target))
                });
                changed |= steps.len() != before;
            }
        }
        let words = slide["narration"]
            .as_str()
            .map_or(0, |n| n.split_whitespace().count() as u64);
        let wanted = (words * MIN_MS_PER_WORD).min(u64::from(MAX_DURATION_MS));
        if slide["duration_ms"].as_u64().is_some_and(|d| d < wanted) {
            slide["duration_ms"] = serde_json::json!(wanted);
            changed = true;
        }
        changed |= timeline::clamp_cues(slide, words);
        changed |= crate::regions::prepare(slide);
    }
    // Provider JSON is unvalidated here: only non-panicking accessors (`get_mut`), so a
    // malformed pool is left for `validate_lesson` to reject.
    let pools = v
        .get_mut("variant_pool")
        .and_then(serde_json::Value::as_array_mut);
    for pool in pools.into_iter().flatten() {
        let variants = pool
            .get_mut("variants")
            .and_then(serde_json::Value::as_array_mut);
        for var in variants.into_iter().flatten() {
            if !var.is_object() {
                continue;
            }
            let Some((source, correct)) = var["variant_of"].as_str().and_then(|id| sources.get(id))
            else {
                continue;
            };
            changed |= dedupe_variant_choices(var, correct);
            // A reordered copy of the source choices must mark the source's correct text.
            let sorted = |c: &serde_json::Value| {
                let mut c: Vec<String> = serde_json::from_value(c.clone()).unwrap_or_default();
                c.sort();
                c
            };
            if &var["choices"] != source && sorted(&var["choices"]) == sorted(source) {
                let Some(at) = var["choices"]
                    .as_array()
                    .and_then(|c| c.iter().position(|c| c == correct))
                else {
                    continue;
                };
                if var["answer_index"] != serde_json::json!(at) {
                    var["answer_index"] = serde_json::json!(at);
                    changed = true;
                }
                continue;
            }
            if &var["choices"] != source {
                continue;
            }
            let Ok(choices) = serde_json::from_value::<Vec<String>>(var["choices"].clone()) else {
                continue;
            };
            // Rotate around the source's correct text, whatever index the variant claimed.
            let Some(index) = choices
                .iter()
                .position(|c| correct == c)
                .and_then(|i| u32::try_from(i).ok())
            else {
                continue;
            };
            if let Ok((rotated, new_index)) = reorder_choices(&choices, index) {
                var["choices"] = serde_json::json!(rotated);
                var["answer_index"] = serde_json::json!(new_index);
                changed = true;
            }
        }
    }
    changed.then(|| v.to_string())
}

/// Production acceptance of one generated lesson, with all validation failures quoted in the one repair.
pub fn check_generated(
    text: &str,
    instructions: &[crate::steering::Instruction],
    cast: &str,
) -> std::result::Result<(), String> {
    if let Some(code) = crate::steering::lesson_output_violation(text, instructions) {
        if code == "malformed_output" {
            return Err("the lesson was rejected as malformed_output (return one complete lesson JSON object; shorten slide HTML if the previous completion was cut off)".into());
        }
        return Err(format!("the lesson was rejected as {code}"));
    }
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let mut errors = validate_lesson_errors(&v, true);
    if let Err(e) = crate::regions::validate_lesson(&v) {
        errors.push(e);
    }
    if !cast.is_empty()
        && let Err(e) = crate::characters::validate_lesson_segments(&v, cast)
    {
        errors.push(e.to_string());
    }
    if errors.is_empty() {
        return Ok(());
    }
    let mut joined = String::new();
    for (i, err) in errors.iter().enumerate() {
        if i > 0 {
            if joined.len() + err.len() > 2800 {
                joined.push_str(&format!(" (+ {} more errors)", errors.len() - i));
                break;
            }
            joined.push_str("; ");
        }
        joined.push_str(err);
    }
    Err(joined)
}

pub fn validate_history(history: &[String]) -> Result<()> {
    for (i, item) in history.iter().enumerate() {
        if item.trim().is_empty() {
            bail!("history item {i} must not be empty");
        }
    }
    Ok(())
}

/// Cyclically shifts choices and calculates the updated answer index for retry pool exhaustion.
pub fn reorder_choices(choices: &[String], answer_index: u32) -> Result<(Vec<String>, u32)> {
    let n = choices.len();
    if !(MIN_CHOICES..=MAX_CHOICES).contains(&n) {
        bail!("choices count must be between {MIN_CHOICES} and {MAX_CHOICES}");
    }
    if (answer_index as usize) >= n {
        bail!("answer_index out of bounds");
    }
    let mut reordered = Vec::with_capacity(n);
    for i in 0..n {
        reordered.push(choices[(i + 1) % n].clone());
    }
    let new_index = ((answer_index as usize + n - 1) % n) as u32;
    Ok((reordered, new_index))
}

/// Validates safe fallback when a retry pool is exhausted or provider is unavailable.
pub fn validate_exhausted_fallback_variant(
    source_choices: &[String],
    source_answer_index: u32,
    fallback_choices: &[String],
    fallback_answer_index: u32,
) -> Result<()> {
    if source_choices.len() != fallback_choices.len() {
        bail!("fallback choices length must match source choices length");
    }
    if fallback_choices == source_choices {
        bail!("fallback choices must be reordered from source");
    }
    if (source_answer_index as usize) >= source_choices.len() {
        bail!("source answer index out of bounds");
    }
    if (fallback_answer_index as usize) >= fallback_choices.len() {
        bail!("fallback answer index out of bounds");
    }
    let src_ans = normalize_answer(&source_choices[source_answer_index as usize]);
    let fb_ans = normalize_answer(&fallback_choices[fallback_answer_index as usize]);
    if src_ans != fb_ans {
        bail!("fallback correct choice must be identical to source correct choice");
    }
    Ok(())
}

#[cfg(test)]
pub mod tests;

pub mod interactions;
pub mod retry;

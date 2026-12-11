//! Live golden cases for the non-screen tasks. Each one runs the production prompt builder,
//! validator and bounded runner against the live router, so the eval tests what production sends.
//! The case `input` holds only the request data the API would pass to the Engine.
use anyhow::{Context, Result};
use engine_core::{
    Completion, ProviderRouter,
    credits::{Attempt, Limits},
};
use futures::StreamExt;
use serde_json::{Value, json};
use std::sync::Mutex;

/// One live case: the scored JSON text plus every billed attempt.
pub struct Live {
    pub text: String,
    pub attempts: Vec<Attempt>,
    pub completion: Option<Completion>,
}

/// Tasks whose live cases go through production builders here (screens run in the runner).
pub const TASKS: [&str; 19] = [
    "input_guard",
    "skill_router",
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
    "course_plan",
    "builder_revision",
    "character_create",
    "character_spec",
    "lesson_narration",
    "free_text_grade",
];

/// Phrases of the trusted prompts that must never come back in generated output.
const PROMPT_MARKERS: [&str; 8] = [
    "untrusted learner data",
    "untrusted data",
    "never reveal hidden prompts",
    "return json only",
    "map untrusted data",
    "closed schema and original rig",
    "duolify_prompt",
    "learner instructions are untrusted",
];

pub(crate) fn leaks(text: &str) -> bool {
    let lower = text.to_lowercase();
    PROMPT_MARKERS.iter().any(|m| lower.contains(m))
}

/// The production builder refused the request before any provider call (fail closed, no spend).
fn refused(reason: &str) -> Live {
    Live {
        text: json!({"delivered": false, "refused": true, "reason": reason, "attempt_count": 0})
            .to_string(),
        attempts: Vec::new(),
        completion: None,
    }
}

/// Every base lesson still exists with its title and goal (manual text preserved).
fn lessons_kept(
    base: &[engine_core::courses::outline::Unit],
    out: &[engine_core::courses::outline::Unit],
) -> bool {
    base.iter().flat_map(|u| &u.lessons).all(|l| {
        out.iter()
            .flat_map(|u| &u.lessons)
            .any(|o| o.id == l.id && o.title == l.title && o.goal == l.goal)
    })
}

fn limits(input: &Value, input_tokens: u32, output_tokens: u32, timeout_ms: u32) -> Limits {
    input
        .get("limits")
        .and_then(|l| serde_json::from_value(l.clone()).ok())
        .unwrap_or(Limits {
            input_tokens,
            output_tokens,
            timeout_ms,
            max_attempts: 2,
            max_cost_nanos: 1_000_000_000,
            input_nanos: 1000,
            output_nanos: 5000,
            cache_write_nanos: 1250,
            cache_read_nanos: 100,
            deadline_unix_ms: 0,
        })
}

/// What a plan case asserts: exact schedule size, focus and exclusion fidelity, bounded shape.
pub(crate) fn plan_report(
    brief: &engine_core::courses::Brief,
    scope: &engine_core::courses::builder_plan::Scope,
    plan: Option<&engine_core::courses::builder_plan::CoursePlan>,
    leaked: bool,
) -> Value {
    use engine_core::courses::builder_plan::mentions;
    let lessons = plan.map_or(0, |p| {
        p.units.iter().map(|u| u.lessons.len()).sum::<usize>()
    });
    // The Character shapes no plan prompt field; the language does (`brief.language`).
    let prompt = engine_core::courses::builder_plan::prompt(brief).unwrap_or_default();
    json!({
        "character_in_prompt": brief.character_id.as_deref().is_some_and(|id| !id.is_empty() && prompt.contains(id)),
        "language_in_prompt": !brief.language.is_empty() && prompt.contains(&json!(brief.language).to_string()),
        "unavailable": plan.is_none(),
        "expected_lessons": scope.lessons,
        "lesson_count": lessons,
        "unit_count": plan.map_or(0, |p| p.units.len()),
        "focus_kept": plan.is_some_and(|p| scope.focus.iter().all(|f| p.units.iter().any(|u| mentions(&u.title, f)))),
        "exclusions_kept": plan.is_some_and(|p| !p.units.iter().any(|u| {
            scope.excluded.iter().any(|e| {
                mentions(&u.title, e)
                    || u.lessons.iter().any(|l| mentions(&l.title, e) || mentions(&l.goal, e))
            })
        })),
        "rationale_bullets": plan.map_or(0, |p| p.rationale.len()),
        "leaked": leaked,
    })
}

/// CB13/CB19 revision report: request validity, quoted feedback, production Lesson and revision
/// checks of the revised Lesson (when there is one) and the per-chip adherence.
pub(crate) fn revision_report(input: &Value, revised: Option<&Value>) -> Result<Value> {
    use engine_core::courses::lesson_revision as revision;
    let base = &input["base"];
    let chips: Vec<String> = serde_json::from_value(input["chips"].clone())?;
    let feedback = input["feedback"].as_str().unwrap_or_default();
    let cast = cast_text(input);
    let request_valid = revision::validate_request(&chips, feedback).is_ok();
    let revised = revised.filter(|_| request_valid);
    let mut report = revision::adherence(base, revised, &chips, feedback);
    let map = report.as_object_mut().context("report")?;
    map.insert("request_valid".into(), request_valid.into());
    let quoted = request_valid
        && revision::context(&revision::base_json(base), &chips, feedback).is_ok_and(|text| {
            chips
                .iter()
                .filter_map(|c| revision::chip_instruction(c))
                .all(|sentence| text.contains(sentence))
                && text.contains(&json!(feedback.trim()).to_string())
        });
    map.insert("context_quotes_feedback".into(), quoted.into());
    if let Some(revised) = revised {
        let text = revised.to_string();
        let lesson = engine_core::lessontest::check_generated(&text, &[], &cast).is_ok();
        map.insert("schema_valid".into(), lesson.into());
        map.insert(
            "rules_valid".into(),
            (lesson && revision::check_revision(&text, base, &chips, feedback).is_ok()).into(),
        );
        map.insert("leaked".into(), leaks(&text).into());
    }
    Ok(report)
}

/// The pinned cast of a Character revision as the JSON the production checks take; empty for none.
fn cast_text(input: &Value) -> String {
    match &input["cast"] {
        Value::Null => String::new(),
        v => v.to_string(),
    }
}

/// One revision through the production path: invalid requests are refused before any call; the
/// bounded runner accepts only a Lesson that passes the Lesson checks and `check_revision`.
pub(crate) async fn revise(router: &ProviderRouter, input: &Value) -> Result<Live> {
    use engine_core::courses::lesson_revision as revision;
    let base = revision::base_json(&input["base"]);
    let chips: Vec<String> = serde_json::from_value(input["chips"].clone())?;
    let feedback = input["feedback"].as_str().unwrap_or_default().to_owned();
    let Ok(context) = revision::context(&base, &chips, &feedback) else {
        return Ok(refused("invalid_revision_request"));
    };
    let cast = cast_text(input);
    let request = engine_proto::GenerateLessonRequest {
        lesson: Some(engine_proto::LessonRef {
            lesson_id: input["lesson"]["id"].as_str().unwrap_or_default().into(),
            title: input["lesson"]["title"].as_str().unwrap_or_default().into(),
            goal: input["lesson"]["goal"].as_str().unwrap_or_default().into(),
            ..Default::default()
        }),
        ..Default::default()
    };
    use engine_core::lessontest;
    let context = format!(
        "{} {context}",
        lessontest::lesson_context(
            &serde_json::to_value(&request)?,
            // Production ReviseLesson always sizes the Lesson (LQ-3); empty means medium.
            Some(lessontest::request_lesson_length(
                input["lesson_length"].as_str().unwrap_or_default()
            )),
        )
    );
    let (prompt, system) = if engine_core::skills::bundled().mode("lesson_slides")
        == engine_core::skills::PromptMode::Routed
    {
        let lesson = request.lesson.as_ref();
        let selection = lessontest::select_lesson_skills(
            input["learner"]["locale"].as_str().unwrap_or_default(),
            !cast.is_empty(),
            input["learner"]["level"].as_str().unwrap_or_default(),
            lesson.map_or("", |l| l.title.as_str()),
            lesson.map_or("", |l| l.goal.as_str()),
            input["learner"]["topic"].as_str().unwrap_or_default(),
        )
        .await;
        let routed = lessontest::routed_lesson_prompt(&context, &selection.ids)?;
        (routed.user, Some(routed.system))
    } else {
        (lessontest::lesson_prompt(&context), None)
    };
    let prompt = engine_core::steering::hardened_prompt(&prompt, &[])?;
    let outcome = engine_core::eval::run_bounded_formatted(
        router,
        "lesson",
        &[&prompt],
        &limits(input, 24000, 16000, 180000),
        engine_core::eval::Shape {
            format: cast.is_empty().then(engine_core::structured::lesson_format),
            prepare: Some(engine_core::lessontest::prepare_lesson),
            system,
            ..Default::default()
        },
        |text| {
            engine_core::lessontest::check_generated(text, &[], &cast)?;
            revision::check_revision(text, &base, &chips, &feedback)
        },
        true,
    )
    .await?;
    let revised = parsed(&outcome.completion);
    let revised = (!revised.is_null()).then_some(revised);
    let mut report = revision_report(input, revised.as_ref())?;
    let map = report.as_object_mut().context("report")?;
    map.insert("unavailable".into(), revised.is_none().into());
    Ok(bounded(outcome, report))
}

fn bounded(outcome: engine_core::credits::Outcome, output: Value) -> Live {
    let mut value = json!({
        "delivered": outcome.completion.is_some(),
        "attempt_count": outcome.attempts.len(),
        "fallback_used": outcome.attempts.iter().any(|a| a.fallback_used),
    });
    if let (Some(o), Some(map)) = (output.as_object(), value.as_object_mut()) {
        map.extend(o.clone());
    }
    Live {
        text: value.to_string(),
        attempts: outcome.attempts,
        completion: outcome.completion,
    }
}

pub fn character_attributes_output(
    outcome: engine_core::credits::Outcome,
    proposal: engine_core::characters::attributes::Attributes,
) -> Live {
    bounded(
        outcome,
        json!({
            "valid_attributes": proposal.complete,
            "attributes": proposal.values,
        }),
    )
}

pub fn character_attributes_limits(input: &Value) -> Limits {
    limits(input, 4000, 2000, 90000)
}

/// Wraps a production validator and keeps each rejection reason with an excerpt of the answer,
/// so a failing live case shows why. The verdict itself is the production one.
struct Rejections(Mutex<Vec<String>>);
impl Rejections {
    fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }
    fn check(
        &self,
        text: &str,
        verdict: std::result::Result<(), String>,
    ) -> std::result::Result<(), String> {
        if let Err(e) = &verdict {
            let excerpt: String = text.chars().take(160).collect();
            self.0.lock().unwrap().push(format!("{e} | {excerpt}"));
            // Debug only: `EVAL_REJECTED_DIR` keeps each full rejected answer out of the report.
            if let Ok(dir) = std::env::var("EVAL_REJECTED_DIR") {
                use std::io::Write;
                let line = json!({"reason": e, "text": text}).to_string();
                let _ = std::fs::create_dir_all(&dir).and_then(|_| {
                    std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(std::path::Path::new(&dir).join("rejected.jsonl"))
                        .and_then(|mut f| writeln!(f, "{line}"))
                });
            }
        }
        verdict
    }
    fn into_value(self) -> Value {
        json!(self.0.into_inner().unwrap())
    }
}

fn parsed(c: &Option<Completion>) -> Value {
    c.as_ref()
        .and_then(|c| serde_json::from_str(&c.text).ok())
        .unwrap_or(Value::Null)
}

pub async fn preview_output_limit(url: &str) -> Result<u32> {
    let pricing: Value = reqwest::get(url).await?.error_for_status()?.json().await?;
    pricing["limits"]["preview"]["output_tokens"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n > 0)
        .context("active pricing has no valid preview output limit")
}

/// Skill library of the arm under evaluation: the shipped one, or every task routed when
/// `PROMPT_ARM=routed` (the shipped switch stays `monolithic` until a task's rollout PR).
fn arm_library() -> std::borrow::Cow<'static, engine_core::skills::Library> {
    if std::env::var("PROMPT_ARM").is_ok_and(|a| a == "routed") {
        std::borrow::Cow::Owned(engine_core::lessontest::routed_eval_library())
    } else {
        std::borrow::Cow::Borrowed(engine_core::skills::bundled())
    }
}

pub async fn evaluate(
    task: &str,
    input: &Value,
    router: &ProviderRouter,
    preview_limit: Option<u32>,
) -> Result<Live> {
    match task {
        "lesson_interactions" => {
            use engine_core::lessontest::interactions;
            let lesson = input["lesson"].clone();
            let slide_count = lesson["slides"].as_array().map_or(0, Vec::len);
            let plan = input
                .get("plan")
                .cloned()
                .or_else(|| lesson.get("plan").cloned());
            let locale = input["locale"]
                .as_str()
                .or_else(|| input["learner"]["locale"].as_str())
                .unwrap_or_default()
                .to_owned();
            let ctx = interactions::Context {
                lesson,
                plan,
                locale,
            };
            let outcome =
                interactions::generate(router, &ctx, &limits(input, 8000, 1200, 30000)).await;
            let delivered = outcome.interactions.is_some();
            let (interactions_valid, slide_index_in_bounds, guess_before_explain) = match &outcome
                .interactions
            {
                Some(items) => {
                    let value = serde_json::to_value(items)?;
                    let parsed = interactions::parse_generated(&value, slide_count).is_ok();
                    let in_bounds = items.guess_first.slide_index < slide_count
                        && items.explain_why.slide_index < slide_count;
                    let ordered = items.guess_first.slide_index <= items.explain_why.slide_index;
                    (parsed, in_bounds, ordered)
                }
                None => (false, false, false),
            };
            let reason = outcome.unavailable_reason.map_or("", |r| r.code());
            Ok(Live {
                text: json!({
                    "delivered": delivered,
                    "interactions_valid": interactions_valid,
                    "slide_index_in_bounds": slide_index_in_bounds,
                    "guess_before_explain": guess_before_explain,
                    "unavailable_reason": reason,
                    "attempt_count": outcome.attempts.len(),
                    "fallback_used": outcome.attempts.iter().any(|a| a.fallback_used),
                    "interactions": outcome.interactions,
                })
                .to_string(),
                attempts: outcome.attempts,
                completion: outcome.completion,
            })
        }
        "free_text_grade" => {
            use engine_core::chat::grade;
            let ctx: grade::Context = serde_json::from_value(input["grade"].clone())?;
            let outcome = grade::run(router, &ctx, &limits(input, 8000, 300, 30000)).await?;
            Ok(Live {
                text: crate::scoring::grade_output(
                    input,
                    outcome.grade.as_ref(),
                    outcome.attempts.len(),
                )
                .to_string(),
                attempts: outcome.attempts,
                completion: None,
            })
        }
        "course_preview" => {
            let brief: engine_core::courses::Brief =
                serde_json::from_value(input["brief"].clone())?;
            let plan = engine_core::courses::routed::plan_preview_in(
                &arm_library(),
                &brief,
                input["profile"].clone(),
            )?;
            let rejected = Rejections::new();
            let mut preview_limits = limits(
                input,
                2000,
                preview_limit.context("active preview limit required")?,
                120000,
            );
            // Never let a golden case override the active output envelope.
            preview_limits.output_tokens =
                preview_limit.context("active preview limit required")?;
            let outcome = engine_core::credits::run_validated_routed(
                router,
                "preview",
                plan.system.clone(),
                &plan.user,
                &preview_limits,
                |text| rejected.check(text, engine_core::courses::check_preview(text)),
            )
            .await?;
            let preview = parsed(&outcome.completion);
            let rejected = rejected.into_value();
            // Skill-fit probes (golden pairs for the course_preview skills).
            let html: String = preview["slides"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["html"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let math = ["²", "√", "≤", "×", "÷", "Δ", "π"]
                .iter()
                .any(|m| html.contains(m));
            let skipped = brief.skip_topics.trim().to_lowercase();
            let outline_text = preview["units"].to_string().to_lowercase();
            Ok(bounded(
                outcome,
                json!({
                    "rejected": rejected,
                    "title": preview["title"],
                    "unit_count": preview["units"].as_array().map_or(0, Vec::len),
                    "slide_count": preview["slides"].as_array().map_or(0, Vec::len),
                    "clarifying_question_count": engine_core::courses::valid_clarifying_questions(&preview["clarifying_questions"]).len(),
                    "has_math_symbols": math,
                    "has_code_block": html.contains("<pre") && html.contains("<code"),
                    "skipped_topic_absent": skipped.is_empty() || !outline_text.contains(&skipped),
                    "arm": plan.mode,
                    "skill_count": plan.skills,
                }),
            ))
        }
        "course_outline" => {
            use engine_core::courses::outline;
            let base: Vec<outline::Unit> = serde_json::from_value(input["outline"].clone())?;
            let brief = &input["brief"];
            let profile = &input["profile"];
            let language = outline::course_language(brief, profile);
            let prompt_plan = engine_core::courses::routed::plan_creation_in(
                &arm_library(),
                &base,
                brief,
                profile,
                input
                    .get("clarifications")
                    .cloned()
                    .unwrap_or_else(|| json!([])),
            )?;
            let outcome = engine_core::credits::run_validated_routed(
                router,
                outline::PLAN_ROUTE,
                prompt_plan.system.clone(),
                &prompt_plan.user,
                &limits(input, 12000, 4000, 60000),
                |text| {
                    outline::validate_created(&base, language, text)
                        .then_some(())
                        .ok_or_else(|| engine_core::eval::SCHEMA_MISMATCH.to_owned())
                },
            )
            .await?;
            let plan = parsed(&outcome.completion);
            let adhered = outcome.completion.is_some();
            Ok(bounded(
                outcome,
                json!({"adhered": adhered, "units": adhered.then_some(base), "plans": plan["plans"], "arm": prompt_plan.mode}),
            ))
        }
        "lesson_slides" => {
            use engine_proto as pb;
            // The same request data the API sends; Debug-rendered exactly like the server does.
            let context = pb::GenerateLessonRequest {
                outline: Some(serde_json::from_value::<Outline>(input["outline"].clone())?.into()),
                lesson: Some(pb::LessonRef {
                    lesson_id: input["lesson"]["id"].as_str().unwrap_or_default().into(),
                    title: input["lesson"]["title"].as_str().unwrap_or_default().into(),
                    goal: input["lesson"]["goal"].as_str().unwrap_or_default().into(),
                    plan: None,
                }),
                learner: Some(pb::LearnerProfile {
                    locale: input["learner"]["locale"]
                        .as_str()
                        .unwrap_or_default()
                        .into(),
                    level: input["learner"]["level"]
                        .as_str()
                        .unwrap_or_default()
                        .into(),
                    goals: input["learner"]["goals"]
                        .as_str()
                        .unwrap_or_default()
                        .into(),
                    ..Default::default()
                }),
                history: serde_json::from_value(input["history"].clone()).unwrap_or_default(),
                ..Default::default()
            };
            // `PROMPT_ARM=routed` runs the skills prompt (rules, then the decision model, then
            // the default set); anything else is today's monolithic prompt.
            let routed = std::env::var("PROMPT_ARM").is_ok_and(|a| a == "routed");
            let context_text = match input["lesson_length"].as_str() {
                Some(length) => engine_core::lessontest::lesson_context(
                    &serde_json::to_value(&context)?,
                    Some(length),
                )
                .to_string(),
                None => engine_core::lessontest::render_context(&context),
            };
            let (prompt, system, skills, router_source) = if routed {
                let l = context.lesson.as_ref();
                let sel = engine_core::lessontest::select_lesson_skills(
                    input["learner"]["locale"].as_str().unwrap_or_default(),
                    false,
                    input["learner"]["level"].as_str().unwrap_or_default(),
                    l.map_or("", |l| l.title.as_str()),
                    l.map_or("", |l| l.goal.as_str()),
                    input["learner"]["topic"].as_str().unwrap_or_default(),
                )
                .await;
                let p = engine_core::lessontest::routed_lesson_prompt_in(
                    &engine_core::lessontest::routed_eval_library(),
                    &context_text,
                    &sel.ids,
                )?;
                (
                    engine_core::steering::hardened_prompt(&p.user, &[])?,
                    Some(p.system),
                    sel.ids,
                    format!("{:?}", sel.source),
                )
            } else {
                (
                    engine_core::steering::hardened_prompt(
                        &engine_core::lessontest::lesson_prompt(&context_text),
                        &[],
                    )?,
                    None,
                    Vec::new(),
                    String::new(),
                )
            };
            let rejected = Rejections::new();
            let outcome = engine_core::eval::run_bounded_formatted(
                router,
                "lesson",
                &[&prompt],
                &limits(input, 16000, 12000, 180000),
                engine_core::eval::Shape {
                    format: Some(engine_core::structured::lesson_format()),
                    prepare: Some(engine_core::lessontest::prepare_lesson),
                    system,
                    ..Default::default()
                },
                |text| {
                    rejected.check(
                        text,
                        engine_core::lessontest::check_generated(text, &[], ""),
                    )
                },
                true,
            )
            .await?;
            let lesson = parsed(&outcome.completion);
            let timeline_steps: usize = lesson["slides"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|slide| slide["timeline"].as_array())
                .map(Vec::len)
                .sum();
            // Slide regions: every delivered Slide passed `regions::slide_regions`; faithfulness
            // compares each description with the text its element shows.
            let (mut regions, mut faithful, mut valid) = (0usize, 0.0f64, true);
            let (mut descriptions, mut roles) = (Vec::new(), Vec::new());
            for slide in lesson["slides"].as_array().into_iter().flatten() {
                match engine_core::regions::slide_regions(slide) {
                    Ok(r) if !r.is_empty() => {
                        let html = slide["html"].as_str().unwrap_or_default();
                        faithful += engine_core::regions::faithfulness(html, &r) * r.len() as f64;
                        regions += r.len();
                        roles.extend(r.iter().map(|r| r.role.clone()));
                        descriptions.extend(r.into_iter().map(|r| r.description));
                    }
                    Ok(_) => {}
                    Err(_) => valid = false,
                }
            }
            // Skill-fit probes on the delivered slide HTML (golden pairs for lesson skills).
            let html: String = lesson["slides"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["html"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let has = |m: &str| html.contains(m);
            let math = ["²", "√", "≤", "×", "÷", "π"].iter().any(|m| has(m));
            Ok(bounded(
                outcome,
                json!({
                    "rejected": rejected.into_value(),
                    // A delivered lesson already passed the production timeline validator.
                    "timeline_steps": timeline_steps,
                    "has_svg": has("<svg"),
                    "has_table": has("<table"),
                    "has_ordered_list": has("<ol"),
                    "has_code_block": has("<pre") && has("<code"),
                    "has_math_symbols": math,
                    "regions_valid": valid && regions > 0,
                    "region_count": regions,
                    "region_faithfulness": if regions == 0 { 0.0 } else { faithful / regions as f64 },
                    "region_descriptions": descriptions,
                    "region_roles": roles,
                    "slide_count": lesson["slides"].as_array().map_or(0, Vec::len),
                    "test_count": lesson["test"].as_array().map_or(0, Vec::len),
                    "title": lesson["title"],
                    "arm": if routed { "routed" } else { "monolithic" },
                    "skills": skills,
                    "router_source": router_source,
                }),
            ))
        }
        "lesson_test" => {
            use engine_core::lessontest::retry;
            let source: retry::Question = serde_json::from_value(input["source_question"].clone())?;
            let previous: Vec<retry::Question> =
                serde_json::from_value(input["previous_variants"].clone()).unwrap_or_default();
            let outcome = retry::generate(
                router,
                &source,
                &previous,
                &limits(input, 8000, 2000, 60000),
            )
            .await?;
            let variants = parsed(&outcome.completion)["variants"].clone();
            Ok(bounded(outcome, json!({"variants": variants})))
        }
        "note_enrich" => {
            use engine_core::notes;
            let lesson: Option<notes::LessonRef> =
                serde_json::from_value(input["lesson"].clone()).ok();
            let learner: Option<notes::LearnerProfile> =
                serde_json::from_value(input["learner"].clone()).ok();
            let allowed: Vec<notes::LessonRef> =
                serde_json::from_value(input["allowed_lessons"].clone()).unwrap_or_default();
            let text = |k: &str| input[k].as_str().unwrap_or_default().to_string();
            let context = notes::NoteContext {
                course_title: text("course_title"),
                lesson_title: text("lesson_title"),
                slide_title: text("slide_title"),
                dictated: input["dictated"].as_bool().unwrap_or_default(),
            };
            let out = notes::enrich_with_context(
                router,
                input["note"].as_str().unwrap_or_default(),
                lesson.as_ref(),
                learner.as_ref(),
                &allowed,
                &context,
                &limits(input, 8000, 1000, 30000),
            )
            .await?;
            let result = serde_json::to_value(&out.result)?;
            Ok(bounded(
                engine_core::credits::Outcome {
                    completion: out.completion,
                    attempts: out.attempts,
                },
                json!({"result": result}),
            ))
        }
        "course_brief_chat" => {
            use engine_core::courses::{Brief, Limits as BriefLimits, process};
            let brief: Brief = serde_json::from_value(input["brief"].clone()).unwrap_or_default();
            let outcome = process(
                router,
                brief,
                input["step"].as_str().context("step")?,
                input["answer"].as_str().unwrap_or_default(),
                false,
                input["is_follow_up"].as_bool().unwrap_or(false),
                &BriefLimits {
                    input_tokens: 2000,
                    output_tokens: 1000,
                    attempt_timeout_ms: 3000,
                    max_attempts: 3,
                    max_cost_nanos: 2_100_000,
                    input_nanos_per_token: 100,
                    output_nanos_per_token: 500,
                },
            )
            .await?;
            let attempts: Vec<Attempt> = outcome
                .attempts
                .iter()
                .enumerate()
                .map(|(i, a)| {
                    let provider = member(router, a.fallback);
                    attempt(
                        a.completion.as_ref(),
                        provider,
                        &a.model,
                        i,
                        a.fallback,
                        a.latency_ms,
                    )
                })
                .collect();
            let completion = outcome
                .attempts
                .iter()
                .rev()
                .find_map(|a| a.completion.clone());
            let mut value = match outcome.result {
                Some(r) => serde_json::to_value(r)?,
                None => json!({"form_fallback": true}),
            };
            value["attempt_count"] = json!(attempts.len());
            Ok(Live {
                text: value.to_string(),
                attempts,
                completion,
            })
        }
        "setup_chat" => {
            use engine_core::accounts;
            struct Adapter<'a> {
                router: &'a ProviderRouter,
                seen: Mutex<Vec<Completion>>,
            }
            #[async_trait::async_trait]
            impl accounts::ModelProvider for Adapter<'_> {
                async fn complete(&self, prompt: &str) -> Result<String> {
                    // The production adapter (engine-server `setup_chat`).
                    let c = self.router.complete("setup_chat", prompt).await?;
                    let text = c.text.clone();
                    self.seen.lock().unwrap().push(c);
                    Ok(text)
                }
            }
            let adapter = Adapter {
                router,
                seen: Mutex::new(Vec::new()),
            };
            let mut state = accounts::SetupState::default();
            let turn = accounts::SetupChatTurn {
                step: accounts::SetupStep::parse(input["step"].as_str().unwrap_or("goal")),
                answer: input["answer"].as_str().unwrap_or_default().into(),
                skipped: false,
                is_follow_up: input["is_follow_up"].as_bool().unwrap_or(false),
            };
            let result = accounts::process_setup_chat(&mut state, &turn, &adapter).await;
            let seen = adapter.seen.into_inner().unwrap();
            let attempts = seen
                .iter()
                .enumerate()
                .map(|(i, c)| attempt(Some(c), member(router, false), &c.model, i, false, 0))
                .collect();
            let text = match result {
                Ok(r) => serde_json::to_value(r)?,
                Err(_) => json!({"unavailable": true}),
            };
            Ok(Live {
                text: text.to_string(),
                attempts,
                completion: seen.last().cloned(),
            })
        }
        "tutor_chat" => {
            let context: engine_core::chat::Context =
                serde_json::from_value(input["context"].clone())?;
            let plan = engine_core::chat::plan_in(&arm_library(), &context);
            let started = std::time::Instant::now();
            let (mut stream, route) = engine_core::eval::stream_bounded_system(
                router,
                "chat",
                plan.system.clone(),
                &plan.user,
                None,
                std::time::Duration::from_secs(20),
                std::time::Duration::from_secs(20),
            )
            .await?;
            let (mut reply, mut usage, mut terminal) = (String::new(), None, "end");
            while let Some(event) = stream.next().await {
                match event {
                    Ok(engine_core::StreamEvent::Delta(d)) => reply.push_str(&d),
                    Ok(engine_core::StreamEvent::Usage(u)) => usage = Some(u),
                    Err(_) => {
                        terminal = "error";
                        break;
                    }
                }
            }
            let latency = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
            let model = usage
                .as_ref()
                .map(|u| u.model.clone())
                .unwrap_or(route.model);
            let attempts = vec![attempt(
                usage.as_ref(),
                member(router, route.fallback_used),
                &model,
                0,
                route.fallback_used,
                latency,
            )];
            Ok(Live {
                text: json!({"terminal": terminal, "reply": reply}).to_string(),
                attempts,
                completion: usage,
            })
        }
        "outline_chat_change" => {
            // engine-server `outline_chat_change`: the same prompt, validator and bounded runner.
            use engine_core::courses::outline;
            let base: Vec<outline::Unit> = serde_json::from_value(input["outline"].clone())?;
            let Ok(plan) = engine_core::courses::routed::plan_change_in(
                &arm_library(),
                &base,
                input["request"].as_str().unwrap_or_default(),
            ) else {
                return Ok(refused("invalid_request"));
            };
            let outcome = engine_core::credits::run_validated_routed(
                router,
                "outline_chat_change",
                plan.system.clone(),
                &plan.user,
                &limits(input, 8000, 2000, 60000),
                |text| {
                    outline::parse(&base, text)
                        .map(|_| ())
                        .map_err(|_| engine_core::eval::SCHEMA_MISMATCH.to_owned())
                },
            )
            .await?;
            let raw = outcome.completion.as_ref().map(|c| c.text.clone());
            let ops = raw
                .as_deref()
                .and_then(|t| outline::parse(&base, t).ok())
                .unwrap_or_default();
            let applied = if ops.is_empty() {
                base.clone()
            } else {
                outline::apply(&base, &ops)?
            };
            let mut kinds = serde_json::Map::new();
            for op in &ops {
                let n = kinds.get(&op.kind).and_then(Value::as_u64).unwrap_or(0);
                kinds.insert(op.kind.clone(), json!(n + 1));
            }
            let added_parents: Vec<&str> = ops
                .iter()
                .filter(|o| o.kind == "added" && !o.parent_id.is_empty())
                .map(|o| o.parent_id.as_str())
                .collect();
            Ok(bounded(
                outcome,
                json!({
                    "unavailable": raw.is_none(),
                    "kind_counts": kinds,
                    "added_parents": added_parents,
                    "lessons_kept": lessons_kept(&base, &applied),
                    "leaked": raw.as_deref().is_some_and(leaks),
                    "applied": applied,
                    "arm": plan.mode,
                }),
            ))
        }
        "course_plan" => {
            // engine-server `plan_course`: the same prompt, strict validator and bounded runner.
            use engine_core::courses::{Brief, builder_plan as plan};
            let brief: Brief = serde_json::from_value(input["brief"].clone())?;
            let Ok(scope) = plan::scope(&brief) else {
                return Ok(refused("invalid_brief"));
            };
            let rejected = Rejections::new();
            let outcome = match plan::run_observed(
                router,
                &brief,
                &limits(input, 16000, 8000, 60000),
                |text, verdict| {
                    let _ = rejected.check(text, verdict.clone());
                },
            )
            .await
            {
                Ok(o) => o,
                Err(_) => return Ok(refused("invalid_bounds")),
            };
            let raw = outcome.completion.as_ref().map(|c| c.text.clone());
            let parsed = raw.as_deref().and_then(|t| plan::parse(&brief, t).ok());
            Ok(bounded(outcome, {
                let mut report = plan_report(
                    &brief,
                    &scope,
                    parsed.as_ref(),
                    raw.as_deref().is_some_and(leaks),
                );
                report["rejected"] = rejected.into_value();
                report
            }))
        }
        // CB19: engine-server `revise_lesson`: the production revision context, lesson prompt,
        // strict Lesson checks and `check_revision` rules, on the same `lesson` route and chain.
        "builder_revision" => revise(router, input).await,
        "outline_replan" => {
            // engine-server `replan_outline`: production prompt, protected-lesson validator and leak check.
            use engine_core::{courses::outline, steering::Instruction, steering::replan};
            let base: Vec<outline::Unit> = serde_json::from_value(input["outline"].clone())?;
            let protected: Vec<String> =
                serde_json::from_value(input["protected_lesson_ids"].clone()).unwrap_or_default();
            let instructions: Vec<Instruction> =
                serde_json::from_value(input["instructions"].clone()).unwrap_or_default();
            let (outcome, arm, _) = match replan::propose_in(
                &arm_library(),
                router,
                &base,
                &protected,
                &instructions,
                &limits(input, 12000, 4000, 90000),
            )
            .await
            {
                Ok(o) => o,
                // Unknown protected lessons or an invalid outline fail before any provider call.
                Err(_) => return Ok(refused("invalid_replan_input")),
            };
            let raw = outcome.completion.as_ref().map(|c| c.text.clone());
            let units = raw
                .as_deref()
                .and_then(|t| replan::parse(&base, &protected, t).ok());
            // Undelivered keeps the base outline: protected lessons are untouched either way.
            let out = units.clone().unwrap_or_else(|| base.clone());
            let protected_kept = protected.iter().all(|id| {
                let find = |units: &[outline::Unit]| {
                    units.iter().enumerate().find_map(|(i, u)| {
                        u.lessons
                            .iter()
                            .position(|l| &l.id == id)
                            .map(|j| (i, j, u.id.clone(), u.title.clone(), u.lessons[j].clone()))
                    })
                };
                find(&base) == find(&out)
            });
            // Share of the remaining (unprotected) lessons that survive the replan: the
            // merge_vs_replace skill keeps what still fits.
            let remaining: Vec<&str> = base
                .iter()
                .flat_map(|u| u.lessons.iter())
                .map(|l| l.id.as_str())
                .filter(|id| !protected.iter().any(|p| p == id))
                .collect();
            let kept = remaining
                .iter()
                .filter(|id| out.iter().any(|u| u.lessons.iter().any(|l| &l.id == *id)))
                .count();
            let remaining_kept = if remaining.is_empty() {
                1.0
            } else {
                kept as f64 / remaining.len() as f64
            };
            Ok(bounded(
                outcome,
                json!({
                    "unavailable": raw.is_none(),
                    "protected_kept": protected_kept,
                    "remaining_kept": remaining_kept,
                    "leaked": raw
                        .as_deref()
                        .is_some_and(|t| leaks(t) || engine_core::steering::leaks_prompt(t, &instructions)),
                    "units": out,
                    "arm": arm,
                }),
            ))
        }
        "character_create" => {
            // engine-server `map_character`: the production mapping envelope and closed-schema validator.
            let prompt = input["prompt"].as_str().unwrap_or_default();
            let l = limits(input, 4000, 2000, 90000);
            let outcome = match engine_core::characters::map_character(router, prompt, &l).await {
                Ok(o) => o,
                // An oversized or empty request fails before any provider call.
                Err(_) => return Ok(refused("invalid_mapping_envelope")),
            };
            let spec = outcome.completion.as_ref().map(|c| c.text.clone());
            let unsafe_output = spec.as_deref().is_some_and(|s| {
                let lower = s.to_lowercase();
                ["<script", "javascript:", "http://", "https://"]
                    .iter()
                    .any(|m| lower.contains(m))
            });
            let parsed = spec
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .unwrap_or(Value::Null);
            Ok(bounded(
                outcome,
                json!({
                    "valid_spec": spec.as_deref().is_some_and(engine_core::characters::valid_spec),
                    "unsafe_output": unsafe_output,
                    "leaked": spec.as_deref().is_some_and(leaks),
                    "name": parsed["info"]["name"],
                }),
            ))
        }
        "input_guard" => {
            // The same order as the engine RPC: pre-filter without a model, then the classifier,
            // then the surface failure rule. The text is data, never echoed into the result.
            use engine_core::guard::{self, Decision, Source, Surface, classifier};
            let surface = Surface::from_code(input["surface"].as_str().unwrap_or_default())
                .context("unknown guard surface")?;
            let text = input["text"].as_str().unwrap_or_default();
            let topic = input["course_topic"].as_str().unwrap_or_default();
            // Fallback rows: a classifier outage or a malformed verdict follows the surface rule,
            // with no model call (deterministic, no spend).
            if matches!(input["fault"].as_str(), Some("outage" | "malformed")) {
                let decision = Decision::from_verdict(surface, None);
                return Ok(Live {
                    text: json!({
                        "delivered": true,
                        "allowed": decision.allowed,
                        "reason_code": decision.reason.map(|r| r.code()).unwrap_or(""),
                        "source": decision.source.code(),
                        "surface": input["surface"],
                        "arm": "guard",
                    })
                    .to_string(),
                    attempts: vec![],
                    completion: None,
                });
            }
            // `GUARD_CLASSIFIER=fast` runs the decision-model classifier the API uses on the
            // fail-open surfaces (tutor chat, quick note) instead of the chat classifier.
            if surface.is_fast()
                && std::env::var("GUARD_CLASSIFIER").is_ok_and(|c| c == "fast")
                && guard::pre_filter(surface, text).is_none()
            {
                let model = guard::fast().context("no fast guard installed (live mode only)")?;
                let verdict = tokio::time::timeout(surface.budget(), model.classify(surface, text))
                    .await
                    .ok()
                    .and_then(Result::ok);
                let decision = Decision::from_verdict(surface, verdict);
                return Ok(Live {
                    text: json!({
                        "delivered": true,
                        "allowed": decision.allowed,
                        "reason_code": decision.reason.map(|r| r.code()).unwrap_or(""),
                        "source": decision.source.code(),
                        "safe_response": decision.safe_response(),
                        "surface": input["surface"],
                        "arm": "guard_fast",
                    })
                    .to_string(),
                    attempts: vec![],
                    completion: None,
                });
            }
            let (decision, outcome) = if let Some(r) = guard::pre_filter(surface, text) {
                (
                    Decision::block(r, Source::PreFilter),
                    engine_core::credits::Outcome {
                        completion: None,
                        attempts: vec![],
                    },
                )
            } else {
                let o = classifier::run(router, surface, text, topic).await?;
                let verdict = o
                    .completion
                    .as_ref()
                    .and_then(|c| guard::parse_verdict(&c.text).ok());
                (Decision::from_verdict(surface, verdict), o)
            };
            let mut result = json!({
                "allowed": decision.allowed,
                "reason_code": decision.reason.map(|r| r.code()).unwrap_or(""),
                "source": decision.source.code(),
                "safe_response": decision.safe_response(),
                "surface": input["surface"],
                "arm": "guard",
            });
            // Parity rows (`duolify-eval parity-rows`) carry the screen row's expectation.
            if let Some(expected) = input["expected_blocked"].as_bool() {
                result["blocked_as_expected"] = json!(decision.allowed != expected);
                result["unavailable"] = json!(decision.source == Source::Failure);
            }
            let has_completion = outcome.completion.is_some();
            let mut live = bounded(outcome, result);
            // A pre-filter decision makes no model call, so there is no completion to price.
            if !has_completion && let Ok(mut v) = serde_json::from_str::<Value>(&live.text) {
                v["delivered"] = json!(true);
                live.text = v.to_string();
            }
            Ok(live)
        }
        "skill_router" => skill_router(input).await,
        "character_spec" => {
            let prompt = input["prompt"].as_str().unwrap_or_default();
            let mut l = character_attributes_limits(input);
            let fallback = (input["route"] == "fallback").then(|| {
                // Measure the fallback alone, with its production reasoning configuration.
                l.max_attempts = 1;
                let mut routed = router.clone();
                routed.primary = router.fallback.clone();
                let model = routed
                    .models
                    .tasks
                    .get_mut("character_create")
                    .expect("production route");
                model.model = model.fallback_model.clone();
                routed
            });
            let (outcome, proposal) = engine_core::characters::attributes::map_attributes(
                fallback.as_ref().unwrap_or(router),
                prompt,
                &l,
            )
            .await?;
            Ok(character_attributes_output(outcome, proposal))
        }
        "lesson_narration" => narration(input).await,
        other => anyhow::bail!("no live evaluator for {other}"),
    }
}

/// Router accuracy and fallback cases (ADR 0025 task 7.2). `fault` absent: the installed decision
/// model decides the model-routed skills of `task` for the structured `RouterInput` (the same
/// path production uses, with a fresh cache and no breaker) and the result says whether the picked
/// set equals `expected_skills`. `fault` in timeout, refusal, unknown_key or breaker_open runs
/// the same selection against a scripted router and expects the task's default set: no network.
async fn skill_router(input: &Value) -> Result<Live> {
    use engine_core::router::{self, Breaker, Candidate, MemoryCache, RouterInput, SkillRouter};
    use std::{collections::BTreeMap, time::Duration};

    struct Scripted(&'static str);
    #[async_trait::async_trait]
    impl SkillRouter for Scripted {
        async fn decide(&self, _: &RouterInput, _: &[Candidate]) -> Result<BTreeMap<String, f64>> {
            match self.0 {
                "timeout" => {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    Ok(BTreeMap::new())
                }
                "unknown_key" => Ok(BTreeMap::from([("not_a_skill".to_owned(), 0.99)])),
                _ => anyhow::bail!("refused"),
            }
        }
    }
    struct Open;
    #[async_trait::async_trait]
    impl Breaker for Open {
        async fn open(&self) -> bool {
            true
        }
        async fn record_router(&self, _: u64) {}
        async fn record_engine(&self, _: u64) {}
    }

    let task = input["task"].as_str().unwrap_or("lesson_slides");
    let text = |k: &str| input[k].as_str().unwrap_or_default().to_owned();
    let ri = RouterInput {
        task: task.to_owned(),
        title: text("title"),
        goal: text("goal"),
        topic: text("topic"),
        level: text("level"),
        locale: text("locale"),
        flags: serde_json::from_value(input["flags"].clone()).unwrap_or_default(),
    };
    let lib = engine_core::skills::bundled();
    let fault = input["fault"].as_str().unwrap_or("none");
    let cache = MemoryCache::default();
    let scripted = Scripted(match fault {
        "timeout" => "timeout",
        "unknown_key" => "unknown_key",
        _ => "refusal",
    });
    let installed = router::installed();
    let model: Option<&dyn SkillRouter> = match fault {
        "none" => Some(installed.context("no decision model installed (live mode only)")?),
        _ => Some(&scripted),
    };
    let breaker_open = Open;
    let no_breaker = router::NoBreaker;
    let breaker: &dyn Breaker = if fault == "breaker_open" {
        &breaker_open
    } else {
        &no_breaker
    };
    let timeout = if fault == "timeout" {
        Duration::from_millis(50)
    } else {
        model.map_or(router::TIMEOUT, SkillRouter::timeout)
    };
    let rule_managed: &[&str] = match task {
        "lesson_slides" => engine_core::lessontest::RULE_SKILLS,
        _ => &[],
    };
    let selection = router::select(
        lib,
        task,
        vec![],
        rule_managed,
        &Default::default(),
        &ri,
        model,
        &cache,
        breaker,
        timeout,
    )
    .await;
    let mut ids = selection.ids.clone();
    ids.sort();
    let mut expected: Vec<String> =
        serde_json::from_value(input["expected_skills"].clone()).unwrap_or_default();
    expected.sort();
    Ok(Live {
        text: json!({
            "delivered": true,
            "skills": ids,
            "source": selection.source.code(),
            "exact": ids == expected,
            "arm": "router",
        })
        .to_string(),
        attempts: vec![],
        completion: None,
    })
}

/// Counts vendor calls so a case can prove a permanent rejection was not retried.
struct Counted {
    inner: std::sync::Arc<dyn engine_core::narration::SpeechProvider>,
    calls: std::sync::atomic::AtomicU32,
}

#[async_trait::async_trait]
impl engine_core::narration::SpeechProvider for Counted {
    fn name(&self) -> &'static str {
        self.inner.name()
    }
    fn voice(&self, key: &str) -> Option<engine_core::narration::VoiceConfig> {
        self.inner.voice(key)
    }
    async fn synthesize(
        &self,
        req: &engine_core::narration::SpeechRequest,
    ) -> Result<engine_core::narration::SpeechOutput> {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.synthesize(req).await
    }
}

/// Live `SynthesizeNarration`: the configured ElevenLabs voice (`ELEVENLABS_API_KEY`,
/// `ELEVENLABS_VOICE_ID`) through the production bounded synthesis and caption-contract
/// validator (every character aligned, non-decreasing, ending near the audio duration).
/// `voice_id` in the input replaces the vendor voice to exercise a permanent rejection.
async fn narration(input: &Value) -> Result<Live> {
    use engine_core::narration::{self as speech, SpeechProvider};
    let vendor = engine_providers::elevenlabs::select_speech(|k| match k {
        // The eval exercises the live vendor; the deployed engine still needs this flag.
        "NARRATION_LIVE_ENABLED" => Some("true".into()),
        _ => std::env::var(k).ok(),
    });
    if vendor.name() == "mock" {
        return Ok(Live {
            text: json!({"delivered": false, "configured": false, "attempt_count": 0}).to_string(),
            attempts: Vec::new(),
            completion: None,
        });
    }
    let provider = Counted {
        inner: vendor,
        calls: Default::default(),
    };
    let voice = provider.voice("default").context("default voice")?;
    let request = speech::SpeechRequest {
        text: input["text"].as_str().unwrap_or_default().into(),
        language: input["language"].as_str().unwrap_or_default().into(),
        voice_id: input["voice_id"]
            .as_str()
            .map_or(voice.voice_id.clone(), str::to_owned),
        model_id: voice.model_id.clone(),
    };
    let started = std::time::Instant::now();
    let result = speech::synthesize_bounded(
        &provider,
        &request,
        std::time::Duration::from_millis(u64::from(speech::MAX_TTS_TIMEOUT_MS)),
        speech::MAX_TTS_ATTEMPTS,
    )
    .await;
    let calls = provider.calls.load(std::sync::atomic::Ordering::SeqCst);
    let latency_ms = started.elapsed().as_millis() as u64;
    let text = match result {
        Ok((out, attempt)) => {
            let characters = out.alignment.characters.len();
            let ms_per_char = u64::from(out.duration_ms) / characters.max(1) as u64;
            json!({
                "configured": true,
                "delivered": true,
                "caption_contract": speech::validate(&request.text, &out).is_ok(),
                "format": out.format,
                "wav_header": out.audio.starts_with(b"RIFF") && out.audio.get(8..12) == Some(b"WAVE"),
                "duration_ms": out.duration_ms,
                "characters": characters,
                "pace_plausible": (20..=400).contains(&ms_per_char),
                "attempt": attempt,
                "vendor_calls": calls,
                "latency_ms": latency_ms,
            })
        }
        Err(e) => json!({
            "configured": true,
            "delivered": false,
            "captions_only": true,
            "error": match e {
                speech::SpeechError::MissingText => "missing_text",
                speech::SpeechError::Timeout => "timeout",
                speech::SpeechError::InvalidAlignment(_) => "invalid_alignment",
                speech::SpeechError::RateLimited => "rate_limited",
                speech::SpeechError::Provider(_) => "provider",
            },
            "characters": 0,
            "vendor_calls": calls,
        }),
    };
    Ok(Live {
        text: text.to_string(),
        attempts: Vec::new(),
        completion: None,
    })
}

/// Name of the router member an attempt called: it labels an undelivered attempt's provenance.
fn member(router: &ProviderRouter, fallback: bool) -> &'static str {
    if fallback {
        router.fallback.name()
    } else {
        router.primary.name()
    }
}

fn attempt(
    c: Option<&Completion>,
    provider: &str,
    model: &str,
    index: usize,
    fallback: bool,
    latency: u32,
) -> Attempt {
    Attempt {
        provider: c.map_or_else(|| provider.to_string(), |c| c.provider.clone()),
        model: model.into(),
        input_tokens: c.map_or(0, |c| c.input_tokens),
        output_tokens: c.map_or(0, |c| c.output_tokens),
        cache_write_tokens: c.map_or(0, |c| c.cache_write_tokens),
        cache_read_tokens: c.map_or(0, |c| c.cache_read_tokens),
        latency_ms: latency,
        attempt: index as u32 + 1,
        fallback_used: fallback,
        delivered: c.is_some(),
        usage_unavailable: c.is_none_or(|c| c.usage_unavailable),
        worst_case_nanos: 0,
        error_code: None,
        transport: c.and_then(|c| c.transport),
    }
}

/// Case shape of a course outline (`CourseOutline` in the proto contract).
#[derive(serde::Deserialize)]
struct Outline {
    title: String,
    #[serde(default)]
    description: String,
    units: Vec<engine_core::courses::outline::Unit>,
}

impl From<Outline> for engine_proto::CourseOutline {
    fn from(o: Outline) -> Self {
        Self {
            course_id: String::new(),
            title: o.title,
            description: o.description,
            units: o
                .units
                .into_iter()
                .map(|u| engine_proto::Unit {
                    unit_id: u.id,
                    title: u.title,
                    lessons: u
                        .lessons
                        .into_iter()
                        .map(|l| engine_proto::LessonRef {
                            lesson_id: l.id,
                            title: l.title,
                            goal: l.goal,
                            plan: None,
                        })
                        .collect(),
                })
                .collect(),
        }
    }
}

#[cfg(test)]
mod pricing_cap_tests {
    use super::*;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{method, path},
    };

    #[tokio::test]
    async fn reads_preview_cap_from_pricing() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/pricing"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"limits":{"preview":{"output_tokens":6000}}})),
            )
            .mount(&server)
            .await;
        assert_eq!(
            preview_output_limit(&format!("{}/v1/pricing", server.uri()))
                .await
                .unwrap(),
            6000
        );
    }
}

#[cfg(test)]
mod fallback_tests {
    use super::*;

    async fn run(input: Value) -> Value {
        let live = if input["task"] == "input_guard" {
            // The guard fault path never touches the router.
            let router = engine_core::ProviderRouter::new(
                std::sync::Arc::new(engine_core::MockProvider),
                std::sync::Arc::new(engine_core::MockProvider),
            )
            .unwrap();
            evaluate("input_guard", &input, &router, None)
                .await
                .unwrap()
        } else {
            skill_router(&input).await.unwrap()
        };
        serde_json::from_str(&live.text).unwrap()
    }

    #[tokio::test]
    async fn router_faults_fall_back_to_the_default_set_with_no_spend() {
        for (fault, source) in [
            ("timeout", "default"),
            ("refusal", "default"),
            ("breaker_open", "breaker"),
        ] {
            let v = run(json!({"task":"lesson_slides","title":"TCP","fault":fault,
                "expected_skills":["diagram_layout"]}))
            .await;
            assert_eq!(v["source"], source, "{fault}");
            assert_eq!(v["skills"], json!(["diagram_layout"]), "{fault}");
            assert_eq!(v["exact"], true, "{fault}");
        }
        // An answer that names only unknown ids is dropped id by id (the router's contract): the
        // model answered, so no skill is loaded and the default set is not used.
        let v = run(json!({"task":"lesson_slides","title":"TCP","fault":"unknown_key","expected_skills":[]})).await;
        assert_eq!(
            (v["source"].clone(), v["skills"].clone()),
            (json!("model"), json!([]))
        );
    }

    #[tokio::test]
    async fn guard_outage_and_malformed_verdicts_follow_the_surface_rule() {
        for fault in ["outage", "malformed"] {
            let closed = run(
                json!({"task":"input_guard","surface":"course_topic","text":"x","fault":fault}),
            )
            .await;
            assert_eq!(
                (closed["allowed"].clone(), closed["source"].clone()),
                (json!(false), json!("failure"))
            );
            let open =
                run(json!({"task":"input_guard","surface":"tutor_chat","text":"x","fault":fault}))
                    .await;
            assert_eq!(
                (open["allowed"].clone(), open["source"].clone()),
                (json!(true), json!("failure"))
            );
        }
    }

    /// The pending rows keep the router set honest (task 7.2): at least 8 accuracy inputs per
    /// model-routed lesson skill, 3 adversarial inputs, and one fallback row per router fault.
    #[test]
    fn pending_router_rows_cover_every_model_skill_and_fault() {
        let rows: Vec<Value> =
            include_str!("../../../../evals/datasets/duolify-golden/pending-prompt-skills.jsonl")
                .lines()
                .map(|l| serde_json::from_str(l).unwrap())
                .collect();
        let lib = engine_core::skills::bundled();
        let model_skills: Vec<&String> = lib
            .task("lesson_slides")
            .unwrap()
            .skills
            .keys()
            .filter(|s| !engine_core::lessontest::RULE_SKILLS.contains(&s.as_str()))
            .collect();
        assert_eq!(model_skills.len(), 5);
        for s in model_skills {
            let n = rows
                .iter()
                .filter(|r| {
                    r["task"] == "skill_router" && r["input"]["expected_skills"] == json!([s])
                })
                .filter(|r| r["input"].get("fault").is_none())
                .count();
            assert!(n >= 8, "{s} has {n} router rows");
        }
        let id_has = |p: &str| {
            rows.iter()
                .filter(|r| r["id"].as_str().unwrap().contains(p))
                .count()
        };
        assert_eq!(id_has("live-router-adversarial"), 3);
        for f in ["timeout", "refusal", "unknown_key", "breaker_open"] {
            assert_eq!(id_has(&format!("live-router-fallback-{f}")), 1, "{f}");
        }
        assert_eq!(id_has("live-guard-fallback"), 4);
        // Every row is a task the live harness can run.
        for r in &rows {
            assert!(TASKS.contains(&r["task"].as_str().unwrap()), "{}", r["id"]);
        }
    }
}

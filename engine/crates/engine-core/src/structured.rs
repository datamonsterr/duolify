//! Structured JSON output shared by every JSON-returning task: one extraction rule, the
//! per-task OpenRouter `response_format`, and the corrective message for the one bounded repair.
//!
//! Extraction is deliberately narrow: surrounding whitespace and a single surrounding Markdown
//! code fence are removed, nothing else. Prose, partial JSON and "key: value" answers stay
//! invalid, so a safety verdict is only ever read from schema-valid JSON.
use serde_json::{Value, json};

/// The JSON body of a model answer: trims whitespace and strips one surrounding code fence
/// (```` ``` ```` or ```` ```json ````). Anything else is returned trimmed and unchanged.
pub fn extract_json(raw: &str) -> &str {
    let text = raw.trim();
    let Some(rest) = text.strip_prefix("```") else {
        return text;
    };
    let Some((tag, body)) = rest.split_once('\n') else {
        return text;
    };
    // Only a bare language tag may follow the opening fence.
    if !tag.trim().chars().all(|c| c.is_ascii_alphanumeric()) {
        return text;
    }
    let Some(body) = body.trim_end().strip_suffix("```") else {
        return text;
    };
    // One fence only: an inner fence means this is not a single fenced block.
    if body.contains("```") {
        return text;
    }
    body.trim()
}

/// Closed reason codes of the steering screen (`steering::verdict`).
pub const STEER_REASONS: [&str; 4] = [
    "prompt_injection",
    "unsafe_content",
    "off_topic_for_course",
    "too_long",
];
/// Closed reason codes of the Character screen (`characters::verdict`).
pub const CHARACTER_REASONS: [&str; 6] = [
    "real_person",
    "third_party_ip",
    "sexual_content",
    "age_inappropriate",
    "hateful_content",
    "prompt_injection",
];

fn schema(name: &str, schema: Value) -> Value {
    json!({"type":"json_schema","json_schema":{"name":name,"strict":true,"schema":schema}})
}

fn with_empty(codes: &[&str]) -> Vec<String> {
    std::iter::once("")
        .chain(codes.iter().copied())
        .map(str::to_owned)
        .collect()
}

/// OpenRouter `response_format` per task (see `engine/config/models.toml`). Tasks with a closed
/// schema get strict `json_schema`, other structured tasks use `json_object` with their own
/// validators, and prose tasks (`chat`, `setup_chat`) get none. Both production models list
/// `response_format` and `structured_outputs` in their OpenRouter `supported_parameters`.
pub fn response_format(task: &str) -> Option<Value> {
    let verdict = || {
        json!({"type":"object","properties":{
            "verdict":{"type":"string","enum":["pass","needs_review","block"]},
            "reason_codes":{"type":"array","items":{"type":"string","enum":crate::sharing::CODES}}},
            "required":["verdict","reason_codes"],"additionalProperties":false})
    };
    Some(match task {
        "steer_screen" => schema(
            "steer_screen_verdict",
            json!({"type":"object","properties":{
                "allowed":{"type":"boolean"},
                "reason_code":{"type":"string","enum":with_empty(&STEER_REASONS)}},
                "required":["allowed","reason_code"],"additionalProperties":false}),
        ),
        "input_guard" => schema(
            "input_guard_verdict",
            json!({"type":"object","properties":{
                "allowed":{"type":"boolean"},
                "reason_code":{"type":"string","enum":with_empty(&crate::guard::classifier::reason_codes())}},
                "required":["allowed","reason_code"],"additionalProperties":false}),
        ),
        "character_screen" => schema(
            "character_screen_verdict",
            json!({"type":"object","properties":{
                "approved":{"type":"boolean"},
                "reason_code":{"type":"string","enum":with_empty(&CHARACTER_REASONS)}},
                "required":["approved","reason_code"],"additionalProperties":false}),
        ),
        "course_screen" => schema("course_screen_verdict", verdict()),
        "screen_review" => schema("review_screen_verdict", verdict()),
        "course_brief_chat" => schema(
            "brief_classification",
            json!({"type":"object","properties":{"is_vague":{"type":"boolean"}},
                "required":["is_vague"],"additionalProperties":false}),
        ),
        "note" => schema(
            "note_enrichment",
            json!({"type":"object","properties":{
                "title":{"type":"string"},
                "formatted_body":{"type":"string"},
                "summary":{"type":"string"},
                "tags":{"type":"array","items":{"type":"string"}},
                "links":{"type":"array","items":{"type":"string"}}},
                "required":["title","formatted_body","summary","tags","links"],"additionalProperties":false}),
        ),
        crate::courses::outline::PLAN_ROUTE => {
            let strings = json!({"type":"array","items":{"type":"string"}});
            schema(
                "course_plan",
                json!({"type":"object","additionalProperties":false,"required":["plans"],"properties":{
                    "plans":{"type":"array","items":{"type":"object","additionalProperties":false,
                        "required":["lesson_id","plan"],"properties":{
                            "lesson_id":{"type":"string"},
                            "plan":{"type":"object","additionalProperties":false,
                                "required":["objective","key_points","prerequisite_lesson_ids","misconceptions","example_hint","review_lesson_ids"],
                                "properties":{
                                    "objective":{"type":"string"},"example_hint":{"type":"string"},
                                    "key_points":{"type":"array","items":{"type":"string"},"minItems":2,"maxItems":4},
                                    "misconceptions":{"type":"array","items":{"type":"string"},"minItems":1,"maxItems":3},
                                    "prerequisite_lesson_ids":strings,"review_lesson_ids":strings
                                }}
                        }}}
                }}),
            )
        }
        "preview" => schema(
            "course_preview",
            json!({"type":"object","properties":{
                "title":{"type":"string"},
                "description":{"type":"string"},
                "units":{"type":"array","items":{"type":"object","properties":{
                    "title":{"type":"string"},
                    "lessons":{"type":"array","items":{"type":"object","properties":{
                        "title":{"type":"string"},"goal":{"type":"string"}},
                        "required":["title","goal"],"additionalProperties":false}}},
                    "required":["title","lessons"],"additionalProperties":false}},
                "slides":{"type":"array","items":{"type":"object","properties":{
                    "html":{"type":"string"},"narration":{"type":"string"},
                    "duration_ms":{"type":"integer","minimum":crate::lessontest::MIN_DURATION_MS,"maximum":crate::lessontest::MAX_DURATION_MS}},
                    "required":["html","narration","duration_ms"],"additionalProperties":false}},
                "clarifying_questions":{"type":"array","items":{"type":"object","properties":{
                    "question_id":{"type":"string"},"text":{"type":"string"},
                    "options":{"type":"array","items":{"type":"string"}}},
                    "required":["question_id","text","options"],"additionalProperties":false}}},
                "required":["title","description","units","slides","clarifying_questions"],"additionalProperties":false}),
        ),
        "lesson"
        | "published_copy_lesson"
        | "outline"
        | "outline_chat_change"
        | "outline_replan" => json!({"type":"json_object"}),
        "character_create" => schema(
            "character_spec",
            portable(&serde_json::from_str(crate::characters::SCHEMA).ok()?),
        ),
        _ => return None,
    })
}

/// The closed CharacterSpec schema with only the structured-output keywords every endpoint
/// supports (type, properties, required, additionalProperties, items, enum). Length, count,
/// uniqueness and pattern bounds stay with `characters::valid_spec`.
fn portable(s: &Value) -> Value {
    let Some(o) = s.as_object() else {
        return s.clone();
    };
    let mut out = serde_json::Map::new();
    for (k, v) in o {
        match k.as_str() {
            "type" | "required" | "additionalProperties" | "enum" => {
                out.insert(k.clone(), v.clone());
            }
            "const" => {
                out.insert("enum".into(), json!([v]));
            }
            "items" => {
                out.insert(k.clone(), portable(v));
            }
            "properties" => {
                let props = v
                    .as_object()
                    .map(|p| p.iter().map(|(n, c)| (n.clone(), portable(c))).collect())
                    .unwrap_or_default();
                out.insert(k.clone(), Value::Object(props));
            }
            _ => {}
        }
    }
    Value::Object(out)
}

/// Strict schema for a generated lesson without Character segments (`lessontest::LESSON_SHAPE`).
/// The `lesson` route also serves retry variants, which have another shape, so lesson generation
/// passes this explicitly instead of taking the task default.
pub fn lesson_format() -> Value {
    let question = |variant: bool| {
        let mut props = json!({
            "question_id":{"type":"string"},"topic_id":{"type":"string"},
            "prompt":{"type":"string"},
            "choices":{"type":"array","items":{"type":"string"},"minItems":2},
            "answer_index":{"type":"integer"},"explanation":{"type":"string"}});
        let mut required = vec![
            "question_id",
            "topic_id",
            "prompt",
            "choices",
            "answer_index",
            "explanation",
        ];
        if variant {
            props["variant_of"] = json!({"type":"string"});
            required.push("variant_of");
        }
        json!({"type":"object","properties":props,"required":required,"additionalProperties":false})
    };
    let mut slide = json!({"type":"object","properties":{
        "slide_id":{"type":"string"},"html":{"type":"string"},
        "narration":{"type":"string"},"duration_ms":{"type":"integer","minimum":crate::lessontest::MIN_DURATION_MS,"maximum":crate::lessontest::MAX_DURATION_MS},
        "topic_ids":{"type":"array","items":{"type":"string"},"minItems":1},
        "timeline":crate::lessontest::timeline::schema()},
        "required":["slide_id","html","narration","duration_ms","topic_ids","timeline"],
        "additionalProperties":false});
    // Slide regions (`regions::shape`): required on every Slide while emission is on.
    if crate::regions::config().emit {
        slide["properties"]["regions"] = crate::regions::schema();
        slide["required"]
            .as_array_mut()
            .expect("required list")
            .push(json!("regions"));
    }
    schema(
        "lesson",
        json!({"type":"object","properties":{
            "title":{"type":"string"},
            "slides":{"type":"array","minItems":1,"items":slide},
            "test":{"type":"array","minItems":1,"items":question(false)},
            "variant_pool":{"type":"array","items":{"type":"object","properties":{
                "topic_id":{"type":"string"},
                "variants":{"type":"array","items":question(true)}},
                "required":["topic_id","variants"],"additionalProperties":false}}},
            "required":["title","slides","test","variant_pool"],"additionalProperties":false}),
    )
}

/// Longest previous answer quoted back in a repair message.
pub const REPAIR_QUOTE_CHARS: usize = 600;

/// The corrective user turn for the one bounded repair: quotes the validation error and asks
/// for only the corrected JSON. Learner data is never in this text, only the rejected answer.
pub fn repair_message(error: &str) -> String {
    format!(
        "Your previous answer was rejected: {error}. Reply again with only one JSON object that \
         matches the required schema exactly: no prose, no Markdown fence, only the allowed enum \
         values."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unfenced_json_is_trimmed_only() {
        assert_eq!(extract_json("  {\"a\":1}\n"), "{\"a\":1}");
    }

    #[test]
    fn one_surrounding_fence_is_stripped() {
        assert_eq!(extract_json("```json\n{\"a\":1}\n```"), "{\"a\":1}");
        assert_eq!(extract_json("\n```\n{\"a\":1}\n```  \n"), "{\"a\":1}");
        assert_eq!(extract_json("```JSON\n[1]\n```"), "[1]");
    }

    #[test]
    fn prose_and_partial_answers_stay_unchanged() {
        for raw in [
            "**verdict:** pass",
            "pass",
            "allowed: true",
            "block phishing,personal_data",
            "Here is the JSON: {\"a\":1}",
            "```json\n{\"a\":1}",
            "{\"verdict\":\"pa",
        ] {
            assert_eq!(extract_json(raw), raw.trim(), "{raw}");
            assert!(serde_json::from_str::<Value>(extract_json(raw)).is_err());
        }
    }

    #[test]
    fn text_around_a_fence_or_two_fences_is_not_extracted() {
        let around = "Sure!\n```json\n{\"a\":1}\n```";
        assert_eq!(extract_json(around), around);
        let two = "```json\n{\"a\":1}\n```\n```json\n{\"b\":2}\n```";
        assert_eq!(extract_json(two), two);
        let tagged = "```json extra words\n{\"a\":1}\n```";
        assert_eq!(extract_json(tagged), tagged);
    }

    #[test]
    fn screens_get_strict_schemas_with_closed_enums() {
        for task in [
            "steer_screen",
            "character_screen",
            "course_screen",
            "screen_review",
        ] {
            let f = response_format(task).unwrap();
            assert_eq!(f["type"], "json_schema", "{task}");
            assert_eq!(f["json_schema"]["strict"], true);
            assert_eq!(f["json_schema"]["schema"]["additionalProperties"], false);
        }
        let review = response_format("screen_review").unwrap();
        let codes = &review["json_schema"]["schema"]["properties"]["reason_codes"]["items"]["enum"];
        assert!(codes.as_array().unwrap().contains(&json!("secret")));
        assert!(!codes.as_array().unwrap().contains(&json!("secrets")));
        assert!(!codes.as_array().unwrap().contains(&json!("phishing")));
        let steer = response_format("steer_screen").unwrap();
        assert_eq!(
            steer["json_schema"]["schema"]["properties"]["reason_code"]["enum"][0],
            ""
        );
    }

    #[test]
    fn generation_tasks_get_json_mode_and_prose_tasks_none() {
        assert_eq!(response_format("lesson").unwrap()["type"], "json_object");
        assert_eq!(response_format("outline").unwrap()["type"], "json_object");
        let planner = response_format(crate::courses::outline::PLAN_ROUTE).unwrap();
        assert_eq!(planner["json_schema"]["strict"], true);
        let schema = &planner["json_schema"]["schema"];
        assert_eq!(schema["required"], json!(["plans"]));
        assert_eq!(schema["properties"].as_object().unwrap().len(), 1);
        assert_eq!(schema["additionalProperties"], false);
        let plan = &schema["properties"]["plans"]["items"]["properties"]["plan"];
        assert_eq!(plan["additionalProperties"], false);
        assert_eq!(plan["required"].as_array().unwrap().len(), 6);
        assert_eq!(response_format("preview").unwrap()["type"], "json_schema");
        assert!(response_format("chat").is_none());
        assert!(response_format("setup_chat").is_none());
    }

    #[test]
    fn character_mapping_requests_the_closed_spec_schema() {
        // Live: in JSON mode Hy4 often answered null and GLM nested `personality` inside `info`.
        let f = response_format("character_create").unwrap();
        assert_eq!(f["type"], "json_schema");
        assert_eq!(f["json_schema"]["strict"], true);
        let s = &f["json_schema"]["schema"];
        assert_eq!(s["additionalProperties"], false);
        assert!(
            s["required"]
                .as_array()
                .unwrap()
                .contains(&json!("personality"))
        );
        assert_eq!(
            s["properties"]["personality"]["additionalProperties"],
            false
        );
        assert_eq!(s["properties"]["schema_version"]["enum"], json!([1]));
        // Bounds stay with the validator; the request carries only portable keywords.
        let text = s.to_string();
        for k in [
            "minLength",
            "maxLength",
            "uniqueItems",
            "pattern",
            "\"const\"",
        ] {
            assert!(!text.contains(k), "{k}");
        }
    }

    #[test]
    fn repair_message_quotes_the_error() {
        let m = repair_message("reason_code 'secrets' is not one of secret, personal_data");
        assert!(m.contains("'secrets' is not one of"));
    }
}

#[cfg(test)]
#[path = "structured_builder_tests.rs"]
mod builder_tests;

// Builder JSON has one discriminant and a versioned, typed payload.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderTextRich {
    pub markdown: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskSingle {
    pub checkpoint_id: String,
    pub prompt: String,
    pub options: Vec<BuilderAskSingleOptionsItem>,
    pub allow_other: bool,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskMulti {
    pub checkpoint_id: String,
    pub prompt: String,
    pub options: Vec<BuilderAskMultiOptionsItem>,
    pub selected_ids: Vec<String>,
    pub min: u32,
    pub max: u32,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskScale {
    pub checkpoint_id: String,
    pub field: String,
    pub value: BuilderScaleValue,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub choices: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<u32>,
    pub estimate_count: u32,
    pub estimate_policy_version: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskCharacter {
    pub checkpoint_id: String,
    pub character_refs: Vec<BuilderAskCharacterCharacterRefsItem>,
    pub selected_id: Option<String>,
    pub has_more: bool,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskReceipt {
    pub checkpoint_id: String,
    pub answer_revision: u32,
    pub summary: String,
    pub stale: bool,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderPlan {
    pub plan_revision: u32,
    pub brief_revision: u32,
    pub outline_ref: String,
    pub unit_count: u32,
    pub lesson_count: u32,
    pub steps: Vec<BuilderPlanStepsItem>,
    pub rationale: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderProgressLive {
    pub job_id: String,
    pub sequence: u32,
    pub step_id: String,
    pub completed_count: u32,
    pub total_count: Option<u32>,
    pub checkpoint_ids: Vec<String>,
    pub can_stop: bool,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderConfirmCredits {
    pub quote_id: String,
    pub pricing_version: String,
    pub plan_revision: u32,
    pub preview_version_id: String,
    pub max_credits: u32,
    pub expires_at: String,
    pub approval_action_id: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderPreviewLesson {
    pub course_id: String,
    pub plan_revision: u32,
    pub version_id: String,
    pub version_number: u32,
    pub manifest_ref: String,
    pub slide_count: u32,
    pub duration_ms: u32,
    pub stale: bool,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderPreviewDiff {
    pub base_version_id: String,
    pub version_id: String,
    pub changes: Vec<BuilderPreviewDiffChangesItem>,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderStatusError {
    pub job_id: Option<String>,
    pub reason_code: String,
    pub safe_checkpoint_ids: Vec<String>,
    pub retry_action_id: Option<String>,
    pub retry_after_seconds: Option<u32>,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderCheckpoint {
    pub checkpoint_id: String,
    pub group_id: String,
    pub answer_revision: u32,
    pub state: String,
    pub stale: bool,
    pub completed_count: u32,
    pub total_count: u32,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAction {
    pub action_id: String,
    pub kind: String,
    pub expected_session_revision: u32,
    pub target_ids: Vec<String>,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskSingleOptionsItem {
    pub id: String,
    pub label: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskMultiOptionsItem {
    pub id: String,
    pub label: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderAskCharacterCharacterRefsItem {
    pub id: String,
    pub version: u32,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderPlanStepsItem {
    pub id: String,
    pub state: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderPreviewDiffChangesItem {
    pub kind: String,
    pub slide_ids: Vec<String>,
    pub summary: String,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(untagged)]
pub enum BuilderScaleValue {
    Enum(String),
    Integer(u32),
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", content = "payload")]
pub enum BuilderPayload {
    #[serde(rename = "text.rich")]
    TextRich(BuilderTextRich),
    #[serde(rename = "ask.single")]
    AskSingle(BuilderAskSingle),
    #[serde(rename = "ask.multi")]
    AskMulti(BuilderAskMulti),
    #[serde(rename = "ask.scale")]
    AskScale(BuilderAskScale),
    #[serde(rename = "ask.character")]
    AskCharacter(BuilderAskCharacter),
    #[serde(rename = "ask.receipt")]
    AskReceipt(BuilderAskReceipt),
    #[serde(rename = "plan")]
    Plan(BuilderPlan),
    #[serde(rename = "progress.live")]
    ProgressLive(BuilderProgressLive),
    #[serde(rename = "confirm.credits")]
    ConfirmCredits(BuilderConfirmCredits),
    #[serde(rename = "preview.lesson")]
    PreviewLesson(BuilderPreviewLesson),
    #[serde(rename = "preview.diff")]
    PreviewDiff(BuilderPreviewDiff),
    #[serde(rename = "status.error")]
    StatusError(BuilderStatusError),
    #[serde(rename = "checkpoint")]
    Checkpoint(BuilderCheckpoint),
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct BuilderBlock {
    pub block_id: String,
    pub payload_version: u32,
    #[serde(flatten)]
    pub content: BuilderPayload,
    pub actions: Vec<BuilderAction>,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuilderTurn {
    pub schema_version: u32,
    pub session_id: String,
    pub session_revision: u32,
    pub turn_id: String,
    pub blocks: Vec<BuilderBlock>,
}

pub const MAX_BUILDER_TURN_BYTES: usize = 64 * 1024;
const BUILDER_SCHEMA: &str =
    include_str!("../../../../services/api/internal/courses/builder_turn.schema.json");

/// Parse before publication. Validation errors contain no model/provider text.
pub fn parse_builder_turn(raw: &str) -> Result<BuilderTurn, &'static str> {
    if raw.len() > MAX_BUILDER_TURN_BYTES {
        return Err("invalid_response");
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| "invalid_response")?;
    static SHAPE: std::sync::LazyLock<Value> =
        std::sync::LazyLock::new(|| serde_json::from_str(BUILDER_SCHEMA).expect("builder schema"));
    if !builder_shape(&value, &SHAPE) {
        return Err("invalid_response");
    }
    let turn: BuilderTurn = serde_json::from_value(value).map_err(|_| "invalid_response")?;
    if !builder_relationships(&turn) {
        return Err("invalid_response");
    }
    Ok(turn)
}

/// The deliberately small shared JSON Schema vocabulary used by this protocol.
/// Required nullable fields and closed object shapes are checked before typed decoding.
fn builder_shape(v: &Value, s: &Value) -> bool {
    if let Some(choices) = s.get("anyOf").and_then(Value::as_array) {
        return choices.iter().any(|c| builder_shape(v, c));
    }
    if let Some(choices) = s.get("oneOf").and_then(Value::as_array) {
        return choices.iter().filter(|c| builder_shape(v, c)).count() == 1;
    }
    if let Some(c) = s.get("const") {
        return v == c;
    }
    if let Some(choices) = s.get("enum").and_then(Value::as_array)
        && !choices.contains(v)
    {
        return false;
    }
    match s["type"].as_str() {
        Some("object") => {
            let (Some(o), Some(p), Some(required)) = (
                v.as_object(),
                s["properties"].as_object(),
                s["required"].as_array(),
            ) else {
                return false;
            };
            required
                .iter()
                .all(|k| k.as_str().is_some_and(|k| o.contains_key(k)))
                && o.iter()
                    .all(|(k, v)| p.get(k).is_some_and(|s| builder_shape(v, s)))
        }
        Some("array") => {
            let Some(a) = v.as_array() else {
                return false;
            };
            a.len() >= s["minItems"].as_u64().unwrap_or(0) as usize
                && a.len() <= s["maxItems"].as_u64().unwrap_or(u64::MAX) as usize
                && (s["uniqueItems"] != true
                    || a.iter().enumerate().all(|(i, v)| !a[..i].contains(v)))
                && a.iter().all(|v| builder_shape(v, &s["items"]))
        }
        Some("string") => {
            let Some(text) = v.as_str() else {
                return false;
            };
            let n = text.chars().count() as u64;
            if n < s["minLength"].as_u64().unwrap_or(0)
                || n > s["maxLength"].as_u64().unwrap_or(u64::MAX)
            {
                return false;
            }
            match s["pattern"].as_str() {
                None => true,
                Some("^[A-Za-z0-9][A-Za-z0-9_-]*$") => {
                    text.bytes()
                        .next()
                        .is_some_and(|c| c.is_ascii_alphanumeric())
                        && text
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
                }
                Some("^[A-Za-z0-9][A-Za-z0-9._:/-]*$") => {
                    text.bytes()
                        .next()
                        .is_some_and(|c| c.is_ascii_alphanumeric())
                        && text
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"._:/-".contains(&c))
                }
                Some(pattern) => regex::Regex::new(pattern).is_ok_and(|r| r.is_match(text)),
            }
        }
        Some("integer") => v.as_u64().is_some_and(|n| {
            n >= s["minimum"].as_u64().unwrap_or(0)
                && n <= s["maximum"].as_u64().unwrap_or(u64::MAX)
        }),
        Some("boolean") => v.is_boolean(),
        Some("null") => v.is_null(),
        _ => false,
    }
}

fn builder_allowed_actions(payload: &BuilderPayload) -> &'static [&'static str] {
    match payload {
        BuilderPayload::TextRich(_) => &[],
        BuilderPayload::AskSingle(_)
        | BuilderPayload::AskMulti(_)
        | BuilderPayload::AskScale(_) => &["answer"],
        BuilderPayload::AskCharacter(_) => &["select_character", "create_character"],
        BuilderPayload::AskReceipt(_) | BuilderPayload::Checkpoint(_) => &["edit_checkpoint"],
        BuilderPayload::Plan(_) => &[
            "confirm_brief",
            "create_course",
            "change_details",
            "retry_plan",
        ],
        BuilderPayload::ProgressLive(_) => &["stop_job"],
        BuilderPayload::ConfirmCredits(_) => &["approve_version"],
        BuilderPayload::PreviewLesson(_) => &[
            "open_preview",
            "select_version",
            "request_revision",
            "change_details",
        ],
        BuilderPayload::PreviewDiff(_) => &["open_preview", "select_version", "request_revision"],
        BuilderPayload::StatusError(_) => &["retry_job", "retry_plan", "change_details"],
    }
}
fn builder_unique<'a>(ids: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = std::collections::HashSet::new();
    ids.into_iter().all(|id| seen.insert(id))
}
fn builder_payload_valid(block: &BuilderBlock) -> bool {
    match &block.content {
        BuilderPayload::TextRich(p) => {
            static UNSAFE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r"[<>]|\[[^\]]*\]\s*(?:\(|\[)|(?m)^\s*\[[^\]]+\]:|```|[\x00-\x08\x0b\x0c\x0e-\x1f]").unwrap()
            });
            static LIST: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r"(?m)^\s*(?:[-+*]|\d+[.)])\s").unwrap()
            });
            !UNSAFE.is_match(&p.markdown) && LIST.find_iter(&p.markdown).count() <= 5
        }
        BuilderPayload::AskSingle(p) => builder_unique(p.options.iter().map(|o| o.id.as_str())),
        BuilderPayload::AskMulti(p) => {
            builder_unique(p.options.iter().map(|o| o.id.as_str()))
                && p.min <= p.max
                && p.max as usize <= p.options.len()
                && p.selected_ids.len() <= p.max as usize
                && p.selected_ids
                    .iter()
                    .all(|id| p.options.iter().any(|o| &o.id == id))
        }
        BuilderPayload::AskScale(p) => {
            if p.field == "days_per_week" {
                return matches!(p.value, BuilderScaleValue::Integer(1..=7))
                    && p.min == Some(1)
                    && p.max == Some(7)
                    && p.step == Some(1)
                    && p.choices.is_none();
            }
            let allowed: &[&str] = if p.field == "duration" {
                &["2w", "1m", "3m", "ongoing"]
            } else {
                &["3", "5", "10"]
            };
            let (BuilderScaleValue::Enum(value), Some(choices)) = (&p.value, &p.choices) else {
                return false;
            };
            builder_unique(choices.iter().map(String::as_str))
                && choices.contains(value)
                && choices.iter().all(|c| allowed.contains(&c.as_str()))
                && p.min.is_none()
                && p.max.is_none()
                && p.step.is_none()
        }
        BuilderPayload::AskCharacter(p) => {
            builder_unique(p.character_refs.iter().map(|r| r.id.as_str()))
                && p.character_refs.iter().all(|r| r.version > 0)
        }
        BuilderPayload::Plan(p) => {
            builder_unique(p.steps.iter().map(|s| s.id.as_str()))
                && p.unit_count > 0
                && p.lesson_count > 0
        }
        BuilderPayload::ProgressLive(p) => {
            p.total_count.is_none_or(|n| p.completed_count <= n)
                && (p.can_stop || block.actions.is_empty())
        }
        BuilderPayload::ConfirmCredits(p) => {
            block.actions.len() == 1
                && block.actions[0].kind == "approve_version"
                && block.actions[0].action_id == p.approval_action_id
                && block.actions[0].target_ids.contains(&p.quote_id)
                && block.actions[0].target_ids.contains(&p.preview_version_id)
                && builder_date_valid(&p.expires_at)
        }
        BuilderPayload::StatusError(p) => {
            let retries: Vec<_> = block
                .actions
                .iter()
                .filter(|a| ["retry_job", "retry_plan"].contains(&a.kind.as_str()))
                .collect();
            match &p.retry_action_id {
                None => retries.is_empty(),
                Some(id) => !retries.is_empty() && retries.iter().all(|a| &a.action_id == id),
            }
        }
        BuilderPayload::Checkpoint(p) => p.completed_count <= p.total_count,
        _ => true,
    }
}
// RFC3339 quote expiry, including fractional seconds and numeric offsets.
fn builder_date_valid(text: &str) -> bool {
    let Some(calendar) = text.get(..19) else {
        return false;
    };
    let parts: Vec<u32> = calendar
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .filter_map(|s| s.parse().ok())
        .collect();
    if parts.len() != 6 {
        return false;
    }
    let (y, m, d, h, min, s) = (parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]);
    let days = match m {
        4 | 6 | 9 | 11 => 30,
        2 => {
            if y.is_multiple_of(400) || (y.is_multiple_of(4) && !y.is_multiple_of(100)) {
                29
            } else {
                28
            }
        }
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    let offset_valid = if text.ends_with('Z') {
        true
    } else {
        text.get(text.len().saturating_sub(5)..)
            .is_some_and(|offset| {
                let parts: Vec<_> = offset
                    .split(':')
                    .filter_map(|v| v.parse::<u32>().ok())
                    .collect();
                parts.len() == 2 && parts[0] < 24 && parts[1] < 60
            })
    };
    d >= 1 && d <= days && h < 24 && min < 60 && s < 60 && offset_valid
}
fn builder_relationships(turn: &BuilderTurn) -> bool {
    let mut seen = std::collections::HashSet::from([turn.session_id.as_str()]);
    if !seen.insert(turn.turn_id.as_str()) {
        return false;
    }
    let mut interactive = 0;
    for b in &turn.blocks {
        if !seen.insert(b.block_id.as_str()) || !builder_payload_valid(b) {
            return false;
        }
        let mut input = matches!(
            b.content,
            BuilderPayload::AskSingle(_)
                | BuilderPayload::AskMulti(_)
                | BuilderPayload::AskScale(_)
                | BuilderPayload::AskCharacter(_)
                | BuilderPayload::ConfirmCredits(_)
        );
        for a in &b.actions {
            if !seen.insert(a.action_id.as_str())
                || a.expected_session_revision != turn.session_revision
                || !builder_allowed_actions(&b.content).contains(&a.kind.as_str())
            {
                return false;
            }
            let target = match (&b.content, a.kind.as_str()) {
                (BuilderPayload::AskSingle(p), "answer") => Some(&p.checkpoint_id),
                (BuilderPayload::AskMulti(p), "answer") => Some(&p.checkpoint_id),
                (BuilderPayload::AskScale(p), "answer") => Some(&p.checkpoint_id),
                (BuilderPayload::AskCharacter(p), "select_character" | "create_character") => {
                    Some(&p.checkpoint_id)
                }
                (BuilderPayload::AskReceipt(p), "edit_checkpoint") => Some(&p.checkpoint_id),
                (BuilderPayload::Checkpoint(p), "edit_checkpoint") => Some(&p.checkpoint_id),
                (BuilderPayload::ProgressLive(p), "stop_job") => Some(&p.job_id),
                (BuilderPayload::StatusError(p), "retry_job") => p.job_id.as_ref(),
                (
                    BuilderPayload::PreviewLesson(p),
                    "open_preview" | "select_version" | "request_revision",
                ) => Some(&p.version_id),
                (
                    BuilderPayload::PreviewDiff(p),
                    "open_preview" | "select_version" | "request_revision",
                ) => Some(&p.version_id),
                _ => None,
            };
            if target.is_some_and(|id| !a.target_ids.contains(id)) {
                return false;
            }
            input |= [
                "answer",
                "confirm_brief",
                "create_course",
                "approve_version",
                "request_revision",
            ]
            .contains(&a.kind.as_str());
        }
        if input {
            interactive += 1;
            if interactive > 1 {
                return false;
            }
        }
    }
    true
}

pub fn validate_builder_feedback(text: &str, guard_max_characters: usize) -> bool {
    text.len() <= MAX_BUILDER_TURN_BYTES
        && text.chars().count() <= guard_max_characters
        && !text.contains('\0')
}

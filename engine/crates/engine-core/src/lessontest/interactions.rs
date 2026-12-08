//! Checkpoint interaction cards generated with the lesson core (KR-2, design D1-D3).
//!
//! Model output shape (required on every generated Lesson):
//! `interactions: {guess_first: {slide_index, prompt, choices, answer_index},
//! explain_why: {slide_index, prompt, key_ideas, model_answer}, free_recall: {prompt, key_ideas,
//! model_answer}}`. `free_recall` always follows the last Slide.

use serde::Deserialize;
use serde_json::{Value, json};

pub const MAX_PROMPT_CHARS: usize = 300;
pub const MAX_IDEA_CHARS: usize = 200;
pub const MAX_MODEL_ANSWER_CHARS: usize = 800;

/// Prompt rule appended to the lesson shape.
pub const SHAPE: &str = " interactions (plain text, no <>): guess_first precedes concept slide_index (predict, 3-4 choices); explain_why follows worked example slide_index (2-3 key_ideas); free_recall uses plan key points.";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GuessFirst {
    pub slide_index: usize,
    pub prompt: String,
    pub choices: Vec<String>,
    pub answer_index: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExplainWhy {
    pub slide_index: usize,
    pub prompt: String,
    pub key_ideas: Vec<String>,
    pub model_answer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FreeRecall {
    pub prompt: String,
    pub key_ideas: Vec<String>,
    pub model_answer: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Interactions {
    pub guess_first: GuessFirst,
    pub explain_why: ExplainWhy,
    pub free_recall: FreeRecall,
}

/// Key idea ids are positional and stable within one interaction: `k1`, `k2`, ...
pub fn idea_id(index: usize) -> String {
    format!("k{}", index + 1)
}

fn check_text(errors: &mut Vec<String>, field: &str, value: &str, max: usize) {
    let value = value.trim();
    if value.is_empty()
        || value.chars().count() > max
        || value
            .chars()
            .any(|c| c.is_control() || c == '<' || c == '>')
    {
        errors.push(format!(
            "interactions {field} must be single-line plain text of 1 to {max} characters without markup or '<'/'>'"
        ));
    }
}

fn check_ideas(
    errors: &mut Vec<String>,
    field: &str,
    ideas: &[String],
    range: std::ops::RangeInclusive<usize>,
) {
    if !range.contains(&ideas.len()) {
        errors.push(format!(
            "interactions {field}.key_ideas needs {} to {} ideas",
            range.start(),
            range.end()
        ));
    }
    for idea in ideas {
        check_text(errors, &format!("{field}.key_ideas"), idea, MAX_IDEA_CHARS);
    }
}

/// Parses and checks the interactions of one generated lesson against its slide count.
pub fn parse(lesson: &Value) -> Result<Interactions, String> {
    let raw = lesson
        .get("interactions")
        .ok_or("missing interactions (guess_first, explain_why, free_recall)")?;
    let items: Interactions = serde_json::from_value(raw.clone())
        .map_err(|e| format!("interactions do not match the required shape: {e}"))?;
    let slides = lesson["slides"].as_array().map_or(0, Vec::len);
    let mut errors = Vec::new();
    let g = &items.guess_first;
    check_text(
        &mut errors,
        "guess_first.prompt",
        &g.prompt,
        MAX_PROMPT_CHARS,
    );
    if !(3..=4).contains(&g.choices.len()) || g.answer_index >= g.choices.len() {
        errors.push(
            "interactions guess_first needs 3 or 4 choices and an answer_index among them".into(),
        );
    }
    let mut seen = std::collections::HashSet::new();
    for choice in &g.choices {
        check_text(&mut errors, "guess_first.choices", choice, MAX_IDEA_CHARS);
        if !seen.insert(super::normalize_answer(choice)) {
            errors.push("interactions guess_first choices must all differ".into());
        }
    }
    let e = &items.explain_why;
    check_text(
        &mut errors,
        "explain_why.prompt",
        &e.prompt,
        MAX_PROMPT_CHARS,
    );
    check_ideas(&mut errors, "explain_why", &e.key_ideas, 2..=3);
    check_text(
        &mut errors,
        "explain_why.model_answer",
        &e.model_answer,
        MAX_MODEL_ANSWER_CHARS,
    );
    let f = &items.free_recall;
    check_text(
        &mut errors,
        "free_recall.prompt",
        &f.prompt,
        MAX_PROMPT_CHARS,
    );
    check_ideas(&mut errors, "free_recall", &f.key_ideas, 2..=4);
    check_text(
        &mut errors,
        "free_recall.model_answer",
        &f.model_answer,
        MAX_MODEL_ANSWER_CHARS,
    );
    if g.slide_index >= slides || e.slide_index >= slides {
        errors.push(format!(
            "interactions slide_index must be a slide position from 0 to {}",
            slides.saturating_sub(1)
        ));
    } else if g.slide_index > e.slide_index {
        errors.push("interactions guess_first must come before explain_why (guess_first.slide_index <= explain_why.slide_index)".into());
    }
    if !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(items)
}

/// JSON schema fragment for `structured::lesson_format`.
pub fn schema() -> Value {
    let strings = |min: u32, max: u32| json!({"type":"array","items":{"type":"string"},"minItems":min,"maxItems":max});
    json!({"type":"object","properties":{
        "guess_first":{"type":"object","properties":{
            "slide_index":{"type":"integer","minimum":0},
            "prompt":{"type":"string"},
            "choices":strings(3,4),
            "answer_index":{"type":"integer","minimum":0}},
            "required":["slide_index","prompt","choices","answer_index"],"additionalProperties":false},
        "explain_why":{"type":"object","properties":{
            "slide_index":{"type":"integer","minimum":0},
            "prompt":{"type":"string"},
            "key_ideas":strings(2,3),
            "model_answer":{"type":"string"}},
            "required":["slide_index","prompt","key_ideas","model_answer"],"additionalProperties":false},
        "free_recall":{"type":"object","properties":{
            "prompt":{"type":"string"},
            "key_ideas":strings(2,4),
            "model_answer":{"type":"string"}},
            "required":["prompt","key_ideas","model_answer"],"additionalProperties":false}},
        "required":["guess_first","explain_why","free_recall"],"additionalProperties":false})
}

/// A valid interactions object for `slides` slides; used by fixture lessons.
pub fn sample(slides: usize) -> Value {
    let last = slides.saturating_sub(1);
    json!({
        "guess_first": {"slide_index": 1.min(last), "prompt": "What do you predict happens next?", "choices": ["It grows", "It shrinks", "It stays the same"], "answer_index": 0},
        "explain_why": {"slide_index": 2.min(last), "prompt": "Why does the worked example work?", "key_ideas": ["each step follows the rule", "the result is checked"], "model_answer": "Each step follows the rule, and the result is checked at the end."},
        "free_recall": {"prompt": "What do you remember from this lesson?", "key_ideas": ["the core concept", "how to apply it"], "model_answer": "The core concept and how to apply it."}
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lesson(slides: usize, interactions: Value) -> Value {
        json!({"slides": vec![json!({}); slides], "interactions": interactions})
    }

    #[test]
    fn sample_is_valid_on_every_lesson_length() {
        for slides in [3, 5, 8] {
            parse(&lesson(slides, sample(slides))).unwrap();
        }
    }

    #[test]
    fn rejects_missing_or_malformed_interactions() {
        assert!(parse(&json!({"slides": [{}]})).is_err());
        let cases: [(&str, Value); 8] = [
            ("/guess_first/choices", json!(["a", "b"])),
            ("/guess_first/choices", json!(["a", "A ", "b"])),
            ("/guess_first/answer_index", json!(3)),
            ("/guess_first/slide_index", json!(3)),
            ("/explain_why/key_ideas", json!(["only one"])),
            ("/explain_why/model_answer", json!("<b>bold</b>")),
            ("/free_recall/key_ideas", json!(["a", "b", "c", "d", "e"])),
            ("/guess_first/slide_index", json!(2)),
        ];
        for (pointer, value) in cases {
            let mut v = sample(3);
            if pointer == "/guess_first/slide_index" && value == json!(2) {
                v["explain_why"]["slide_index"] = json!(1);
            }
            *v.pointer_mut(pointer).unwrap() = value;
            assert!(parse(&lesson(3, v)).is_err(), "{pointer}");
        }
        let mut extra = sample(3);
        extra["free_recall"]["slide_index"] = json!(2);
        assert!(parse(&lesson(3, extra)).is_err());
    }

    #[test]
    fn idea_ids_are_positional() {
        assert_eq!(idea_id(0), "k1");
        assert_eq!(idea_id(2), "k3");
    }

    #[test]
    fn shape_requires_plain_text_without_angle_brackets() {
        assert!(SHAPE.contains("plain text") && SHAPE.contains("no <>"));
    }

    #[test]
    fn parse_reports_all_invalid_interaction_fields_together() {
        let mut v = sample(3);
        v["guess_first"]["choices"] = json!(["only", "two"]);
        v["explain_why"]["key_ideas"] = json!(["one"]);
        v["free_recall"]["model_answer"] = json!("<b>bold</b>");
        let err = parse(&lesson(3, v)).unwrap_err();
        assert!(err.contains("guess_first"), "{err}");
        assert!(err.contains("explain_why.key_ideas"), "{err}");
        assert!(err.contains("free_recall.model_answer"), "{err}");
    }
}

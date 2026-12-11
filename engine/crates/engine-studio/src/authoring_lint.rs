use crate::{Element, Issue, Lesson, Severity, TextRole};
use serde_json::json;

const SLIDE_WORD_LIMIT: usize = 40;

fn words(text: &str) -> usize {
    text.split_whitespace().count()
}

fn legend_words<'a>(labels: impl Iterator<Item = &'a String>) -> usize {
    labels.map(|label| words(label)).sum()
}

fn visual_words(element: &Element) -> usize {
    match element {
        Element::Text { text, .. } => words(text),
        Element::Character { .. } | Element::Formula { .. } | Element::FormulaSteps { .. } => 0,
        Element::Chart {
            title,
            x_axis,
            y_axis,
            legend,
            series,
            ..
        } => {
            let axis = |axis: &crate::Axis| words(&axis.label) + words(&axis.unit);
            words(title)
                + axis(x_axis)
                + axis(y_axis)
                + if legend.is_empty() {
                    legend_words(series.iter().map(|series| &series.name))
                } else {
                    legend_words(legend.iter())
                }
        }
        Element::Table { columns, rows, .. } => {
            legend_words(columns.iter().chain(rows.iter().flatten()))
        }
        Element::TableCompare { a, b, criteria, .. } => {
            words(a)
                + words(b)
                + criteria
                    .iter()
                    .map(|row| words(&row.label) + words(&row.a) + words(&row.b))
                    .sum::<usize>()
        }
        // Dialogue shows one bubble at a time. Practice counts the longer of a hidden answer
        // and its prompt where they share a surface, or the simultaneously visible labels.
        Element::Dialogue { bubbles, .. } => bubbles
            .iter()
            .map(|bubble| words(&bubble.line))
            .max()
            .unwrap_or(0),
        Element::TapReveal { cards, .. } => cards
            .iter()
            .map(|card| words(&card.front).max(words(&card.back)))
            .sum(),
        Element::FlipCards { pairs, .. } => pairs
            .iter()
            .map(|pair| words(&pair.term).max(words(&pair.meaning)))
            .sum(),
        Element::DragMatch { pairs, .. } => pairs
            .iter()
            .map(|pair| words(&pair.left) + words(&pair.right))
            .sum(),
        Element::QuickCheck {
            prompt, choices, ..
        } => {
            words(prompt)
                + legend_words(choices.iter().map(|choice| &choice.text))
                + choices
                    .iter()
                    .map(|choice| words(&choice.reason))
                    .max()
                    .unwrap_or(0)
        }
        Element::Predict {
            prompt,
            options,
            reveal,
            ..
        } => words(prompt) + legend_words(options.iter()) + words(reveal),
        Element::Diagram {
            title,
            nodes,
            messages,
            shared,
            ..
        } => {
            words(title)
                + nodes.iter().map(|node| words(&node.label)).sum::<usize>()
                + messages
                    .iter()
                    .map(|message| words(&message.label))
                    .sum::<usize>()
                + shared.as_deref().map_or(0, words)
        }
        Element::Code { lines, .. } => legend_words(lines.iter()),
        Element::NumberCounter {
            label,
            prefix,
            suffix,
            ..
        } => words(label) + words(prefix) + words(suffix),
        Element::IconSet { items, .. } => items.iter().map(|item| words(&item.label)).sum(),
        Element::Image { caption, .. } => words(caption),
        Element::Callout { title, body, .. } => words(title) + words(body),
        Element::Progress { label, .. } => words(label),
    }
}

/// Pacing lint for the authoring loop and golden checks, using visible content slots only.
pub fn authoring_text_lints(lesson: &Lesson, index: usize) -> Vec<Issue> {
    let mut issues = Vec::new();
    for (scene_index, scene) in lesson.scenes.iter().enumerate() {
        let base = format!("/lessons/{index}/scenes/{scene_index}");
        let total: usize = scene.elements.iter().map(visual_words).sum();
        if total > SLIDE_WORD_LIMIT {
            issues.push(Issue::warning(
                "text.slide_words",
                format!("{base}/elements"),
                "Use at most 40 visible words on the Slide",
                json!({"actual":total,"maximum":SLIDE_WORD_LIMIT}),
            ));
        }
        for (index, element) in scene.elements.iter().enumerate() {
            if let Element::Text { role, text, .. } = element {
                let max = match role {
                    TextRole::Title => 10,
                    TextRole::Body => 28,
                    TextRole::Caption | TextRole::Callout => 12,
                };
                let count = words(text);
                if count > max {
                    issues.push(Issue::warning(
                        "text.region_words",
                        format!("{base}/elements/{index}/text"),
                        "Shorten the text in this region",
                        json!({"actual":count,"maximum":max}),
                    ));
                }
            }
        }
    }
    issues
}

pub(crate) fn blocking_text_lints(lesson: &Lesson, index: usize) -> Vec<Issue> {
    authoring_text_lints(lesson, index)
        .into_iter()
        .map(|warning| Issue {
            severity: Severity::Error,
            ..warning
        })
        .collect()
}

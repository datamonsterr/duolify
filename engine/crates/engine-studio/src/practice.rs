use std::fmt::Write;

use crate::{Element, MatchPair, compile::sha256, timeline};

pub(crate) const SCRIPT: &str = include_str!("practice.js");
pub(crate) const STYLES: &str = include_str!("practice.css");

pub(crate) fn render(body: &mut String, attrs: &str, scene: &str, element: &Element) {
    let (id, _) = element.placement();
    let (kind, _, _) = element.practice().expect("practice widget");
    let hold = timeline::hold_target(id);
    write!(body, r#"<section {attrs} class="practice" data-studio-widget="{kind}" aria-label="Practice" hidden><span id="{hold}" hidden></span><div class="practice-content" aria-live="polite">"#).unwrap();
    match element {
        Element::TapReveal { cards, .. } => {
            cards_markup(
                body,
                id,
                cards
                    .iter()
                    .map(|card| (card.front.as_str(), card.back.as_str())),
            );
        }
        Element::FlipCards { pairs, .. } => {
            cards_markup(
                body,
                id,
                pairs
                    .iter()
                    .map(|pair| (pair.term.as_str(), pair.meaning.as_str())),
            );
        }
        Element::DragMatch { pairs, .. } => matches(body, pairs, scene),
        Element::QuickCheck {
            prompt, choices, ..
        } => {
            write!(body, r#"<p id="__{id}-prompt" class="practice-prompt">{prompt}</p><div class="practice-options" role="group" aria-labelledby="__{id}-prompt">"#).unwrap();
            for (index, choice) in choices.iter().enumerate() {
                let marked = if choice.marked { " data-marked" } else { "" };
                write!(body, r#"<div><button type="button" data-action="answer" aria-controls="__{id}-reason-{index}"{marked}>{}</button><p id="__{id}-reason-{index}" class="practice-detail" data-feedback hidden>{}</p></div>"#, choice.text, choice.reason).unwrap();
            }
            body.push_str("</div>");
        }
        Element::Predict {
            prompt,
            options,
            reveal,
            ..
        } => {
            write!(body, r#"<p id="__{id}-prompt" class="practice-prompt">{prompt}</p><div class="practice-options" role="group" aria-labelledby="__{id}-prompt">"#).unwrap();
            for option in options {
                write!(body, r#"<button type="button" data-action="answer" aria-controls="__{id}-reveal">{option}</button>"#).unwrap();
            }
            write!(body, r#"</div><p id="__{id}-reveal" class="practice-detail" data-feedback hidden>{reveal}</p>"#).unwrap();
        }
        _ => unreachable!("practice widget"),
    }
    body.push_str(r#"</div><footer class="practice-footer"><p role="status" data-practice-status></p><button type="button" data-action="continue">Continue</button></footer></section>"#);
}

fn cards_markup<'a>(body: &mut String, id: &str, cards: impl Iterator<Item = (&'a str, &'a str)>) {
    body.push_str(r#"<div class="practice-options">"#);
    for (index, (front, back)) in cards.enumerate() {
        let details = format!("__{id}-card-{index}");
        write!(body, r#"<div><button type="button" data-action="card" aria-expanded="false" aria-controls="{details}">{front}</button><p class="practice-detail" id="{details}" hidden>{back}</p></div>"#).unwrap();
    }
    body.push_str("</div>");
}

fn matches(body: &mut String, pairs: &[MatchPair], scene: &str) {
    body.push_str(r#"<p class="practice-prompt">Choose an item in each column to make a pair.</p><div class="practice-options"><div role="group" aria-label="Left items">"#);
    for (index, pair) in pairs.iter().enumerate() {
        write!(body, r#"<button type="button" data-action="left" data-pair="{index}" aria-pressed="false" draggable="true">{}</button>"#, pair.left).unwrap();
    }
    body.push_str(r#"</div><div role="group" aria-label="Right items">"#);
    // Sort per-pair hashes instead of relying on a runtime RNG or target architecture.
    let mut order: Vec<_> = (0..pairs.len()).collect();
    order.sort_by_cached_key(|index| sha256(format!("{scene}:{index}").as_bytes()));
    if order.iter().copied().eq(0..pairs.len()) {
        order.rotate_left(1);
    }
    for index in order {
        write!(
            body,
            r#"<button type="button" data-action="right" data-pair="{index}">{}</button>"#,
            pairs[index].right
        )
        .unwrap();
    }
    body.push_str("</div></div>");
}

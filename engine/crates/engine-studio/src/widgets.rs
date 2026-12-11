//! Trusted renderers for the visual widget families. They emit static HTML and inline
//! SVG in the theme's color variables. Text is drawn in the ink color on the canvas or
//! surface, so every theme keeps its checked contrast.

use std::{f64::consts::TAU, fmt::Write};

use engine_core::lessontest::timeline::Effect;

use crate::{
    DiagramNode, DiagramType, Element, Icon, IconItem, Illustration, Language, Message, Tone,
    timeline::MotionStep,
};

/// Added only to Slides that use these widgets, so other Slides keep their published bytes.
pub(crate) const STYLE: &str = include_str!("widgets.css");

const COUNT_UP_MS: u32 = 1200;
const FOCUS_MS: u32 = 180;

/// Draw a widget element. Returns false for kinds rendered elsewhere.
pub(crate) fn render(
    body: &mut String,
    attrs: &str,
    element: &Element,
    duration: u32,
    steps: &mut Vec<MotionStep>,
) -> bool {
    match element {
        Element::Diagram {
            diagram_type,
            title,
            nodes,
            messages,
            shared,
            ..
        } => {
            write!(
                body,
                r#"<figure {attrs} class="diagram"><figcaption>{title}</figcaption>"#
            )
            .unwrap();
            match diagram_type {
                DiagramType::Flow => flow(body, nodes),
                DiagramType::Tree => tree(body, nodes),
                DiagramType::Cycle => cycle(body, nodes),
                DiagramType::Venn => venn(body, title, nodes, shared.as_deref()),
                DiagramType::Sequence => sequence(body, title, nodes, messages),
            }
            body.push_str("</figure>");
        }
        Element::Code {
            id,
            language,
            lines,
            focus,
            ..
        } => {
            code(body, attrs, id, *language, lines, focus);
            let interval = duration / focus.len().max(1) as u32;
            for index in 0..focus.len() {
                let at = interval * index as u32;
                let target = format!("__{id}-focus-{index}");
                steps.push(MotionStep::timed(
                    at,
                    target.clone(),
                    Effect::Reveal,
                    FOCUS_MS,
                ));
                if index + 1 < focus.len() {
                    steps.push(MotionStep::timed(
                        at + interval,
                        target,
                        Effect::FadeOut,
                        FOCUS_MS,
                    ));
                }
            }
        }
        Element::NumberCounter {
            id,
            value,
            label,
            prefix,
            suffix,
            ..
        } => {
            // The count-up effect needs an element holding only digits.
            write!(
                body,
                r#"<div {attrs} class="counter"><p class="counter-value">{prefix}<span id="{id}-value">{value}</span> <small>{suffix}</small></p><p>{label}</p></div>"#
            )
            .unwrap();
            steps.push(MotionStep::timed(
                0,
                format!("{id}-value"),
                Effect::CountUp,
                COUNT_UP_MS,
            ));
        }
        Element::IconSet { items, .. } => icon_set(body, attrs, items),
        Element::Image {
            illustration,
            alt,
            caption,
            ..
        } => {
            write!(
                body,
                r#"<figure {attrs} class="illustration"><svg viewBox="0 0 320 240" role="img"><title>{alt}</title>{}</svg>"#,
                art(*illustration).trim()
            )
            .unwrap();
            if !caption.is_empty() {
                write!(body, "<figcaption>{caption}</figcaption>").unwrap();
            }
            body.push_str("</figure>");
        }
        Element::Callout {
            id,
            tone,
            title,
            body: text,
            ..
        } => {
            let (name, symbol) = match tone {
                Tone::Info => ("info", Icon::Chat),
                Tone::Tip => ("tip", Icon::Bulb),
                Tone::Warning => ("warning", Icon::Flag),
                Tone::Success => ("success", Icon::Check),
            };
            let (_, region_attrs) = attrs
                .split_once(' ')
                .expect("callout attributes include an id and region");
            write!(
                body,
                r#"<aside {region_attrs} class="callout-card" data-tone="{name}"><div id="{id}">"#
            )
            .unwrap();
            icon(body, symbol);
            write!(body, "<strong>{title}</strong><p>{text}</p></div></aside>").unwrap();
        }
        Element::Progress {
            id,
            label,
            current,
            total,
            ..
        } => {
            write!(
                body,
                r#"<div {attrs} class="progress"><p>{label}</p><div class="segments" aria-hidden="true">"#
            )
            .unwrap();
            for n in 1..=*total {
                let class = if n <= *current { "done" } else { "todo" };
                write!(body, r#"<i id="{id}-segment-{n}" class="{class}"></i>"#).unwrap();
            }
            write!(body, "</div><p>{current} of {total}</p></div>").unwrap();
        }
        _ => return false,
    }
    true
}

fn node(body: &mut String, tag: &str, node: &DiagramNode) {
    write!(
        body,
        r#"<{tag} id="{}" class="node">{}</{tag}>"#,
        node.id, node.label
    )
    .unwrap();
}

/// A row of steps on the wide stage and a column on the phone stage.
fn flow(body: &mut String, nodes: &[DiagramNode]) {
    body.push_str(r#"<ol class="flow">"#);
    for item in nodes {
        node(body, "li", item);
    }
    body.push_str("</ol>");
}

/// Root on top, children in columns (rows on the phone), grandchildren under their parent.
fn tree(body: &mut String, nodes: &[DiagramNode]) {
    let root = nodes
        .iter()
        .find(|item| item.parent.is_none())
        .expect("validated tree root");
    let children = |id: &str| {
        let id = id.to_owned();
        nodes
            .iter()
            .filter(move |item| item.parent.as_deref() == Some(id.as_str()))
    };
    body.push_str(r#"<div class="tree">"#);
    node(body, "div", root);
    body.push_str(r#"<ul class="branches">"#);
    for child in children(&root.id) {
        body.push_str("<li>");
        node(body, "div", child);
        if children(&child.id).next().is_some() {
            body.push_str(r#"<ul class="leaves">"#);
            for leaf in children(&child.id) {
                node(body, "li", leaf);
            }
            body.push_str("</ul>");
        }
        body.push_str("</li>");
    }
    body.push_str("</ul></div>");
}

/// Node size and ring radii, in percent of the ring box.
const RING_NODE: (f64, f64) = (30.0, 16.0);
const RING_RADIUS: (f64, f64) = (33.0, 40.0);

/// Centre of the point `step` node positions clockwise from the top, with its angle.
fn ring_point(step: f64, count: usize) -> (f64, f64, f64) {
    let angle = TAU * step / count as f64 - TAU / 4.0;
    (
        50.0 + RING_RADIUS.0 * angle.cos(),
        50.0 + RING_RADIUS.1 * angle.sin(),
        angle,
    )
}

fn cycle(body: &mut String, nodes: &[DiagramNode]) {
    write!(
        body,
        r#"<div class="ring"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><ellipse cx="50" cy="50" rx="{}" ry="{}" fill="none" stroke="var(--series-0)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>"#,
        RING_RADIUS.0, RING_RADIUS.1
    )
    .unwrap();
    for index in 0..nodes.len() {
        let (x, y, angle) = ring_point(index as f64 + 0.5, nodes.len());
        // The arrow follows the ring's tangent, which depends on the box's aspect ratio.
        let heading = |width: f64, height: f64| {
            (RING_RADIUS.1 * height * angle.cos())
                .atan2(-RING_RADIUS.0 * width * angle.sin())
                .to_degrees()
        };
        write!(
            body,
            r#"<svg class="turn" viewBox="0 0 16 16" aria-hidden="true" style="left:{x:.2}%;top:{y:.2}%;--wide:{:.0}deg;--tall:{:.0}deg"><path d="M 1 3 L 15 8 L 1 13 L 4 8 Z" fill="var(--series-0)"/></svg>"#,
            heading(1088.0, 420.0),
            heading(312.0, 390.0)
        )
        .unwrap();
    }
    body.push_str("<ol>");
    for (index, item) in nodes.iter().enumerate() {
        let (x, y, _) = ring_point(index as f64, nodes.len());
        write!(
            body,
            r#"<li id="{}" class="node" style="left:{:.2}%;top:{:.2}%;width:{}%;height:{}%">{}</li>"#,
            item.id,
            x - RING_NODE.0 / 2.0,
            y - RING_NODE.1 / 2.0,
            RING_NODE.0,
            RING_NODE.1,
            item.label
        )
        .unwrap();
    }
    body.push_str("</ol></div>");
}

/// Break a short label into at most two balanced lines.
fn two_lines(label: &str) -> Vec<&str> {
    let middle = label.len() / 2;
    match label
        .match_indices(' ')
        .min_by_key(|(at, _)| at.abs_diff(middle))
    {
        Some((at, _)) if label.chars().count() > 8 => vec![&label[..at], &label[at + 1..]],
        _ => vec![label],
    }
}

fn svg_label(body: &mut String, x: f64, y: f64, label: &str) {
    let lines = two_lines(label);
    let top = y - 7.0 * (lines.len() - 1) as f64;
    for (index, line) in lines.iter().enumerate() {
        write!(
            body,
            r#"<text x="{x}" y="{}" text-anchor="middle" fill="currentColor">{line}</text>"#,
            top + 14.0 * index as f64 + 4.0
        )
        .unwrap();
    }
}

fn venn(body: &mut String, title: &str, nodes: &[DiagramNode], shared: Option<&str>) {
    // Circle centre and the label position in the part only that circle covers.
    let (radius, sets, overlap): (u32, &[[f64; 4]], f64) = if nodes.len() == 2 {
        (
            90,
            &[[110.0, 140.0, 62.0, 140.0], [190.0, 140.0, 238.0, 140.0]],
            140.0,
        )
    } else {
        (
            80,
            &[
                [115.0, 105.0, 72.0, 85.0],
                [185.0, 105.0, 228.0, 85.0],
                [150.0, 170.0, 150.0, 215.0],
            ],
            128.0,
        )
    };
    write!(
        body,
        r#"<svg class="venn" viewBox="0 0 300 270" role="img"><title>{title}</title>"#
    )
    .unwrap();
    for (index, (item, [cx, cy, x, y])) in nodes.iter().zip(sets).enumerate() {
        write!(
            body,
            r#"<g id="{}"><circle cx="{cx}" cy="{cy}" r="{radius}" fill="none" stroke="var(--series-{index})" stroke-width="3"/>"#,
            item.id
        )
        .unwrap();
        svg_label(body, *x, *y, &item.label);
        body.push_str("</g>");
    }
    if let Some(shared) = shared {
        svg_label(body, 150.0, overlap, shared);
    }
    body.push_str("</svg>");
}

fn sequence(body: &mut String, title: &str, nodes: &[DiagramNode], messages: &[Message]) {
    let column = 320.0 / nodes.len() as f64;
    let center = |id: &str| {
        let index = nodes
            .iter()
            .position(|item| item.id == id)
            .expect("validated actor");
        column * (index as f64 + 0.5)
    };
    let height = 56 + 36 * messages.len();
    write!(
        body,
        r#"<svg class="sequence" viewBox="0 0 320 {height}" role="img"><title>{title}</title>"#
    )
    .unwrap();
    for item in nodes {
        let x = center(&item.id);
        write!(
            body,
            r#"<g id="{}"><path d="M {x:.1} 30 V {height}" stroke="currentColor" stroke-dasharray="3 4"/><rect x="{:.1}" y="2" width="{:.1}" height="28" rx="6" fill="var(--surface)" stroke="var(--series-0)" stroke-width="2"/><text x="{x:.1}" y="20" text-anchor="middle" fill="currentColor">{}</text></g>"#,
            item.id,
            x - (column - 6.0).min(100.0) / 2.0,
            (column - 6.0).min(100.0),
            item.label
        )
        .unwrap();
    }
    for (index, message) in messages.iter().enumerate() {
        let (from, to) = (center(&message.from), center(&message.to));
        let y = 60 + 36 * index;
        let back = if to > from { -8.0 } else { 8.0 };
        write!(
            body,
            r#"<g id="{}"><path d="M {from:.1} {y} H {to:.1}" stroke="var(--series-1)" stroke-width="2"/><path d="M {to:.1} {y} L {:.1} {} V {} Z" fill="var(--series-1)"/><text class="halo" x="{:.1}" y="{}" text-anchor="middle" fill="currentColor">{}</text></g>"#,
            message.id,
            to + back,
            y - 5,
            y + 5,
            (from + to) / 2.0,
            y - 7,
            message.label
        )
        .unwrap();
    }
    body.push_str("</svg>");
}

fn code(
    body: &mut String,
    attrs: &str,
    id: &str,
    language: Language,
    lines: &[String],
    focus: &[Vec<u32>],
) {
    write!(
        body,
        r#"<div {attrs} class="code"><div class="code-block">"#
    )
    .unwrap();
    for (index, line) in lines.iter().enumerate() {
        let n = index + 1;
        write!(
            body,
            r#"<div id="{id}-line-{n}" class="line"><i>{n}</i><code>"#
        )
        .unwrap();
        for (token, text) in highlight(line, language) {
            literal(body, token, text);
        }
        body.push_str("</code></div>");
    }
    for (index, step) in focus.iter().enumerate() {
        write!(
            body,
            r#"<div id="__{id}-focus-{index}" class="focus-step" aria-hidden="true">"#
        )
        .unwrap();
        for line in step {
            write!(body, r#"<span style="--line:{line}"></span>"#).unwrap();
        }
        body.push_str("</div>");
    }
    body.push_str("</div></div>");
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Token {
    Plain,
    Keyword,
    Comment,
}

/// Source text spelled entirely as decimal references, so no character of it can be read
/// as markup and the Slide check sees no URL or script word in it.
fn literal(body: &mut String, token: Token, text: &str) {
    let tag = match token {
        Token::Plain => "span",
        Token::Keyword => "b",
        Token::Comment => "em",
    };
    write!(body, "<{tag} data-literal>").unwrap();
    for c in text.chars() {
        write!(body, "&#{};", u32::from(c)).unwrap();
    }
    write!(body, "</{tag}>").unwrap();
}

/// Split a line into keywords, a line comment and everything else. Keywords are drawn
/// bold and comments italic, which keeps the ink color readable on every theme.
fn highlight(line: &str, language: Language) -> Vec<(Token, &str)> {
    let (comment, keywords): (&str, &str) = match language {
        Language::Plain => ("", ""),
        Language::Python => (
            "#",
            "and as break class continue def elif else except False for from if import in is \
             lambda None not or pass raise return True try while with yield",
        ),
        Language::Javascript | Language::Typescript => (
            "//",
            "async await break case catch class const continue else export extends false for \
             from function if import in interface let new null of return switch this throw true \
             try type undefined var while",
        ),
        Language::Rust => (
            "//",
            "as async await break const continue else enum false fn for if impl in let loop \
             match mod mut pub return self Self struct trait true type use where while",
        ),
        Language::Go => (
            "//",
            "break case chan const continue default defer else false for func go if import \
             interface map nil package range return select struct switch true type var",
        ),
        Language::Sql => (
            "--",
            "AND AS ASC BY CREATE DELETE DESC FROM GROUP HAVING INSERT INTO JOIN LEFT LIMIT \
             NOT NULL ON OR ORDER SELECT SET TABLE UPDATE VALUES WHERE",
        ),
        Language::Shell => (
            "#",
            "case do done elif else esac export fi for function if in local return then while",
        ),
    };
    let is_keyword = |word: &str| {
        keywords.split_whitespace().any(|keyword| {
            if language == Language::Sql {
                keyword.eq_ignore_ascii_case(word)
            } else {
                keyword == word
            }
        })
    };
    let mut tokens = Vec::new();
    // Start of the text not yet emitted, and of the word being read.
    let mut plain = 0;
    let mut word = None;
    let mut quote = None;
    let mut end = line.len();
    for (at, c) in line.char_indices().chain([(line.len(), ' ')]) {
        if c.is_alphanumeric() || c == '_' {
            word.get_or_insert(at);
            continue;
        }
        if let Some(start) = word.take()
            && quote.is_none()
            && is_keyword(&line[start..at])
        {
            if plain < start {
                tokens.push((Token::Plain, &line[plain..start]));
            }
            tokens.push((Token::Keyword, &line[start..at]));
            plain = at;
        }
        if at == line.len() {
            break;
        }
        if quote.is_none() && !comment.is_empty() && line[at..].starts_with(comment) {
            end = at;
            break;
        }
        match quote {
            Some(open) if c == open => quote = None,
            None if matches!(c, '"' | '\'' | '`') => quote = Some(c),
            _ => {}
        }
    }
    if plain < end {
        tokens.push((Token::Plain, &line[plain..end]));
    }
    if end < line.len() {
        tokens.push((Token::Comment, &line[end..]));
    }
    tokens
}

fn icon_set(body: &mut String, attrs: &str, items: &[IconItem]) {
    write!(
        body,
        r#"<ul {attrs} class="icons" data-count="{}">"#,
        items.len()
    )
    .unwrap();
    for item in items {
        write!(body, r#"<li id="{}">"#, item.id).unwrap();
        icon(body, item.icon);
        write!(body, "<span>{}</span></li>", item.label).unwrap();
    }
    body.push_str("</ul>");
}

/// Original line icons on a 24 by 24 grid.
fn icon(body: &mut String, icon: Icon) {
    let path = match icon {
        Icon::Bolt => "M13 2 5 14h6l-1 8 8-12h-6z",
        Icon::Book => "M12 6C9 4 6 4 3 5v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v14",
        Icon::Bulb => "M9 18h6M10 21h4M8 14a6 6 0 1 1 8 0l-1 2H9z",
        Icon::Chart => "M4 4v16h16M8 17v-5M12 17V8M16 17v-8",
        Icon::Chat => "M4 5h16v11H11l-5 4v-4H4z",
        Icon::Check => "M4 13l5 5L20 6",
        Icon::Clock => "M12 3a9 9 0 1 0 .01 0M12 7v5l4 2",
        Icon::Cross => "M6 6l12 12M18 6 6 18",
        Icon::Flag => "M5 22V4M5 4h13l-3 4.5 3 4.5H5",
        Icon::Gear => {
            "M12 9a3 3 0 1 0 .01 0M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3"
        }
        Icon::Globe => "M12 3a9 9 0 1 0 .01 0M3 12h18M12 3c4 5 4 13 0 18M12 3c-4 5-4 13 0 18",
        Icon::Heart => "M12 20 4 12c-4-5 3-11 8-5 5-6 12 0 8 5z",
        Icon::Key => "M8 10a4 4 0 1 0 .01 0M11 13l9 7M16 17l2-3",
        Icon::Leaf => "M5 19C4 9 10 4 20 4c0 10-5 16-15 15M5 19 14 10",
        Icon::Lock => "M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4",
        Icon::Person => "M12 4a4 4 0 1 0 .01 0M4 21c1-9 15-9 16 0",
        Icon::Rocket => {
            "M12 2c5 4 5 10 3 15H9C7 12 7 6 12 2M9 13l-4 4v3l4-3M15 13l4 4v3l-4-3M12 8v2M12 19v3"
        }
        Icon::Search => "M10 4a6 6 0 1 0 .01 0M15 15l6 6",
        Icon::Shield => "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z",
        Icon::Star => "M12 3l3 6 6 1-4.500 4.500 1 6.500-5.500-3-5.500 3 1-6.500L3 10l6-1z",
    };
    write!(
        body,
        r#"<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="var(--series-0)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>"#
    )
    .unwrap();
}

/// First-party illustrations drawn for this repository.
fn art(illustration: Illustration) -> &'static str {
    match illustration {
        Illustration::CitySkyline => include_str!("art/city-skyline.svg"),
        Illustration::IdeaLamp => include_str!("art/idea-lamp.svg"),
        Illustration::MountainSummit => include_str!("art/mountain-summit.svg"),
        Illustration::OpenBook => include_str!("art/open-book.svg"),
        Illustration::PiggyBank => include_str!("art/piggy-bank.svg"),
        Illustration::PlantGrowth => include_str!("art/plant-growth.svg"),
        Illustration::RocketLaunch => include_str!("art/rocket-launch.svg"),
        Illustration::SolarSystem => include_str!("art/solar-system.svg"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cycle_nodes_stay_inside_the_ring_box_without_overlapping() {
        for count in 3..=6 {
            let boxes: Vec<_> = (0..count)
                .map(|i| {
                    let (x, y, _) = ring_point(i as f64, count);
                    (x - RING_NODE.0 / 2.0, y - RING_NODE.1 / 2.0)
                })
                .collect();
            for (i, a) in boxes.iter().enumerate() {
                assert!(a.0 >= 0.0 && a.0 + RING_NODE.0 <= 100.0, "{count} {i}");
                assert!(a.1 >= 0.0 && a.1 + RING_NODE.1 <= 100.0, "{count} {i}");
                for b in &boxes[i + 1..] {
                    assert!(
                        (a.0 - b.0).abs() >= RING_NODE.0 || (a.1 - b.1).abs() >= RING_NODE.1,
                        "{count} nodes overlap"
                    );
                }
            }
        }
    }

    #[test]
    fn highlighting_leaves_strings_alone() {
        use Token::{Comment, Keyword, Plain};
        assert_eq!(
            highlight(r#"return "if # x" # done"#, Language::Python),
            [
                (Keyword, "return"),
                (Plain, r#" "if # x" "#),
                (Comment, "# done")
            ]
        );
        assert_eq!(
            highlight("select a from t -- why", Language::Sql),
            [
                (Keyword, "select"),
                (Plain, " a "),
                (Keyword, "from"),
                (Plain, " t "),
                (Comment, "-- why")
            ]
        );
        assert_eq!(highlight("", Language::Rust), []);
    }
}

//! Fit checks at the two player stage sizes. Fixed text follows slide.css and practice.css.
//! Fitted widgets also use these estimates to set their CSS container units.

use crate::{DiagramType, Element, Preset, Region, RegionBox, TextRole, scenery};

pub(crate) struct TextOverflow {
    pub path: String,
    pub stage: &'static str,
    pub character_budget: usize,
    pub word_budget: usize,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct TitleFit {
    pub desktop_px: u8,
    pub phone_px: u8,
}

#[derive(Clone, Copy)]
struct TextBox {
    width: f64,
    height: f64,
    font: f64,
    line_height: f64,
    anywhere: bool,
}

impl TextBox {
    fn lines(self, text: &str) -> f64 {
        let limit = self.width / self.font;
        let mut used = 0.0;
        let mut count = 0;
        for word in text.split_whitespace() {
            let width: f64 = word.chars().map(glyph_width).sum();
            if width > limit && !self.anywhere && !word.chars().any(east_asian_wide) {
                return f64::INFINITY;
            }
            if used == 0.0 || used + 0.25 + width > limit {
                count += 1;
                used = 0.0;
            } else {
                used += 0.25;
            }
            if width > limit && limit > 0.0 {
                // East Asian text wraps between glyphs. Buttons and callout cards
                // also use overflow-wrap: anywhere.
                let extra = (width / limit).ceil() - 1.0;
                count += extra as u32;
                used += width - extra * limit;
            } else {
                used += width;
            }
        }
        f64::from(count)
    }

    fn text_height(self, text: &str) -> f64 {
        if self.width <= 0.0 {
            return f64::INFINITY;
        }
        self.lines(text) * self.font * self.line_height
    }

    fn overflow(
        self,
        text: &str,
        path: impl Into<String>,
        stage: &'static str,
    ) -> Option<TextOverflow> {
        if text.is_empty() || self.text_height(text) <= self.height + 0.5 {
            return None;
        }
        // A budget for ordinary prose. A single wide word may need to be shorter.
        let lines = (self.height / (self.font * self.line_height))
            .floor()
            .max(0.0);
        let characters = (self.width / (self.font * 0.56)).floor().max(0.0);
        let character_budget = (characters * lines) as usize;
        Some(TextOverflow {
            path: path.into(),
            stage,
            character_budget,
            word_budget: character_budget / 6,
        })
    }
}

// Approximate advances in em for the pinned Nunito face, including wide fallback glyphs.
fn glyph_width(ch: char) -> f64 {
    match ch {
        'i' | 'l' | 'I' | '.' | ',' | '\'' | '!' | ':' | ';' | '|' => 0.29,
        'M' | 'W' | 'm' | 'w' | '@' => 0.86,
        'A'..='Z' => 0.68,
        c if east_asian_wide(c) => 1.0,
        '\u{1f000}'..='\u{1faff}' => 1.0,
        _ => 0.53,
    }
}

fn east_asian_wide(ch: char) -> bool {
    matches!(ch, '\u{2e80}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}' | '\u{f900}'..='\u{faff}' | '\u{ff00}'..='\u{ffef}' | '\u{20000}'..='\u{323af}')
}

pub(crate) fn text_overflow(
    element: &Element,
    layout: &Preset,
    region: &str,
) -> Option<TextOverflow> {
    let placed = layout.regions.get(region)?;
    [
        (&placed.desktop, false, "1280x720"),
        (&placed.phone, true, "360x640"),
    ]
    .into_iter()
    .find_map(|(bounds, phone, stage)| {
        let width = f64::from(bounds.width);
        let height = f64::from(bounds.height);
        let frame = TextBox {
            width,
            height,
            font: 16.0,
            line_height: 1.2,
            anywhere: false,
        };
        match element {
            Element::Text { role, text, .. } => {
                if *role == TextRole::Title {
                    return title_fit(text, layout, region).is_none().then(|| {
                        let max_characters = title_character_capacity(layout, region);
                        TextOverflow {
                            path: "/text".into(),
                            stage: "1280x720 and 360x640",
                            character_budget: max_characters,
                            word_budget: max_characters / 6,
                        }
                    });
                }
                let base = if phone { 16.0 } else { 36.0 };
                let (font, line_height) = match role {
                    TextRole::Title => unreachable!("title fit handled above"),
                    TextRole::Caption | TextRole::Callout => ((base * 0.7_f64).max(14.0), 1.2),
                    TextRole::Body => (base, 1.2),
                };
                let (font, padding_x, padding_y) = match (layout.id.as_str(), region) {
                    ("layout:big-number@1", "number") => {
                        (if phone { 72.0 } else { 190.0 }, 0.0, 0.0)
                    }
                    ("layout:quote@1", "quote") => (if phone { 32.0 } else { 76.0 }, 0.0, 0.0),
                    _ if scenery::layout(&layout.id)
                        .contains(&format!("[data-region='{region}']:not")) =>
                    {
                        (base * 0.9, base * 0.9, base * 0.9)
                    }
                    _ if *role == TextRole::Callout => (font, 1.38 * font, 0.64 * font),
                    _ => (font, 0.0, 0.0),
                };
                TextBox {
                    width: width - padding_x,
                    height: height - padding_y,
                    font,
                    line_height,
                    ..frame
                }
                .overflow(text, "/text", stage)
            }
            Element::Dialogue { bubbles, .. } => {
                // The caption and avatar share the card. Only one bubble is visible at a time.
                let (avatar, gap, padding, font, speaker) = if phone {
                    (48.0, 8.0, 12.8, 16.0, 14.0)
                } else {
                    (112.0, 16.0, 32.0, 40.0, 28.0)
                };
                let inner_height = height - (2.0 * padding + 4.0);
                let text = TextBox {
                    width: width.min(736.0) - avatar - gap - (2.0 * padding + 4.0),
                    height: if inner_height >= avatar {
                        inner_height - speaker * 1.2 - 4.0
                    } else {
                        0.0
                    },
                    font,
                    ..frame
                };
                bubbles.iter().enumerate().find_map(|(i, bubble)| {
                    text.overflow(&bubble.line, format!("/bubbles/{i}/line"), stage)
                })
            }
            Element::Callout { title, body, .. } => {
                let fit = estimate(element, layout, region)?;
                let need = if phone { fit.phone } else { fit.wide };
                let font = need.size(bounds).max(need.minimum);
                let text = TextBox {
                    width: width - 2.35 * font,
                    height: height - 2.1 * font,
                    font,
                    line_height: 1.25,
                    anywhere: true,
                };
                let heading = TextBox {
                    width: text.width - 1.9 * font,
                    ..text
                };
                let title_height = heading.text_height(title).max(1.5 * font);
                let body_height = text.text_height(body);
                TextBox {
                    height: text.height - title_height,
                    ..text
                }
                .overflow(body, "/body", stage)
                .or_else(|| {
                    TextBox {
                        height: text.height - body_height,
                        ..heading
                    }
                    .overflow(title, "/title", stage)
                })
            }
            _ if element.practice().is_some() => {
                practice_overflow(element, frame, phone, region, stage)
            }
            _ => None,
        }
    })
}

/// Find the largest title size that preserves the complete text at both player stages.
/// Each stage may use up to two lines when the region height permits it.
pub(crate) fn title_fit(title: &str, layout: &Preset, region: &str) -> Option<TitleFit> {
    let placed = layout.regions.get(region)?;
    let desktop_px = title_size(title, &placed.desktop, 60, 36)?;
    let phone_px = title_size(title, &placed.phone, 28, 16)?;
    Some(TitleFit {
        desktop_px,
        phone_px,
    })
}

fn title_size(title: &str, region: &RegionBox, base: u8, floor: u8) -> Option<u8> {
    (floor..=base).rev().find(|size| {
        let box_ = TextBox {
            // Keep a modest safety margin for browser font metrics and diacritics.
            width: f64::from(region.width) * 0.9,
            height: f64::from(region.height),
            font: f64::from(*size),
            line_height: 1.06,
            anywhere: true,
        };
        let max_lines = (box_.height / (box_.font * box_.line_height))
            .floor()
            .clamp(1.0, 2.0);
        box_.lines(title) <= max_lines && box_.text_height(title) <= box_.height + 0.5
    })
}

fn title_character_capacity(layout: &Preset, region: &str) -> usize {
    let Some(placed) = layout.regions.get(region) else {
        return 0;
    };
    let capacity = |bounds: &RegionBox, floor: f64| {
        let lines = (f64::from(bounds.height) / (floor * 1.06))
            .floor()
            .clamp(1.0, 2.0);
        (f64::from(bounds.width) * 0.9 / (floor * 0.56) * lines).floor() as usize
    };
    capacity(&placed.desktop, 36.0).min(capacity(&placed.phone, 16.0))
}

fn practice_overflow(
    element: &Element,
    frame: TextBox,
    phone: bool,
    region: &str,
    stage: &'static str,
) -> Option<TextOverflow> {
    let compact = region == "dialogue";
    let padding = if compact {
        10.4
    } else if phone {
        12.0
    } else {
        24.0
    };
    let (prompt_size, button_size, detail_size, button_height) = match (phone, compact) {
        (true, _) => (16.0, 14.0, 14.0, 44.0),
        (false, true) => (28.0, 22.4, 28.0, 54.0),
        (false, false) => (40.0, 28.0, 28.0, 86.0),
    };
    let gap = if compact { 6.4 } else { 10.4 };
    // Border, padding, content insets, stable scrollbar gutter and Continue footer.
    let mut content = TextBox {
        width: frame.width - 2.0 * padding - 4.0 - 8.0 - 15.0,
        height: frame.height - 2.0 * padding - 4.0 - 8.0 - button_height - 13.0,
        font: prompt_size,
        ..frame
    };
    let prompt = match element {
        Element::QuickCheck { prompt, .. } | Element::Predict { prompt, .. } => prompt,
        Element::DragMatch { .. } => "Choose an item in each column to make a pair.",
        _ => "",
    };
    let prompt_height = if prompt.is_empty() {
        0.0
    } else {
        content.text_height(prompt) + 12.0
    };
    let mut labels = Vec::new();
    let mut details = Vec::new();
    match element {
        Element::TapReveal { cards, .. } => {
            for (i, card) in cards.iter().enumerate() {
                labels.push((card.front.as_str(), format!("/cards/{i}/front")));
                details.push((card.back.as_str(), format!("/cards/{i}/back")));
            }
        }
        Element::FlipCards { pairs, .. } => {
            for (i, pair) in pairs.iter().enumerate() {
                labels.push((pair.term.as_str(), format!("/pairs/{i}/term")));
                details.push((pair.meaning.as_str(), format!("/pairs/{i}/meaning")));
            }
        }
        Element::DragMatch { pairs, .. } => {
            for (i, pair) in pairs.iter().enumerate() {
                labels.push((pair.left.as_str(), format!("/pairs/{i}/left")));
                labels.push((pair.right.as_str(), format!("/pairs/{i}/right")));
            }
        }
        Element::QuickCheck { choices, .. } => {
            for (i, choice) in choices.iter().enumerate() {
                labels.push((choice.text.as_str(), format!("/choices/{i}/text")));
                details.push((choice.reason.as_str(), format!("/choices/{i}/reason")));
            }
        }
        Element::Predict {
            options, reveal, ..
        } => {
            labels.extend(
                options
                    .iter()
                    .enumerate()
                    .map(|(i, text)| (text.as_str(), format!("/options/{i}"))),
            );
            details.push((reveal.as_str(), "/reveal".into()));
        }
        _ => return None,
    }
    let rows = labels.len().div_ceil(2);
    let minimum_choices = rows as f64 * button_height + rows.saturating_sub(1) as f64 * gap;
    if !matches!(element, Element::DragMatch { .. })
        && let Some(issue) = (TextBox {
            height: content.height - minimum_choices - 12.0,
            ..content
        })
        .overflow(prompt, "/prompt", stage)
    {
        return Some(issue);
    }
    content.height -= prompt_height;
    let column = (content.width - gap) / 2.0;
    let button = TextBox {
        width: column - 26.0,
        font: button_size,
        anywhere: true,
        ..content
    };
    let mut total_height = 0.0;
    for row in labels.chunks(2) {
        let height = |text: &str| (button.text_height(text) + 19.6).max(button_height);
        let (label, path) = row
            .iter()
            .max_by(|(a, _), (b, _)| height(a).total_cmp(&height(b)))
            .unwrap();
        let used = height(label);
        if used > content.height - total_height {
            return (TextBox {
                height: content.height - total_height - 19.6,
                ..button
            })
            .overflow(label, path, stage)
            .or_else(|| {
                Some(TextOverflow {
                    path: path.clone(),
                    stage,
                    character_budget: 0,
                    word_budget: 0,
                })
            });
        }
        total_height += used + gap;
    }
    let width = if matches!(element, Element::Predict { .. }) {
        content.width
    } else {
        column
    };
    let detail = TextBox {
        width: width - 6.4,
        height: content.height - total_height + gap - 17.6,
        font: detail_size,
        ..content
    };
    details
        .into_iter()
        .find_map(|(line, path)| detail.overflow(line, path, stage))
}

/// Content size in `em`, with the largest and smallest text size in pixels.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Need {
    width: f64,
    height: f64,
    base: f64,
    minimum: f64,
}

impl Need {
    /// The text size the Slide will use in this box.
    fn size(self, stage: &RegionBox) -> f64 {
        self.base
            .min(f64::from(stage.width) / self.width)
            .min(f64::from(stage.height) / self.height)
    }

    fn fits(self, stage: &RegionBox) -> bool {
        self.size(stage) >= self.minimum
    }
}

/// Needs on the wide stage and the phone stage.
pub(crate) struct Fit {
    wide: Need,
    phone: Need,
}

impl Fit {
    pub(crate) fn fits(&self, region: &Region) -> bool {
        self.wide.fits(&region.desktop) && self.phone.fits(&region.phone)
    }

    pub(crate) fn available_sizes(&self, region: &Region) -> (f64, f64) {
        (
            self.wide.size(&region.desktop),
            self.phone.size(&region.phone),
        )
    }

    /// Attributes that let the stylesheet size the text from the region's real box.
    pub(crate) fn attributes(&self) -> String {
        let Self { wide, phone } = self;
        format!(
            r#" data-fit style="--base:{:.1}px;--w:{:.2};--h:{:.2};--phone-base:{:.1}px;--phone-w:{:.2};--phone-h:{:.2}""#,
            wide.base, wide.width, wide.height, phone.base, phone.width, phone.height
        )
    }
}

/// Smallest readable text on the wide and phone stages.
const MINIMUM: (f64, f64) = (12.0, 9.0);
/// SVG drawings may be shown a little smaller than running text.
const DRAWING_MINIMUM: (f64, f64) = (9.0, 7.0);

fn fit(wide: (f64, f64), phone: (f64, f64), base: (f64, f64), minimum: (f64, f64)) -> Fit {
    let need = |(width, height), base, minimum| Need {
        width,
        height,
        base,
        minimum,
    };
    Fit {
        wide: need(wide, base.0, minimum.0),
        phone: need(phone, base.1, minimum.1),
    }
}

fn chars(text: &str) -> f64 {
    text.chars().count() as f64
}

/// Lines `text` wraps to in a column `width` em wide, at `advance` em per character.
fn lines(text: &str, advance: f64, width: f64) -> f64 {
    (chars(text) * advance / width).ceil().max(1.0)
}

fn longest_word<'a>(labels: impl Iterator<Item = &'a str>) -> f64 {
    labels
        .flat_map(str::split_whitespace)
        .map(chars)
        .fold(0.0, f64::max)
}

/// The estimate for the element in this layout region, or `None` when it needs no
/// scaling: text, and tables and charts that already fit an ordinary region.
pub(crate) fn estimate(element: &Element, layout: &Preset, name: &str) -> Option<Fit> {
    let region = layout.regions.get(name)?;
    // Some layouts give a region large type or a card style meant for text.
    let styled = scenery::layout(&layout.id).contains(&format!("data-region='{name}'"));
    Some(match element {
        Element::Diagram {
            diagram_type,
            title,
            nodes,
            messages,
            ..
        } => {
            let caption = |width| 1.3 * lines(title, 0.65, width) + 0.6;
            let word = longest_word(nodes.iter().map(|node| node.label.as_str()));
            let longest = nodes
                .iter()
                .map(|node| chars(&node.label))
                .fold(0.0, f64::max);
            let count = nodes.len() as f64;
            match diagram_type {
                DiagramType::Flow => {
                    let node = (word * 0.65 + 1.2).max(7.0);
                    let wrapped = (longest * 0.62 / (node - 1.0)).ceil().max(1.0);
                    let wide = count * node + (count - 1.0) * 1.5;
                    let tall = (longest * 0.62 + 2.0).max(14.0);
                    fit(
                        (wide, caption(wide) + (wrapped * 1.25 + 1.0).max(5.0) + 0.5),
                        (
                            tall,
                            caption(tall) + count * 2.1 + (count - 1.0) * 1.6 + 0.5,
                        ),
                        (21.0, 13.0),
                        MINIMUM,
                    )
                }
                DiagramType::Tree => {
                    let root = nodes.iter().find(|node| node.parent.is_none());
                    let children: Vec<_> = nodes
                        .iter()
                        .filter(|node| {
                            node.parent.is_some()
                                && node.parent.as_ref() == root.map(|root| &root.id)
                        })
                        .collect();
                    let leaves: Vec<_> = children
                        .iter()
                        .map(|child| {
                            nodes
                                .iter()
                                .filter(|node| node.parent.as_ref() == Some(&child.id))
                                .count()
                        })
                        .collect();
                    let column = (word * 0.65 + 2.0).max(9.0);
                    let wide = (children.len() as f64 * (column + 0.8)).max(16.0);
                    let deepest = leaves.iter().copied().max().unwrap_or(0) as f64;
                    // Leaves sit side by side on the phone, children are stacked.
                    let tall = (word * 1.3 + 6.0).max(22.0);
                    let stacked: f64 = leaves
                        .iter()
                        .map(|&count| if count > 0 { 6.2 } else { 2.6 })
                        .sum();
                    fit(
                        (wide, caption(wide) + 7.0 + deepest * 3.8),
                        (tall, caption(tall) + 3.2 + stacked),
                        (21.0, 13.0),
                        MINIMUM,
                    )
                }
                DiagramType::Cycle => {
                    // A node is 30% of the ring's width and 16% of its height.
                    let node = (word * 0.65 + 0.8).max(7.0);
                    let wrapped = (longest * 0.6 / (node - 0.6)).ceil().max(1.0);
                    let width = node / 0.30;
                    let height = caption(width) + (wrapped * 1.25 + 0.6) / 0.16;
                    fit((width, height), (width, height), (21.0, 13.0), MINIMUM)
                }
                // The drawings' unit is their own text size.
                DiagramType::Venn => {
                    let size = (25.0, caption(25.0) + 22.5);
                    fit(size, size, (21.0, 13.0), DRAWING_MINIMUM)
                }
                DiagramType::Sequence => {
                    let size = (
                        26.0,
                        caption(26.0) + (56.0 + 36.0 * messages.len() as f64) / 13.0,
                    );
                    fit(size, size, (21.0, 13.0), DRAWING_MINIMUM)
                }
            }
        }
        Element::Code { lines: source, .. } => {
            // Monospace: 0.61em per character after a gutter of four.
            let longest = source.iter().map(|line| chars(line)).fold(12.0, f64::max);
            let size = ((longest + 5.0) * 0.62, source.len() as f64 * 1.35 + 1.2);
            fit(size, size, (19.0, 13.0), MINIMUM)
        }
        Element::IconSet { items, .. } => {
            let columns = match items.len() {
                1 => 1,
                2 | 4 => 2,
                _ => 3,
            };
            let grid = |columns: usize| {
                let rows = items.len().div_ceil(columns) as f64;
                (columns as f64 * 9.5, rows * 6.8 + 0.5)
            };
            fit(grid(columns), grid(2), (26.0, 14.0), MINIMUM)
        }
        Element::Callout { title, body, .. } => {
            let at = |width: f64| {
                let text = width - 2.5;
                // The icon takes two characters of the title line.
                let heading = lines(title, 0.68, text - 2.0) + 0.0;
                (width, heading * 1.5 + lines(body, 0.58, text) * 1.25 + 2.6)
            };
            fit(at(30.0), at(17.0), (28.0, 16.0), MINIMUM)
        }
        Element::NumberCounter {
            value,
            label,
            prefix,
            suffix,
            ..
        } => {
            // The number is drawn at three times the text size, its suffix at 1.2.
            let number = (chars(prefix) + chars(&value.to_string())) * 2.1 + chars(suffix) * 0.8;
            let width = (number + 1.0).max(14.0);
            let size = (width, 4.6 + lines(label, 0.6, width) * 1.4);
            fit(size, size, (28.0, 16.0), MINIMUM)
        }
        Element::Progress { label, .. } => {
            let size = (15.0, lines(label, 0.6, 15.0) * 1.4 + 5.6);
            fit(size, size, (28.0, 16.0), MINIMUM)
        }
        Element::Chart {
            chart_type: crate::ChartType::Pie,
            title,
            categories,
            ..
        } => {
            let slices = categories.len() as f64;
            let longest = categories.iter().map(|c| chars(c)).fold(0.0, f64::max);
            let legend = ((longest + 14.0) * 0.55).max(14.0);
            let wide = legend + 12.0;
            let caption = |width| 1.3 * lines(title, 0.65, width) + 0.4;
            fit(
                (wide, caption(wide) + (slices * 1.8).max(9.0) + 1.6),
                (legend, caption(legend) + 7.0 + slices * 1.6 + 1.8),
                (24.0, 14.0),
                MINIMUM,
            )
        }
        Element::Image { caption, .. } => {
            let size = (14.0, 9.0 + lines(caption, 0.58, 14.0) * 1.4);
            fit(size, size, (22.0, 12.0), DRAWING_MINIMUM)
        }
        Element::Table { columns, rows, .. } => {
            let headers = columns.iter().map(String::as_str);
            let cells = rows
                .iter()
                .map(|row| row.iter().map(String::as_str).collect());
            return table(headers.collect(), cells.collect(), region, styled);
        }
        Element::TableCompare { a, b, criteria, .. } => {
            let cells = criteria
                .iter()
                .map(|row| vec![row.label.as_str(), row.a.as_str(), row.b.as_str()]);
            return table(vec!["Criterion", a, b], cells.collect(), region, styled);
        }
        // The drawing scales itself. Its title and legend need the usual type back.
        Element::Chart { .. } if styled => {
            let size = (22.0, 14.0);
            fit(size, size, (28.0, 14.0), DRAWING_MINIMUM)
        }
        Element::Text { .. }
        | Element::Chart { .. }
        | Element::Formula { .. }
        | Element::FormulaSteps { .. }
        | Element::Character { .. }
        | Element::TapReveal { .. }
        | Element::FlipCards { .. }
        | Element::DragMatch { .. }
        | Element::QuickCheck { .. }
        | Element::Predict { .. }
        | Element::Dialogue { .. } => return None,
    })
}

/// Lines a cell takes when it breaks between words, splitting only words wider than
/// the column.
fn wrapped_lines(text: &str, advance: f64, width: f64) -> f64 {
    let room = (width / advance).floor().max(1.0) as usize;
    let (mut count, mut used) = (1, 0);
    for word in text.split_whitespace() {
        let length = word.chars().count();
        if used > 0 && used + 1 + length <= room {
            used += 1 + length;
            continue;
        }
        if used > 0 {
            count += 1;
        }
        count += length.saturating_sub(1) / room;
        used = length.saturating_sub(1) % room + 1;
    }
    f64::from(count as u32)
}

/// A table's height in pixels at text size `size` in a box `width` pixels wide.
fn table_height(headers: &[&str], rows: &[Vec<&str>], size: f64, width: f64) -> f64 {
    let column = width / headers.len().max(1) as f64;
    // Cells have half an em of padding on each side.
    let text = (column / size - 1.0).max(1.0);
    // Headers are bold, so their characters are wider.
    std::iter::once((headers, 0.64))
        .chain(rows.iter().map(|row| (row.as_slice(), 0.58)))
        .map(|(row, advance)| {
            let wrapped = row
                .iter()
                .map(|cell| wrapped_lines(cell, advance, text))
                .fold(1.0, f64::max);
            size * (wrapped * 1.2 + 0.6) + 1.0
        })
        .sum()
}

/// `None` when the table fits an unstyled region at its normal size, which keeps those
/// Slides unchanged. Otherwise the largest size that fits, or one below the minimum if none does.
fn table(headers: Vec<&str>, rows: Vec<Vec<&str>>, region: &Region, styled: bool) -> Option<Fit> {
    let need = |stage: &RegionBox, base: f64, minimum: f64| {
        let (width, height) = (f64::from(stage.width), f64::from(stage.height));
        let mut size = base;
        while size >= minimum && table_height(&headers, &rows, size, width) > height {
            size -= 0.25;
        }
        Need {
            width: width / size,
            height: table_height(&headers, &rows, size, width) / size,
            base,
            minimum,
        }
    };
    // The stylesheet's normal table text size on each stage.
    let wide = need(&region.desktop, 19.8, MINIMUM.0);
    let phone = need(&region.phone, 12.0, MINIMUM.1);
    let normal = wide.size(&region.desktop) >= wide.base - 0.01
        && phone.size(&region.phone) >= phone.base - 0.01;
    (styled || !normal).then_some(Fit { wide, phone })
}

#[cfg(test)]
mod tests {
    use super::wrapped_lines;

    #[test]
    fn cells_wrap_between_words_and_split_only_oversized_ones() {
        let lines = |text| wrapped_lines(text, 1.0, 10.0) as u32;
        assert_eq!(lines(""), 1);
        assert_eq!(lines("one two"), 1);
        assert_eq!(lines("seven77 seven77"), 2);
        assert_eq!(lines("abcdefghijklmnopqrstu"), 3);
    }
}

//! Scale-to-fit for widgets. Each widget's content is estimated in `em` for the wide and
//! the phone stage. The Slide sizes its text with container units so the content fits the
//! region it was placed in, and the validator refuses a placement that would need text
//! too small to read. Estimates assume wide glyphs, so real text takes less room.

use crate::{DiagramType, Element, Preset, Region, RegionBox, scenery};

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

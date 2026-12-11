use std::{collections::BTreeSet, fmt::Write};

use engine_core::lessontest::timeline::Effect;
use serde_json::{Value, json};

use crate::{
    Axis, Cell, ChartType, Element, Issue, RegionBox, Registry, Reveal, Scene, Series, StyleLock,
    Term, TextRole, TimelineStep,
    cast::{self, BoundCast},
    compile::sha256,
    fit,
    formula::{FontAssets, FormulaEngine},
    practice, scenery,
    timeline::{MotionAt, MotionStep},
    visual, widgets,
};

const STYLES: &str = include_str!("slide.css");
const NUNITO: &[(u16, &str, &[u8])] = &[
    (
        600,
        "normal",
        include_bytes!("../../../../apps/client/src/assets/fonts/nunito-latin-600-normal.woff2"),
    ),
    (
        800,
        "normal",
        include_bytes!("../../../../apps/client/src/assets/fonts/nunito-latin-800-normal.woff2"),
    ),
];
const ROBOTO_MONO: &[(u16, &str, &[u8])] = &[
    (
        400,
        "normal",
        include_bytes!(
            "../../../studio/vendor/roboto-mono-5.0.18/roboto-mono-latin-400-normal.woff2"
        ),
    ),
    (
        400,
        "italic",
        include_bytes!(
            "../../../studio/vendor/roboto-mono-5.0.18/roboto-mono-latin-400-italic.woff2"
        ),
    ),
    (
        700,
        "normal",
        include_bytes!(
            "../../../studio/vendor/roboto-mono-5.0.18/roboto-mono-latin-700-normal.woff2"
        ),
    ),
];

pub(crate) struct Renderer<'a> {
    registry: &'a Registry,
    cast: BoundCast<'a>,
    asset_origin: &'a str,
    formula: Option<FormulaEngine>,
}

pub(crate) struct RenderedSlide {
    pub(crate) html: String,
    pub(crate) assets: Vec<(String, &'static [u8])>,
    pub(crate) has_practice: bool,
}

impl<'a> Renderer<'a> {
    pub(crate) fn new(registry: &'a Registry, cast: BoundCast<'a>, asset_origin: &'a str) -> Self {
        Self {
            registry,
            cast,
            asset_origin,
            formula: None,
        }
    }

    pub(crate) fn render(
        &mut self,
        scene: &Scene,
        lock: &StyleLock,
        path: &str,
        duration: u32,
        steps: &mut Vec<MotionStep>,
    ) -> Result<RenderedSlide, Issue> {
        let mut styles = String::from(STYLES);
        self.theme(lock, path, &mut styles)?;
        let layout = self.registry.get(&scene.layout).expect("validated layout");
        let background = self
            .registry
            .get(&scene.background)
            .expect("validated background");
        for (name, region) in &layout.regions {
            layout_rule(&mut styles, name, &region.desktop, 1280, 720);
        }
        styles.push_str("@media(max-width:600px){");
        for (name, region) in &layout.regions {
            layout_rule(&mut styles, name, &region.phone, 360, 640);
        }
        styles.push('}');
        styles.push_str(scenery::layout(&layout.id));

        let mut body = format!(r#"<main id="root" data-background="{}">"#, background.id);
        // Added per slide so Slides without these presets keep their published bytes.
        if let Some(art) = scenery::background(&background.id) {
            styles.push_str(scenery::STYLE);
            write!(
                body,
                r#"<svg class="scenery" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMax slice" aria-hidden="true">{}</svg>"#,
                art.trim()
            )
            .unwrap();
        }
        let fitted = |element: &Element| fit::estimate(element, layout, element.placement().1);
        if scene
            .elements
            .iter()
            .any(|element| uses_widget_styles(element) || fitted(element).is_some())
        {
            styles.push_str(widgets::STYLE);
        }
        let mut has_formula = false;
        let mut unfilled_required: BTreeSet<_> = layout
            .regions
            .iter()
            .filter_map(|(name, slot)| slot.required.then_some(name.as_str()))
            .collect();
        let mut has_practice = false;
        let mut has_dialogue = false;
        let mut terms: BTreeSet<_> = scene
            .elements
            .iter()
            .flat_map(|element| {
                std::iter::once(element.placement().0.to_owned())
                    .chain(visual::parts(element).into_iter().map(|(_, id)| id))
            })
            .collect();
        for (index, element) in scene.elements.iter().enumerate() {
            let (id, region) = element.placement();
            let node_path = format!("{path}/elements/{index}");
            if id == "root" {
                return Err(Issue::error(
                    "id.reserved",
                    format!("{node_path}/id"),
                    "The player reserves the root element id",
                    Value::Null,
                ));
            }
            let fit = fitted(element).map_or_else(String::new, |fit| fit.attributes());
            let required = layout.regions[region].required;
            unfilled_required.remove(region);
            let attrs = format!(
                r#"id="{id}" data-region="{region}"{fit} data-duo-region="{region}" data-duo-required="{required}""#
            );
            match element {
                Element::Text { role, text, .. } => {
                    let highlighted_body = *role == TextRole::Body
                        && steps.iter().any(|step| {
                            step.target == id && matches!(step.effect, Effect::Highlight)
                        });
                    let (tag, class) = match role {
                        TextRole::Title => ("h1", "title"),
                        TextRole::Body => ("p", "body"),
                        TextRole::Caption => ("p", "caption"),
                        TextRole::Callout => ("aside", "callout"),
                    };
                    if *role == TextRole::Title
                        && let Some(fit) = fit::title_fit(text, layout, region)
                        && (fit.desktop_px != 60 || fit.phone_px != 28)
                    {
                        write!(
                            styles,
                            ".title{{font-size:{}px;overflow-wrap:anywhere}}@media(max-width:600px){{.title{{font-size:{}px;overflow-wrap:anywhere}}}}",
                            fit.desktop_px, fit.phone_px
                        )
                        .unwrap();
                    }
                    if highlighted_body {
                        let (_, region_attrs) = attrs
                            .split_once(' ')
                            .expect("text attributes include an id and region");
                        write!(
                            styles,
                            "#root>[data-region='{region}']>[id='{id}']{{height:auto;max-height:100%;width:100%}}"
                        )
                        .unwrap();
                        write!(body, r#"<div {region_attrs}><p id="{id}" class="{class}" data-duo-text>{text}</p></div>"#).unwrap();
                    } else {
                        write!(
                            body,
                            r#"<{tag} {attrs} class="{class}" data-duo-text>{text}</{tag}>"#
                        )
                        .unwrap();
                    }
                }
                Element::Chart {
                    chart_type,
                    title,
                    x_axis,
                    y_axis,
                    series,
                    legend,
                    categories,
                    ..
                } => match chart_type {
                    ChartType::Pie => pie(&mut body, &attrs, title, y_axis, &series[0], categories),
                    ChartType::Scatter => scatter(
                        &mut body,
                        (&attrs, id),
                        title,
                        [x_axis, y_axis],
                        series,
                        legend,
                    ),
                    ChartType::Bar | ChartType::Line | ChartType::Area => chart(
                        &mut body,
                        (&attrs, id),
                        *chart_type,
                        title,
                        [x_axis, y_axis],
                        series,
                        legend,
                    ),
                },
                Element::Diagram { .. }
                | Element::Code { .. }
                | Element::NumberCounter { .. }
                | Element::IconSet { .. }
                | Element::Image { .. }
                | Element::Callout { .. }
                | Element::Progress { .. } => {
                    widgets::render(&mut body, &attrs, element, duration, steps);
                }
                Element::Character {
                    member, expression, ..
                } => {
                    cast::placement(
                        &mut body,
                        &attrs,
                        id,
                        self.cast.art(member, *expression, None),
                    );
                }
                Element::Dialogue { bubbles, .. } => {
                    has_dialogue = true;
                    write!(body, r#"<section {attrs} class="dialogue" aria-live="polite" aria-atomic="true" data-studio-dialogue>"#).unwrap();
                    for (index, bubble) in bubbles.iter().enumerate() {
                        let target = crate::timeline::bubble_target(id, index);
                        let art = self.cast.art(
                            &bubble.speaker,
                            bubble.pose.expression(),
                            Some(bubble.pose),
                        );
                        write!(body, r#"<div class="dialogue-bubble" id="{target}" hidden><span aria-hidden="true">{}</span><p><strong>{}</strong>{}</p></div>"#, cast::embedded_svg(art, &target), art.name, bubble.line).unwrap();
                    }
                    body.push_str("</section>");
                }
                Element::TapReveal { .. }
                | Element::FlipCards { .. }
                | Element::DragMatch { .. }
                | Element::QuickCheck { .. }
                | Element::Predict { .. } => {
                    has_practice = true;
                    practice::render(&mut body, &attrs, &scene.id, element);
                }
                Element::Table {
                    columns,
                    rows,
                    highlight,
                    reveal,
                    ..
                } => {
                    let headers: Vec<_> = columns.iter().map(String::as_str).collect();
                    let rows: Vec<Vec<_>> = rows
                        .iter()
                        .map(|row| row.iter().map(String::as_str).collect())
                        .collect();
                    let mut table = Table {
                        attrs: &attrs,
                        id,
                        headers: &headers,
                        rows: &rows,
                        highlight,
                        steps,
                        duration,
                    };
                    table.render(&mut body, *reveal);
                }
                Element::TableCompare { a, b, criteria, .. } => {
                    let rows: Vec<_> = criteria
                        .iter()
                        .map(|row| vec![row.label.as_str(), row.a.as_str(), row.b.as_str()])
                        .collect();
                    Table {
                        attrs: &attrs,
                        id,
                        headers: &["Criterion", a, b],
                        rows: &rows,
                        highlight: &[],
                        steps,
                        duration,
                    }
                    .render(&mut body, Reveal::All);
                }
                Element::Formula {
                    latex,
                    terms: declared,
                    ..
                } => {
                    has_formula = true;
                    let region = &layout.regions[region];
                    let engine = self
                        .formula()
                        .map_err(|error| formula_error(&format!("{node_path}/latex"), error))?;
                    let formula = engine
                        .render(latex, declared)
                        .map_err(|error| formula_error(&format!("{node_path}/latex"), error))?;
                    check_width(
                        formula.width_em,
                        region.desktop.width,
                        region.phone.width,
                        &format!("{node_path}/latex"),
                    )?;
                    for term in &formula.terms {
                        if !terms.insert(format!("term-{term}")) {
                            return Err(formula_error(
                                &format!("{node_path}/latex"),
                                "Duplicate term id in the slide",
                            ));
                        }
                    }
                    write!(
                        body,
                        r#"<div {attrs} class="formula" data-duo-text>{}</div>"#,
                        formula.html
                    )
                    .unwrap();
                }
                Element::FormulaSteps {
                    latex,
                    terms: declared,
                    highlight,
                    ..
                } => {
                    has_formula = true;
                    let region = &layout.regions[region];
                    let engine = self
                        .formula()
                        .map_err(|error| formula_error(&format!("{node_path}/latex"), error))?;
                    let widths = [region.desktop.width, region.phone.width];
                    let mut states = FormulaStates {
                        id,
                        declared,
                        highlight: highlight.as_deref(),
                        widths,
                        node_path: &node_path,
                        scene_path: path,
                        duration,
                        terms: &mut terms,
                        steps,
                        authored: &scene.timeline,
                    };
                    write!(body, r#"<div {attrs} class="formula" data-duo-text>"#).unwrap();
                    states.render(engine, latex, &mut body)?;
                    body.push_str("</div>");
                }
            }
        }
        for name in unfilled_required {
            write!(
                body,
                r#"<div id="__region-{name}" data-region="{name}" data-duo-region="{name}" data-duo-required="true"></div>"#
            )
            .unwrap();
        }
        if let Some(motion) = scene
            .camera
            .as_ref()
            .and_then(|id| self.registry.get(id))
            .and_then(|preset| preset.motion.as_ref())
        {
            // Pushed after the widget steps, which index into the authored timeline.
            steps.push(MotionStep::timed(0, "root", motion.effect, motion.dur));
        }
        if let Some((id, motion)) = scene.transition_out.as_ref().and_then(|id| {
            let motion = self.registry.get(id)?.motion.as_ref()?;
            Some((id, motion))
        }) {
            let target = if matches!(motion.effect, Effect::Reveal) {
                let (class, style) = scenery::transition(id);
                styles.push_str(style);
                write!(
                    body,
                    r#"<div id="__transition" class="transition{class}" aria-hidden="true"></div>"#
                )
                .unwrap();
                "__transition"
            } else {
                "root"
            };
            steps.push(MotionStep::timed(
                duration.saturating_sub(motion.dur),
                target,
                motion.effect,
                motion.dur,
            ));
        }
        body.push_str("</main>");
        if has_practice || has_dialogue {
            styles.push_str(practice::STYLES);
        }
        let mut assets = self.font_assets(&mut styles, "Nunito", NUNITO);
        if scene
            .elements
            .iter()
            .any(|element| matches!(element, Element::Code { .. }))
        {
            assets.extend(self.font_assets(&mut styles, "Roboto Mono", ROBOTO_MONO));
        }
        if has_formula {
            let fonts = FontAssets::new(self.asset_origin, &body);
            styles.push_str(&fonts.css);
            assets.extend(fonts.files);
        }
        Ok(RenderedSlide {
            html: format!(
                "<!doctype html><html><head><meta charset=\"utf-8\"><style>{styles}</style></head><body>{body}</body></html>\n"
            ),
            assets,
            has_practice,
        })
    }

    fn font_assets(
        &self,
        styles: &mut String,
        family: &str,
        faces: &[(u16, &str, &'static [u8])],
    ) -> Vec<(String, &'static [u8])> {
        faces.iter().map(|&(weight, style, bytes)| {
            let key = format!("lessons/studio/fonts/{}.woff2", sha256(bytes));
            write!(
                styles,
                "@font-face{{font-family:{family};font-style:{style};font-weight:{weight};src:url({}/{key}) format('woff2')}}",
                self.asset_origin
            )
            .unwrap();
            (key, bytes)
        }).collect()
    }

    fn formula(&mut self) -> Result<&FormulaEngine, String> {
        if self.formula.is_none() {
            self.formula = Some(FormulaEngine::new()?);
        }
        Ok(self.formula.as_ref().expect("initialized formula engine"))
    }

    fn theme(&self, lock: &StyleLock, path: &str, styles: &mut String) -> Result<(), Issue> {
        let token_issue = || {
            Issue::error(
                "theme.token_invalid",
                path,
                "The registry theme has an invalid design token value",
                Value::Null,
            )
        };
        let palette = self
            .registry
            .get(&lock.theme)
            .and_then(|preset| preset.palette.as_ref())
            .unwrap_or(&lock.palette);
        // Sibling roles come from the canvas token's mode group, such as color.light.
        let (mode, _) = palette.canvas.rsplit_once('.').ok_or_else(token_issue)?;
        styles.push_str("#root{");
        for (name, token) in [
            ("canvas", palette.canvas.clone()),
            ("ink", palette.ink.clone()),
            ("surface", format!("{mode}.surface")),
            ("series-0", format!("{mode}.primary")),
            ("series-1", format!("{mode}.secondary")),
            ("series-2", format!("{mode}.accent")),
            ("series-3", format!("{mode}.danger")),
        ] {
            let color = self
                .registry
                .token(&token, "color")
                .and_then(|value| value["hex"].as_str())
                .filter(|value| {
                    value.len() == 7
                        && value.starts_with('#')
                        && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
                })
                .ok_or_else(token_issue)?;
            write!(styles, "--{name}:{color};").unwrap();
        }
        for (name, token) in [("title", &lock.fonts.title), ("body", &lock.fonts.body)] {
            // Shared design tokens include fallbacks for the app. Slides use the bundled face.
            let font = self
                .registry
                .token(token, "fontFamily")
                .and_then(Value::as_array)
                .and_then(|families| {
                    families
                        .iter()
                        .filter_map(Value::as_str)
                        .find(|&family| family == "Nunito")
                })
                .ok_or_else(token_issue)?;
            write!(styles, "--{name}-font:{font};").unwrap();
        }
        styles.push('}');
        Ok(())
    }
}

fn uses_widget_styles(element: &Element) -> bool {
    match element {
        Element::Chart { chart_type, .. } => {
            matches!(chart_type, ChartType::Pie | ChartType::Area)
        }
        Element::Diagram { .. }
        | Element::Code { .. }
        | Element::NumberCounter { .. }
        | Element::IconSet { .. }
        | Element::Image { .. }
        | Element::Callout { .. }
        | Element::Progress { .. } => true,
        _ => false,
    }
}

fn layout_rule(styles: &mut String, name: &str, region: &RegionBox, width: u32, height: u32) {
    let percent = |value, full| f64::from(value) * 100.0 / f64::from(full);
    write!(
        styles,
        "#root>[data-region='{name}']{{left:{:.5}%;top:{:.5}%;width:{:.5}%;height:{:.5}%}}",
        percent(region.x, width),
        percent(region.y, height),
        percent(region.width, width),
        percent(region.height, height)
    )
    .unwrap();
}

fn chart(
    body: &mut String,
    (attrs, id): (&str, &str),
    kind: ChartType,
    title: &str,
    axes: [&Axis; 2],
    series: &[Series],
    legend: &[String],
) {
    let class = if kind == ChartType::Area {
        "chart area"
    } else {
        "chart"
    };
    write!(body, r#"<figure {attrs} class="{class}"><figcaption id="__{id}-title" data-duo-text>{title}</figcaption>"#).unwrap();
    chart_plot(body, id, kind, title, axes, series, false);
    chart_plot(
        body,
        &format!("{id}-phone"),
        kind,
        title,
        axes,
        series,
        true,
    );
    legend_row(body, id, series, legend);
    body.push_str("</figure>");
}

fn chart_plot(
    body: &mut String,
    id: &str,
    kind: ChartType,
    title: &str,
    axes: [&Axis; 2],
    series: &[Series],
    phone: bool,
) {
    let [x_axis, y_axis] = axes;
    let (width, left, right, class) = if phone {
        (300.0, 18.0, 282.0, "chart-phone")
    } else {
        (600.0, 52.0, 572.0, "chart-desktop")
    };
    let middle = width / 2.0;
    write!(body, r#"<svg class="{class}" viewBox="0 0 {width} 300" role="img"><title>{title}</title><text id="__{id}-axis-y" data-duo-text x="{left}" y="20" fill="currentColor" font-size="15">{} ({})</text><text id="__{id}-axis-x" data-duo-text x="{middle}" y="287" text-anchor="middle" fill="currentColor" font-size="15">{} ({})</text>"#, y_axis.label, y_axis.unit, x_axis.label, x_axis.unit).unwrap();
    let values = || {
        series
            .iter()
            .flat_map(|series| series.values.iter().copied())
    };
    let scale = values().fold(1.0_f64, |max, n| max.max(n.abs()));
    let low = values().map(|value| value / scale).fold(0.0_f64, f64::min);
    let high = values().map(|value| value / scale).fold(0.0_f64, f64::max);
    let span = if high > low { high - low } else { 1.0 };
    let y = |value: f64| 220.0 - 162.0 * (value / scale - low) / span;
    let zero = y(0.0);
    let count = series[0].values.len();
    let slot = (right - left) / count as f64;
    let bar = slot / (series.len() as f64 + 0.4);
    let center = |index| left + (index as f64 + 0.5) * slot;
    write!(
        body,
        r#"<path d="M {left} 33 V 240 M {left} {zero:.2} H {right}" fill="none" stroke="currentColor"/>"#
    )
    .unwrap();
    for index in 0..count {
        if !phone || index.is_multiple_of(count.div_ceil(6)) || index == count - 1 {
            write!(body, r#"<text id="__{id}-tick-{index}" data-duo-text x="{:.2}" y="263" text-anchor="middle" fill="currentColor" font-size="13">{}</text>"#, center(index), index + 1).unwrap();
        }
    }
    for (series_index, group) in series.iter().enumerate() {
        let offset = (series_index as f64 - (series.len() - 1) as f64 / 2.0) * bar;
        let color = format!("var(--series-{series_index})");
        if kind == ChartType::Area {
            write!(
                body,
                r#"<polygon fill="{color}" fill-opacity=".2" points="{:.2},{zero:.2} "#,
                center(0)
            )
            .unwrap();
            for (index, value) in group.values.iter().enumerate() {
                write!(body, "{:.2},{:.2} ", center(index), y(*value)).unwrap();
            }
            write!(body, r#"{:.2},{zero:.2}"/>"#, center(count - 1)).unwrap();
        }
        if kind != ChartType::Bar {
            write!(
                body,
                r#"<polyline fill="none" stroke="{color}" stroke-width="3" points=""#
            )
            .unwrap();
            for (index, value) in group.values.iter().enumerate() {
                write!(body, "{:.2},{:.2} ", center(index), y(*value)).unwrap();
            }
            body.push_str("\"/>");
        }
        for (index, value) in group.values.iter().enumerate() {
            let base = center(index);
            let point = y(*value);
            let (x, label_y) = match kind {
                ChartType::Bar => {
                    let x = base + offset;
                    let left = x - bar * 0.38;
                    let top = point.min(zero);
                    let width = bar * 0.76;
                    let height = (point - zero).abs().max(0.5);
                    write!(body, r#"<rect x="{left:.2}" y="{top:.2}" width="{width:.2}" height="{height:.2}" fill="{color}"/>"#).unwrap();
                    (
                        x,
                        if *value >= 0.0 {
                            point - 5.0
                        } else {
                            point + 14.0
                        },
                    )
                }
                _ => {
                    write!(
                        body,
                        r#"<circle cx="{base:.2}" cy="{point:.2}" r="3.5" fill="{color}"/>"#
                    )
                    .unwrap();
                    let rank = series
                        .iter()
                        .enumerate()
                        .filter(|(other_index, other)| {
                            other.values[index] > *value
                                || (other.values[index] == *value && *other_index < series_index)
                        })
                        .count();
                    let upper = series.len().div_ceil(2);
                    let displacement = if rank < upper {
                        -9.0 - 16.0 * (upper - rank - 1) as f64
                    } else {
                        17.0 + 16.0 * (rank - upper) as f64
                    };
                    (base, point + displacement)
                }
            };
            let label = number(*value);
            write!(body, r#"<text id="__{id}-value-{series_index}-{index}" data-duo-text x="{x:.2}" y="{label_y:.2}" text-anchor="middle" fill="color-mix(in srgb, {color} 38%, var(--ink))" font-size="13" font-weight="700">{label}</text>"#).unwrap();
        }
    }
    body.push_str("</svg>");
}

/// A value rounded to two places, without trailing zeros or a negative zero.
fn number(value: f64) -> String {
    let label = format!("{value:.2}");
    let label = label.trim_end_matches('0').trim_end_matches('.');
    if label == "-0" { "0" } else { label }.to_owned()
}

fn legend_row(body: &mut String, id: &str, series: &[Series], legend: &[String]) {
    body.push_str("<div class=\"legend\">");
    for (index, group) in series.iter().enumerate() {
        if legend.is_empty() || legend.contains(&group.name) {
            write!(
                body,
                r#"<span id="__{id}-legend-{index}" data-duo-text><i style="background:var(--series-{index})"></i>{}</span>"#,
                group.name
            )
            .unwrap();
        }
    }
    body.push_str("</div>");
}

/// Slice colors. The fifth and sixth are lighter shades; the legend names every slice.
const SLICES: [&str; 6] = [
    "var(--series-0)",
    "var(--series-1)",
    "var(--series-2)",
    "var(--series-3)",
    "color-mix(in srgb,var(--series-0) 45%,var(--canvas))",
    "color-mix(in srgb,var(--series-1) 45%,var(--canvas))",
];

fn pie(
    body: &mut String,
    attrs: &str,
    title: &str,
    measure: &Axis,
    series: &Series,
    categories: &[String],
) {
    write!(body, r#"<figure {attrs} class="chart pie"><figcaption>{title}</figcaption><div class="pie-body"><svg viewBox="0 0 200 200" role="img"><title>{title}</title>"#).unwrap();
    // Divide before summing so very large values stay finite.
    let scale = series
        .values
        .iter()
        .copied()
        .fold(f64::MIN_POSITIVE, f64::max);
    let total: f64 = series.values.iter().map(|value| value / scale).sum();
    let share = |value: f64| value / scale / total;
    let point = |turn: f64| {
        let angle = std::f64::consts::TAU * (turn - 0.25);
        (100.0 + 96.0 * angle.cos(), 100.0 + 96.0 * angle.sin())
    };
    let mut start = 0.0;
    for (value, color) in series.values.iter().zip(SLICES) {
        let part = share(*value);
        if part >= 0.99999 {
            write!(body, r#"<circle cx="100" cy="100" r="96" fill="{color}"/>"#).unwrap();
        } else if part > 0.0 {
            let (x1, y1) = point(start);
            let (x2, y2) = point(start + part);
            let large = u8::from(part > 0.5);
            write!(body, r#"<path d="M 100 100 L {x1:.2} {y1:.2} A 96 96 0 {large} 1 {x2:.2} {y2:.2} Z" fill="{color}" stroke="var(--canvas)" stroke-width="2"/>"#).unwrap();
        }
        start += part;
    }
    body.push_str("</svg><ul>");
    for ((value, name), color) in series.values.iter().zip(categories).zip(SLICES) {
        write!(
            body,
            r#"<li><i style="background:{color}"></i>{name}: {} ({:.0}%)</li>"#,
            number(*value),
            share(*value) * 100.0
        )
        .unwrap();
    }
    write!(
        body,
        "</ul></div><p>{} ({})</p></figure>",
        measure.label, measure.unit
    )
    .unwrap();
}

/// Each series has its own marker shape, so color is not the only difference.
fn scatter(
    body: &mut String,
    (attrs, id): (&str, &str),
    title: &str,
    axes: [&Axis; 2],
    series: &[Series],
    legend: &[String],
) {
    write!(body, r#"<figure {attrs} class="chart"><figcaption id="__{id}-title" data-duo-text>{title}</figcaption>"#).unwrap();
    scatter_plot(body, id, title, axes, series, false);
    scatter_plot(body, &format!("{id}-phone"), title, axes, series, true);
    legend_row(body, id, series, legend);
    body.push_str("</figure>");
}

fn scatter_plot(
    body: &mut String,
    id: &str,
    title: &str,
    axes: [&Axis; 2],
    series: &[Series],
    phone: bool,
) {
    let [x_axis, y_axis] = axes;
    let (width, left, right, class) = if phone {
        (300.0, 36.0, 288.0, "chart-phone")
    } else {
        (600.0, 56.0, 574.0, "chart-desktop")
    };
    let middle = width / 2.0;
    write!(body, r#"<svg class="{class}" viewBox="0 0 {width} 300" role="img"><title>{title}</title><text id="__{id}-axis-y" data-duo-text x="{left}" y="20" fill="currentColor" font-size="15">{} ({})</text><text id="__{id}-axis-x" data-duo-text x="{middle}" y="287" text-anchor="middle" fill="currentColor" font-size="15">{} ({})</text><path d="M {left} 34 V 245 H {right}" fill="none" stroke="currentColor"/>"#, y_axis.label, y_axis.unit, x_axis.label, x_axis.unit).unwrap();
    let range = |(low, high): (f64, f64), value: f64| (low.min(value), high.max(value));
    let initial = (f64::INFINITY, f64::NEG_INFINITY);
    let xs = series
        .iter()
        .flat_map(|s| s.x.iter().flatten().copied())
        .fold(initial, range);
    let ys = series
        .iter()
        .flat_map(|s| s.values.iter().copied())
        .fold(initial, range);
    // Halve before subtracting so opposite extremes stay finite.
    let place = |value: f64, (low, high): (f64, f64)| {
        let span = high / 2.0 - low / 2.0;
        if span > 0.0 {
            (value / 2.0 - low / 2.0) / span
        } else {
            0.5
        }
    };
    let across = |value| left + 20.0 + (right - left - 40.0) * place(value, xs);
    let up = |value| 228.0 - 180.0 * place(value, ys);
    for (index, value) in chart_extremes(xs).enumerate() {
        write!(body, r#"<text id="__{id}-tick-x-{index}" data-duo-text x="{:.2}" y="263" text-anchor="middle" fill="currentColor" font-size="13">{}</text>"#, across(value), number(value)).unwrap();
    }
    for (index, value) in chart_extremes(ys).enumerate() {
        write!(body, r#"<text id="__{id}-tick-y-{index}" data-duo-text x="{}" y="{:.2}" text-anchor="end" fill="currentColor" font-size="13">{}</text>"#, left - 8.0, up(value) + 4.0, number(value)).unwrap();
    }
    for (index, group) in series.iter().enumerate() {
        let shape = [
            "M -5 0 a 5 5 0 1 0 10 0 a 5 5 0 1 0 -10 0",
            "M -4.5 -4.5 h 9 v 9 h -9 z",
            "M 0 -6.5 L 6.5 0 L 0 6.5 L -6.5 0 z",
            "M 0 -6 L 6 5 H -6 z",
        ][index];
        for (x, y) in group.x.iter().flatten().zip(&group.values) {
            write!(
                body,
                r#"<path transform="translate({:.2} {:.2})" d="{shape}" fill="var(--series-{index})"/>"#,
                across(*x),
                up(*y)
            )
            .unwrap();
        }
    }
    body.push_str("</svg>");
}

fn chart_extremes((low, high): (f64, f64)) -> impl Iterator<Item = f64> {
    std::iter::once(low).chain((high != low).then_some(high))
}

struct Table<'a> {
    attrs: &'a str,
    id: &'a str,
    headers: &'a [&'a str],
    rows: &'a [Vec<&'a str>],
    highlight: &'a [Cell],
    steps: &'a mut Vec<MotionStep>,
    duration: u32,
}

impl Table<'_> {
    fn render(&mut self, body: &mut String, reveal: Reveal) {
        write!(body, r#"<div {} class="table">"#, self.attrs).unwrap();
        if reveal == Reveal::Column {
            body.push_str("<div class=\"accessible-table\">");
            self.markup(body, 0..self.headers.len(), false, false);
            body.push_str("</div><div class=\"reveal-column\" aria-hidden=\"true\">");
            for index in 0..self.headers.len() {
                let target = format!("__{}-column-{index}", self.id);
                write!(body, r#"<div id="{target}">"#).unwrap();
                self.markup(body, index..index + 1, false, true);
                body.push_str("</div>");
                self.enqueue(index, self.headers.len(), target);
            }
            body.push_str("</div>");
        } else {
            self.markup(body, 0..self.headers.len(), reveal == Reveal::Row, true);
            if reveal == Reveal::Row {
                for index in 0..self.rows.len() {
                    self.enqueue(index, self.rows.len(), format!("__{}-row-{index}", self.id));
                }
            }
        }
        body.push_str("</div>");
    }

    fn markup(
        &self,
        body: &mut String,
        columns: std::ops::Range<usize>,
        animated_rows: bool,
        mark_text: bool,
    ) {
        let marker = |label: &str| {
            if mark_text {
                format!(r#" id="__{}-{label}" data-duo-text"#, self.id)
            } else {
                String::new()
            }
        };
        body.push_str("<table><thead><tr>");
        for column in columns.clone() {
            let text = marker(&format!("header-{column}"));
            write!(
                body,
                r#"<th scope="col"{text}>{}</th>"#,
                self.headers[column]
            )
            .unwrap();
        }
        body.push_str("</tr></thead><tbody>");
        for (index, row) in self.rows.iter().enumerate() {
            if animated_rows {
                write!(body, r#"<tr id="__{}-row-{index}">"#, self.id).unwrap();
            } else {
                body.push_str("<tr>");
            }
            for column in columns.clone() {
                let attr = if self.highlight.contains(&Cell {
                    row: index as u32,
                    column: column as u32,
                }) {
                    " class=\"cell-highlight\""
                } else {
                    ""
                };
                let text = marker(&format!("cell-{index}-{column}"));
                write!(body, "<td{attr}{text}>{}</td>", row[column]).unwrap();
            }
            body.push_str("</tr>");
        }
        body.push_str("</tbody></table>");
    }

    fn enqueue(&mut self, index: usize, count: usize, target: String) {
        self.steps.push(MotionStep::timed(
            self.duration * index as u32 / (count as u32 + 1),
            target,
            Effect::Reveal,
            180,
        ));
    }
}

fn formula_error(path: &str, error: impl Into<String>) -> Issue {
    Issue::error(
        "formula.parse",
        path,
        "KaTeX could not render the formula",
        json!(error.into()),
    )
}

fn check_width(width: f64, desktop: u32, phone: u32, path: &str) -> Result<(), Issue> {
    let limit = (f64::from(desktop) / 38.0).min(f64::from(phone) / 24.0);
    if width <= limit {
        Ok(())
    } else {
        Err(Issue::error(
            "formula.too_wide",
            path,
            "The formula is wider than its layout region",
            json!({"width_em": width, "region_em": limit}),
        ))
    }
}

struct FormulaStates<'a> {
    id: &'a str,
    declared: &'a [Term],
    highlight: Option<&'a str>,
    widths: [u32; 2],
    node_path: &'a str,
    scene_path: &'a str,
    duration: u32,
    terms: &'a mut BTreeSet<String>,
    steps: &'a mut Vec<MotionStep>,
    authored: &'a [TimelineStep],
}

fn state_term_id(term: &str, index: usize) -> String {
    if index == 0 {
        format!("term-{term}")
    } else {
        format!("__term-{term}--s{}", index + 1)
    }
}

impl FormulaStates<'_> {
    fn render(
        &mut self,
        engine: &FormulaEngine,
        latex: &[String],
        body: &mut String,
    ) -> Result<(), Issue> {
        let interval = self.duration / latex.len() as u32;
        let dur = (interval / 2).clamp(100, 180);
        let mut local_terms = BTreeSet::new();
        let mut state_terms = Vec::with_capacity(latex.len());
        let highlight = self.highlight.and_then(|name| name.strip_prefix("term:"));
        for (index, source) in latex.iter().enumerate() {
            let path = format!("{}/latex/{index}", self.node_path);
            let formula = engine
                .render(source, self.declared)
                .map_err(|error| formula_error(&path, error))?;
            check_width(formula.width_em, self.widths[0], self.widths[1], &path)?;
            let at = interval * index as u32;
            let target = format!("__{}-state-{index}", self.id);
            let mut html = formula.html;
            for term in &formula.terms {
                let id = state_term_id(term, index);
                if !self.terms.insert(id.clone()) {
                    return Err(formula_error(&path, "Duplicate term DOM id in the slide"));
                }
                if index > 0 {
                    html =
                        html.replace(&format!(r#" id="term-{term}""#), &format!(r#" id="{id}""#));
                }
                if local_terms.insert(term.clone()) && highlight == Some(term.as_str()) {
                    self.steps
                        .push(MotionStep::timed(at, id, Effect::Highlight, dur));
                }
            }
            state_terms.push(formula.terms);
            write!(
                body,
                r#"<div id="{target}" class="formula-state">{html}</div>"#
            )
            .unwrap();
            self.steps
                .push(MotionStep::timed(at, &target, Effect::Reveal, dur));
            if index + 1 < latex.len() {
                self.steps.push(MotionStep::timed(
                    at + interval - dur,
                    target,
                    Effect::FadeOut,
                    dur,
                ));
            }
        }
        for (index, (source, step)) in self.authored.iter().zip(self.steps.iter_mut()).enumerate() {
            let Some(term) = source
                .target
                .strip_prefix("term:")
                .filter(|name| local_terms.contains(*name))
            else {
                continue;
            };
            let state = match step.at {
                MotionAt::Ms(at) => (at / interval) as usize,
                MotionAt::Word { .. } if latex.len() == 1 => 0,
                MotionAt::Word { .. } => {
                    return Err(Issue::error(
                        "formula.term_requires_time",
                        format!("{}/timeline/{index}/at", self.scene_path),
                        "Use milliseconds for a term in a formula with multiple states",
                        json!({"term": source.target}),
                    ));
                }
            }
            .min(latex.len() - 1);
            if !state_terms[state].contains(term) {
                return Err(Issue::error(
                    "formula.term_not_visible",
                    format!("{}/timeline/{index}/target", self.scene_path),
                    "The active formula state does not contain this term",
                    json!({"term": source.target, "state": state + 1}),
                ));
            }
            step.target = state_term_id(term, state);
        }
        Ok(())
    }
}

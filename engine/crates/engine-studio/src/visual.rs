use std::{collections::BTreeSet, sync::LazyLock};

use regex::Regex;
use serde_json::{Value, json};

use crate::{Axis, Element, Issue, Reveal, Series, Term};

static COMPARISON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s+(?:vs\.?|versus|compared\s+with)\s+").expect("chart comparison pattern")
});

static CONJUNCTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+and\s+").expect("chart conjunction pattern"));

static NAMED_SERIES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^series:\s+(.+)$").expect("chart named series pattern"));

static COMMAND: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\\([A-Za-z]+|[\s\S])?").expect("LaTeX command pattern"));

pub(crate) fn terms(element: &Element) -> &[Term] {
    match element {
        Element::Formula { terms, .. } | Element::FormulaSteps { terms, .. } => terms,
        _ => &[],
    }
}

/// Return the number of implicit KR-1 steps reserved by this widget.
pub(crate) fn lint(
    element: &Element,
    path: &str,
    commands: &BTreeSet<String>,
    issues: &mut Vec<Issue>,
) -> usize {
    match element {
        Element::Chart {
            title,
            series,
            x_axis,
            y_axis,
            legend,
            title_series,
            ..
        } => {
            chart_title(title, series, legend, title_series, path, issues);
            axis(x_axis, &format!("{path}/x_axis"), issues);
            axis(y_axis, &format!("{path}/y_axis"), issues);
            let mut names = BTreeSet::new();
            for (i, item) in series.iter().enumerate() {
                let name = normalize_name(&item.name);
                if name.is_empty() || !names.insert(name) {
                    issues.push(Issue::error(
                        "chart.series_invalid",
                        format!("{path}/series/{i}/name"),
                        "Give each series a distinct nonempty name",
                        Value::Null,
                    ));
                }
                if series
                    .first()
                    .is_some_and(|first| first.values.len() != item.values.len())
                {
                    issues.push(Issue::error(
                        "chart.series_invalid",
                        format!("{path}/series/{i}/values"),
                        "Provide one data point per x position",
                        Value::Null,
                    ));
                }
            }
        }
        Element::Formula { latex, terms, .. } => {
            formula(latex, &format!("{path}/latex"), commands, issues);
            formula_terms(std::slice::from_ref(latex), terms, path, commands, issues);
        }
        Element::FormulaSteps {
            latex,
            terms,
            highlight,
            ..
        } => {
            for (i, step) in latex.iter().enumerate() {
                formula(step, &format!("{path}/latex/{i}"), commands, issues);
            }
            formula_terms(latex, terms, path, commands, issues);
            if let Some(id) = highlight
                && !terms.iter().any(|term| term.id == *id)
            {
                issues.push(Issue::error(
                    "id.unknown",
                    format!("{path}/highlight"),
                    "Declare the highlighted term on this formula",
                    json!(id),
                ));
            }
            return latex.len().saturating_sub(1);
        }
        Element::Table {
            columns,
            rows,
            highlight,
            reveal,
            ..
        } => {
            if columns.is_empty() || columns.iter().any(|heading| heading.trim().is_empty()) {
                table_header(&format!("{path}/columns"), issues);
            }
            for (i, row) in rows.iter().enumerate() {
                if row.len() != columns.len() {
                    issues.push(Issue::error(
                        "table.row_width",
                        format!("{path}/rows/{i}"),
                        "Match the number of columns in the header",
                        json!({ "expected": columns.len() }),
                    ));
                }
            }
            for (i, cell) in highlight.iter().enumerate() {
                if !rows
                    .get(cell.row as usize)
                    .is_some_and(|row| (cell.column as usize) < row.len())
                {
                    issues.push(Issue::error(
                        "table.cell_unknown",
                        format!("{path}/highlight/{i}"),
                        "Highlight a zero-based row and column in the table body",
                        json!(cell),
                    ));
                }
            }
            return match reveal {
                Reveal::All => 0,
                Reveal::Row => rows.len(),
                Reveal::Column => columns.len(),
            };
        }
        Element::TableCompare { a, b, .. } => {
            for (key, heading) in [("a", a), ("b", b)] {
                if heading.trim().is_empty() {
                    table_header(&format!("{path}/{key}"), issues);
                }
            }
        }
        Element::Text { .. } | Element::Character { .. } => {}
    }
    0
}

fn normalize_name(name: &str) -> String {
    name.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | '“' | '”' | '‘' | '’' | '.' | '?' | '!')
    })
    .split_whitespace()
    .collect::<Vec<_>>()
    .join(" ")
    .to_lowercase()
}

fn chart_title(
    title: &str,
    series: &[Series],
    legend: &[String],
    title_series: &[String],
    path: &str,
    issues: &mut Vec<Issue>,
) {
    let names: BTreeSet<_> = series
        .iter()
        .map(|item| normalize_name(&item.name))
        .collect();
    if let Some(named) = NAMED_SERIES
        .captures(title)
        .and_then(|capture| capture.get(1))
    {
        if !names.contains(&normalize_name(named.as_str())) {
            title_mismatch(format!("{path}/title"), named.as_str(), issues);
        }
    } else {
        let comparison = if COMPARISON.is_match(title) {
            Some(&*COMPARISON)
        } else if !names.contains(&normalize_name(title)) && CONJUNCTION.is_match(title) {
            Some(&*CONJUNCTION)
        } else {
            None
        };
        let mut compared = BTreeSet::new();
        for item in comparison
            .into_iter()
            .flat_map(|separator| separator.split(title))
        {
            if !compared.insert(normalize_name(item)) {
                issues.push(Issue::error(
                    "chart.title_data_mismatch",
                    format!("{path}/title"),
                    "Compare distinct series",
                    json!({ "repeated_series": item.trim() }),
                ));
                continue;
            }
            if !names.contains(&normalize_name(item)) {
                title_mismatch(format!("{path}/title"), item.trim(), issues);
            }
        }
    }
    for (field, claims) in [("legend", legend), ("title_series", title_series)] {
        for (i, name) in claims.iter().enumerate() {
            if !names.contains(&normalize_name(name)) {
                title_mismatch(format!("{path}/{field}/{i}"), name, issues);
            }
        }
    }
}

fn title_mismatch(path: String, name: &str, issues: &mut Vec<Issue>) {
    issues.push(Issue::error(
        "chart.title_data_mismatch",
        path,
        "Add the named data series or change the chart title or legend",
        json!({ "missing_series": name }),
    ));
}

fn axis(axis: &Axis, path: &str, issues: &mut Vec<Issue>) {
    for (field, value) in [("label", &axis.label), ("unit", &axis.unit)] {
        if value.trim().is_empty() {
            issues.push(Issue::error(
                "chart.axis_unlabelled",
                format!("{path}/{field}"),
                "Provide a label and a unit for each axis",
                json!({ "missing": field }),
            ));
        }
    }
}

fn table_header(path: &str, issues: &mut Vec<Issue>) {
    issues.push(Issue::error(
        "table.header_required",
        path,
        "Use a nonempty header for every column",
        Value::Null,
    ));
}

fn formula(value: &str, path: &str, commands: &BTreeSet<String>, issues: &mut Vec<Issue>) {
    let mut seen = BTreeSet::new();
    for capture in COMMAND.captures_iter(value) {
        let command = capture.get(1).map_or("", |word| word.as_str());
        let lower = command.to_ascii_lowercase();
        let prohibited = matches!(
            lower.as_str(),
            "def"
                | "gdef"
                | "edef"
                | "xdef"
                | "let"
                | "futurelet"
                | "href"
                | "url"
                | "includegraphics"
                | "newcommand"
                | "renewcommand"
                | "providecommand"
                | "newenvironment"
                | "input"
                | "include"
                | "catcode"
                | "csname"
                | "require"
                | "usetikzlibrary"
                | "class"
                | "style"
                | "unicode"
        ) || lower.starts_with("html");
        if (prohibited || !commands.contains(command)) && seen.insert(command) {
            issues.push(Issue::error(
                "formula.command_not_allowed",
                path,
                "Use commands from the registry's formula allowlist",
                json!(format!("\\{command}")),
            ));
        }
    }
}

fn formula_terms(
    latex: &[String],
    terms: &[Term],
    path: &str,
    commands: &BTreeSet<String>,
    issues: &mut Vec<Issue>,
) {
    for (i, term) in terms.iter().enumerate() {
        let path = format!("{path}/terms/{i}/latex");
        formula(&term.latex, &path, commands, issues);
        if term.latex.trim().is_empty() || !latex.iter().any(|source| source.contains(&term.latex))
        {
            issues.push(Issue::error(
                "formula.term_missing",
                path,
                "Term fragment must occur in the formula",
                json!(term.id),
            ));
        }
    }
}

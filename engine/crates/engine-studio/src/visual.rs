use std::{collections::BTreeSet, sync::LazyLock};

use regex::Regex;
use serde_json::{Value, json};

use crate::{Axis, Element, Issue, Reveal, Series, Term, formula::inline_terms};

static COMPARISON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s+(?:v|vs\.?|versus|or|against|compared\s+(?:with|to))\s+|\s*[/&]\s*")
        .expect("chart comparison pattern")
});

static CONJUNCTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+and\s+").expect("chart conjunction pattern"));

static COMMAND: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\\([A-Za-z]+|[\s\S])?").expect("LaTeX command pattern"));

pub(crate) fn terms(element: &Element) -> &[Term] {
    match element {
        Element::Formula { terms, .. } | Element::FormulaSteps { terms, .. } => terms,
        _ => &[],
    }
}

pub(crate) fn embedded_terms(element: &Element) -> Vec<String> {
    let expressions = match element {
        Element::Formula { latex, .. } => std::slice::from_ref(latex),
        Element::FormulaSteps { latex, .. } => latex,
        _ => return Vec::new(),
    };
    expressions
        .iter()
        .flat_map(|latex| inline_terms(latex))
        .map(|name| format!("term:{name}"))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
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
            chart_title(title, series, legend, title_series.as_deref(), path, issues);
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
                && !embedded_terms(element).contains(id)
            {
                issues.push(Issue::error(
                    "id.unknown",
                    format!("{path}/highlight"),
                    "Declare the highlighted term on this formula",
                    json!(id),
                ));
            }
            return latex.len() + latex.len().saturating_sub(1) + usize::from(highlight.is_some());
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
        Element::Text { .. }
        | Element::Character { .. }
        | Element::TapReveal { .. }
        | Element::FlipCards { .. }
        | Element::DragMatch { .. }
        | Element::QuickCheck { .. }
        | Element::Predict { .. }
        | Element::Dialogue { .. } => {}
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
    title_series: Option<&[String]>,
    path: &str,
    issues: &mut Vec<Issue>,
) {
    let names: BTreeSet<_> = series
        .iter()
        .map(|item| normalize_name(&item.name))
        .collect();
    if title_series.is_none() && !names.contains(&normalize_name(title)) {
        let title = title
            .split_once(':')
            .filter(|(prefix, _)| !COMPARISON.is_match(prefix) && !CONJUNCTION.is_match(prefix))
            .map_or(title, |(_, rest)| rest.trim());
        let separator = if COMPARISON.is_match(title) {
            &*COMPARISON
        } else {
            &*CONJUNCTION
        };
        let mut compared = BTreeSet::new();
        if separator.is_match(title) && !names.contains(&normalize_name(title)) {
            let start = issues.len();
            for item in separator.split(title).map(str::trim) {
                let name = normalize_name(item);
                if !compared.insert(name.clone()) {
                    issues.push(Issue::error(
                        "chart.title_data_mismatch",
                        format!("{path}/title"),
                        "Compare distinct series",
                        json!({ "repeated_series": item }),
                    ));
                } else if !names
                    .iter()
                    .any(|series| contains_words(series, &name) || contains_words(&name, series))
                {
                    title_mismatch(format!("{path}/title"), item, issues);
                }
            }
            if issues.len() == start && compared.len() > names.len() {
                issues.push(Issue::error(
                    "chart.title_data_mismatch",
                    format!("{path}/title"),
                    "Provide distinct data series for the compared items",
                    json!({ "compared_items": compared.len(), "series": names.len() }),
                ));
            }
        }
    }
    for (field, claims) in [
        ("legend", legend),
        ("title_series", title_series.unwrap_or_default()),
    ] {
        for (i, name) in claims.iter().enumerate() {
            if !names.contains(&normalize_name(name)) {
                title_mismatch(format!("{path}/{field}/{i}"), name, issues);
            }
        }
    }
}

fn contains_words(text: &str, words: &str) -> bool {
    fn word(c: char) -> bool {
        c.is_alphanumeric() || c == '_'
    }

    !words.is_empty()
        && text.match_indices(words).any(|(start, _)| {
            !text[..start].ends_with(word) && !text[start + words.len()..].starts_with(word)
        })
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
    for forbidden in ["^^", "%", "@"] {
        if value.contains(forbidden) {
            formula_disallowed(path, forbidden, issues);
        }
    }
    let mut seen = BTreeSet::new();
    for capture in COMMAND.captures_iter(value) {
        let command = capture.get(1).map_or("", |word| word.as_str());
        if matches!(command, "%" | "@") {
            continue;
        }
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
                | "endcsname"
                | "char"
                | "global"
                | "expandafter"
                | "require"
                | "usetikzlibrary"
                | "class"
                | "style"
                | "unicode"
        ) || lower.starts_with("html");
        let invalid_environment = matches!(command, "begin" | "end")
            && !matches!(
                value[capture.get(0).expect("whole command").end()..]
                    .trim_start()
                    .strip_prefix('{')
                    .and_then(|rest| rest.split_once('}'))
                    .map(|(name, _)| name),
                Some("matrix" | "pmatrix" | "bmatrix" | "cases" | "aligned" | "array")
            );
        if (prohibited || !commands.contains(command) || invalid_environment)
            && seen.insert(command)
        {
            formula_disallowed(path, &format!("\\{command}"), issues);
        }
    }
}

fn formula_disallowed(path: &str, token: &str, issues: &mut Vec<Issue>) {
    issues.push(Issue::error(
        "formula.command_not_allowed",
        path,
        "Use permitted LaTeX commands, tokens and environments",
        json!(token),
    ));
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

use std::{collections::BTreeSet, sync::LazyLock};

use regex::Regex;
use serde_json::{Value, json};

use crate::{
    Axis, ChartType, DiagramNode, DiagramType, Element, Issue, Message, Reveal, Series, Term,
    formula::inline_terms,
};

static COMPARISON: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s+(?:v|vs\.?|versus|or|against|compared\s+(?:with|to))\s+|\s*[/&]\s*")
        .expect("chart comparison pattern")
});

static CONJUNCTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+and\s+").expect("chart conjunction pattern"));

static HIDDEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]").expect("hidden character pattern"));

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

/// Sub-element ids a widget draws, each usable as a timeline target, with the
/// field that names it.
pub(crate) fn parts(element: &Element) -> Vec<(String, String)> {
    let numbered = |id: &str, part: &str, count: usize, field: &str| {
        (1..=count)
            .map(|n| (field.to_owned(), format!("{id}-{part}-{n}")))
            .collect()
    };
    match element {
        Element::Diagram {
            nodes, messages, ..
        } => nodes
            .iter()
            .enumerate()
            .map(|(i, node)| (format!("/nodes/{i}/id"), node.id.clone()))
            .chain(
                messages
                    .iter()
                    .enumerate()
                    .map(|(i, message)| (format!("/messages/{i}/id"), message.id.clone())),
            )
            .collect(),
        Element::IconSet { items, .. } => items
            .iter()
            .enumerate()
            .map(|(i, item)| (format!("/items/{i}/id"), item.id.clone()))
            .collect(),
        Element::Code { id, lines, .. } => numbered(id, "line", lines.len(), "/lines"),
        Element::NumberCounter { id, .. } => vec![("/id".into(), format!("{id}-value"))],
        Element::Progress { id, total, .. } => numbered(id, "segment", *total as usize, "/total"),
        _ => Vec::new(),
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
            chart_type,
            categories,
            ..
        } => {
            chart_data(*chart_type, series, categories, path, issues);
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
            if let Some(id) = highlight {
                let valid_ids: BTreeSet<_> = terms
                    .iter()
                    .map(|term| term.id.clone())
                    .chain(embedded_terms(element))
                    .collect();
                if !valid_ids.contains(id) {
                    issues.push(Issue::error(
                        "id.unknown",
                        format!("{path}/highlight"),
                        "Declare the highlighted term on this formula",
                        json!({"id":id,"valid_ids":valid_ids}),
                    ));
                }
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
        Element::Diagram {
            diagram_type,
            nodes,
            messages,
            shared,
            ..
        } => diagram(
            *diagram_type,
            nodes,
            messages,
            shared.is_some(),
            path,
            issues,
        ),
        Element::Code { lines, focus, .. } => {
            for (i, line) in lines.iter().enumerate() {
                if !code_line_supported(line) {
                    issues.push(Issue::error(
                        "code.unsupported_text",
                        format!("{path}/lines/{i}"),
                        "Use spaces for indentation and remove control characters",
                        Value::Null,
                    ));
                }
            }
            for (i, step) in focus.iter().enumerate() {
                for (j, number) in step.iter().enumerate() {
                    if *number as usize > lines.len() {
                        issues.push(Issue::error(
                            "code.focus_unknown",
                            format!("{path}/focus/{i}/{j}"),
                            "Focus a line number shown in this block",
                            json!(number),
                        ));
                    }
                }
            }
            // One reveal per focus step and one exit per replaced step.
            return focus.len() + focus.len().saturating_sub(1);
        }
        Element::NumberCounter { .. } => return 1,
        Element::Progress { current, total, .. } => {
            if current > total {
                issues.push(Issue::error(
                    "progress.out_of_range",
                    format!("{path}/current"),
                    "The current step cannot exceed the total",
                    json!({ "total": total }),
                ));
            }
        }
        Element::Text { .. }
        | Element::Character { .. }
        | Element::IconSet { .. }
        | Element::Image { .. }
        | Element::Callout { .. }
        | Element::TapReveal { .. }
        | Element::FlipCards { .. }
        | Element::DragMatch { .. }
        | Element::QuickCheck { .. }
        | Element::Predict { .. }
        | Element::Dialogue { .. } => {}
    }
    0
}

const MAX_POINTS: usize = 32;

fn chart_data(
    kind: ChartType,
    series: &[Series],
    categories: &[String],
    path: &str,
    issues: &mut Vec<Issue>,
) {
    let mut invalid = |field: String, message: &str| {
        issues.push(Issue::error(
            "chart.series_invalid",
            format!("{path}{field}"),
            message,
            Value::Null,
        ));
    };
    for (i, item) in series.iter().enumerate() {
        match (&item.x, kind) {
            (Some(x), ChartType::Scatter) if x.len() == item.values.len() => {}
            (_, ChartType::Scatter) => invalid(
                format!("/series/{i}/x"),
                "Give each scatter value a horizontal position",
            ),
            (Some(_), _) => invalid(
                format!("/series/{i}/x"),
                "Only scatter charts take horizontal positions",
            ),
            (None, _) => {}
        }
    }
    if kind == ChartType::Scatter {
        for (i, item) in series.iter().enumerate() {
            if item.values.len() > MAX_POINTS {
                issues.push(Issue::error(
                    "chart.too_many_points",
                    format!("{path}/series/{i}/values"),
                    "Show at most 32 points in each scatter series",
                    json!({ "maximum": MAX_POINTS }),
                ));
            }
        }
    }
    let Some(first) = series.first() else {
        return;
    };
    if kind != ChartType::Pie {
        if !categories.is_empty() {
            issues.push(Issue::error(
                "chart.categories_invalid",
                format!("{path}/categories"),
                "Only pie charts take categories",
                Value::Null,
            ));
        }
        return;
    }
    if series.len() > 1 {
        issues.push(Issue::error(
            "chart.too_many_series",
            format!("{path}/series"),
            "A pie chart shows one series",
            json!({ "maximum": 1 }),
        ));
    }
    if categories.len() != first.values.len() {
        issues.push(Issue::error(
            "chart.categories_invalid",
            format!("{path}/categories"),
            "Name each of up to six slices",
            json!({ "expected": first.values.len() }),
        ));
    }
    let total: f64 = first.values.iter().sum();
    if first.values.iter().any(|value| *value < 0.0) || !(total > 0.0 && total.is_finite()) {
        issues.push(Issue::error(
            "chart.series_invalid",
            format!("{path}/series/0/values"),
            "Slices need values of zero or more with a positive total",
            Value::Null,
        ));
    }
}

fn diagram(
    kind: DiagramType,
    nodes: &[DiagramNode],
    messages: &[Message],
    has_shared: bool,
    path: &str,
    issues: &mut Vec<Issue>,
) {
    // The fixed layouts are drawn for these counts and label lengths.
    let (minimum, maximum, label_chars) = match kind {
        DiagramType::Flow => (2, 6, 24),
        DiagramType::Tree => (2, 9, 24),
        DiagramType::Cycle => (3, 6, 24),
        DiagramType::Venn => (2, 3, 14),
        DiagramType::Sequence => (2, 4, 12),
    };
    if !(minimum..=maximum).contains(&nodes.len()) {
        issues.push(Issue::error(
            "diagram.node_count",
            format!("{path}/nodes"),
            "Use a node count this diagram family can lay out",
            json!({ "minimum": minimum, "maximum": maximum }),
        ));
    }
    for (i, node) in nodes.iter().enumerate() {
        if node.label.chars().count() > label_chars {
            issues.push(Issue::error(
                "text.too_long",
                format!("{path}/nodes/{i}/label"),
                "Value exceeds its character cap",
                json!({ "maximum": label_chars }),
            ));
        }
    }
    let mut not_allowed = |field: String| {
        issues.push(Issue::error(
            "diagram.field_not_allowed",
            format!("{path}{field}"),
            "This diagram family does not use the field",
            Value::Null,
        ));
    };
    if kind != DiagramType::Tree {
        for (i, node) in nodes.iter().enumerate() {
            if node.parent.is_some() {
                not_allowed(format!("/nodes/{i}/parent"));
            }
        }
    }
    if kind != DiagramType::Venn && has_shared {
        not_allowed("/shared".into());
    }
    if kind != DiagramType::Sequence && !messages.is_empty() {
        not_allowed("/messages".into());
    }
    match kind {
        DiagramType::Tree => tree(nodes, path, issues),
        DiagramType::Sequence => sequence(nodes, messages, path, issues),
        _ => {}
    }
}

/// One root, up to four children and up to two grandchildren under each child.
fn tree(nodes: &[DiagramNode], path: &str, issues: &mut Vec<Issue>) {
    let root = nodes.iter().find(|node| node.parent.is_none());
    let child_of_root = |id: &str| {
        nodes.iter().any(|node| {
            node.id == id && node.parent.is_some() && node.parent.as_ref() == root.map(|r| &r.id)
        })
    };
    let mut children = std::collections::BTreeMap::<&str, usize>::new();
    for (i, node) in nodes.iter().enumerate() {
        let valid = match &node.parent {
            None => root.is_some_and(|root| std::ptr::eq(root, node)),
            Some(parent) => {
                let count = children.entry(parent).or_default();
                *count += 1;
                if root.is_some_and(|root| root.id == *parent) {
                    *count <= 4
                } else {
                    child_of_root(parent) && *count <= 2
                }
            }
        };
        if !valid {
            issues.push(Issue::error(
                "diagram.tree_invalid",
                format!("{path}/nodes/{i}/parent"),
                "Use one root, up to 4 children and up to 2 grandchildren per child",
                json!(node.parent),
            ));
        }
    }
    if root.is_none() {
        issues.push(Issue::error(
            "diagram.tree_invalid",
            format!("{path}/nodes"),
            "Leave the parent off exactly one node",
            Value::Null,
        ));
    }
}

fn sequence(nodes: &[DiagramNode], messages: &[Message], path: &str, issues: &mut Vec<Issue>) {
    let mut invalid = |field: String, detail: Value| {
        issues.push(Issue::error(
            "diagram.message_invalid",
            format!("{path}{field}"),
            "Send each message between two different actors in this diagram",
            detail,
        ));
    };
    if messages.is_empty() {
        invalid("/messages".into(), Value::Null);
    }
    let known = |id: &str| nodes.iter().any(|node| node.id == id);
    for (i, message) in messages.iter().enumerate() {
        if !known(&message.from) {
            invalid(format!("/messages/{i}/from"), json!(message.from));
        }
        if !known(&message.to) || message.to == message.from {
            invalid(format!("/messages/{i}/to"), json!(message.to));
        }
    }
}

/// Any printable text is real code. Control and invisible direction characters are
/// refused because they can make a listing read differently from what it runs.
fn code_line_supported(line: &str) -> bool {
    !HIDDEN.is_match(line)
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

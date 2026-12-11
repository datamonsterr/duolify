use std::{collections::BTreeSet, sync::LazyLock};

use regex::{Captures, Regex};
use rquickjs::{CatchResultExt, Context, Function, Runtime};
use scraper::{Html, Selector};
use serde::Deserialize;

use crate::{Term, compile::sha256, registry::is_slug};

const KATEX: &str = include_str!("../../../studio/vendor/katex-0.19.1/katex.min.js");
const KATEX_CSS: &str = include_str!("../../../studio/vendor/katex-0.19.1/katex.min.css");

macro_rules! fonts {
    ($($name:literal),* $(,)?) => { &[
        $(($name, include_bytes!(concat!("../../../studio/vendor/katex-0.19.1/fonts/", $name))),)*
    ] };
}

const FONTS: &[(&str, &[u8])] = fonts![
    "KaTeX_AMS-Regular.woff2",
    "KaTeX_Caligraphic-Bold.woff2",
    "KaTeX_Caligraphic-Regular.woff2",
    "KaTeX_Fraktur-Bold.woff2",
    "KaTeX_Fraktur-Regular.woff2",
    "KaTeX_Main-Bold.woff2",
    "KaTeX_Main-BoldItalic.woff2",
    "KaTeX_Main-Italic.woff2",
    "KaTeX_Main-Regular.woff2",
    "KaTeX_Math-BoldItalic.woff2",
    "KaTeX_Math-Italic.woff2",
    "KaTeX_SansSerif-Bold.woff2",
    "KaTeX_SansSerif-Italic.woff2",
    "KaTeX_SansSerif-Regular.woff2",
    "KaTeX_Script-Regular.woff2",
    "KaTeX_Size1-Regular.woff2",
    "KaTeX_Size2-Regular.woff2",
    "KaTeX_Size3-Regular.woff2",
    "KaTeX_Size4-Regular.woff2",
    "KaTeX_Typewriter-Regular.woff2",
];

static FONT_SRC: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"src:url\(fonts/([\w-]+\.woff2)\)[^}]*").expect("KaTeX pinned font CSS")
});
static FONT_RULE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"([^{}]+)\{[^{}]*\bfont(?:-family)?:[^;{}]*?\b(KaTeX_\w+)[^{}]*\}")
        .expect("KaTeX pinned font rules")
});
static ENTITIES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"&(?:amp|gt|quot|#x27|lt);").expect("KaTeX escape syntax"));
static TERM: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\\term\{([a-z][a-z0-9_-]{0,58})\}\{").expect("inline formula term syntax")
});

fn term_commands(latex: &str) -> impl Iterator<Item = usize> {
    latex.match_indices("\\term").filter_map(|(start, _)| {
        let preceding = latex.as_bytes()[..start]
            .iter()
            .rev()
            .take_while(|&&byte| byte == b'\\')
            .count();
        preceding.is_multiple_of(2).then_some(start)
    })
}

fn term_capture(latex: &str, start: usize) -> Option<Captures<'_>> {
    TERM.captures_at(latex, start)
        .filter(|capture| capture.get(0).unwrap().start() == start)
}

pub(crate) fn inline_terms(latex: &str) -> impl Iterator<Item = &str> {
    term_commands(latex).filter_map(|start| term_capture(latex, start)?.get(1).map(|m| m.as_str()))
}

pub(crate) struct FontAssets {
    pub(crate) css: String,
    pub(crate) files: Vec<(String, &'static [u8])>,
}

impl FontAssets {
    pub(crate) fn new(origin: &str, body: &str) -> Self {
        let fragment = Html::parse_fragment(body);
        let families: BTreeSet<_> = FONT_RULE
            .captures_iter(KATEX_CSS)
            .filter_map(|rule| {
                let selector = rule.get(1).unwrap().as_str().trim();
                if selector == "@font-face" {
                    return None;
                }
                let selector = Selector::parse(selector).expect("KaTeX pinned font selector");
                fragment.select(&selector).next()?;
                Some(rule.get(2).unwrap().as_str())
            })
            .collect();
        let mut files = Vec::new();
        let css = FONT_RULE
            .replace_all(KATEX_CSS, |rule: &Captures| {
                let css = rule.get(0).unwrap().as_str();
                match rule[1].trim() {
                    ".katex" => {
                        return css.replace("KaTeX_Main,math,Times New Roman,serif", "KaTeX_Main");
                    }
                    "@font-face" => {}
                    _ => return css.to_owned(),
                }
                if !families.contains(&rule[2]) {
                    return String::new();
                }
                FONT_SRC
                    .replace(css, |captures: &Captures| {
                        let (_, bytes) = FONTS
                            .iter()
                            .find(|(name, _)| *name == &captures[1])
                            .expect("pinned font");
                        let key = format!("lessons/studio/fonts/{}.woff2", sha256(bytes));
                        let css = format!(r#"src:url("{origin}/{key}") format("woff2")"#);
                        files.push((key, *bytes));
                        css
                    })
                    .into_owned()
            })
            .into_owned();
        Self { css, files }
    }
}

pub(crate) struct FormulaEngine(Context);

pub(crate) struct Formula {
    pub(crate) html: String,
    pub(crate) width_em: f64,
    pub(crate) terms: BTreeSet<String>,
}

#[derive(Deserialize)]
struct JsFormula {
    html: String,
    width_em: f64,
    reading: String,
}

impl FormulaEngine {
    pub(crate) fn new() -> Result<Self, String> {
        let runtime = Runtime::new().map_err(|error| error.to_string())?;
        runtime.set_memory_limit(32 * 1024 * 1024);
        runtime.set_max_stack_size(384 * 1024);
        let context = Context::full(&runtime).map_err(|error| error.to_string())?;
        context.with(|ctx| {
            ctx.eval::<(), _>(KATEX)
                .catch(&ctx)
                .map_err(|error| error.to_string())?;
            ctx.eval::<(), _>(include_str!("formula.js"))
                .catch(&ctx)
                .map_err(|error| error.to_string())
        })?;
        Ok(Self(context))
    }

    pub(crate) fn render(&self, latex: &str, declared: &[Term]) -> Result<Formula, String> {
        let mut terms = BTreeSet::new();
        let mut edits = Vec::new();
        for start in term_commands(latex) {
            let capture = term_capture(latex, start)
                .ok_or("Use a lowercase slug and a grouped body in a formula term")?;
            let name = &capture[1];
            if !is_slug(name) || !terms.insert(name.to_owned()) {
                return Err("Invalid or duplicate inline term id".into());
            }
            edits.push((
                capture.get(0).expect("whole term match").range(),
                format!("\\htmlId{{term-{name}}}{{"),
            ));
        }
        for Term {
            id,
            latex: fragment,
        } in declared
        {
            let name = id.strip_prefix("term:").expect("validated term id");
            if !terms.contains(name) && latex.contains(fragment) {
                // Resolve against authored bytes so one edit cannot match another edit's generated id.
                let range = latex
                    .match_indices(fragment)
                    .map(|(start, _)| start..start + fragment.len())
                    .find(|range| {
                        let prefix = latex[..range.start]
                            .trim_end_matches(|ch: char| ch.is_ascii_alphabetic());
                        !prefix.ends_with('\\')
                            && edits
                                .iter()
                                .all(|(edit, _)| range.end <= edit.start || range.start >= edit.end)
                    })
                    .ok_or("A declared term overlaps another term or a LaTeX command")?;
                edits.push((range, format!("\\htmlId{{term-{name}}}{{{fragment}}}")));
                terms.insert(name.to_owned());
            }
        }
        let mut lowered = latex.to_owned();
        edits.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
        for (range, replacement) in edits {
            lowered.replace_range(range, &replacement);
        }
        let raw = self.0.with(|ctx| -> Result<String, String> {
            let render: Function<'_> = ctx
                .globals()
                .get("studioRender")
                .catch(&ctx)
                .map_err(|error| error.to_string())?;
            render
                .call((lowered,))
                .catch(&ctx)
                .map_err(|error| error.to_string())
        })?;
        let rendered: JsFormula = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
        let reading = safe_reading(&rendered.reading);
        let html =
            neutralize_html(&rendered.html)?.replace(r#" xmlns="http://www.w3.org/2000/svg""#, "");
        if terms
            .iter()
            .any(|term| !html.contains(&format!(r#" id="term-{term}""#)))
        {
            return Err("A named term did not produce a DOM target".into());
        }
        Ok(Formula {
            html: format!(r#"<span role="img" aria-label="{reading}">{html}</span>"#),
            width_em: rendered.width_em,
            terms,
        })
    }
}

fn safe_reading(reading: &str) -> String {
    let mut result = String::new();
    for ch in reading.chars() {
        match ch {
            '<' => result.push_str(" less than "),
            '>' => result.push_str(" greater than "),
            '&' => result.push_str(" and "),
            '"' | '\'' => result.push_str(" quote "),
            '\\' => result.push(' '),
            ch if ch.is_control() => result.push(' '),
            ch => result.push(ch),
        }
    }
    result.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(crate) fn neutralize_html(html: &str) -> Result<String, String> {
    if !html.contains('&') {
        return Ok(html.into());
    }
    let mut decoded = String::with_capacity(html.len());
    let mut cursor = 0;
    for entity in ENTITIES.find_iter(html) {
        let prefix = &html[..entity.start()];
        let in_tag = prefix.rfind('<') > prefix.rfind('>');
        let after = html[entity.end()..].chars().next();
        let literal = match entity.as_str() {
            "&amp;" => '&',
            "&gt;" if !in_tag => '>',
            "&quot;" if !in_tag => '"',
            "&#x27;" => '\'', // KaTeX writes its attributes with double quotes.
            "&lt;"
                if !in_tag
                    && !after.is_some_and(|ch| {
                        ch.is_ascii_alphabetic() || matches!(ch, '/' | '!' | '?')
                    }) =>
            {
                '<'
            }
            _ => {
                return Err(
                    "KaTeX output contains an HTML entity without a safe literal form".into(),
                );
            }
        };
        decoded.push_str(&html[cursor..entity.start()]);
        decoded.push(literal);
        cursor = entity.end();
    }
    decoded.push_str(&html[cursor..]);
    if Html::parse_fragment(html) != Html::parse_fragment(&decoded) {
        return Err("Decoding a KaTeX HTML entity would change the parsed DOM".into());
    }
    Ok(decoded)
}

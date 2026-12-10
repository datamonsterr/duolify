use std::{collections::BTreeMap, fmt::Write};

use scraper::Html;
use serde::{Deserialize, Serialize};

use crate::{CastMember, Expression, Pose, validate::plain_text};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CastRole {
    Host,
    Sidekick,
    Guest,
}

impl CastRole {
    pub(crate) fn from_slot(slot: &str) -> Self {
        match slot {
            "host" => Self::Host,
            "sidekick" => Self::Sidekick,
            "guest" => Self::Guest,
            _ => unreachable!("validated cast role"),
        }
    }

    fn default_preset(self) -> &'static str {
        match self {
            Self::Host => "char:glint@1",
            Self::Sidekick => "char:moss@1",
            Self::Guest => "char:echo@1",
        }
    }
}

/// Screened, pinned Character presentation supplied by the Course cast owner.
/// Art comes from the existing Character rig compiler for each expression or pose.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CastCharacter {
    pub name: String,
    #[serde(default)]
    pub suppressed: bool,
    pub expressions: BTreeMap<Expression, String>,
    #[serde(default)]
    pub poses: BTreeMap<Pose, String>,
}

pub type StudioCast = BTreeMap<CastRole, CastCharacter>;

const EXPRESSIONS: [Expression; 5] = [
    Expression::Idle,
    Expression::Happy,
    Expression::Sad,
    Expression::Thinking,
    Expression::Celebrate,
];

fn valid_character(character: &CastCharacter) -> bool {
    !character.suppressed
        && !character.name.trim().is_empty()
        && character.name.chars().count() <= 60
        && plain_text(&character.name)
        && engine_core::slide::dangerous_match(&character.name).is_none()
        && EXPRESSIONS.iter().all(|expression| {
            character
                .expressions
                .get(expression)
                .is_some_and(|art| valid_art(art))
        })
        && character.poses.values().all(|art| valid_art(art))
}

fn valid_art(art: &str) -> bool {
    let art = art.trim();
    if art.len() > 8192
        || !art.starts_with("<svg ")
        || !art.ends_with("</svg>")
        || art.contains(['&', '\\'])
        || art.contains("<!--")
    {
        return false;
    }
    let fragment = Html::parse_fragment(art);
    let root = fragment.root_element();
    let mut children = root.child_elements();
    let Some(svg) = children
        .next()
        .filter(|element| element.value().name() == "svg")
    else {
        return false;
    };
    // The established rigs render a single SVG with static shapes. No inline styles,
    // event handlers, nested HTML or external references cross this boundary.
    children.next().is_none()
        && svg.child_elements().next().is_some()
        && std::iter::once(svg)
            .chain(svg.descendent_elements())
            .all(|element| {
                matches!(
                    element.value().name(),
                    "svg"
                        | "g"
                        | "path"
                        | "polygon"
                        | "polyline"
                        | "circle"
                        | "ellipse"
                        | "line"
                        | "clipPath"
                        | "rect"
                        | "title"
                        | "desc"
                ) && element.value().attrs().all(|(key, value)| {
                    if key == "xmlns" {
                        return value == "http://www.w3.org/2000/svg";
                    }
                    if key == "id" {
                        return element.value().name() == "clipPath" && clip_id(value);
                    }
                    if key == "clip-path" {
                        return value
                            .strip_prefix("url(#")
                            .and_then(|id| id.strip_suffix(')'))
                            .is_some_and(clip_id);
                    }
                    matches!(
                        key,
                        "viewBox"
                            | "class"
                            | "role"
                            | "aria-label"
                            | "data-part"
                            | "data-expression"
                            | "data-pose"
                            | "data-view"
                            | "data-kind"
                            | "d"
                            | "points"
                            | "transform"
                            | "fill"
                            | "fill-rule"
                            | "stroke"
                            | "stroke-width"
                            | "stroke-linecap"
                            | "stroke-linejoin"
                            | "opacity"
                            | "fill-opacity"
                            | "cx"
                            | "cy"
                            | "r"
                            | "rx"
                            | "ry"
                            | "x"
                            | "y"
                            | "x1"
                            | "x2"
                            | "y1"
                            | "y2"
                            | "width"
                            | "height"
                    ) && !value.contains(['<', '>', '"', '\'', ':'])
                        && !value.to_ascii_lowercase().contains("url(")
                })
            })
        && engine_core::slide::dangerous_match(art).is_none()
        && engine_core::slide::url_match(art).is_none()
}

#[derive(Clone, Copy)]
pub(crate) struct CastArt<'a> {
    pub(crate) name: &'a str,
    pub(crate) svg: &'a str,
}

pub(crate) struct BoundCast<'a> {
    presets: &'a [CastMember],
    custom: BTreeMap<CastRole, &'a CastCharacter>,
}

impl<'a> BoundCast<'a> {
    pub(crate) fn new(presets: &'a [CastMember], custom: &'a StudioCast) -> Self {
        Self {
            presets,
            custom: custom
                .iter()
                .filter(|(_, character)| valid_character(character))
                .map(|(&role, character)| (role, character))
                .collect(),
        }
    }

    pub(crate) fn art(
        &self,
        slot: &str,
        expression: Expression,
        pose: Option<Pose>,
    ) -> CastArt<'a> {
        let role = CastRole::from_slot(slot);
        if let Some(character) = self.custom.get(&role) {
            let svg = pose
                .and_then(|pose| character.poses.get(&pose))
                .unwrap_or(&character.expressions[&expression]);
            return CastArt {
                name: &character.name,
                svg,
            };
        }
        let preset = self
            .presets
            .iter()
            .find(|preset| preset.id == slot)
            .map(|preset| preset.character.as_str())
            .unwrap_or(role.default_preset());
        built_in(preset, expression).unwrap_or_else(|| {
            built_in(role.default_preset(), expression).expect("bundled Default cast")
        })
    }
}

fn clip_id(value: &str) -> bool {
    value
        .strip_prefix('c')
        .is_some_and(|hex| hex.len() == 8 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(crate) fn placement(body: &mut String, attrs: &str, id: &str, art: CastArt<'_>) {
    let svg = embedded_svg(art, id);
    if art.name.contains('"') {
        write!(body, r#"<div {attrs} class="character" role="img" aria-labelledby="__{id}-name"><span hidden id="__{id}-name">{}</span>{svg}</div>"#, art.name).unwrap();
    } else {
        write!(
            body,
            r#"<div {attrs} class="character" role="img" aria-label="{}">{svg}</div>"#,
            art.name
        )
        .unwrap();
    }
}

pub(crate) fn embedded_svg(art: CastArt<'_>, instance: &str) -> String {
    art.svg
        .trim()
        .replace(r#" xmlns="http://www.w3.org/2000/svg""#, "")
        .replace(r#" id="c"#, &format!(r#" id="__{instance}-c"#))
        .replace(
            r#" clip-path="url(#c"#,
            &format!(r#" clip-path="url(#__{instance}-c"#),
        )
}

fn built_in(preset: &str, expression: Expression) -> Option<CastArt<'static>> {
    macro_rules! rig {
        ($name:literal, $exp:expr) => {{
            macro_rules! pose {
                ($suffix:literal) => {
                    include_str!(concat!(
                        "../../../../docs/design/characters/default-cast/",
                        $name,
                        "-",
                        $suffix,
                        ".svg"
                    ))
                };
            }
            match $exp {
                Expression::Idle => pose!("idle"),
                Expression::Happy => pose!("happy"),
                Expression::Sad => pose!("sad"),
                Expression::Thinking => pose!("thinking"),
                Expression::Celebrate => pose!("celebrate"),
            }
        }};
    }
    let (name, svg) = match preset {
        "char:glint@1" => ("Glint", rig!("glint", expression)),
        "char:moss@1" => ("Moss", rig!("moss", expression)),
        "char:echo@1" => ("Echo", rig!("echo", expression)),
        _ => return None,
    };
    Some(CastArt { name, svg })
}

impl Pose {
    pub(crate) fn expression(self) -> Expression {
        match self {
            Self::Idle | Self::Point => Expression::Idle,
            Self::Talk | Self::Wave => Expression::Happy,
            Self::Think => Expression::Thinking,
            Self::Celebrate => Expression::Celebrate,
            Self::Shrug => Expression::Sad,
        }
    }
}

//! Trusted decorative art for registry presets. Shapes use only the theme's color
//! variables, and the layer is faint enough that text keeps 4.5:1 over any of them.

pub(crate) const STYLE: &str =
    ".scenery{position:absolute;inset:0;width:100%;height:100%;opacity:.14;pointer-events:none}";

macro_rules! art {
    ($($id:literal => $file:literal,)+) => {
        pub(crate) fn background(id: &str) -> Option<&'static str> {
            match id {
                $($id => Some(include_str!(concat!("scenery/", $file, ".svg"))),)+
                _ => None,
            }
        }
    };
}

art! {
    "bg:chalkboard@1" => "chalkboard",
    "bg:city@1" => "city",
    "bg:classroom@1" => "classroom",
    "bg:comic-panel@1" => "comic-panel",
    "bg:forest@1" => "forest",
    "bg:kitchen@1" => "kitchen",
    "bg:map-table@1" => "map-table",
    "bg:mountain@1" => "mountain",
    "bg:notebook@1" => "notebook",
    "bg:ocean@1" => "ocean",
    "bg:park@1" => "park",
    "bg:space@1" => "space",
    "bg:stage@1" => "stage",
    "bg:studio@1" => "studio",
}

/// Extra class and CSS for a reveal transition's overlay. Overlays stay at the stage
/// edges, so content remains visible when the timeline runtime is off.
pub(crate) fn transition(id: &str) -> (&'static str, &'static str) {
    match id {
        "transition:curtain@1" => (
            " curtain",
            ".transition.curtain{inset:0;height:auto;background:none;border-inline:4vw solid var(--series-3)}",
        ),
        "transition:frame@1" => (
            " frame",
            ".transition.frame{inset:0;height:auto;background:none;border:.3em solid var(--series-2)}",
        ),
        "transition:stripes@1" => (
            " stripes",
            ".transition.stripes{height:.6em;background:repeating-linear-gradient(135deg,var(--series-0) 0 .6em,var(--series-2) .6em 1.2em)}",
        ),
        "transition:top-sweep@1" => (
            " top-sweep",
            ".transition.top-sweep{inset:0 0 auto;height:.45em;background:linear-gradient(90deg,var(--series-1),var(--series-0))}",
        ),
        _ => ("", ""),
    }
}

macro_rules! cards {
    ($($region:literal),+) => {
        concat!($(
            "#root>[data-region='", $region, "']:not(.practice,.dialogue){display:flex;align-items:center;justify-content:center;text-align:center;padding:.5em;border:0;border-radius:16px;background:var(--surface);box-shadow:0 0 0 2px var(--series-0);font-size:.9em}",
        )+)
    };
}

macro_rules! centered {
    ($($region:literal),+) => {
        concat!($(
            "#root>[data-region='", $region, "']{display:flex;align-items:center;justify-content:center;text-align:center}",
        )+)
    };
}

/// Type scale and alignment for layouts that need more than region boxes.
pub(crate) fn layout(id: &str) -> &'static str {
    match id {
        "layout:big-number@1" => concat!(
            centered!("title", "number", "caption"),
            "#root>[data-region='number']{font-size:clamp(72px,15vw,190px)}"
        ),
        "layout:centered-card@1" => centered!("heading", "body", "footnote"),
        "layout:quote@1" => concat!(
            centered!("quote", "source"),
            "#root>[data-region='quote']{font-size:clamp(32px,6vw,76px)}"
        ),
        "layout:character-dialogue@1" => concat!(cards!("dialogue"), centered!("caption")),
        "layout:split-compare@1" => concat!(cards!("left", "right"), centered!("title", "verdict")),
        "layout:two-column@1" => cards!("side"),
        "layout:timeline-row@1" => concat!(
            cards!("step-1", "step-2", "step-3", "step-4"),
            centered!("title", "caption")
        ),
        _ => "",
    }
}

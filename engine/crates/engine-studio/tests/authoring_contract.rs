#[allow(dead_code)]
mod support;

use engine_studio::{AuthoringBrief, AuthoringBudget, Draft, Kind};
use serde_json::{Value, json};

#[test]
fn tools_have_closed_preset_and_region_choices_and_bound_text() {
    let brief = AuthoringBrief::default();
    let draft = Draft::new(support::registry(), &brief);
    let tools = draft.tools();
    assert!(tools.len() <= 8);
    let scene = tools
        .iter()
        .find(|tool| tool["function"]["name"] == "scene_add")
        .unwrap();
    let schema = &scene["function"]["parameters"];
    assert_eq!(schema["additionalProperties"], false);
    assert!(
        schema["properties"]["layout"]["enum"]
            .as_array()
            .unwrap()
            .contains(&"layout:practice@1".into())
    );
    assert!(
        schema["properties"]["title"]["maxLength"]
            .as_u64()
            .is_some_and(|max| max <= 60)
    );
}

#[test]
fn lesson_budget_bounds_provider_and_tool_work() {
    let budget = AuthoringBudget::default();
    assert!(budget.tool_calls <= 60);
    assert!(budget.output_tokens > 0);
    assert!(budget.input_tokens > 0);
    assert_eq!(budget.timeout.as_secs(), 150);
}

#[test]
fn tools_expose_every_bundled_preset() {
    let registry = support::registry();
    let brief = AuthoringBrief::default();
    let draft = Draft::new(registry, &brief);
    let parameters = |name| {
        &draft
            .tools()
            .iter()
            .find(|tool| tool["function"]["name"] == name)
            .unwrap()["function"]["parameters"]["properties"]
    };
    let scene = parameters("scene_add");
    let style = parameters("course_style");
    let timeline = parameters("timeline_add");
    for (kind, choices) in [
        (Kind::Theme, &style["theme"]["enum"]),
        (Kind::Storyline, &style["storyline"]["enum"]),
        (
            Kind::Character,
            &style["cast"]["properties"]["host"]["enum"],
        ),
        (Kind::Layout, &scene["layout"]["enum"]),
        (Kind::Background, &scene["background"]["enum"]),
        (Kind::Transition, &scene["transition_out"]["enum"]),
        (Kind::Camera, &scene["camera"]["enum"]),
        (
            Kind::Sfx,
            &scene["sfx"]["items"]["properties"]["sound"]["enum"],
        ),
        (Kind::Animation, &timeline["animation"]["enum"]),
    ] {
        assert_eq!(
            *choices,
            json!(registry.presets(kind).map(|p| &p.id).collect::<Vec<_>>())
        );
    }
    let choices: Vec<&Value> = parameters("element_set")["element"]["oneOf"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|branch| branch["properties"]["preset"]["enum"].as_array())
        .flatten()
        .collect();
    for preset in registry.presets(Kind::Widget) {
        assert!(choices.contains(&&json!(preset.id)), "{}", preset.id);
    }
}

#[allow(dead_code)]
mod support;

use engine_studio::{AuthoringBrief, AuthoringBudget, Draft};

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
    assert!(budget.timeout.as_secs() <= 120);
}

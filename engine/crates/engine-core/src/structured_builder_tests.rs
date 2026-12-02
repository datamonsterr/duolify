use super::*;
fn fixtures() -> Vec<Value> {
    serde_json::from_str(include_str!(
        "../../../../services/api/internal/courses/testdata/builder_turns.json"
    ))
    .unwrap()
}
#[test]
fn reject_unknown_block_or_action() {
    for path in ["type", "payload_version"] {
        let mut turn = fixtures().remove(1);
        turn["blocks"][0][path] = if path == "type" {
            json!("alignment.example")
        } else {
            json!(2)
        };
        assert!(parse_builder_turn(&turn.to_string()).is_err());
    }
    let mut turn = fixtures().remove(1);
    turn["blocks"][0]["actions"][0]["kind"] = json!("spend");
    assert!(parse_builder_turn(&turn.to_string()).is_err());
}
#[test]
fn one_interactive_block_per_turn() {
    let mut turn = fixtures().remove(1);
    turn["blocks"]
        .as_array_mut()
        .unwrap()
        .push(fixtures()[2]["blocks"][0].clone());
    assert!(parse_builder_turn(&turn.to_string()).is_err());
    turn["blocks"][1] = fixtures()[7]["blocks"][0].clone();
    assert!(parse_builder_turn(&turn.to_string()).is_ok());
}
#[test]
fn builder_catalogue_roundtrips() {
    for value in fixtures() {
        let turn = parse_builder_turn(&value.to_string()).unwrap();
        assert_eq!(serde_json::to_value(turn).unwrap(), value);
    }
}

#[test]
fn builder_payload_bounds_and_nullable_presence() {
    for (index, path, bad) in [
        (
            1,
            "/blocks/0/payload/options",
            json!([{"id":"one","label":"One"}]),
        ),
        (2, "/blocks/0/payload/max", json!(3)),
        (2, "/blocks/0/payload/selected_ids", json!(["unknown"])),
        (3, "/blocks/0/payload/value", json!(8)),
        (3, "/blocks/0/payload/field", json!("price")),
        (4, "/blocks/0/payload/character_refs/0/version", json!(0)),
        (5, "/blocks/0/payload/summary", json!("x".repeat(501))),
        (7, "/blocks/0/payload/total_count", json!(0)),
        (
            8,
            "/blocks/0/payload/approval_action_id",
            json!("other-action"),
        ),
        (
            8,
            "/blocks/0/payload/expires_at",
            json!("2030-02-30T00:00:00Z"),
        ),
        (9, "/blocks/0/payload/slide_count", json!(0)),
        (10, "/blocks/0/payload/changes/0/kind", json!("execute")),
        (
            11,
            "/blocks/0/payload/reason_code",
            json!("provider leaked secret"),
        ),
        (12, "/blocks/0/payload/completed_count", json!(4)),
    ] {
        let mut value = fixtures().remove(index);
        *value.pointer_mut(path).unwrap() = bad;
        assert!(parse_builder_turn(&value.to_string()).is_err(), "{path}");
    }
    let mut value = fixtures().remove(4);
    value["blocks"][0]["payload"]
        .as_object_mut()
        .unwrap()
        .remove("selected_id");
    assert!(parse_builder_turn(&value.to_string()).is_err());
    for markdown in [
        "<script>bad</script>",
        "[go](javascript:bad)",
        "![image](https://x)",
        "1. a\n2. b\n3. c\n4. d\n5. e\n6. f",
    ] {
        let mut value = fixtures().remove(0);
        value["blocks"][0]["payload"]["markdown"] = json!(markdown);
        assert!(parse_builder_turn(&value.to_string()).is_err());
    }
    assert!(validate_builder_feedback(&"x".repeat(65536), 100000));
    assert!(!validate_builder_feedback(&"é".repeat(32769), 100000));
    assert!(!validate_builder_feedback(&"x".repeat(501), 500));
}

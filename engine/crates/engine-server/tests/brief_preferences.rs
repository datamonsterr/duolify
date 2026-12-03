use engine_core::courses::{Brief, apply, preview_prompt};
use engine_proto as pb;
use engine_server::{brief_from_proto, brief_to_proto};

#[test]
fn brief_preferences_proto_roundtrip() {
    for character_id in [None, Some("cb020000-0000-4000-8000-000000000002".into())] {
        let brief = Brief {
            brief_schema_version: 2,
            topic: "Sky".into(),
            duration: "ongoing".into(),
            days_per_week: 7,
            lesson_length: "10".into(),
            character_id,
            lesson_styles: vec!["hands".into(), "visual".into()],
            ..Default::default()
        };
        let wire = brief_to_proto(brief.clone());
        let after = brief_from_proto(wire).unwrap();
        assert_eq!(brief, after);
        let turn = apply(
            after.clone(),
            "goal",
            "Observe planets",
            false,
            false,
            false,
        )
        .unwrap();
        assert_eq!(turn.brief.character_id, after.character_id);
        assert_eq!(turn.brief.lesson_styles, after.lesson_styles);
        let prompt: serde_json::Value =
            serde_json::from_str(&preview_prompt(&after, serde_json::json!({}))).unwrap();
        assert_eq!(prompt["brief"]["duration"], "ongoing");
        assert_eq!(prompt["brief"]["days_per_week"], 7);
        assert_eq!(
            prompt["brief"]["character_id"],
            serde_json::json!(after.character_id)
        );
        assert_eq!(
            prompt["brief"]["lesson_styles"],
            serde_json::json!(["hands", "visual"])
        );
    }
    let legacy = brief_from_proto(pb::CourseBrief::default()).unwrap();
    assert_eq!(legacy.brief_schema_version, 0);
    let mut missing = brief_to_proto(Brief {
        brief_schema_version: 2,
        ..Default::default()
    });
    missing.character_selection = None;
    assert!(brief_from_proto(missing).is_err());
}

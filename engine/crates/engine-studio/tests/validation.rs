mod support;

use engine_studio::{COURSE_SCHEMA, CourseDocument, Severity, style_change, validate};
use serde_json::Value;
use support::{course, registry};

fn apply_case(document: &mut Value, case: &Value) {
    let pointer = case["path"].as_str().unwrap();
    let (parent, key) = pointer.rsplit_once('/').unwrap();
    let key = key.replace("~1", "/").replace("~0", "~");
    let parent = document.pointer_mut(parent).unwrap();
    if let Some(object) = parent.as_object_mut() {
        if case["remove"] == true {
            object.remove(&key).unwrap();
        } else {
            object.insert(key, case["value"].clone());
        }
    } else {
        parent[key.parse::<usize>().unwrap()] = case["value"].clone();
    }
}

#[test]
fn valid_document_round_trips_through_both_contracts() {
    let fixture = course();
    let schema = serde_json::from_str(COURSE_SCHEMA).unwrap();
    let schema = jsonschema::draft202012::new(&schema).unwrap();
    assert!(schema.is_valid(&fixture));
    let document = serde_json::from_value::<CourseDocument>(fixture).unwrap();
    let serialized = serde_json::to_value(&document).unwrap();
    assert!(schema.is_valid(&serialized));
    assert_eq!(
        serde_json::from_value::<CourseDocument>(serialized).unwrap(),
        document
    );
}

#[test]
fn invalid_fixtures_report_ordered_issues_at_the_exact_pointer() {
    let schema = serde_json::from_str(COURSE_SCHEMA).unwrap();
    let schema = jsonschema::draft202012::new(&schema).unwrap();
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../studio/fixtures/invalid/cases.json")).unwrap();
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let mut fixture = course();
        apply_case(&mut fixture, &case);
        let issues = validate(&fixture, registry());
        assert_eq!(issues, validate(&fixture, registry()), "{id}");
        assert!(
            issues
                .windows(2)
                .all(|pair| { (&pair[0].path, &pair[0].code) <= (&pair[1].path, &pair[1].code) }),
            "{id}"
        );
        assert_eq!(
            schema.is_valid(&fixture),
            case["schema_valid"] == true,
            "{id}"
        );
        assert_eq!(
            serde_json::from_value::<CourseDocument>(fixture).is_ok(),
            case["serde_valid"] == true,
            "{id}"
        );
        let issue = issues
            .iter()
            .find(|issue| case["code"] == issue.code && case["issue_path"] == issue.path)
            .unwrap_or_else(|| panic!("{id}: {issues:#?}"));
        let severity = if id == "absent_word" {
            Severity::Warning
        } else {
            Severity::Error
        };
        assert_eq!(issue.severity, severity, "{id}");
        if let Some(needle) = case["detail_contains"].as_str() {
            assert!(
                issue.detail.to_string().contains(needle)
                    || issue.detail.as_str().is_some_and(|s| s.contains(needle)),
                "{id}: {issue:?}"
            );
        }
    }
}

#[test]
fn style_changes_preserve_played_lessons_and_replace_scheduled_changes() {
    let original = serde_json::from_value::<CourseDocument>(course()).unwrap();
    let initial = original.effective_lock(1).unwrap();
    let second = original.effective_lock(2).unwrap();
    let mut next = second.clone();
    next.pacing.wpm = 165;
    let after_one = style_change(&original, next.clone(), 1);
    assert_eq!(after_one.effective_lock(1), Some(initial));
    assert_eq!(after_one.effective_lock(2), Some(&next));
    let after_two = style_change(&original, next.clone(), 2);
    assert_eq!(after_two.effective_lock(2), Some(second));
    assert_eq!(after_two.effective_lock(3), Some(&next));
    let before_play = style_change(&original, next.clone(), 0);
    assert_eq!(before_play.effective_lock(1), Some(&next));
    assert_eq!(before_play.effective_lock(2), Some(&next));
}

mod support;

use engine_studio::{CourseDocument, Severity, course_schema_validator, style_change, validate};
use serde_json::{Value, json};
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
    let schema = course_schema_validator();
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
    let schema = course_schema_validator();
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../studio/fixtures/invalid/cases.json")).unwrap();
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let mut fixture = course();
        apply_case(&mut fixture, &case);
        let issues = validate(&fixture, registry());
        assert_eq!(issues, validate(&fixture, registry()), "{id}");
        assert!(issues.iter().all(|issue| !issue.path.is_empty()), "{id}");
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
fn style_changes_preserve_played_lessons_and_later_plans() {
    let original = serde_json::from_value::<CourseDocument>(course()).unwrap();
    let initial = original.effective_lock(1).unwrap();
    let second = original.effective_lock(2).unwrap();
    let mut next = second.clone();
    next.pacing.wpm = 165;
    let after_one = style_change(&original, next.clone(), 1, registry()).unwrap();
    assert_eq!(after_one.effective_lock(1), Some(initial));
    assert_eq!(after_one.effective_lock(2), Some(&next));
    let after_two = style_change(&original, next.clone(), 2, registry()).unwrap();
    assert_eq!(after_two.effective_lock(2), Some(second));
    assert_eq!(after_two.effective_lock(3), Some(&next));
    let mut first = initial.clone();
    first.pacing.wpm = 165;
    let before_play = style_change(&original, first.clone(), 0, registry()).unwrap();
    assert_eq!(before_play.effective_lock(1), Some(&first));
    assert_eq!(before_play.effective_lock(2), Some(second));
}

#[test]
fn style_change_rejects_invalid_locks_and_off_lock_scenes() {
    let original = serde_json::from_value::<CourseDocument>(course()).unwrap();
    let mut lock = original.effective_lock(1).unwrap().clone();
    lock.theme = "theme:missing@1".into();
    lock.cast.clear();
    lock.motion.enter.push("anim:highlight@1".into());
    let issues = style_change(&original, lock, 0, registry()).unwrap_err();
    assert!(
        issues.iter().any(|issue| {
            issue.code == "id.unknown" && issue.path == "/style_locks/0/lock/theme"
        })
    );
    assert!(issues.iter().any(|issue| {
        issue.code == "style.off_lock" && issue.path == "/style_locks/0/lock/motion/enter/3"
    }));
    assert!(issues.iter().any(|issue| {
        issue.code == "style.off_lock" && issue.path == "/lessons/0/scenes/0/cast/0"
    }));
}

#[test]
fn style_change_rejects_lesson_overflow() {
    let original = serde_json::from_value::<CourseDocument>(course()).unwrap();
    let lock = original.effective_lock(2).unwrap().clone();
    let issues = style_change(&original, lock.clone(), u32::MAX, registry()).unwrap_err();
    assert_eq!(issues[0].code, "style.lesson_overflow");
    assert_eq!(issues[0].path, "/played_through_lesson");
    let last = style_change(&original, lock.clone(), u32::MAX - 1, registry()).unwrap();
    assert_eq!(last.effective_lock(u32::MAX), Some(&lock));
}

#[test]
fn comparison_titles_match_series_by_whole_words() {
    for (title, names) in [
        (
            "Compound vs Simple interest",
            &["Compound interest", "Simple interest"][..],
        ),
        ("Revenue and profit by quarter", &["Revenue", "Profit"]),
        ("Growth: Compound vs Simple", &["Compound", "Simple"]),
        ("Series: Revenue by quarter", &["Revenue"]),
        ("Series: Revenue by quarter", &["Profit"]),
        ("Compound vs Simple: 2025", &["Compound", "Simple"]),
        ("Compound vs. Simple", &["Compound", "Simple"]),
        ("Compound versus Simple", &["Compound", "Simple"]),
        ("Revenue", &["Revenue"]),
        ("Profit and Loss", &["Profit and Loss"]),
    ] {
        let doc = chart_document(title, names);
        assert_valid(&doc);
    }
}

#[test]
fn comparison_separators_report_missing_series() {
    for separator in [
        " & ",
        " v ",
        " or ",
        "/",
        " against ",
        " compared with ",
        " compared to ",
    ] {
        let doc = chart_document(&format!("Compound{separator}Simple"), &["Simple"]);
        let issues = validate(&doc, registry());
        assert!(
            issues.iter().any(|issue| {
                issue.code == "chart.title_data_mismatch"
                    && issue.path == format!("{CHART}/title")
                    && issue.detail == json!({"missing_series": "Compound"})
            }),
            "{separator}: {issues:?}"
        );
    }
    let doc = chart_document("Compound vs Simple", &["Compounded", "Simple"]);
    assert!(validate(&doc, registry()).iter().any(|issue| {
        issue.code == "chart.title_data_mismatch"
            && issue.detail == json!({"missing_series": "Compound"})
    }));
    let doc = chart_document("Compound vs Simple", &["Other"]);
    let issues = validate(&doc, registry());
    for name in ["Compound", "Simple"] {
        assert!(issues.iter().any(|issue| {
            issue.code == "chart.title_data_mismatch"
                && issue.detail == json!({"missing_series": name})
        }));
    }
}

#[test]
fn declared_title_series_override_inferred_comparison() {
    for claims in [json!(["Simple"]), json!([])] {
        let mut doc = chart_document("Compound vs Simple", &["Simple"]);
        doc.pointer_mut(CHART).unwrap()["title_series"] = claims;
        assert_valid(&doc);
    }
}

#[test]
fn null_title_series_is_invalid_for_both_contracts() {
    let mut doc = chart_document("Revenue", &["Revenue"]);
    doc.pointer_mut(CHART).unwrap()["title_series"] = Value::Null;
    assert!(!course_schema_validator().is_valid(&doc));
    assert!(serde_json::from_value::<CourseDocument>(doc).is_err());
}

const CHART: &str = "/lessons/0/scenes/2/elements/1";

fn chart_document(title: &str, names: &[&str]) -> Value {
    let mut doc = course();
    let chart = doc.pointer_mut(CHART).unwrap();
    chart["title"] = json!(title);
    chart["series"] = names
        .iter()
        .map(|name| json!({"name": name, "values": [1, 2]}))
        .collect();
    chart.as_object_mut().unwrap().remove("legend");
    doc
}

fn assert_valid(doc: &Value) {
    let issues = validate(doc, registry());
    assert!(
        issues
            .iter()
            .all(|issue| issue.severity == Severity::Warning),
        "{issues:?}"
    );
}

#[test]
fn ordinary_prose_allows_punctuation_and_letter_names() {
    for text in [
        "Tip: compare rates; pick the lowest.",
        "Ratio a:b is 1:2",
        "...grows.Net gain",
        "Plan A. Then plan B. Done.",
        "Plan A) works. Plan C) is a fallback.",
        "First A. Then B. Done.",
        "example.com/path",
        "scheme:value",
        "Eye-color: hazel.",
    ] {
        let mut doc = course();
        doc["lessons"][0]["scenes"][0]["script"][0]["text"] = json!(text);
        assert_valid(&doc);
    }
}

#[test]
fn safe_formula_commands_and_environments_validate() {
    for latex in [
        r"\to\ldots\cdots\dots\mathbb{R}\mathrm{d}\text{units}\|\le\ge\ne\approx\infty",
        r"\sum\prod\int\lim\log\ln\exp\sin\cos\tan\sqrt{2}\frac{1}{2}\dfrac{1}{2}",
        r"\left(x\right)\cdot\times\div\pm\quad\,\;\!\term{rate}",
        r"\alpha\beta\gamma\delta\epsilon\zeta\eta\theta\iota\kappa\lambda\mu\nu\xi\omicron\pi\rho\sigma\tau\upsilon\phi\chi\psi\omega",
        r"\Gamma\Delta\Theta\Lambda\Xi\Pi\Sigma\Upsilon\Phi\Psi\Omega\varepsilon\vartheta\varpi\varrho\varsigma\varphi",
        r"\Alpha\Beta\Epsilon\Zeta\Eta\Iota\Kappa\Mu\Nu\Omicron\Rho\Tau\Chi\varkappa\digamma",
        r"\begin{matrix}1&2\\3&4\end{matrix}",
        r"\begin{pmatrix}x\end{pmatrix}\begin{bmatrix}x\end{bmatrix}",
        r"\begin{cases}x\end{cases}\begin{aligned}x\end{aligned}\begin{array}{c}x\end{array}",
    ] {
        let mut doc = course();
        doc["lessons"][1]["scenes"][0]["elements"][1]["latex"] = json!(latex);
        assert_valid(&doc);
    }
}

#[test]
fn root_errors_have_a_nonempty_location() {
    let issues = validate(&Value::Null, registry());
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].path, "/");
}

use super::{Completion, slides};

#[test]
fn studio_code_fixture_requires_the_compiler_validation_path() {
    let html = include_str!("../../../studio/registry/widget/code@1/compiled.html");
    let hosts = ["assets.example.test"];
    assert_eq!(engine_core::slide::validate_compiled(html, &hosts), Ok(()));
    assert_eq!(
        engine_core::slide::validate(html, &hosts),
        Err("dynamic network or obfuscation is not allowed")
    );
    let model_output = Completion {
        text: serde_json::json!({ "html": html, "topic_ids": ["running-total"] }).to_string(),
        ..Completion::default()
    };
    assert_eq!(
        slides(&model_output, true).unwrap_err().message(),
        "invalid slide"
    );
}

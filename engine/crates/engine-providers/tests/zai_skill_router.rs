use engine_core::{
    lessontest::RULE_SKILLS,
    router::{self, MemoryCache, NoBreaker, RouterInput, Selection, SkillRouter, Source},
    skills,
};
use engine_providers::zai_skill_router::ZaiSkillRouter;
use serde_json::json;
use std::time::Duration;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{header, method, path},
};

fn reply(content: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "model": "glm-5.3-flash",
        "choices": [{"finish_reason": "stop", "message": {"content": content}}]
    }))
}

async fn mock_router(response: ResponseTemplate) -> (MockServer, ZaiSkillRouter) {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/paas/v4/chat/completions"))
        .and(header("Authorization", "Bearer test-key"))
        .respond_with(response)
        .expect(1)
        .mount(&server)
        .await;
    let router = ZaiSkillRouter::new(
        "test-key".into(),
        format!("{}/api/paas/v4/chat/completions", server.uri()),
    );
    (server, router)
}

async fn select(model: Option<&dyn SkillRouter>, timeout: Duration) -> Selection {
    let input = RouterInput {
        task: "lesson_slides".into(),
        title: "Comparing kinetic and potential energy".into(),
        ..Default::default()
    };
    router::select(
        skills::bundled(),
        &input.task,
        vec![],
        RULE_SKILLS,
        &Default::default(),
        &input,
        model,
        &MemoryCache::default(),
        &NoBreaker,
        timeout,
    )
    .await
}

#[tokio::test]
async fn applies_a_valid_choice_from_the_pinned_model() {
    let (server, model) = mock_router(reply(r#"{"skills":["comparison_table"]}"#)).await;
    let result = select(Some(&model), model.timeout()).await;
    assert_eq!(result.source, Source::Model);
    assert_eq!(result.ids, ["comparison_table"]);
    let requests = server.received_requests().await.unwrap();
    let body: serde_json::Value = requests[0].body_json().unwrap();
    assert_eq!(body["model"], "glm-5.3-flash");
    assert_eq!(body["reasoning_effort"], "low");
    assert!(body.get("thinking").is_none());
    assert_eq!(body["response_format"], json!({"type": "json_object"}));
    let messages = body["messages"].as_array().unwrap();
    assert_eq!(messages[0]["role"], "system");
    assert_eq!(messages[1]["role"], "user");
    let data: serde_json::Value =
        serde_json::from_str(messages[1]["content"].as_str().unwrap()).unwrap();
    assert_eq!(data["title"], "Comparing kinetic and potential energy");
}

#[tokio::test]
async fn a_valid_empty_choice_is_distinct_from_a_fallback() {
    let (_server, model) = mock_router(reply(r#"{"skills":[]}"#)).await;
    let result = select(Some(&model), model.timeout()).await;
    assert_eq!(result.source, Source::Model);
    assert!(result.ids.is_empty());
}

#[tokio::test]
async fn resolves_overlapping_exclusive_skills_with_a_single_choice() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/paas/v4/chat/completions"))
        .respond_with(reply(r#"{"skills":["diagram_layout","timeline"]}"#))
        .up_to_n_times(1)
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/paas/v4/chat/completions"))
        .respond_with(reply(r#"{"skill":"timeline"}"#))
        .expect(1)
        .mount(&server)
        .await;
    let model = ZaiSkillRouter::new(
        "test-key".into(),
        format!("{}/api/paas/v4/chat/completions", server.uri()),
    );
    let result = select(Some(&model), model.timeout()).await;
    assert_eq!(result.source, Source::Model);
    assert_eq!(result.ids, ["timeline"]);
}

#[tokio::test]
async fn failed_resolve_keeps_first_listed_exclusive_skill() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/paas/v4/chat/completions"))
        .respond_with(reply(r#"{"skills":["diagram_layout","timeline"]}"#))
        .up_to_n_times(1)
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/paas/v4/chat/completions"))
        .respond_with(reply(r#"{"skill":"invented_skill"}"#))
        .expect(1)
        .mount(&server)
        .await;
    let model = ZaiSkillRouter::new(
        "test-key".into(),
        format!("{}/api/paas/v4/chat/completions", server.uri()),
    );
    let result = select(Some(&model), model.timeout()).await;
    assert_eq!(result.source, Source::Model);
    assert_eq!(result.ids, ["diagram_layout"]);
}

#[tokio::test]
async fn invalid_json_and_unknown_choices_use_defaults() {
    let defaults = select(None, router::TIMEOUT).await;
    assert_eq!(defaults.source, Source::Default);
    for content in [
        "invalid JSON",
        r#"{"skills":["comparison_table","invented_skill"]}"#,
        r#"{"skills":["timeline","timeline"]}"#,
    ] {
        let (_server, model) = mock_router(reply(content)).await;
        assert_eq!(select(Some(&model), model.timeout()).await, defaults);
    }
}

#[tokio::test]
async fn a_late_choice_uses_defaults() {
    let (_server, model) =
        mock_router(reply(r#"{"skills":["comparison_table"]}"#).set_delay(Duration::from_secs(5)))
            .await;
    assert_eq!(
        select(Some(&model), model.timeout()).await,
        select(None, router::TIMEOUT).await,
    );
}

use engine_core::{LlmProvider, Route, ToolFinishReason, ToolProviderError};
use engine_providers::HttpProvider;
use serde_json::json;
use wiremock::{
    Mock, MockServer, ResponseTemplate,
    matchers::{body_json, header, method, path},
};

#[tokio::test]
async fn zai_preserves_the_tool_turn_transcript_and_reports_usage() {
    let server = MockServer::start().await;
    let provider = HttpProvider::zai(
        "test".into(),
        format!("{}/chat/completions", server.uri()),
        None,
    );
    let model = "glm-5.3-flash";
    let route = Route {
        model: model.into(),
        reasoning: [(model.into(), "low".into())].into(),
        ..Route::default()
    };
    let messages = [
        json!({"role":"system","content":"Use the kit."}),
        json!({"role":"user","content":"Ratios"}),
        json!({"role":"assistant","content":null,"reasoning_content":"First create the Lesson.",
            "tool_calls":[{"id":"add","type":"function","function":{"name":"lesson_add","arguments":"{}"}}]}),
        json!({"role":"tool","tool_call_id":"add","content":"{\"ok\":true}"}),
    ];
    let tools = [
        json!({"type":"function","function":{"name":"finish","description":"Finish the Lesson",
        "parameters":{"type":"object","additionalProperties":false,"properties":{}}}}),
    ];
    let reply = json!({"role":"assistant","content":null,
        "tool_calls":[{"id":"check","type":"function","function":{"name":"validate","arguments":{}}},
                      {"id":"done","type":"function","function":{"name":"finish","arguments":"{}"}}]});
    Mock::given(method("POST")).and(path("/chat/completions")).and(header("authorization","Bearer test"))
        .and(body_json(json!({"model":model,"messages":messages,"tools":tools,"tool_choice":"auto",
            "stream":false,"max_tokens":321,"reasoning_effort":"low"})))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "model":model,"choices":[{"message":reply,"finish_reason":"tool_calls"}],
            "usage":{"prompt_tokens":100,"completion_tokens":50,"prompt_tokens_details":{"cached_tokens":12}}
        }))).expect(1).mount(&server).await;
    let turn = provider
        .complete_tools(&route, &messages, &tools, 321)
        .await
        .unwrap();
    assert_eq!(turn.message, reply);
    assert_eq!(turn.finish_reason, Some(ToolFinishReason::ToolCalls));
    assert_eq!(
        (
            turn.usage.input_tokens,
            turn.usage.cache_read_tokens,
            turn.usage.output_tokens
        ),
        (88, 12, 50)
    );
    assert!(!turn.usage.usage_unavailable);
}

#[tokio::test]
async fn zai_preserves_truncation_as_a_token_limit() {
    let server = MockServer::start().await;
    let provider = HttpProvider::zai(
        "test".into(),
        format!("{}/chat/completions", server.uri()),
        None,
    );
    Mock::given(method("POST"))
        .and(path("/chat/completions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "choices":[{"message":{"role":"assistant","content":null},"finish_reason":"length"}],
            "usage":{"prompt_tokens":100,"completion_tokens":50}
        })))
        .expect(1)
        .mount(&server)
        .await;
    let turn = provider
        .complete_tools(&Route::default(), &[], &[], 50)
        .await
        .unwrap();
    assert_eq!(turn.finish_reason, Some(ToolFinishReason::TokenLimit));
    assert_eq!(turn.usage.output_tokens, 50);
}

#[tokio::test]
async fn zai_reports_the_status_code_and_redacted_tool_history_error() {
    let server = MockServer::start().await;
    let provider = HttpProvider::zai(
        "test".into(),
        format!("{}/chat/completions", server.uri()),
        None,
    );
    Mock::given(method("POST"))
        .and(path("/chat/completions"))
        .respond_with(ResponseTemplate::new(400).set_body_json(json!({"error":{
            "code":"1214","message":"Parameter messages[3].tool_calls[0].function.arguments is invalid. Echo: secret prompt."
        }})))
        .expect(1)
        .mount(&server)
        .await;
    let error = provider
        .complete_tools(&Route::default(), &[], &[], 50)
        .await
        .unwrap_err();
    let reason = error.downcast_ref::<ToolProviderError>().unwrap();
    assert!(reason.invalid_history);
    assert_eq!(
        json!(reason),
        json!({
            "status":400,"code":1214,"message":"Rejected function arguments in history"
        })
    );
    assert!(!format!("{error:?}").contains("secret prompt"));
}

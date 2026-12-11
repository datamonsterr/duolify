#[allow(dead_code)]
mod support;

use engine_core::{Completion, LlmProvider, Route, ToolFinishReason, ToolProviderError, ToolTurn};
use engine_studio::{AuthoringBrief, AuthoringBudget, Element, StopReason, author_lesson};
use serde_json::{Value, json};
use std::{collections::VecDeque, sync::Mutex};

struct Script {
    turns: Mutex<VecDeque<Value>>,
    transcript: Mutex<Vec<Vec<Value>>>,
    usage: Completion,
    request_tokens: Mutex<Vec<usize>>,
}

fn script(turns: impl Into<VecDeque<Value>>) -> Script {
    Script {
        turns: Mutex::new(turns.into()),
        transcript: Mutex::default(),
        usage: Completion::default(),
        request_tokens: Mutex::default(),
    }
}

#[async_trait::async_trait]
impl LlmProvider for Script {
    fn name(&self) -> &'static str {
        "mock"
    }

    async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
        anyhow::bail!("unexpected text completion")
    }

    async fn stream(&self, _: &str, _: &str) -> anyhow::Result<engine_core::CompletionStream> {
        anyhow::bail!("unexpected streaming completion")
    }

    async fn complete_tools(
        &self,
        _: &Route,
        messages: &[Value],
        tools: &[Value],
        _: u32,
    ) -> anyhow::Result<ToolTurn> {
        self.transcript.lock().unwrap().push(messages.to_vec());
        let bytes = serde_json::to_vec(&json!({"messages": messages, "tools": tools})).unwrap();
        self.request_tokens
            .lock()
            .unwrap()
            .push(bytes.len().div_ceil(3));
        let next = self.turns.lock().unwrap().pop_front();
        let Some(message) = next else {
            return std::future::pending().await;
        };
        if let Some(status) = message["http_error"].as_u64() {
            return Err(ToolProviderError {
                status: Some(status as u16),
                code: Some(1214),
                message: "Rejected chat messages",
                invalid_history: status == 400,
            }
            .into());
        }
        let mut message = message;
        let finish_reason = if message
            .as_object_mut()
            .unwrap()
            .remove("truncated")
            .is_some()
        {
            ToolFinishReason::TokenLimit
        } else if message["tool_calls"].is_array() {
            ToolFinishReason::ToolCalls
        } else {
            ToolFinishReason::Stop
        };
        for assistant in messages.iter().filter(|m| m["role"] == "assistant") {
            for call in assistant["tool_calls"].as_array().into_iter().flatten() {
                let arguments = &call["function"]["arguments"];
                if let Some(raw) = arguments.as_str() {
                    anyhow::ensure!(
                        serde_json::from_str::<Value>(raw).is_ok_and(|value| value.is_object()),
                        "scripted provider rejected malformed tool history (HTTP 400)"
                    );
                }
            }
        }
        Ok(ToolTurn {
            message,
            usage: self.usage.clone(),
            finish_reason: Some(finish_reason),
        })
    }
}

#[tokio::test]
async fn invalid_json_returns_a_matching_tool_error_and_the_lesson_recovers() {
    let mut turns = authored_turns();
    let mut malformed = call(80, "scene_write", json!({}));
    malformed["tool_calls"][0]["function"]["arguments"] = json!("{\"scene\":");
    turns.insert(2, malformed);
    turns.push(call(8, "finish", json!({})));
    let model = script(turns);
    let built = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert_eq!(built.self_corrections, 1);
    let transcript = model.transcript.lock().unwrap();
    let retry = &transcript[3];
    assert_eq!(retry[2]["tool_calls"][0]["function"]["arguments"], "{}");
    assert_eq!(retry[3]["tool_call_id"], "call-80");
    let feedback: Value = serde_json::from_str(retry[3]["content"].as_str().unwrap()).unwrap();
    assert_eq!(feedback["issues"][0]["code"], "tool.arguments");
}

#[tokio::test]
async fn history_rejection_retries_from_the_saved_draft_once() {
    let mut turns = authored_turns();
    turns.insert(2, json!({"http_error":400}));
    turns.push(call(8, "finish", json!({})));
    let model = script(turns);
    let built = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert_eq!(built.self_corrections, 1);
    assert_eq!(built.provider_reason.unwrap().code, Some(1214));
    assert!(built.usage[2].usage_unavailable);
    let transcript = model.transcript.lock().unwrap();
    assert_eq!(transcript[3].len(), 3);
    assert!(
        transcript[3][2]["content"]
            .as_str()
            .unwrap()
            .contains("\"lesson_started\":true")
    );
}

#[tokio::test]
async fn length_retries_once_without_replaying_or_applying_the_partial_turn() {
    let mut turns = authored_turns();
    let mut partial = call(
        80,
        "scene_write",
        json!({"scene":1,"title":"Partial response"}),
    );
    partial["truncated"] = json!(true);
    turns.insert(2, partial.clone());
    turns.push(call(8, "finish", json!({})));
    let model = script(turns);
    let built = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert!(built.ops.iter().all(|op| op.idempotency_key != "call-80"));
    {
        let transcript = model.transcript.lock().unwrap();
        assert!(
            transcript[3].last().unwrap()["content"]
                .as_str()
                .unwrap()
                .contains("one scene")
        );
        assert!(!json!(transcript[3]).to_string().contains("call-80"));
    }

    let model = script([partial.clone(), partial]);
    let built = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::TokenCap);
    assert_eq!(built.usage.len(), 2);
}

#[tokio::test]
async fn repeated_setup_in_lesson_two_returns_state_without_writing_ops() {
    let mut turns = authored_turns();
    turns[0] = call(
        0,
        "course_style",
        json!({
            "theme": support::registry().presets(engine_studio::Kind::Theme).next().unwrap().id,
            "running_joke":"The measuring spoon demands a promotion"
        }),
    );
    turns.push(call(8, "finish", json!({})));
    let model = script(turns.clone());
    let first = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(first.stop_reason, StopReason::Finished);
    let second_brief = AuthoringBrief {
        lesson_id: "proportions".into(),
        previous: Some(first.document),
        ..brief()
    };
    turns.insert(2, call(80, "lesson_add", json!({})));
    let model = script(turns);
    let built = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &second_brief,
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert!(built.valid_first_pass, "{:?}", built.last_tool_errors);
    assert!(built.ops.iter().all(|op| op.tool != "course_style"));
    assert_eq!(
        built
            .ops
            .iter()
            .filter(|op| op.tool == "lesson_add")
            .count(),
        1
    );
    let transcript = model.transcript.lock().unwrap();
    for (turn, state) in [(1, "theme"), (3, "lesson_id")] {
        let reply = serde_json::from_str::<Value>(transcript[turn][3]["content"].as_str().unwrap())
            .unwrap();
        assert_eq!(reply["ok"], true);
        assert!(reply["feedback"]["state"][state].is_string());
        assert!(reply["feedback"]["next"].is_string());
    }
}

fn call(id: usize, name: &str, args: Value) -> Value {
    json!({"role":"assistant","tool_calls":[{
        "id":format!("call-{id}"),"type":"function",
        "function":{"name":name,"arguments":args.to_string()}
    }]})
}

fn brief() -> AuthoringBrief {
    AuthoringBrief {
        course_id: "arithmetic".into(),
        lesson_id: "ratios".into(),
        title: "Ratios".into(),
        context: "Double both parts to preserve the ratio.".into(),
        key_points: vec!["Double both parts to preserve the ratio.".into()],
        scene_count: 4,
        ..Default::default()
    }
}

fn authored_turns() -> Vec<Value> {
    vec![
        call(
            0,
            "course_style",
            json!({"running_joke":"The measuring spoon demands a promotion"}),
        ),
        call(1, "lesson_add", json!({})),
        call(
            2,
            "scene_add",
            json!({"key_point":1,"title":"Keep the ratio","body":"Double both parts to preserve the ratio.","callback":true}),
        ),
        call(
            3,
            "element_set",
            json!({"scene":1,"element":{"kind":"dialogue","region":"main","bubbles":[{"speaker":"host","pose":"talk","line":"The measuring spoon demands a promotion."},{"speaker":"sidekick","pose":"shrug","line":"It doubled the portions and put in for overtime."}]}}),
        ),
        call(
            4,
            "scene_add",
            json!({"key_point":1,"title":"Scale a recipe","body":"Two cups become four cups."}),
        ),
        call(
            5,
            "element_set",
            json!({"scene":2,"element":{"kind":"tap_reveal","region":"main","cards":[{"front":"How do you double a ratio?","back":"Double both parts."}]}}),
        ),
        call(
            6,
            "scene_add",
            json!({"key_point":1,"title":"Check both amounts","body":"One spoon becomes two spoons."}),
        ),
        call(
            7,
            "scene_add",
            json!({"key_point":1,"title":"Same ratio","body":"Both amounts scaled by two.","checkpoint":"free_recall"}),
        ),
    ]
}

#[tokio::test]
async fn whole_scene_writes_finish_below_the_request_budget() {
    let mut batch = call(
        0,
        "course_style",
        json!({"running_joke":"The spoon demands overtime"}),
    );
    let first = call(
        2,
        "scene_write",
        json!({"scene":1,"key_point":1,"title":"Keep the ratio","callback":true,
        "elements":[{"kind":"dialogue","region":"main","bubbles":[
            {"speaker":"host","pose":"talk","line":"The spoon demands overtime"},
            {"speaker":"sidekick","pose":"shrug","line":"It got a double shift."}
        ]}]}),
    );
    batch["tool_calls"].as_array_mut().unwrap().extend([
        call(1, "lesson_add", json!({}))["tool_calls"][0].clone(),
        first["tool_calls"][0].clone(),
    ]);
    batch["reasoning_content"] = json!("Plan the scenes. ".repeat(120));
    let mut turns = vec![
        batch,
        call(
            3,
            "scene_write",
            json!({"scene":2,"key_point":1,"title":"Scale a recipe","elements":[
                {"kind":"tap_reveal","region":"main","cards":[{"front":"What doubles?","back":"Both parts."}]}
            ]}),
        ),
        call(
            4,
            "scene_write",
            json!({"scene":3,"title":"Double the sauce","body":"Two cups become four cups.",
                "script":["Double both parts."],"timeline":[{"region":"main","animation":"anim:glide-in@1","at":"d1.start"}]
            }),
        ),
        call(
            5,
            "scene_write",
            json!({"scene":4,"title":"Check the ratio","elements":[
                {"kind":"flip_cards","region":"main","pairs":[
                    {"term":"Two cups","meaning":"Four cups after doubling."},
                    {"term":"One spoon","meaning":"Two spoons after doubling."}
                ]}
            ]}),
        ),
    ];
    turns.extend((6..9).map(|id| call(id, "validate", json!({}))));
    turns.push(call(9, "finish", json!({})));
    let model = script(turns);
    let built = author_lesson(
        &model,
        &Route::default(),
        support::registry(),
        &AuthoringBrief {
            in_slide_practice: true,
            ..brief()
        },
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(
        built.stop_reason,
        StopReason::Finished,
        "{:?}",
        built.last_tool_errors
    );
    assert!(!built.fallback_used);
    assert_eq!(built.tool_calls, 10);
    let scenes = &built.document.lessons[0].scenes;
    assert!(
        scenes[1]
            .elements
            .iter()
            .any(|element| matches!(element, Element::TapReveal { .. }))
    );
    assert_eq!(scenes[2].script[0].id, "d1");
    assert_eq!(scenes[2].timeline.len(), 1);
    assert!(
        scenes[3]
            .elements
            .iter()
            .any(|element| matches!(element, Element::FlipCards { .. }))
    );
    let transcript = model.transcript.lock().unwrap();
    let transcript = transcript.last().unwrap();
    let prompt = transcript[0]["content"].as_str().unwrap();
    for slots in [
        "tap_reveal: cards [{front, back}]",
        "flip_cards: pairs [{term, meaning}]",
        "drag_match: pairs [{left, right}]",
        "quick_check: prompt, choices [{text, marked, reason}]",
        "predict: prompt, options",
    ] {
        assert!(
            prompt.contains(slots),
            "Missing practice catalogue entry: {slots}"
        );
    }
    assert!(
        transcript
            .iter()
            .all(|message| message.get("reasoning_content").is_none())
    );
    assert!(
        transcript
            .iter()
            .all(|message| message["tool_call_id"] != "call-7")
    );
    let tokens = model.request_tokens.lock().unwrap();
    let total = tokens.iter().sum::<usize>();
    println!("Studio input estimate at 3 bytes/token: turns={tokens:?}, total={total}");
    assert_eq!(tokens.len(), 8);
    assert!(tokens.iter().all(|&tokens| tokens <= 6_250), "{tokens:?}");
    assert!(total <= 50_000, "{total}");
}

#[tokio::test]
async fn brief_to_valid_compiled_lesson_using_only_tools() {
    let mut turns = authored_turns();
    turns.push(call(8, "finish", json!({})));
    let script = script(turns);
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert!(!built.fallback_used);
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert!(built.last_tool_errors.is_empty());
    assert_eq!(built.document.lessons[0].scenes.len(), 4);
    assert_eq!(built.compiled.report.lessons[0].scene_count, 4);
    assert_eq!(built.compiled.report.lessons[0].widgets, 1);
}

#[tokio::test]
async fn cumulative_input_cap_keeps_a_valid_model_draft_without_a_finish_turn() {
    let mut turns = authored_turns();
    // Send ten tool turns, as in the live run, with already-metered cached input included.
    turns.insert(7, call(9, "scene_add", json!({"scene":3,"key_point":1,"title":"Check both amounts","body":"One spoon becomes two spoons."})));
    turns.push(call(10, "validate", json!({})));
    turns.push(call(11, "finish", json!({})));
    let mut script = script(turns);
    script.usage = Completion {
        input_tokens: 6_000,
        cache_read_tokens: 3_200,
        output_tokens: 400,
        ..Completion::default()
    };
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.tool_calls, 10);
    assert_eq!(built.stop_reason, StopReason::TokenCap);
    assert!(!built.fallback_used);
    assert!(built.ops.iter().all(|op| op.actor == "author"));
}

#[tokio::test]
async fn budget_preflight_uses_metered_input_with_a_long_reasoning_transcript() {
    let mut turns = authored_turns();
    turns.extend((8..11).map(|id| call(id, "validate", json!({}))));
    for turn in &mut turns {
        turn["reasoning_content"] = json!("Plan the next edit. ".repeat(150));
    }
    turns.push(call(11, "finish", json!({})));
    let mut script = script(turns);
    script.usage = Completion {
        input_tokens: 5_000,
        cache_read_tokens: 3_000,
        output_tokens: 300,
        ..Completion::default()
    };
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert_eq!(built.tool_calls, 12);
    assert!(!built.fallback_used);
}

#[tokio::test]
async fn text_after_batched_tool_calls_accepts_the_valid_draft() {
    let tools: Vec<_> = authored_turns()
        .into_iter()
        .map(|mut turn| turn["tool_calls"][0].take())
        .collect();
    let mut batch = json!({"role":"assistant","content":null,"tool_calls":tools});
    // Z.ai's reference and function-calling examples use both argument shapes.
    batch["tool_calls"][1]["function"]["arguments"] = json!({});
    let script = script([
        batch,
        json!({"role":"assistant","content":"I completed the Lesson."}),
        json!({"role":"assistant","content":"The Lesson is ready."}),
        json!({"role":"assistant","content":"Done."}),
    ]);
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert!(!built.fallback_used);
    assert!(built.valid_first_pass);
    assert_eq!(built.stop_reason, StopReason::NoToolCall);
    assert_eq!(built.tool_calls, 8);
    assert_eq!(script.turns.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn cap_keeps_valid_work_and_fills_missing_scenes_and_interaction() {
    let mut commands = VecDeque::from([call(0, "lesson_add", json!({}))]);
    for index in 1..=4 {
        commands.push_back(call(
            index,
            "scene_add",
            json!({"key_point":1,"title":format!("Ratio {index}")}),
        ));
    }
    let script = script(commands);
    let brief = AuthoringBrief {
        scene_count: 5,
        ..brief()
    };
    let budget = AuthoringBudget {
        tool_calls: 5,
        ..Default::default()
    };
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief,
        budget,
    )
    .await
    .unwrap();
    assert!(built.fallback_used);
    assert_eq!(built.stop_reason, StopReason::CallCap);
    assert_eq!(built.tool_calls, 5);
    let scenes = &built.document.lessons[0].scenes;
    assert_eq!(scenes.len(), 5);
    assert!(
        scenes[..3]
            .iter()
            .any(|s| s.elements.iter().any(|e| e.practice().is_some()))
    );
    assert!(scenes.iter().all(|s| !s.elements.is_empty()));
    assert_eq!(built.compiled.report.lessons[0].scene_count, 5);
}

#[tokio::test]
async fn model_reads_the_error_path_and_corrects_it_before_finishing() {
    let script = script([
        call(0, "lesson_add", json!({})),
        call(
            1,
            "scene_add",
            json!({"key_point":1,"title":"Ratio","layout":"invalid"}),
        ),
        call(
            2,
            "scene_add",
            json!({"key_point":1,"title":"Ratio","callback":true,"checkpoint":"free_recall"}),
        ),
        call(
            3,
            "course_style",
            json!({"running_joke":"The spoon demands overtime"}),
        ),
        call(
            4,
            "element_set",
            json!({"scene":1,"element":{"kind":"dialogue","region":"main","bubbles":[{"speaker":"host","pose":"talk","line":"The spoon demands overtime."},{"speaker":"sidekick","pose":"shrug","line":"It got a double shift."}]}}),
        ),
        call(5, "finish", json!({})),
    ]);
    let brief = AuthoringBrief {
        scene_count: 1,
        ..brief()
    };
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief,
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    let transcript = script.transcript.lock().unwrap();
    let tool_result = transcript
        .iter()
        .flatten()
        .find(|message| message["tool_call_id"] == "call-1")
        .unwrap();
    let feedback: Value = serde_json::from_str(tool_result["content"].as_str().unwrap()).unwrap();
    assert_eq!(feedback["ok"], false);
    assert_eq!(feedback["issues"][0]["path"], "/layout");
    assert_eq!(built.self_corrections, 1);
    assert!(!built.fallback_used);
    assert!(!built.valid_first_pass);
}

#[tokio::test]
async fn callback_validation_returns_the_missing_phrase_and_accepts_the_repair() {
    let mut turns = authored_turns();
    turns[2] = call(
        2,
        "scene_add",
        json!({"key_point":1,"title":"Keep the ratio"}),
    );
    turns.push(call(8, "finish", json!({})));
    turns.push(call(
        9,
        "scene_add",
        json!({"scene":1,"title":"Keep the ratio","callback":true}),
    ));
    turns.push(call(10, "finish", json!({})));
    let script = script(turns);
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::Finished);
    assert!(!built.fallback_used);
    assert!(!built.valid_first_pass);
    assert_eq!(built.self_corrections, 1);
    assert_eq!(
        json!(built.last_tool_errors),
        json!([
            {"tool":"finish","codes":["fun.no_callback"]}
        ])
    );
    let transcript = script.transcript.lock().unwrap();
    let result = transcript
        .iter()
        .flatten()
        .find(|message| message["tool_call_id"] == "call-8")
        .unwrap();
    let feedback: Value = serde_json::from_str(result["content"].as_str().unwrap()).unwrap();
    assert_eq!(
        feedback["issues"][0]["detail"],
        "The measuring spoon demands a promotion"
    );
}

#[tokio::test]
async fn abandoned_invalid_finish_uses_layout_fill_and_keeps_error_codes() {
    let mut turns = authored_turns();
    turns.remove(3); // Omit dialogue. The scene's callback flag alone cannot pass.
    turns.push(call(8, "finish", json!({})));
    turns.extend((0..3).map(|_| json!({"role":"assistant","content":"Done."})));
    let script = script(turns);
    let built = author_lesson(
        &script,
        &Route::default(),
        support::registry(),
        &brief(),
        AuthoringBudget::default(),
    )
    .await
    .unwrap();
    assert_eq!(built.stop_reason, StopReason::FinishInvalid);
    assert!(built.fallback_used);
    assert!(built.ops.iter().any(|op| op.actor == "engine"));
    assert_eq!(
        json!(built.last_tool_errors[0]),
        json!({
            "tool":"finish","codes":["cast.no_dialogue","fun.no_callback"]
        })
    );
}

#[tokio::test]
async fn provider_timeout_delivers_the_layout_default() {
    let long_text = AuthoringBrief {
        key_points: vec!["X".repeat(90)],
        running_joke: Some("We hear W".to_owned() + &"o".repeat(65)),
        ..brief()
    };
    let budget = AuthoringBudget {
        timeout: std::time::Duration::from_millis(250),
        ..Default::default()
    };
    for (brief, callback) in [(brief(), true), (long_text, false)] {
        let built = author_lesson(
            &script(VecDeque::new()),
            &Route::default(),
            support::registry(),
            &brief,
            budget,
        )
        .await
        .unwrap();
        assert!(built.fallback_used);
        assert_eq!(built.stop_reason, StopReason::Timeout);
        assert_eq!(built.tool_calls, 0);
        assert!(built.usage[0].usage_unavailable);
        let lesson = &built.compiled.report.lessons[0];
        assert_eq!(lesson.scene_count, 4);
        assert!(lesson.widgets > 0 && lesson.dialogues > 0);
        assert_eq!(lesson.callbacks > 0, callback);
    }
}

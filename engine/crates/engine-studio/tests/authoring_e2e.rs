#[allow(dead_code)]
mod support;

use engine_core::{Completion, LlmProvider, Route, ToolTurn};
use engine_studio::{AuthoringBrief, AuthoringBudget, author_lesson};
use serde_json::{Value, json};
use std::{collections::VecDeque, sync::Mutex};

struct Script {
    turns: Mutex<VecDeque<Value>>,
    transcript: Mutex<Vec<Value>>,
}

fn script(turns: impl Into<VecDeque<Value>>) -> Script {
    Script {
        turns: Mutex::new(turns.into()),
        transcript: Mutex::default(),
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
        _: &[Value],
        _: u32,
    ) -> anyhow::Result<ToolTurn> {
        *self.transcript.lock().unwrap() = messages.to_vec();
        let next = self.turns.lock().unwrap().pop_front();
        let Some(message) = next else {
            return std::future::pending().await;
        };
        Ok(ToolTurn {
            message,
            usage: Completion::default(),
        })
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

#[tokio::test]
async fn brief_to_valid_compiled_lesson_using_only_tools() {
    let script = script([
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
        call(8, "finish", json!({})),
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
    assert_eq!(built.document.lessons[0].scenes.len(), 4);
    assert_eq!(built.compiled.report.lessons[0].scene_count, 4);
    assert_eq!(built.compiled.report.lessons[0].widgets, 1);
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
async fn provider_timeout_delivers_the_layout_default() {
    let script = script(VecDeque::new());
    let brief = brief();
    let budget = AuthoringBudget {
        timeout: std::time::Duration::from_millis(250),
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
    assert_eq!(built.tool_calls, 0);
    assert!(built.usage[0].usage_unavailable);
    let lesson = &built.compiled.report.lessons[0];
    assert_eq!(lesson.scene_count, 4);
    assert!(lesson.widgets > 0 && lesson.dialogues > 0 && lesson.callbacks > 0);
}

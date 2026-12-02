use super::*;

#[test]
fn config_has_all_tasks() {
    const HY4: &str = "tencent/hy4-flash";
    const GLM: &str = "z-ai/glm-5.3-flash";
    let config: Models = toml::from_str(include_str!("../../../config/models.toml")).unwrap();
    assert_eq!(config.tasks.len(), 18);
    let transcribe = &config.tasks["transcribe"];
    assert_eq!(transcribe.model, "qwen/qwen3-asr-0.6b");
    assert_eq!(
        transcribe.fallback_models,
        ["openai/whisper-large-v3-turbo"]
    );
    assert!(transcribe.zdr);
    assert_eq!(transcribe.data_collection.as_deref(), Some("deny"));
    assert_eq!(
        transcribe.endpoint.as_deref(),
        Some("/api/v1/audio/transcriptions")
    );
    for route in [transcribe.primary_route(), transcribe.fallback_route()] {
        assert!(route.zdr);
        assert_eq!(route.data_collection.as_deref(), Some("deny"));
        assert_eq!(
            route.endpoint.as_deref(),
            Some("/api/v1/audio/transcriptions")
        );
    }
    for (task, effort) in [
        ("lesson", "none"),
        ("published_copy_lesson", "none"),
        ("note", "none"),
        ("setup_chat", "none"),
        ("course_brief_chat", "none"),
        ("outline_chat_change", "none"),
        ("chat", "none"),
        ("preview", "low"),
        ("outline", "low"),
        (crate::courses::outline::PLAN_ROUTE, "low"),
        ("outline_replan", "low"),
        ("course_plan", "low"),
        ("character_create", "low"),
        // ADR 0018: screens answer a two-field schema under a 200-300 token cap, and Hy4 reasoning
        // at `low` spent that cap before answering.
        ("character_screen", "none"),
        ("course_screen", "none"),
        ("steer_screen", "none"),
        ("input_guard", "none"),
        ("screen_review", "none"),
    ] {
        let route = &config.tasks[task];
        assert_eq!(route.model, HY4, "{task}");
        assert_eq!(route.fallback_models, [GLM], "{task}");
        assert_eq!(route.fallback_model, GLM, "{task}");
        assert_eq!(route.reasoning_effort.as_deref(), Some(effort), "{task}");
        // Effort is per model: GLM cannot disable reasoning, so it is always low.
        assert_eq!(route.reasoning[HY4], effort, "{task}");
        assert_eq!(route.reasoning[GLM], "low", "{task}");
    }
}

#[test]
fn routes_carry_chain_and_per_model_reasoning() {
    let config: Models = toml::from_str(include_str!("../../../config/models.toml")).unwrap();
    let lesson = config.tasks["lesson"].primary_route();
    assert_eq!(lesson.model, "tencent/hy4-flash");
    assert_eq!(lesson.fallbacks, ["z-ai/glm-5.3-flash"]);
    assert_eq!(lesson.reasoning["tencent/hy4-flash"], "none");
    let fallback = config.tasks["lesson"].fallback_route();
    assert_eq!(fallback.model, "z-ai/glm-5.3-flash");
    assert!(fallback.fallbacks.is_empty());
    assert_eq!(fallback.reasoning["z-ai/glm-5.3-flash"], "low");
    let legacy: Model = toml::from_str("model = \"a\"\nfallback_model = \"b\"").unwrap();
    assert_eq!(legacy.fallback_models, ["b"]);
}

/// CB19: PlanCourse runs `course_plan` and ReviseLesson runs the `lesson` route (engine-eval maps
/// the `builder_revision` task to it): each names one primary and exactly one fallback, so a
/// failed primary is served by the fallback and a second failure is the typed unavailable result.
#[test]
fn builder_routes_name_one_primary_then_one_fallback() {
    let config: Models = toml::from_str(include_str!("../../../config/models.toml")).unwrap();
    for task in ["course_plan", "lesson"] {
        let route = &config.tasks[task];
        assert_eq!(route.model, "tencent/hy4-flash", "{task}");
        assert_eq!(route.fallback_models, ["z-ai/glm-5.3-flash"], "{task}");
        assert_ne!(route.model, route.fallback_model, "{task}");
    }
}

#[test]
fn slide_rejects_invalid_documents() {
    assert!(slide::validate("<div id=\"root\">hello</div>", &[]).is_ok());
    assert!(slide::validate("<div>hello</div>", &[]).is_err());
    assert!(
        slide::validate(
            "<div id=\"root\"><img src=\"https://evil.test/x\"></div>",
            &[]
        )
        .is_err()
    );
    assert!(
        slide::validate(
            "<div id=\"root\"><img src=\"https://safe.test/x\"></div>",
            &["safe.test"]
        )
        .is_ok()
    );
    assert!(
        slide::validate(
            &format!("<div id=\"root\">{}</div>", "x".repeat(slide::MAX_BYTES)),
            &[]
        )
        .is_err()
    );
}

#[test]
fn slide_rejects_network_obfuscation_and_fake_roots() {
    assert!(slide::validate("<!-- <div id=\"root\"></div> -->", &[]).is_err());
    assert!(slide::validate("<div id=\"root\"></div><script>fetch('/api')</script>", &[]).is_err());
    assert!(
        slide::validate(
            "<div id=\"root\"></div><img src=\"https://safe.test@evil.test/x\">",
            &["safe.test"]
        )
        .is_err()
    );
    assert!(
        slide::validate(
            "<div id=\"root\"></div><script>fetch('https:&#47;&#47;evil')</script>",
            &[]
        )
        .is_err()
    );
}

#[tokio::test]
async fn router_retries_then_falls_back() {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    struct Failing(AtomicUsize);
    #[async_trait::async_trait]
    impl LlmProvider for Failing {
        fn name(&self) -> &'static str {
            "failing"
        }
        async fn complete(&self, _: &str, _: &str) -> anyhow::Result<Completion> {
            self.0.fetch_add(1, Ordering::SeqCst);
            anyhow::bail!("failed")
        }
        async fn stream(&self, _: &str, _: &str) -> anyhow::Result<CompletionStream> {
            anyhow::bail!("failed")
        }
    }
    let primary = Arc::new(Failing(AtomicUsize::new(0)));
    let router = ProviderRouter::new(primary.clone(), Arc::new(MockProvider)).unwrap();
    assert_eq!(
        router.complete("note", "test").await.unwrap().provider,
        "mock"
    );
    // Must make at most 1 attempt on primary before fallback (never 2 retries = 3 calls)
    assert_eq!(primary.0.load(Ordering::SeqCst), 1);
}

fn llm_env(pairs: &[(&str, &str)]) -> anyhow::Result<LlmConfig> {
    LlmConfig::from_lookup(|k| {
        pairs
            .iter()
            .find(|(name, _)| *name == k)
            .map(|(_, v)| v.to_string())
    })
}

#[test]
fn llm_config_defaults_to_zai_glm() {
    let cfg = llm_env(&[]).unwrap();
    assert_eq!(cfg.provider, LlmProviderKind::Zai);
    assert_eq!(cfg.provider.name(), "zai");
    assert_eq!(cfg.provider.key_var(), "ZAI_API_KEY");
    assert_eq!(cfg.base_url, "https://api.z.ai/api/paas/v4");
    assert_eq!(
        cfg.chat_url(),
        "https://api.z.ai/api/paas/v4/chat/completions"
    );
    assert_eq!(cfg.model.as_deref(), Some("glm-5.3-flash"));
    assert_eq!(cfg.reasoning_effort, None);
}

#[test]
fn llm_config_openrouter_keeps_models_toml_routing() {
    let cfg = llm_env(&[("LLM_PROVIDER", "openrouter")]).unwrap();
    assert_eq!(cfg, LlmConfig::openrouter());
    assert_eq!(cfg.provider.name(), "openrouter");
    assert_eq!(cfg.provider.key_var(), "OPENROUTER_API_KEY");
    assert_eq!(
        cfg.chat_url(),
        "https://openrouter.ai/api/v1/chat/completions"
    );
    assert_eq!(cfg.model, None);
}

#[test]
fn llm_config_reads_overrides_and_rejects_unknown_provider() {
    let cfg = llm_env(&[
        ("LLM_PROVIDER", " OpenRouter "),
        ("LLM_BASE_URL", "http://localhost:9/v1/"),
        ("LLM_MODEL", "z-ai/glm-5.3-flash"),
        ("LLM_REASONING_EFFORT", "high"),
    ])
    .unwrap();
    assert_eq!(cfg.provider, LlmProviderKind::OpenRouter);
    assert_eq!(cfg.chat_url(), "http://localhost:9/v1/chat/completions");
    assert_eq!(cfg.model.as_deref(), Some("z-ai/glm-5.3-flash"));
    assert_eq!(cfg.reasoning_effort.as_deref(), Some("high"));
    // Blank values are unset.
    let blank = llm_env(&[("LLM_PROVIDER", ""), ("LLM_MODEL", " ")]).unwrap();
    assert_eq!(blank, llm_env(&[]).unwrap());
    let err = llm_env(&[("LLM_PROVIDER", "anthropic")]).unwrap_err();
    assert!(err.to_string().contains("LLM_PROVIDER"), "{err}");
}

#[test]
fn llm_model_pins_every_text_task_but_not_transcribe() {
    let models = Models::embedded().unwrap().with_llm(&llm_env(&[]).unwrap());
    assert_eq!(models.tasks.len(), 18);
    for (task, route) in &models.tasks {
        if task == "transcribe" {
            assert_eq!(route.model, "qwen/qwen3-asr-0.6b");
            assert_eq!(route.fallback_models, ["openai/whisper-large-v3-turbo"]);
            continue;
        }
        assert_eq!(route.model, "glm-5.3-flash", "{task}");
        // The second slot retries the same model.
        assert_eq!(route.fallback_models, ["glm-5.3-flash"], "{task}");
        assert_eq!(route.fallback_model, "glm-5.3-flash", "{task}");
        // GLM always reasons: `none` becomes `low`, `low` stays.
        assert_eq!(route.reasoning.len(), 1, "{task}");
        assert_eq!(route.reasoning["glm-5.3-flash"], "low", "{task}");
        assert_eq!(route.reasoning_effort.as_deref(), Some("low"), "{task}");
    }
    // Structured output survives the override.
    assert!(models.tasks["course_screen"].response_format.is_some());
}

#[test]
fn llm_reasoning_effort_overrides_every_text_task() {
    let models = Models::embedded()
        .unwrap()
        .with_llm(&llm_env(&[("LLM_REASONING_EFFORT", "max")]).unwrap());
    assert_eq!(models.tasks["chat"].reasoning["glm-5.3-flash"], "max");
    let none = Models::embedded()
        .unwrap()
        .with_llm(&llm_env(&[("LLM_REASONING_EFFORT", "none")]).unwrap());
    assert_eq!(none.tasks["chat"].reasoning["glm-5.3-flash"], "low");
    // A non-GLM model keeps `none`.
    let other = Models::embedded().unwrap().with_llm(
        &llm_env(&[
            ("LLM_PROVIDER", "openrouter"),
            ("LLM_MODEL", "tencent/hy4-flash"),
        ])
        .unwrap(),
    );
    assert_eq!(other.tasks["chat"].reasoning["tencent/hy4-flash"], "none");
    assert_eq!(other.tasks["preview"].reasoning["tencent/hy4-flash"], "low");
}

#[test]
fn unset_llm_model_keeps_models_toml_routing() {
    let base = Models::embedded().unwrap();
    let routed = base.clone().with_llm(&LlmConfig::openrouter());
    for (task, route) in &routed.tasks {
        assert_eq!(route.model, base.tasks[task].model, "{task}");
        assert_eq!(
            route.fallback_models, base.tasks[task].fallback_models,
            "{task}"
        );
        assert_eq!(route.reasoning, base.tasks[task].reasoning, "{task}");
    }
}

//! The OpenRouter comparison knobs (`EVAL_GUARD_MODEL`, `GUARD_CLASSIFIER=fast`) reach the
//! OpenRouter Decisions API. On the default Z.ai route a live run refuses them at startup, before
//! it reads the dataset or calls any endpoint.
mod common;

use std::process::Command;

fn live_run(knob: (&str, &str)) -> std::process::Output {
    Command::new(common::eval_bin())
        .args([
            "--provider",
            "live",
            "--data",
            "/nonexistent/golden.jsonl",
            "--limit",
            "0",
        ])
        .env_remove("LLM_PROVIDER")
        .env_remove("LLM_MODEL")
        .env_remove("EVAL_GUARD_MODEL")
        .env_remove("GUARD_CLASSIFIER")
        .env_remove("HF_TOKEN")
        .env_remove("OPENROUTER_API_KEY")
        // Nothing listens here: a request would fail with a connection error, not the refusal.
        .env("LLM_BASE_URL", "http://127.0.0.1:9/v4")
        .env("EVAL_PRICING_URL", "http://127.0.0.1:9/v1/pricing")
        .env("ZAI_API_KEY", "test-not-a-key")
        .env(knob.0, knob.1)
        .output()
        .expect("run duolify-eval")
}

#[test]
fn a_zai_live_run_refuses_openrouter_comparison_knobs() {
    for knob in [
        ("EVAL_GUARD_MODEL", "liquid/d1.2"),
        ("GUARD_CLASSIFIER", "fast"),
    ] {
        let out = live_run(knob);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success(), "{knob:?}: {stderr}");
        assert!(
            stderr.contains(knob.0) && stderr.contains("LLM_PROVIDER=openrouter"),
            "{knob:?}: {stderr}"
        );
    }
}

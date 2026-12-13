//! The offline quality judge over the direct Anthropic API (design D10, ADR 0030).
//!
//! The pinned eval route serves one family (Z.ai GLM), and D10 needs a judge of another family.
//! Used by `planner-ab` and `quality-sample`, never by the promotion run. One binary call per
//! criterion with an exact evidence quote; the judge never shares a family with the generator.
use crate::rubric::{check_family, parse_verdict};
use crate::runner::PriceTable;
use anyhow::{Context, Result};
use engine_core::{LlmProvider, Route};

pub const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1/messages";
/// The Anthropic API id of `rubric::DEFAULT_JUDGE`.
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";

pub struct Judge {
    provider: engine_providers::HttpProvider,
    client: reqwest::Client,
    key: String,
    pub model: String,
}

/// A verdict and what the call cost.
pub struct Verdict {
    pub passed: bool,
    pub cost_usd: f64,
}

impl Judge {
    /// `ANTHROPIC_API_KEY` and `EVAL_JUDGE_MODEL` (default `claude-haiku-5-5`), refused when the
    /// judge's family matches `generator`.
    pub fn from_env(generator: &str) -> Result<Self> {
        let key = std::env::var("ANTHROPIC_API_KEY")
            .ok()
            .filter(|k| !k.trim().is_empty())
            .context(
                "ANTHROPIC_API_KEY missing or empty: the quality judge needs another family",
            )?;
        let model = std::env::var("EVAL_JUDGE_MODEL")
            .ok()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_MODEL.into());
        check_family(&model, generator)?;
        Ok(Self {
            provider: engine_providers::HttpProvider::anthropic(key.clone(), ANTHROPIC_URL.into()),
            client: reqwest::Client::new(),
            key,
            model,
        })
    }

    /// One minimal request that says whether the judge can run now, so a run can record the
    /// precise blocker (a billing refusal, a bad key) instead of failing every case with it.
    pub async fn probe(&self) -> Result<()> {
        let body = serde_json::json!({
            "model": self.model,
            "max_tokens": 8,
            "messages": [{"role": "user", "content": "Reply with the word ok."}]
        });
        let response = self
            .client
            .post(ANTHROPIC_URL)
            .header("x-api-key", &self.key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        let status = response.status();
        if status.is_success() {
            return Ok(());
        }
        let message = response
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|v| v["error"]["message"].as_str().map(str::to_owned))
            .unwrap_or_default();
        anyhow::bail!(
            "Anthropic API refused the judge model {}: HTTP {status}: {message}",
            self.model
        )
    }

    /// One binary call. A reply that is not JSON with an exact quote is asked for once more.
    pub async fn verdict(
        &self,
        prompt: &str,
        output: &str,
        prices: &PriceTable,
    ) -> Result<Verdict> {
        let route = Route {
            model: self.model.clone(),
            ..Route::default()
        };
        let mut cost_usd = 0.0;
        let mut last = None;
        for _ in 0..2 {
            let completion = self.provider.complete_route(&route, prompt, 1000).await?;
            cost_usd += prices.cost_usd(&completion);
            match parse_verdict(json_object(&completion.text), output) {
                Ok(passed) => return Ok(Verdict { passed, cost_usd }),
                Err(err) => last = Some(err),
            }
        }
        Err(last.expect("two attempts")).context("judge gave no valid verdict twice")
    }
}

/// The JSON object of a reply that may wrap it in a code fence or prose.
fn json_object(text: &str) -> &str {
    match (text.find('{'), text.rfind('}')) {
        (Some(start), Some(end)) if start < end => &text[start..=end],
        _ => text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_is_taken_out_of_a_fenced_reply() {
        assert_eq!(
            json_object("```json\n{\"verdict\":\"PASS\"}\n```"),
            "{\"verdict\":\"PASS\"}"
        );
        assert_eq!(json_object("no json"), "no json");
    }

    #[test]
    fn a_judge_of_the_generator_family_is_refused() {
        let err = check_family(DEFAULT_MODEL, "claude-sonnet-5-5").unwrap_err();
        assert!(err.to_string().contains("families"));
        assert!(check_family(DEFAULT_MODEL, "glm-5.3-flash").is_ok());
    }
}

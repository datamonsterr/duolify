use engine_core::lessontest::timeline::Effect;
use serde::Serialize;
use serde_json::json;

use crate::{Issue, Registry, Scene, StyleLock, validate::CUE_WORD};

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum MotionAt {
    Ms(u32),
    Word { cue: usize },
}

#[derive(Serialize)]
pub(crate) struct MotionStep {
    pub(crate) at: MotionAt,
    pub(crate) target: String,
    effect: Effect,
    dur: u32,
}

impl MotionStep {
    pub(crate) fn timed(at: u32, target: impl Into<String>, effect: Effect, dur: u32) -> Self {
        Self {
            at: MotionAt::Ms(at),
            target: target.into(),
            effect,
            dur,
        }
    }
}

pub(crate) fn duration(scene: &Scene, registry: &Registry, lock: &StyleLock) -> u32 {
    let explicit_end = scene
        .timeline
        .iter()
        .filter_map(|step| {
            let crate::At::Milliseconds(at) = step.at else {
                return None;
            };
            let dur = registry.get(&step.animation)?.motion.as_ref()?.dur;
            Some(at + dur)
        })
        .max()
        .unwrap_or(0);
    (lock.pacing.seconds_per_scene * 1000).max(explicit_end)
}

pub(crate) fn authored(
    scene: &Scene,
    registry: &Registry,
    path: &str,
    warnings: &mut Vec<Issue>,
) -> Vec<MotionStep> {
    // Rust's Unicode White_Space split matches KR-1's /[^\p{White_Space}]+/gu.
    let mut count = 0;
    let lines: Vec<_> = scene
        .script
        .iter()
        .map(|line| {
            let words = line.text.split_whitespace().collect::<Vec<_>>();
            let start = count;
            count += words.len();
            (line.id.as_str(), start, words)
        })
        .collect();
    scene
        .timeline
        .iter()
        .enumerate()
        .map(|(index, step)| {
            let at = match &step.at {
                crate::At::Milliseconds(ms) => MotionAt::Ms(*ms),
                crate::At::Cue(cue) => {
                    let (line, event) = cue.split_once('.').expect("validated cue");
                    let (_, start, words) = lines
                        .iter()
                        .find(|entry| entry.0 == line)
                        .expect("validated line");
                    let word = event.strip_prefix("word:");
                    let (at, unresolved) = if words.is_empty() {
                        // The boundary has no word of its own. Clamp to the preceding
                        // narration cue, or the scene start when no word precedes it.
                        let at = start
                            .checked_sub(1)
                            .map_or(MotionAt::Ms(0), |cue| MotionAt::Word { cue });
                        (
                            at,
                            Some((
                                "no_words",
                                "Dialog line contains no words. Using its line start.",
                            )),
                        )
                    } else if let Some(word) = word {
                        let lowercase = word.to_lowercase();
                        let found = words.iter().position(|token| {
                            CUE_WORD
                                .find_iter(token)
                                .any(|fragment| fragment.as_str().to_lowercase() == lowercase)
                        });
                        let reason = found.is_none().then_some((
                            "word_missing",
                            "Word is absent from the narration. Using its dialog line start.",
                        ));
                        (
                            MotionAt::Word {
                                cue: start + found.unwrap_or(0),
                            },
                            reason,
                        )
                    } else {
                        let offset = if event == "end" { words.len() - 1 } else { 0 };
                        (
                            MotionAt::Word {
                                cue: start + offset,
                            },
                            None,
                        )
                    };
                    if let Some((reason, message)) = unresolved {
                        let mut detail = json!({"line": line, "reason": reason, "clamp": at});
                        if let Some(word) = word {
                            detail["word"] = json!(word);
                        }
                        warnings.push(Issue::warning(
                            "cue.unresolved",
                            format!("{path}/timeline/{index}/at"),
                            message,
                            detail,
                        ));
                    }
                    at
                }
            };
            let motion = registry
                .get(&step.animation)
                .and_then(|preset| preset.motion.as_ref())
                .expect("validated animation");
            let target = step
                .target
                .strip_prefix("term:")
                .map_or_else(|| step.target.clone(), |term| format!("term-{term}"));
            MotionStep {
                at,
                target,
                effect: motion.effect,
                dur: motion.dur,
            }
        })
        .collect()
}

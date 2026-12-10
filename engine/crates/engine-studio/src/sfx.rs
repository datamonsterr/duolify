//! Procedural sound effects. No audio files: each recipe is a few oscillator or noise
//! layers with a decay envelope, owned by the compiler and keyed by a preset's `renderer`.
//!
//! TODO(player audio hook): the player runtime cannot play sound yet, so compiled Slides
//! stay silent and the compiler reports `sfx.playback_pending`. The hook belongs to the
//! player bridge. It must synthesise each layer with WebAudio (gain ramping from `gain`
//! to 0 over `dur_ms`, frequency ramping `from_hz` to `to_hz`), play nothing while the
//! player is muted, and skip `motion_linked` recipes under reduced motion.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wave {
    Sine,
    Square,
    Triangle,
    Sawtooth,
    Noise,
}

#[derive(Debug)]
pub struct SfxLayer {
    pub wave: Wave,
    pub from_hz: u32,
    pub to_hz: u32,
    pub start_ms: u32,
    pub dur_ms: u32,
    pub gain: f32,
}

#[derive(Debug)]
pub struct SfxRecipe {
    /// The sound accompanies movement, so reduced motion skips it.
    pub motion_linked: bool,
    pub layers: &'static [SfxLayer],
}

const fn layer(
    wave: Wave,
    from_hz: u32,
    to_hz: u32,
    start_ms: u32,
    dur_ms: u32,
    gain: f32,
) -> SfxLayer {
    SfxLayer {
        wave,
        from_hz,
        to_hz,
        start_ms,
        dur_ms,
        gain,
    }
}

macro_rules! recipe {
    ($motion_linked:literal, $($layer:expr),+ $(,)?) => {
        const { &SfxRecipe { motion_linked: $motion_linked, layers: &[$($layer),+] } }
    };
}

pub fn sfx_recipe(renderer: &str) -> Option<&'static SfxRecipe> {
    use Wave::*;
    Some(match renderer {
        "sfx.pop" => recipe!(true, layer(Sine, 320, 720, 0, 90, 0.3)),
        "sfx.whoosh" => recipe!(true, layer(Noise, 300, 2400, 0, 320, 0.18)),
        "sfx.boing" => recipe!(
            true,
            layer(Triangle, 180, 520, 0, 140, 0.25),
            layer(Triangle, 520, 220, 140, 200, 0.2),
        ),
        "sfx.click" => recipe!(false, layer(Square, 1200, 900, 0, 30, 0.12)),
        "sfx.ding" => recipe!(
            false,
            layer(Sine, 1320, 1320, 0, 500, 0.25),
            layer(Sine, 1980, 1980, 0, 350, 0.1),
        ),
        "sfx.success" => recipe!(
            false,
            layer(Triangle, 523, 523, 0, 120, 0.22),
            layer(Triangle, 659, 659, 110, 120, 0.22),
            layer(Triangle, 784, 784, 220, 280, 0.22),
        ),
        "sfx.sparkle" => recipe!(
            false,
            layer(Sine, 1760, 2093, 0, 90, 0.14),
            layer(Sine, 2349, 2637, 80, 90, 0.14),
            layer(Sine, 3136, 3520, 160, 160, 0.12),
        ),
        "sfx.drumroll" => recipe!(
            false,
            layer(Noise, 180, 180, 0, 80, 0.12),
            layer(Noise, 180, 180, 90, 80, 0.14),
            layer(Noise, 180, 180, 180, 80, 0.16),
            layer(Noise, 180, 180, 270, 80, 0.18),
            layer(Noise, 120, 90, 380, 260, 0.3),
        ),
        _ => return None,
    })
}

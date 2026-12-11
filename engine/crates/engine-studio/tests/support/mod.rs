use std::{path::PathBuf, sync::OnceLock};

use engine_studio::Registry;
use serde_json::Value;

/// Resolved at run time so nextest archives remapped with `--workspace-remap` work;
/// the compile-time `env!` value is only a fallback for plain `cargo test`.
pub fn manifest_dir() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")))
}

pub fn root() -> PathBuf {
    manifest_dir().join("../../..")
}

#[allow(dead_code)] // Not every test binary starts from the example Course.
pub fn course() -> Value {
    serde_json::from_str(include_str!(
        "../../../../studio/fixtures/course/fixture.duo.json"
    ))
    .unwrap()
}

pub fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let tokens =
            serde_json::from_str(include_str!("../../../../../docs/design/tokens.json")).unwrap();
        Registry::load(&root().join("engine/studio/registry"), &tokens).unwrap()
    })
}

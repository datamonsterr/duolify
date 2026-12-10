use std::{path::PathBuf, sync::OnceLock};

use engine_studio::Registry;
use serde_json::Value;

pub fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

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

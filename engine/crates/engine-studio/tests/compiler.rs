mod support;

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
};

use engine_studio::compile;
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use support::{course, registry, root};

/// Binary path at run time: nextest exports `NEXTEST_BIN_EXE_<name>` for archived runs,
/// `CARGO_BIN_EXE_<name>` may be set by other runners, and `env!` is the `cargo test` fallback.
fn studio_bin() -> PathBuf {
    std::env::var_os("NEXTEST_BIN_EXE_duolify_studio")
        .or_else(|| std::env::var_os("CARGO_BIN_EXE_duolify-studio"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_BIN_EXE_duolify-studio")))
}

#[test]
fn every_registered_layout_fixture_compiles_to_publishable_html() {
    let layouts = root().join("engine/studio/registry/layout");
    for entry in fs::read_dir(layouts).unwrap() {
        let path = entry.unwrap().path().join("fixture.duo.json");
        let document: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let output = compile(&document, registry()).unwrap_or_else(|error| {
            panic!("{}: {error:?}", path.display());
        });
        let html_files: Vec<_> = output
            .files
            .iter()
            .filter(|(name, _)| name.ends_with(".html"))
            .collect();
        assert!(!html_files.is_empty(), "{}", path.display());
        for (key, contents) in html_files {
            assert_eq!(
                engine_core::slide::validate(
                    std::str::from_utf8(contents).unwrap(),
                    &["assets.example.test"],
                ),
                Ok(()),
                "{key}"
            );
        }
    }
}

#[test]
fn compiled_code_widget_matches_publication_fixture() {
    let document = serde_json::from_str(include_str!(
        "../../../studio/registry/widget/code@1/fixture.duo.json"
    ))
    .unwrap();
    let output = compile(&document, registry()).unwrap();
    let actual = output
        .files
        .iter()
        .find_map(|(key, bytes)| key.ends_with(".html").then_some(bytes.as_slice()))
        .unwrap();
    let expected = include_bytes!("../../../studio/registry/widget/code@1/compiled.html");
    assert!(
        actual == expected,
        "recompile the code preset's publication fixture"
    );

    let html = std::str::from_utf8(actual).unwrap();
    for (weight, style) in [(400, "normal"), (400, "italic"), (700, "normal")] {
        let face = format!(
            "@font-face{{font-family:Roboto Mono;font-style:{style};font-weight:{weight};src:url(https://assets.example.test/"
        );
        let key = html.split_once(&face).unwrap().1.split_once(')').unwrap().0;
        let bytes = &output.files[key];
        assert!(bytes.starts_with(b"wOF2"));
        let hash: String = digest(&SHA256, bytes)
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(key, format!("lessons/studio/fonts/{hash}.woff2"));
    }
}

fn read_tree(base: &Path, dir: &Path, files: &mut BTreeMap<String, Vec<u8>>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            read_tree(base, &path, files);
        } else {
            let name = path.strip_prefix(base).unwrap().to_str().unwrap();
            files.insert(
                name.replace(std::path::MAIN_SEPARATOR, "/"),
                fs::read(path).unwrap(),
            );
        }
    }
}

#[test]
fn fixture_matches_committed_bytes_and_publication_keys() {
    let document = course();
    let first = compile(&document, registry()).unwrap().files;
    let second = compile(&document, registry()).unwrap().files;
    let golden = root().join("engine/studio/fixtures/course/compiled");
    let mut expected = BTreeMap::new();
    read_tree(&golden, &golden, &mut expected);
    assert_eq!(
        first.keys().collect::<Vec<_>>(),
        second.keys().collect::<Vec<_>>()
    );
    assert_eq!(
        first.keys().collect::<Vec<_>>(),
        expected.keys().collect::<Vec<_>>()
    );
    for (key, bytes) in first {
        assert!(bytes == second[&key], "recompile differs at {key}");
        assert!(bytes == expected[&key], "golden differs at {key}");
    }
}

#[test]
fn fitted_title_css_keeps_the_complete_text_and_only_changes_that_slide() {
    let mut document = course();
    let title = "Welcome to this complete lesson on compound interest";
    document["lessons"][0]["scenes"][0]["elements"][0]["text"] = json!(title);
    let compiled = compile(&document, registry()).unwrap();
    let manifest: Value =
        serde_json::from_slice(&compiled.files["lessons/basics/manifest.json"]).unwrap();
    let hash = manifest["slides"][0]["html_sha256"].as_str().unwrap();
    let html =
        std::str::from_utf8(&compiled.files[&format!("lessons/studio/html/{hash}.html")]).unwrap();
    assert!(
        html.contains(title),
        "the compiler must preserve title text"
    );
    assert!(
        html.contains(".title{font-size:"),
        "fitted size must reach player CSS"
    );
    assert!(html.contains("@media(max-width:600px){.title{font-size:"));
}

#[test]
fn cli_bundle_bytes_are_identical_across_working_directories_and_environments() {
    let target_tmpdir = std::env::var_os("CARGO_TARGET_TMPDIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_TARGET_TMPDIR")));
    let scratch = target_tmpdir.join(format!("studio-determinism-{}", std::process::id()));
    fs::create_dir_all(&scratch).unwrap();
    let fixture = root().join("engine/studio/fixtures/course/fixture.duo.json");
    let runs = [
        (root(), "C", "UTC0", scratch.join("first")),
        (scratch.clone(), "C.UTF-8", "JST-9", scratch.join("second")),
    ];
    let mut bundles = Vec::new();
    for (cwd, locale, timezone, out) in runs {
        let result = Command::new(studio_bin())
            .current_dir(cwd)
            .env("LC_ALL", locale)
            .env("TZ", timezone)
            .arg("compile")
            .arg(&fixture)
            .arg("--out")
            .arg(&out)
            .output()
            .unwrap();
        if !result.status.success() {
            fs::remove_dir_all(&scratch).unwrap();
            panic!(
                "compile failed: {}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        let mut files = BTreeMap::new();
        read_tree(&out, &out, &mut files);
        bundles.push(files);
    }
    fs::remove_dir_all(&scratch).unwrap();
    assert_eq!(
        bundles[0].keys().collect::<Vec<_>>(),
        bundles[1].keys().collect::<Vec<_>>()
    );
    for (key, bytes) in &bundles[0] {
        assert!(bytes == &bundles[1][key], "output differs at {key}");
    }
}

#[test]
fn unresolved_reference_refuses_output_with_json_pointer() {
    let mut document = course();
    document["lessons"][0]["scenes"][0]["layout"] = "layout:missing@1".into();
    let error = compile(&document, registry()).expect_err("invalid layout compiled");
    assert!(
        error.issues.iter().any(|issue| {
            issue.code == "id.unknown" && issue.path == "/lessons/0/scenes/0/layout"
        })
    );
}

#[test]
fn compiler_refuses_documents_beyond_publication_limits() {
    let mut too_many = course();
    let scene = too_many["lessons"][0]["scenes"][0].clone();
    too_many["lessons"][0]["scenes"] = Value::Array(
        (0..101)
            .map(|index| {
                let mut scene = scene.clone();
                scene["id"] = format!("scene-{index}").into();
                scene
            })
            .collect(),
    );
    let mut too_long = course();
    too_long["lessons"][0]["scenes"][0]["script"] = Value::Array(
        (1..=48).map(|index| json!({"id": format!("d{index}"), "speaker": "sidekick", "text": "字".repeat(200)})).collect(),
    );
    for (document, code, path) in [
        (too_many, "manifest.too_many_slides", "/lessons/0/scenes"),
        (
            too_long,
            "manifest.narration_too_long",
            "/lessons/0/scenes/0/script",
        ),
    ] {
        assert!(
            engine_studio::validate(&document, registry())
                .iter()
                .all(|issue| issue.severity == engine_studio::Severity::Warning)
        );
        let error = compile(&document, registry()).expect_err("unpublishable document compiled");
        assert!(
            error
                .issues
                .iter()
                .any(|issue| issue.code == code && issue.path == path)
        );
    }
}

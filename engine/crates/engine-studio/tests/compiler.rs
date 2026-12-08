mod support;

use std::{collections::BTreeMap, fs, path::Path};

use engine_studio::compile;
use serde_json::Value;
use support::{course, registry, root};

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
fn unresolved_reference_refuses_output_with_json_pointer() {
    let mut document = course();
    document["lessons"][0]["scenes"][0]["layout"] = "layout:missing@1".into();
    let error = compile(&document, registry())
        .err()
        .expect("invalid layout compiled");
    assert!(
        error.issues.iter().any(|issue| {
            issue.code == "id.unknown" && issue.path == "/lessons/0/scenes/0/layout"
        })
    );
}

use std::fs;

use music_core::{save_project_json, write_atomically};

const DEMO: &str = include_str!("fixtures/demo.json");

fn temp_dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("temp dir")
}

#[test]
fn save_replaces_existing_file() {
    let dir = temp_dir();
    let path = dir.path().join("project.json");
    fs::write(&path, "{ \"old\": true }").expect("seed file");

    let report = save_project_json(&path, DEMO).expect("save");
    assert!(report.valid, "errors: {:?}", report.errors);
    assert_eq!(fs::read_to_string(&path).expect("read back"), DEMO);
}

#[test]
fn invalid_project_is_reported_and_not_written() {
    let dir = temp_dir();
    let path = dir.path().join("project.json");
    fs::write(&path, "{ \"original\": true }").expect("seed file");

    // Real JSON, but fails cross-object validation (dangling section reference).
    let invalid = DEMO.replace(
        "\"section_id\": \"sec_a\"",
        "\"section_id\": \"sec_missing\"",
    );
    let report = save_project_json(&path, &invalid).expect("save attempt");
    assert!(!report.valid);
    assert!(report.errors.iter().any(|issue| issue.code == "E_REF"));
    assert_eq!(
        fs::read_to_string(&path).expect("original kept"),
        "{ \"original\": true }"
    );
}

#[test]
fn invalid_json_is_reported_and_not_written() {
    let dir = temp_dir();
    let path = dir.path().join("project.json");
    fs::write(&path, "{ \"original\": true }").expect("seed file");

    let report = save_project_json(&path, "{ not json").expect("save attempt");
    assert!(!report.valid);
    assert_eq!(report.errors[0].code, "E_PARSE");
    assert_eq!(
        fs::read_to_string(&path).expect("original kept"),
        "{ \"original\": true }"
    );
}

#[test]
fn failed_write_keeps_the_existing_target_intact() {
    let dir = temp_dir();
    let target = dir.path().join("target");
    fs::create_dir(&target).expect("target dir");
    fs::write(target.join("keep.txt"), "kept").expect("seed file");

    // The destination is a non-empty directory, so the atomic rename must fail and
    // leave everything already on disk untouched.
    assert!(write_atomically(&target, "new contents").is_err());
    assert_eq!(
        fs::read_to_string(target.join("keep.txt")).expect("kept file"),
        "kept"
    );
}

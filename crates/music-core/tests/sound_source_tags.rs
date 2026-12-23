use music_core::{
    normalize_sound_source_tags, update_sound_source_tags, validate_sound_source, ValidationIssue,
    BUILTIN_SOURCE_ID,
};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn tags(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| (*item).to_owned()).collect()
}

fn assert_no_absolute_paths(issues: &[ValidationIssue], paths: &[&Path]) {
    for issue in issues {
        let hint = issue.hint.as_deref().unwrap_or("");
        for path in paths {
            let leaked = path.to_string_lossy().into_owned();
            if leaked.is_empty() {
                continue;
            }
            assert!(
                !issue.path.contains(&leaked),
                "path leaks {leaked}: {issue:?}"
            );
            assert!(
                !issue.message.contains(&leaked),
                "message leaks {leaked}: {issue:?}"
            );
            assert!(!hint.contains(&leaked), "hint leaks {leaked}: {issue:?}");
        }
    }
}

fn managed_manifest(id: &str, path: &str) -> Value {
    json!({
        "manifest_version": "1.0",
        "id": id,
        "name": format!("Source {id}"),
        "version": "1.0.0",
        "type": "sfz",
        "license": { "name": "Unknown" },
        "commercial_use": "unknown",
        "path": path,
        "presets": [
            { "id": "z_preset", "name": "Z Preset", "tags": ["bright", "lead"] },
            { "id": "a_preset", "name": "A Preset", "tags": ["warm"], "program": 1, "bank": 2 }
        ],
        "default_preset": "z_preset",
        "role_defaults": { "melody": "z_preset", "bass": "a_preset" },
        "capabilities": {
            "polyphony": 64,
            "channels": 2,
            "sample_rate": 44100,
            "effects": ["reverb"]
        },
        "description": "Preserved description.",
        "homepage": "https://example.com/source",
        "tags": ["old_tag", "Legacy"],
        "import_group": "Piano Pack"
    })
}

fn install_managed(library: &Path, folder: &str, manifest: &Value) {
    let report = validate_sound_source(manifest);
    assert!(report.valid, "fixture invalid: {:?}", report.errors);
    fs::create_dir_all(library).expect("create library");
    fs::write(
        library.join(format!("{folder}.source.json")),
        serde_json::to_string_pretty(manifest).expect("serialize manifest"),
    )
    .expect("write manifest");
}

fn read_manifest(library: &Path, file_name: &str) -> Value {
    serde_json::from_str(&fs::read_to_string(library.join(file_name)).expect("read manifest"))
        .expect("manifest JSON")
}

fn library_entries(library: &Path) -> Vec<String> {
    let mut entries: Vec<String> = fs::read_dir(library)
        .expect("read library")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    entries.sort();
    entries
}

#[test]
fn normalize_trims_dedupes_and_preserves_first_spelling() {
    let raw = tags(&[" Piano ", "piano", "PAD", "  pad ", "Ä", "ä", "lo-fi"]);
    assert_eq!(
        normalize_sound_source_tags(&raw).expect("valid"),
        tags(&["Piano", "PAD", "Ä", "lo-fi"])
    );
    assert_eq!(
        normalize_sound_source_tags(&[]).expect("empty"),
        Vec::<String>::new()
    );
    // Unicode character count (not bytes): 40 multibyte chars plus padding is valid.
    let padded = format!("  {}  ", "é".repeat(40));
    assert_eq!(
        normalize_sound_source_tags(&[padded]).expect("valid"),
        vec!["é".repeat(40)]
    );
    // 10 raw entries with duplicates are allowed; dedupe happens after the raw-count check.
    let ten = vec!["a".to_owned(); 10];
    assert_eq!(
        normalize_sound_source_tags(&ten).expect("valid"),
        tags(&["a"])
    );
}

#[test]
fn normalize_rejects_limits_and_invalid_tags() {
    let cases: Vec<Vec<String>> = vec![
        vec!["a".to_owned(); 11],
        vec![String::new()],
        vec!["   ".to_owned()],
        vec!["\t\n".to_owned()],
        vec!["a".repeat(41)],
        vec!["é".repeat(41)],
        vec!["ok".to_owned(), " ".to_owned()],
    ];
    for raw in cases {
        let issue = normalize_sound_source_tags(&raw).expect_err("must reject");
        assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(issue.path, "");
        assert!(!issue.message.is_empty());
        assert!(issue.hint.as_deref().is_some_and(|hint| !hint.is_empty()));
    }
}

#[test]
fn update_writes_normalized_tags_and_preserves_other_fields_and_preset_order() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Piano");
    fs::create_dir_all(folder.join("samples")).expect("create folder");
    fs::write(folder.join("samples/inst.sfz"), b"<region>").expect("write asset");
    let original = managed_manifest("piano_pack", "Piano");
    install_managed(&library, "Piano", &original);

    let outcome = update_sound_source_tags(
        "piano_pack",
        &tags(&[" Lead ", "lead", "PAD", "bass", "BASS"]),
        &library,
    );
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.tags, tags(&["Lead", "PAD", "bass"]));
    assert!(outcome.issues.is_empty());

    let after = read_manifest(&library, "Piano.source.json");
    assert_eq!(after["tags"], json!(["Lead", "PAD", "bass"]));
    let mut expected_without = original.clone();
    expected_without
        .as_object_mut()
        .expect("original object")
        .remove("tags");
    let mut actual_without = after.clone();
    actual_without
        .as_object_mut()
        .expect("updated object")
        .remove("tags");
    assert_eq!(actual_without, expected_without);
    // Preset array order and every non-tag field survive untouched.
    assert_eq!(after["presets"][0]["id"], json!("z_preset"));
    assert_eq!(after["presets"][1]["id"], json!("a_preset"));
    assert_eq!(after["presets"][0]["tags"], json!(["bright", "lead"]));
    assert_eq!(after["presets"][1]["program"], json!(1));
    assert_eq!(after["presets"][1]["bank"], json!(2));
    assert_eq!(after["description"], json!("Preserved description."));
    assert_eq!(after["homepage"], json!("https://example.com/source"));
    assert_eq!(after["import_group"], json!("Piano Pack"));
    assert!(validate_sound_source(&after).valid);
    assert_eq!(
        fs::read(folder.join("samples/inst.sfz")).expect("asset"),
        b"<region>"
    );

    // Empty input clears tags and writes `"tags": []`.
    let outcome = update_sound_source_tags("piano_pack", &[], &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert!(outcome.tags.is_empty());
    assert!(outcome.issues.is_empty());
    let cleared = read_manifest(&library, "Piano.source.json");
    assert_eq!(cleared["tags"], json!([]));
    assert!(validate_sound_source(&cleared).valid);
    assert_eq!(library_entries(&library), ["Piano", "Piano.source.json"]);
}

#[test]
fn update_uses_first_valid_manifest_by_file_name() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    install_managed(&library, "alpha", &managed_manifest("dup_id", "alpha"));
    install_managed(&library, "beta", &managed_manifest("dup_id", "beta"));

    let outcome = update_sound_source_tags("dup_id", &tags(&["new"]), &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(
        read_manifest(&library, "alpha.source.json")["tags"],
        json!(["new"])
    );
    assert_eq!(
        read_manifest(&library, "beta.source.json")["tags"],
        json!(["old_tag", "Legacy"])
    );
}

#[test]
fn update_rejects_builtin_before_input_validation_or_library_access() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");

    let outcome = update_sound_source_tags(BUILTIN_SOURCE_ID, &tags(&["x"]), &library);
    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues.len(), 1);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(outcome.issues[0].path, "");
    assert!(outcome.issues[0].message.contains("built-in"));
    assert!(!library.exists());

    let outcome = update_sound_source_tags(BUILTIN_SOURCE_ID, &tags(&["   "]), &library);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(outcome.issues[0].message.contains("built-in"));
    assert!(!library.exists());
}

#[test]
fn update_validates_tags_before_reading_or_creating_the_library() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");

    let outcome = update_sound_source_tags("ghost", &tags(&["   "]), &library);
    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(outcome.issues[0].path, "");
    assert!(!library.exists());

    let outcome = update_sound_source_tags("ghost", &vec!["a".to_owned(); 11], &library);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(outcome.issues[0].path, "");
    assert!(!library.exists());

    // Valid input then reaches the missing library and reports an unknown source.
    let outcome = update_sound_source_tags("ghost", &tags(&["ok"]), &library);
    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.issues[0].path, "");
    assert!(!library.exists());

    // Invalid input against an existing library must not modify the manifest.
    let existing = root.path().join("existing-library");
    install_managed(&existing, "Piano", &managed_manifest("piano_pack", "Piano"));
    let before = fs::read(existing.join("Piano.source.json")).expect("read before");
    let outcome = update_sound_source_tags("piano_pack", &tags(&[" "]), &existing);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(outcome.issues[0].path, "");
    assert_eq!(
        fs::read(existing.join("Piano.source.json")).expect("read after"),
        before
    );
}

#[test]
fn update_reports_library_io_failure_without_absolute_paths() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("not-a-directory");
    fs::write(&library, b"file").expect("write blocker file");

    let outcome = update_sound_source_tags("ghost", &tags(&["ok"]), &library);
    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED"));
    assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);
    assert_eq!(fs::read(&library).expect("blocker intact"), b"file");
}

#[test]
fn update_ignores_invalid_manifests_and_reports_unknown_source() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    fs::create_dir_all(&library).expect("create library");
    let mut broken = managed_manifest("broken", "Broken");
    broken["tags"] = json!([" duplicate", "duplicate"]);
    let broken_path = library.join("Broken.source.json");
    fs::write(
        &broken_path,
        serde_json::to_string_pretty(&broken).expect("serialize"),
    )
    .expect("write broken manifest");
    let before = fs::read(&broken_path).expect("read before");

    let outcome = update_sound_source_tags("broken", &tags(&["ok"]), &library);
    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.issues[0].path, "");
    assert_eq!(fs::read(&broken_path).expect("read after"), before);
}

#[test]
fn update_rejects_non_managed_layouts_without_writing() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    fs::create_dir_all(&library).expect("create library");

    // v1.1 flat layout: manifest at library root pointing at a root-level file.
    let mut flat = managed_manifest("flat", "GM_Basic.sf2");
    flat["type"] = json!("sf2");
    install_managed(&library, "flat", &flat);
    fs::write(library.join("GM_Basic.sf2"), b"sf2").expect("write flat asset");
    let flat_before = fs::read(library.join("flat.source.json")).expect("read flat manifest");
    let outcome = update_sound_source_tags("flat", &tags(&["new"]), &library);
    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(
        fs::read(library.join("flat.source.json")).expect("flat manifest"),
        flat_before
    );
    assert_eq!(
        fs::read(library.join("GM_Basic.sf2")).expect("flat asset"),
        b"sf2"
    );
    assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);

    // Manifest path outside the target folder.
    install_managed(&library, "A", &managed_manifest("outside", "B/x.sfz"));
    let outside_before = fs::read(library.join("A.source.json")).expect("read manifest");
    let outcome = update_sound_source_tags("outside", &tags(&["new"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(
        fs::read(library.join("A.source.json")).expect("manifest"),
        outside_before
    );

    // Target folder is a regular file instead of a directory.
    install_managed(&library, "C", &managed_manifest("wrong_type", "C"));
    fs::write(library.join("C"), b"not a dir").expect("write wrong type");
    let wrong_type_before = fs::read(library.join("C.source.json")).expect("read manifest");
    let outcome = update_sound_source_tags("wrong_type", &tags(&["new"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(
        fs::read(library.join("C.source.json")).expect("manifest"),
        wrong_type_before
    );
    assert_eq!(
        fs::read(library.join("C")).expect("target file"),
        b"not a dir"
    );

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside_dir = root.path().join("outside-dir");
        fs::create_dir_all(&outside_dir).expect("create outside");
        fs::write(outside_dir.join("keep.txt"), b"keep").expect("write keep");
        symlink(&outside_dir, library.join("D")).expect("create folder symlink");
        install_managed(&library, "D", &managed_manifest("linked", "D"));
        let linked_before = fs::read(library.join("D.source.json")).expect("read manifest");
        let outcome = update_sound_source_tags("linked", &tags(&["new"]), &library);
        assert!(!outcome.ok);
        assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(
            fs::read(library.join("D.source.json")).expect("manifest"),
            linked_before
        );
        assert!(library.join("D").symlink_metadata().is_ok());
        assert_eq!(
            fs::read(outside_dir.join("keep.txt")).expect("outside intact"),
            b"keep"
        );
        assert_no_absolute_paths(&outcome.issues, &[&library, &outside_dir]);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn update_write_failure_leaves_original_manifest_unchanged() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let root = tempfile::tempdir().expect("temp dir");
    // Running as root bypasses directory permission checks.
    let uid = fs::metadata("/proc/self")
        .map(|meta| meta.uid())
        .unwrap_or(0);
    if uid == 0 {
        return;
    }
    let library = root.path().join("sound-sources");
    fs::create_dir_all(library.join("Locked")).expect("create folder");
    fs::write(library.join("Locked/inst.sfz"), b"sfz").expect("write asset");
    install_managed(&library, "Locked", &managed_manifest("locked", "Locked"));
    let manifest_path = library.join("Locked.source.json");
    let before = fs::read(&manifest_path).expect("read before");

    fs::set_permissions(&library, fs::Permissions::from_mode(0o555)).expect("chmod library");
    let outcome = update_sound_source_tags("locked", &tags(&["new"]), &library);
    let _ = fs::set_permissions(&library, fs::Permissions::from_mode(0o755));

    assert!(!outcome.ok);
    assert!(outcome.tags.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED"));
    assert_eq!(
        fs::read(&manifest_path).expect("read after"),
        before,
        "original manifest must remain unchanged"
    );
    assert_eq!(library_entries(&library), ["Locked", "Locked.source.json"]);
    assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);
}

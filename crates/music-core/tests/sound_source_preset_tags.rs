use music_core::{
    update_sound_source_preset_tags, validate_sound_source, ValidationIssue, BUILTIN_SOURCE_ID,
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
        "license": { "name": "CC0 1.0", "url": "https://example.com/license", "attribution": "Alice" },
        "commercial_use": "allowed",
        "path": path,
        "presets": [
            {
                "id": "z_preset",
                "name": "Z Preset",
                "program": 73,
                "bank": 0,
                "tags": ["bright", "lead"]
            },
            {
                "id": "a_preset",
                "name": "A Preset",
                "tags": ["warm"],
                "program": 1,
                "bank": 2
            },
            { "id": "no_tags", "name": "No Tags" }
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
fn update_writes_normalized_preset_tags_and_preserves_other_fields_and_order() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Piano");
    fs::create_dir_all(folder.join("samples")).expect("create folder");
    fs::write(folder.join("samples/inst.sfz"), b"<region>").expect("write asset");
    let original = managed_manifest("piano_pack", "Piano");
    install_managed(&library, "Piano", &original);

    let outcome = update_sound_source_preset_tags(
        "piano_pack",
        "z_preset",
        &tags(&[" Lead ", "lead", "PAD", "bass", "BASS"]),
        &library,
    );
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.preset_id, "z_preset");
    assert_eq!(outcome.tags, tags(&["Lead", "PAD", "bass"]));
    assert!(outcome.issues.is_empty());

    let after = read_manifest(&library, "Piano.source.json");
    let mut expected = original.clone();
    expected["presets"][0]["tags"] = json!(["Lead", "PAD", "bass"]);
    assert_eq!(after, expected);
    assert_eq!(after["presets"][1]["tags"], json!(["warm"]));
    assert_eq!(after["presets"][2]["id"], json!("no_tags"));
    assert!(after["presets"][2].get("tags").is_none());
    assert_eq!(after["tags"], json!(["old_tag", "Legacy"]));
    assert_eq!(after["import_group"], json!("Piano Pack"));
    assert_eq!(after["license"]["attribution"], json!("Alice"));
    assert_eq!(after["commercial_use"], json!("allowed"));
    assert!(validate_sound_source(&after).valid);
    assert_eq!(
        fs::read(folder.join("samples/inst.sfz")).expect("asset"),
        b"<region>"
    );

    // Empty input clears the preset's tags and writes `"tags": []`.
    let outcome = update_sound_source_preset_tags("piano_pack", "a_preset", &[], &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.preset_id, "a_preset");
    assert!(outcome.tags.is_empty());
    assert!(outcome.issues.is_empty());
    let cleared = read_manifest(&library, "Piano.source.json");
    assert_eq!(cleared["presets"][1]["tags"], json!([]));
    assert_eq!(
        cleared["presets"][0]["tags"],
        json!(["Lead", "PAD", "bass"])
    );
    assert!(validate_sound_source(&cleared).valid);
    assert_eq!(library_entries(&library), ["Piano", "Piano.source.json"]);

    // A preset without `tags` gains the field; other presets stay untouched.
    let outcome =
        update_sound_source_preset_tags("piano_pack", "no_tags", &tags(&["soft"]), &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let added = read_manifest(&library, "Piano.source.json");
    assert_eq!(added["presets"][2]["tags"], json!(["soft"]));
    assert_eq!(added["presets"][2]["name"], json!("No Tags"));
    assert!(validate_sound_source(&added).valid);
}

#[test]
fn update_reports_missing_preset_id_with_manifest_path_and_id_in_message() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    install_managed(&library, "Piano", &managed_manifest("piano_pack", "Piano"));
    let before = fs::read(library.join("Piano.source.json")).expect("read before");

    for preset_id in ["ghost", "Z_PRESET", " z_preset", "z_preset ", "piano_pack"] {
        let outcome =
            update_sound_source_preset_tags("piano_pack", preset_id, &tags(&["lead"]), &library);
        assert!(!outcome.ok);
        assert_eq!(outcome.preset_id, preset_id);
        assert!(outcome.tags.is_empty());
        assert_eq!(outcome.issues.len(), 1);
        assert_eq!(outcome.issues[0].code, "E_PRESET_NOT_FOUND");
        assert_eq!(outcome.issues[0].path, "Piano.source.json");
        assert!(
            outcome.issues[0].message.contains(preset_id),
            "message: {}",
            outcome.issues[0].message
        );
        assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);
    }
    assert_eq!(
        fs::read(library.join("Piano.source.json")).expect("read after"),
        before
    );
}

#[test]
fn update_reports_unknown_source_and_missing_library_without_creating_it() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");

    let outcome = update_sound_source_preset_tags("ghost", "p0", &tags(&["ok"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.preset_id, "p0");
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.issues[0].path, "");
    assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);
    assert!(!library.exists());
}

#[test]
fn update_rejects_builtin_before_input_validation_or_library_access() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");

    let outcome =
        update_sound_source_preset_tags(BUILTIN_SOURCE_ID, "square_lead", &tags(&["x"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.preset_id, "square_lead");
    assert!(outcome.tags.is_empty());
    assert_eq!(outcome.issues.len(), 1);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(outcome.issues[0].path, "");
    assert!(outcome.issues[0].message.contains("built-in"));
    assert!(!library.exists());

    // Built-in wins even when tags are invalid and the preset id is unknown.
    let outcome =
        update_sound_source_preset_tags(BUILTIN_SOURCE_ID, "nope", &tags(&["   "]), &library);
    assert_eq!(outcome.preset_id, "nope");
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(outcome.issues[0].message.contains("built-in"));
    assert!(!library.exists());
}

#[test]
fn update_validates_tags_before_reading_or_modifying_the_library() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");
    let too_many = vec!["a".to_owned(); 11];
    let long = "é".repeat(41);

    for invalid in [
        too_many,
        vec![String::new()],
        vec!["   ".to_owned()],
        vec!["\t\n".to_owned()],
        vec!["a".repeat(41)],
        vec![long],
        vec!["ok".to_owned(), " ".to_owned()],
    ] {
        let outcome = update_sound_source_preset_tags("ghost", "p0", &invalid, &library);
        assert!(!outcome.ok);
        assert_eq!(outcome.preset_id, "p0");
        assert!(outcome.tags.is_empty());
        assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(outcome.issues[0].path, "");
        assert!(!outcome.issues[0].message.is_empty());
        assert!(!library.exists());
    }

    // Invalid input against an existing library must not modify the manifest.
    let existing = root.path().join("existing-library");
    install_managed(&existing, "Piano", &managed_manifest("piano_pack", "Piano"));
    let before = fs::read(existing.join("Piano.source.json")).expect("read before");
    let outcome =
        update_sound_source_preset_tags("piano_pack", "z_preset", &tags(&[" "]), &existing);
    assert_eq!(outcome.preset_id, "z_preset");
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

    let outcome = update_sound_source_preset_tags("ghost", "p0", &tags(&["ok"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.preset_id, "p0");
    assert!(outcome.tags.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED"));
    assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);
    assert_eq!(fs::read(&library).expect("blocker intact"), b"file");
}

#[test]
fn update_ignores_invalid_manifests_and_uses_first_valid_manifest_by_file_name() {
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
    let broken_before = fs::read(&broken_path).expect("read before");

    let outcome = update_sound_source_preset_tags("broken", "z_preset", &tags(&["ok"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.issues[0].path, "");
    assert_eq!(fs::read(&broken_path).expect("read after"), broken_before);

    install_managed(&library, "alpha", &managed_manifest("dup_id", "alpha"));
    install_managed(&library, "beta", &managed_manifest("dup_id", "beta"));
    let beta_before = fs::read(library.join("beta.source.json")).expect("read beta");

    let outcome = update_sound_source_preset_tags("dup_id", "z_preset", &tags(&["new"]), &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(
        read_manifest(&library, "alpha.source.json")["presets"][0]["tags"],
        json!(["new"])
    );
    assert_eq!(
        fs::read(library.join("beta.source.json")).expect("beta unchanged"),
        beta_before
    );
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
    let outcome = update_sound_source_preset_tags("flat", "z_preset", &tags(&["new"]), &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.preset_id, "z_preset");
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
    let outcome = update_sound_source_preset_tags("outside", "z_preset", &tags(&["new"]), &library);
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
    let outcome =
        update_sound_source_preset_tags("wrong_type", "z_preset", &tags(&["new"]), &library);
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
        let outcome =
            update_sound_source_preset_tags("linked", "z_preset", &tags(&["new"]), &library);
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
    let outcome = update_sound_source_preset_tags("locked", "z_preset", &tags(&["new"]), &library);
    let _ = fs::set_permissions(&library, fs::Permissions::from_mode(0o755));

    assert!(!outcome.ok);
    assert_eq!(outcome.preset_id, "z_preset");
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

#[test]
fn update_keeps_existing_noncanonical_preset_tags_valid_when_updating_another_preset() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let mut manifest = managed_manifest("legacy", "Legacy");
    manifest["presets"][1]["tags"] = json!(["  warm  ", "Warm"]);
    install_managed(&library, "Legacy", &manifest);

    let outcome = update_sound_source_preset_tags("legacy", "z_preset", &tags(&["lead"]), &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let after = read_manifest(&library, "Legacy.source.json");
    assert_eq!(after["presets"][1]["tags"], json!(["  warm  ", "Warm"]));
    assert_eq!(after["presets"][0]["tags"], json!(["lead"]));
    assert!(validate_sound_source(&after).valid);
}

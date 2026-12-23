use music_core::{
    app_sound_sources, update_sound_source_license, validate_sound_source,
    validate_sound_source_license_request, SoundSourceLicenseUpdate, ValidationIssue,
    BUILTIN_SOURCE_ID,
};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn assert_failed_shape(outcome: &SoundSourceLicenseUpdate, issues: &[&Path]) {
    assert!(!outcome.ok);
    assert_eq!(outcome.license_name, "");
    assert_eq!(outcome.license_url, "");
    assert_eq!(outcome.license_attribution, "");
    assert_eq!(outcome.commercial_use, "");
    assert!(!outcome.issues.is_empty());
    let sorted = outcome
        .issues
        .windows(2)
        .all(|pair| (&pair[0].path, &pair[0].message) <= (&pair[1].path, &pair[1].message));
    assert!(sorted, "issues must be sorted: {:?}", outcome.issues);
    for issue in &outcome.issues {
        assert!(!issue.message.is_empty());
        assert!(issue.message.is_ascii(), "message should be English");
        let hint = issue.hint.as_deref().expect("issue hint");
        assert!(!hint.is_empty());
        assert!(hint.is_ascii(), "hint should be English");
        let combined = format!("{} {} {}", issue.path, issue.message, hint);
        for path in issues {
            let leaked = path.to_string_lossy().into_owned();
            if leaked.is_empty() {
                continue;
            }
            assert!(
                !combined.contains(&leaked),
                "absolute path leaks {leaked}: {issue:?}"
            );
        }
    }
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
        "license": { "name": "Unknown", "url": "https://old.example/license", "attribution": "Old attribution" },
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
fn license_request_normalizes_inputs_and_validates_uri_like_the_schema() {
    let input = validate_sound_source_license_request(
        "piano_pack",
        "  CC BY 4.0  ",
        "  https://creativecommons.org/licenses/by/4.0/  ",
        "  Alice\n  Bob  ",
        "allowed",
    )
    .expect("valid request");
    assert_eq!(input.name, "CC BY 4.0");
    assert_eq!(
        input.url.as_deref(),
        Some("https://creativecommons.org/licenses/by/4.0/")
    );
    assert_eq!(input.attribution.as_deref(), Some("Alice\n  Bob"));
    assert_eq!(input.commercial_use, "allowed");

    // Empty/whitespace optional fields are omitted; attribution keeps inner whitespace.
    let input =
        validate_sound_source_license_request("piano_pack", "MIT", "   ", "\t\n", "unknown")
            .expect("valid request");
    assert_eq!(input.url, None);
    assert_eq!(input.attribution, None);
    assert_eq!(input.commercial_use, "unknown");

    // 200 Unicode characters is the input limit; 201 is rejected.
    let max = "é".repeat(200);
    assert!(
        validate_sound_source_license_request("piano_pack", &max, "", "", "not_allowed").is_ok()
    );
    let too_long = "é".repeat(201);
    let error = validate_sound_source_license_request("piano_pack", &too_long, "", "", "allowed")
        .unwrap_err();
    assert_eq!(error.code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(error.path, "");

    // URI validation matches the embedded schema's `format: uri`.
    for rejected in ["not a url", "example.com/license", "http://exa mple.com"] {
        let error =
            validate_sound_source_license_request("piano_pack", "MIT", rejected, "", "allowed")
                .unwrap_err();
        assert_eq!(error.code, "E_FORMAT_UNSUPPORTED", "url: {rejected}");
        assert_eq!(error.path, "");

        let mut manifest = managed_manifest("piano_pack", "Piano");
        manifest["license"] = json!({ "name": "MIT", "url": rejected });
        assert!(
            !validate_sound_source(&manifest).valid,
            "schema must reject url: {rejected}"
        );
    }
}

#[test]
fn update_rejects_builtin_before_input_validation_or_library_access() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");

    // Even invalid license inputs still report the built-in error first.
    for (name, url, attribution, commercial_use) in [
        ("MIT", "https://example.com", "", "allowed"),
        ("", "not a url", "", "bogus"),
    ] {
        let outcome = update_sound_source_license(
            BUILTIN_SOURCE_ID,
            name,
            url,
            attribution,
            commercial_use,
            &library,
        );
        assert_failed_shape(&outcome, &[&library, root.path()]);
        assert_eq!(outcome.issues.len(), 1);
        assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(outcome.issues[0].path, "");
        assert!(outcome.issues[0].message.contains("built-in"));
        assert!(!library.exists());
    }
}

#[test]
fn update_validates_inputs_before_reading_or_creating_the_library() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("missing-library");

    let cases = [
        ("", "", "", "allowed"),
        ("   ", "", "", "allowed"),
        ("MIT", "not a url", "", "allowed"),
        ("MIT", "", "", "Allowed"),
        ("MIT", "", "", "maybe"),
        ("MIT", "", "", ""),
    ];
    for (name, url, attribution, commercial_use) in cases {
        let outcome =
            update_sound_source_license("ghost", name, url, attribution, commercial_use, &library);
        assert_failed_shape(&outcome, &[&library, root.path()]);
        assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(outcome.issues[0].path, "");
        assert!(!library.exists());
    }
    let too_long = "x".repeat(201);
    let outcome = update_sound_source_license("ghost", &too_long, "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(!library.exists());

    // Valid input then reaches the missing library and reports an unknown source.
    let outcome = update_sound_source_license("ghost", "MIT", "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert_eq!(outcome.issues.len(), 1);
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.issues[0].path, "");
    assert!(!library.exists());

    // Invalid input against an existing library must not modify the manifest.
    let existing = root.path().join("existing-library");
    install_managed(&existing, "Piano", &managed_manifest("piano_pack", "Piano"));
    let before = fs::read(existing.join("Piano.source.json")).expect("read before");
    for (name, url, commercial_use) in [
        ("", "", "allowed"),
        ("MIT", "not a url", "allowed"),
        ("MIT", "", "bogus"),
    ] {
        let outcome =
            update_sound_source_license("piano_pack", name, url, "", commercial_use, &existing);
        assert_failed_shape(&outcome, &[&existing, root.path()]);
        assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(outcome.issues[0].path, "");
    }
    assert_eq!(
        fs::read(existing.join("Piano.source.json")).expect("read after"),
        before
    );
}

#[test]
fn update_writes_license_and_preserves_other_fields_and_summaries() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Piano");
    fs::create_dir_all(folder.join("samples")).expect("create folder");
    fs::write(folder.join("samples/inst.sfz"), b"<region>").expect("write asset");
    let original = managed_manifest("piano_pack", "Piano");
    install_managed(&library, "Piano", &original);

    let outcome = update_sound_source_license(
        "piano_pack",
        "  CC BY 4.0  ",
        "  https://creativecommons.org/licenses/by/4.0/  ",
        "  Alice\n  Bob  ",
        "allowed",
        &library,
    );
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert!(outcome.issues.is_empty());
    assert_eq!(outcome.license_name, "CC BY 4.0");
    assert_eq!(
        outcome.license_url,
        "https://creativecommons.org/licenses/by/4.0/"
    );
    assert_eq!(outcome.license_attribution, "Alice\n  Bob");
    assert_eq!(outcome.commercial_use, "allowed");

    let after = read_manifest(&library, "Piano.source.json");
    assert_eq!(
        after["license"],
        json!({
            "name": "CC BY 4.0",
            "url": "https://creativecommons.org/licenses/by/4.0/",
            "attribution": "Alice\n  Bob"
        })
    );
    assert_eq!(after["commercial_use"], json!("allowed"));
    let mut expected_without = original.clone();
    for key in ["license", "commercial_use"] {
        expected_without
            .as_object_mut()
            .expect("original object")
            .remove(key);
    }
    let mut actual_without = after.clone();
    for key in ["license", "commercial_use"] {
        actual_without
            .as_object_mut()
            .expect("updated object")
            .remove(key);
    }
    assert_eq!(actual_without, expected_without);
    // Preset array order and every non-license field survive untouched.
    assert_eq!(after["presets"][0]["id"], json!("z_preset"));
    assert_eq!(after["presets"][1]["id"], json!("a_preset"));
    assert_eq!(after["tags"], json!(["old_tag", "Legacy"]));
    assert_eq!(after["import_group"], json!("Piano Pack"));
    assert_eq!(after["description"], json!("Preserved description."));
    assert_eq!(after["homepage"], json!("https://example.com/source"));
    assert!(validate_sound_source(&after).valid);
    assert_eq!(
        fs::read(folder.join("samples/inst.sfz")).expect("asset"),
        b"<region>"
    );
    assert_eq!(library_entries(&library), ["Piano", "Piano.source.json"]);

    let (index, issues) = app_sound_sources(Some(&library));
    assert!(issues.is_empty(), "got {issues:?}");
    let summary = index
        .summaries()
        .into_iter()
        .find(|summary| summary.id == "piano_pack")
        .expect("piano_pack summarized");
    assert_eq!(summary.license_name, "CC BY 4.0");
    assert_eq!(
        summary.license_url,
        "https://creativecommons.org/licenses/by/4.0/"
    );
    assert_eq!(summary.license_attribution, "Alice\n  Bob");
    assert_eq!(summary.commercial_use, "allowed");
    assert_eq!(summary.import_group, "Piano Pack");

    // Empty optional fields are omitted from the manifest; clearing them updates the summary.
    let outcome =
        update_sound_source_license("piano_pack", "Unknown", "  ", " \n ", "unknown", &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.license_name, "Unknown");
    assert_eq!(outcome.license_url, "");
    assert_eq!(outcome.license_attribution, "");
    assert_eq!(outcome.commercial_use, "unknown");
    let cleared = read_manifest(&library, "Piano.source.json");
    assert_eq!(cleared["license"], json!({ "name": "Unknown" }));
    assert_eq!(cleared["commercial_use"], json!("unknown"));
    assert!(validate_sound_source(&cleared).valid);

    let (index, issues) = app_sound_sources(Some(&library));
    assert!(issues.is_empty(), "got {issues:?}");
    let summary = index
        .summaries()
        .into_iter()
        .find(|summary| summary.id == "piano_pack")
        .expect("piano_pack summarized");
    assert_eq!(summary.license_name, "Unknown");
    assert_eq!(summary.license_url, "");
    assert_eq!(summary.license_attribution, "");
    assert_eq!(summary.commercial_use, "unknown");
}

#[test]
fn update_uses_first_valid_manifest_by_file_name() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    install_managed(&library, "alpha", &managed_manifest("dup_id", "alpha"));
    install_managed(&library, "beta", &managed_manifest("dup_id", "beta"));

    let outcome = update_sound_source_license(
        "dup_id",
        "MIT",
        "https://example.com/mit",
        "",
        "allowed",
        &library,
    );
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(
        read_manifest(&library, "alpha.source.json")["license"],
        json!({ "name": "MIT", "url": "https://example.com/mit" })
    );
    assert_eq!(
        read_manifest(&library, "beta.source.json")["license"]["name"],
        json!("Unknown")
    );
}

#[test]
fn update_reports_library_io_failure_without_absolute_paths() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("not-a-directory");
    fs::write(&library, b"file").expect("write blocker file");

    let outcome = update_sound_source_license("ghost", "MIT", "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED"));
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

    let outcome = update_sound_source_license("broken", "MIT", "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert_eq!(outcome.issues.len(), 1);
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
    let outcome = update_sound_source_license("flat", "MIT", "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert_eq!(outcome.issues.len(), 1);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(outcome.issues[0].path, "flat.source.json");
    assert!(
        outcome.issues[0].message.contains("layout")
            || outcome.issues[0].message.contains("inside target folder")
    );
    assert_eq!(
        fs::read(library.join("flat.source.json")).expect("flat manifest"),
        flat_before
    );
    assert_eq!(
        fs::read(library.join("GM_Basic.sf2")).expect("flat asset"),
        b"sf2"
    );

    // Manifest path outside the target folder.
    install_managed(&library, "A", &managed_manifest("outside", "B/x.sfz"));
    let outside_before = fs::read(library.join("A.source.json")).expect("read manifest");
    let outcome = update_sound_source_license("outside", "MIT", "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(
        fs::read(library.join("A.source.json")).expect("manifest"),
        outside_before
    );

    // Target folder is a regular file instead of a directory.
    install_managed(&library, "C", &managed_manifest("wrong_type", "C"));
    fs::write(library.join("C"), b"not a dir").expect("write wrong type");
    let wrong_type_before = fs::read(library.join("C.source.json")).expect("read manifest");
    let outcome = update_sound_source_license("wrong_type", "MIT", "", "", "allowed", &library);
    assert_failed_shape(&outcome, &[&library, root.path()]);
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
        let outcome = update_sound_source_license("linked", "MIT", "", "", "allowed", &library);
        assert_failed_shape(&outcome, &[&library, &outside_dir]);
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

        // Manifest itself is a symbolic link to a real file.
        let real_manifest = root.path().join("real.source.json");
        fs::write(
            &real_manifest,
            serde_json::to_string_pretty(&managed_manifest("symlink_manifest", "E"))
                .expect("serialize"),
        )
        .expect("write real manifest");
        fs::create_dir_all(library.join("E")).expect("create E");
        symlink(&real_manifest, library.join("E.source.json")).expect("create manifest symlink");
        let real_before = fs::read(&real_manifest).expect("read real manifest");
        // A manifest symbolic link is not a regular file, so it never enters the index.
        let outcome =
            update_sound_source_license("symlink_manifest", "MIT", "", "", "allowed", &library);
        assert_failed_shape(&outcome, &[&library, &real_manifest]);
        assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
        assert_eq!(
            fs::read(&real_manifest).expect("real manifest"),
            real_before
        );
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
    let outcome = update_sound_source_license("locked", "MIT", "", "", "allowed", &library);
    let _ = fs::set_permissions(&library, fs::Permissions::from_mode(0o755));

    assert_failed_shape(&outcome, &[&library, root.path()]);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED"));
    assert_no_absolute_paths(&outcome.issues, &[&library, root.path()]);
    assert_eq!(
        fs::read(&manifest_path).expect("read after"),
        before,
        "original manifest must remain unchanged"
    );
    assert_eq!(library_entries(&library), ["Locked", "Locked.source.json"]);
}

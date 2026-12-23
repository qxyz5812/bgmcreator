use music_core::{
    app_sound_sources, builtin_sound_sources, unresolved_instrument_warnings,
    unresolved_instrument_warnings_with_providers, validate_document,
    validate_project_with_available_sources, validate_project_with_sources, validate_sound_source,
    Project, SoundSourceIndex, ValidationIssue, ValidationReport, BUILTIN_SYNTH_MANIFEST,
};
use serde_json::{json, Value};
use std::path::Path;

fn sf2() -> Value {
    serde_json::from_str(include_str!("fixtures/sound-source/sf2.json"))
        .expect("sf2 fixture is valid JSON")
}

fn synth() -> Value {
    serde_json::from_str(include_str!("fixtures/sound-source/synth.json"))
        .expect("synth fixture is valid JSON")
}

fn has_code(issues: &[ValidationIssue], code: &str) -> bool {
    issues.iter().any(|issue| issue.code == code)
}

fn assert_error(report: &ValidationReport, code: &str) {
    assert!(
        has_code(&report.errors, code),
        "expected {code}, got {:?}",
        report.errors
    );
    assert!(!report.valid);
}

fn assert_invalid(manifest: &Value) {
    let report = validate_sound_source(manifest);
    assert!(!report.valid, "expected invalid manifest: {manifest}");
    assert!(!report.errors.is_empty());
}

fn assert_error_at(manifest: &Value, code: &str, path: &str) {
    let report = validate_sound_source(manifest);
    assert_error(&report, code);
    assert!(
        report
            .errors
            .iter()
            .any(|issue| issue.code == code && issue.path == path),
        "expected {code} at {path}, got {:?}",
        report.errors
    );
}

fn without(mut manifest: Value, field: &str) -> Value {
    manifest
        .as_object_mut()
        .expect("manifest is an object")
        .remove(field);
    manifest
}

#[test]
fn contract_sf2_example_is_valid_and_keeps_metadata() {
    let manifest = sf2();
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    // §8.1 declares commercial_use = unknown; it is metadata only.
    assert_eq!(manifest["commercial_use"], json!("unknown"));
}

#[test]
fn contract_synth_example_is_valid_and_keeps_metadata() {
    let manifest = synth();
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    assert_eq!(manifest["commercial_use"], json!("allowed"));
}

#[test]
fn missing_license_is_reported_as_license_missing() {
    assert_error_at(&without(sf2(), "license"), "E_LICENSE_MISSING", "/license");
}

#[test]
fn missing_commercial_use_is_reported_as_license_missing() {
    assert_error_at(
        &without(sf2(), "commercial_use"),
        "E_LICENSE_MISSING",
        "/commercial_use",
    );
}

#[test]
fn commercial_use_accepts_all_documented_values() {
    for value in ["unknown", "not_allowed", "allowed"] {
        let mut manifest = sf2();
        manifest["commercial_use"] = json!(value);
        assert!(
            validate_sound_source(&manifest).valid,
            "{value} must be valid"
        );
        assert_eq!(manifest["commercial_use"], json!(value));
    }

    let mut invalid = sf2();
    invalid["commercial_use"] = json!("maybe");
    assert_error_at(&invalid, "E_FORMAT_UNSUPPORTED", "/commercial_use");
}

#[test]
fn unknown_type_is_rejected() {
    let mut manifest = sf2();
    manifest["type"] = json!("mp3");
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/type");
}

#[test]
fn empty_presets_is_rejected() {
    let mut manifest = sf2();
    manifest["presets"] = json!([]);
    assert_invalid(&manifest);
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/presets");
}

#[test]
fn capability_ranges_are_enforced() {
    let cases: [(&str, Value); 5] = [
        ("polyphony", json!(0)),
        ("polyphony", json!(257)),
        ("channels", json!(0)),
        ("sample_rate", json!(7999)),
        ("sample_rate", json!(192001)),
    ];
    for (field, value) in cases {
        let mut manifest = sf2();
        manifest["capabilities"][field] = value.clone();
        assert_invalid(&manifest);
        assert_error_at(
            &manifest,
            "E_FORMAT_UNSUPPORTED",
            &format!("/capabilities/{field}"),
        );
    }
}

#[test]
fn capability_bounds_are_accepted() {
    let mut manifest = sf2();
    manifest["capabilities"]["polyphony"] = json!(256);
    manifest["capabilities"]["channels"] = json!(8);
    manifest["capabilities"]["sample_rate"] = json!(192000);
    assert!(validate_sound_source(&manifest).valid);

    manifest["capabilities"]["polyphony"] = json!(1);
    manifest["capabilities"]["channels"] = json!(1);
    manifest["capabilities"]["sample_rate"] = json!(8000);
    assert!(validate_sound_source(&manifest).valid);
}

#[test]
fn unknown_field_is_rejected() {
    let mut manifest = sf2();
    manifest["colour"] = json!("blue");
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/colour");

    let mut nested = sf2();
    nested["presets"][0]["volume"] = json!(1);
    assert_error_at(&nested, "E_FORMAT_UNSUPPORTED", "/presets/0/volume");
}

#[test]
fn role_defaults_rejects_unknown_role_key() {
    let mut manifest = sf2();
    manifest["role_defaults"]["drums"] = json!("flute");
    assert_invalid(&manifest);
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/role_defaults");
}

#[test]
fn invalid_paths_are_rejected() {
    let bad_paths = [
        "/abs/GM_Basic.sf2",
        "../GM_Basic.sf2",
        "a/../b.sf2",
        "a\\b.sf2",
        "C:/x.sf2",
    ];
    for path in bad_paths {
        let mut manifest = sf2();
        manifest["path"] = json!(path);
        assert_invalid(&manifest);
        assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/path");
    }

    let mut empty = sf2();
    empty["path"] = json!("");
    assert_invalid(&empty);

    let mut synth_with_path = synth();
    synth_with_path["path"] = json!("piano.sf2");
    assert_invalid(&synth_with_path);
    assert_error_at(&synth_with_path, "E_FORMAT_UNSUPPORTED", "/path");
}

#[test]
fn nested_relative_path_is_accepted() {
    let mut manifest = sf2();
    manifest["path"] = json!("samples/gm-basic/GM_Basic.sf2");
    assert!(validate_sound_source(&manifest).valid);

    // ".." only matters as a whole segment, not inside a file name.
    manifest["path"] = json!("a..b.sf2");
    assert!(validate_sound_source(&manifest).valid);
}

#[test]
fn duplicate_preset_ids_are_rejected() {
    let mut manifest = sf2();
    manifest["presets"][1]["id"] = json!("flute");
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/presets/1/id");
}

#[test]
fn dangling_default_preset_is_rejected() {
    let mut manifest = sf2();
    manifest["default_preset"] = json!("flute_missing");
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/default_preset");
}

#[test]
fn dangling_role_default_is_rejected() {
    let mut manifest = sf2();
    manifest["role_defaults"]["melody"] = json!("flute_missing");
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/role_defaults/melody");
}

#[test]
fn role_default_path_escapes_json_pointer_tokens() {
    let mut manifest = sf2();
    manifest["role_defaults"] = json!({ "a/b": "ghost" });
    let report = validate_sound_source(&manifest);
    assert_error(&report, "E_FORMAT_UNSUPPORTED");
    assert!(
        report.errors.iter().any(
            |issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "/role_defaults/a~1b"
        ),
        "expected an escaped pointer, got {:?}",
        report.errors
    );
}

#[test]
fn nested_missing_required_fields_point_at_the_missing_field() {
    let mut preset_without_name = sf2();
    preset_without_name["presets"][0]
        .as_object_mut()
        .expect("preset is an object")
        .remove("name");
    assert_error_at(
        &preset_without_name,
        "E_FORMAT_UNSUPPORTED",
        "/presets/0/name",
    );

    let mut without_channels = sf2();
    without_channels["capabilities"]
        .as_object_mut()
        .expect("capabilities is an object")
        .remove("channels");
    assert_error_at(
        &without_channels,
        "E_FORMAT_UNSUPPORTED",
        "/capabilities/channels",
    );

    let mut without_license_name = sf2();
    without_license_name["license"] = json!({});
    assert_error_at(
        &without_license_name,
        "E_FORMAT_UNSUPPORTED",
        "/license/name",
    );
}

#[test]
fn malformed_license_is_rejected_by_validation() {
    for license in [json!({}), json!("CC0"), json!({ "name": "" })] {
        let mut manifest = sf2();
        manifest["license"] = license.clone();
        manifest["commercial_use"] = json!("allowed");
        let report = validate_sound_source(&manifest);
        assert!(!report.valid, "license {license} must be invalid");
        assert_error(&report, "E_FORMAT_UNSUPPORTED");
    }
}

#[test]
fn every_unknown_field_is_reported() {
    let mut manifest = sf2();
    manifest["colour"] = json!("blue");
    manifest["size"] = json!(3);
    manifest["capabilities"]["latency"] = json!(5);
    let report = validate_sound_source(&manifest);
    assert_error(&report, "E_FORMAT_UNSUPPORTED");
    for path in ["/colour", "/size", "/capabilities/latency"] {
        assert!(
            report
                .errors
                .iter()
                .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == path),
            "expected an issue at {path}, got {:?}",
            report.errors
        );
    }
}

#[test]
fn non_object_input_does_not_panic() {
    for value in [json!([]), json!("sf2"), json!(null), json!(3)] {
        let report = validate_sound_source(&value);
        assert!(!report.valid);
        assert!(!report.errors.is_empty());
    }
}

#[test]
fn issues_carry_actionable_hints() {
    let mut manifest = sf2();
    manifest["type"] = json!("mp3");
    let report = validate_sound_source(&manifest);
    assert!(report
        .errors
        .iter()
        .all(|issue| issue.hint.is_some() && !issue.message.is_empty()));
}

fn demo_project() -> Project {
    serde_json::from_str(include_str!("fixtures/demo.json"))
        .expect("demo fixture is a valid project")
}

fn sf2_demo_project() -> Project {
    let mut project = demo_project();
    for (track, preset) in
        project
            .tracks
            .iter_mut()
            .zip(["flute", "string_ensemble", "acoustic_bass"])
    {
        track.instrument_ref.source_id = "sf2_gm_basic".to_owned();
        track.instrument_ref.preset = preset.to_owned();
    }
    project
}

#[test]
fn fixtures_enter_the_index_and_resolve_to_presets() {
    let (index, issues) = SoundSourceIndex::from_manifests(&[sf2(), synth()]);
    assert!(issues.is_empty(), "unexpected issues: {issues:?}");

    let flute = index
        .resolve("sf2_gm_basic", "flute")
        .expect("flute resolves");
    assert_eq!(flute.source_id, "sf2_gm_basic");
    assert_eq!(flute.preset, "flute");
    assert_eq!(flute.preset_name, "Flute");
    assert_eq!(flute.program, Some(73));
    assert_eq!(flute.bank, Some(0));
    assert_eq!(flute.license_name, "CC0 1.0 (placeholder)");
    assert_eq!(flute.commercial_use, "unknown");

    let bass = index
        .resolve("sf2_gm_basic", "acoustic_bass")
        .expect("acoustic_bass resolves");
    assert_eq!((bass.program, bass.bank), (Some(32), Some(0)));

    let lead = index
        .resolve("synth_8bit", "square_lead")
        .expect("square_lead resolves");
    assert_eq!(lead.preset_name, "Square Lead");
    assert_eq!((lead.program, lead.bank), (None, None));
    assert_eq!(lead.license_name, "Project license (TBD)");
    assert_eq!(lead.commercial_use, "allowed");
}

#[test]
fn resolve_reports_missing_source_and_missing_preset() {
    let (index, _) = SoundSourceIndex::from_manifests(&[sf2()]);

    let missing_source = index.resolve("ghost_source", "flute").unwrap_err();
    assert_eq!(missing_source.code, "E_SOURCE_NOT_FOUND");
    assert_eq!(missing_source.path, "");
    assert!(missing_source.message.contains("ghost_source"));
    assert!(missing_source.hint.is_some());

    let missing_preset = index.resolve("sf2_gm_basic", "ghost_preset").unwrap_err();
    assert_eq!(missing_preset.code, "E_PRESET_NOT_FOUND");
    assert_eq!(missing_preset.path, "");
    assert!(missing_preset.message.contains("sf2_gm_basic"));
    assert!(missing_preset.message.contains("ghost_preset"));
    assert!(missing_preset.hint.is_some());

    // Failed lookups do not mutate the index.
    assert!(index.resolve("sf2_gm_basic", "flute").is_ok());
}

#[test]
fn invalid_manifest_is_not_indexed_and_is_reported() {
    let (index, issues) = SoundSourceIndex::from_manifests(&[without(sf2(), "license")]);
    assert!(
        issues
            .iter()
            .any(|issue| issue.code == "E_LICENSE_MISSING" && issue.path == "/license"),
        "got {issues:?}"
    );
    let error = index.resolve("sf2_gm_basic", "flute").unwrap_err();
    assert_eq!(error.code, "E_SOURCE_NOT_FOUND");
}

#[test]
fn duplicate_source_id_keeps_the_first_and_reports_once() {
    let mut duplicate = synth();
    duplicate["id"] = json!("sf2_gm_basic");
    let (index, issues) = SoundSourceIndex::from_manifests(&[sf2(), duplicate]);
    assert_eq!(issues.len(), 1, "got {issues:?}");
    assert_eq!(issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert_eq!(issues[0].path, "/id");
    assert!(issues[0].message.contains("sf2_gm_basic"));

    // The kept manifest is the first one: sf2 presets resolve, synth presets do not.
    assert!(index.resolve("sf2_gm_basic", "flute").is_ok());
    assert!(index.resolve("sf2_gm_basic", "square_lead").is_err());
}

#[test]
fn demo_project_tracks_resolve_without_warnings() {
    let warnings = unresolved_instrument_warnings(&demo_project(), &builtin_sound_sources());
    assert!(warnings.is_empty(), "got {warnings:?}");
}

#[test]
fn empty_index_warns_once_per_track_in_order() {
    let (index, _) = SoundSourceIndex::from_manifests(&[]);
    let warnings = unresolved_instrument_warnings(&demo_project(), &index);
    assert_eq!(warnings.len(), 3, "got {warnings:?}");
    for (i, warning) in warnings.iter().enumerate() {
        assert_eq!(warning.code, "W_INSTRUMENT_UNRESOLVED");
        assert_eq!(warning.path, format!("/tracks/{i}/instrument_ref"));
        assert!(warning.message.contains("synth_8bit"));
        assert!(warning.hint.is_some());
    }

    let sf2_warnings = unresolved_instrument_warnings(&sf2_demo_project(), &index);
    assert_eq!(sf2_warnings.len(), 3, "got {sf2_warnings:?}");
    for warning in &sf2_warnings {
        assert_eq!(warning.code, "W_INSTRUMENT_UNRESOLVED");
        assert!(warning.message.contains("sf2_gm_basic"));
    }
}

#[test]
fn broken_preset_warns_only_for_that_track() {
    let index = builtin_sound_sources();
    let mut project = demo_project();
    project.tracks[1].instrument_ref.preset = "ghost_preset".to_owned();
    let warnings = unresolved_instrument_warnings(&project, &index);
    assert_eq!(warnings.len(), 1, "got {warnings:?}");
    assert_eq!(warnings[0].code, "W_INSTRUMENT_UNRESOLVED");
    assert_eq!(warnings[0].path, "/tracks/1/instrument_ref");
    assert!(warnings[0].message.contains("ghost_preset"));
}

#[test]
fn index_handles_non_object_and_empty_input() {
    let (index, issues) =
        SoundSourceIndex::from_manifests(&[json!([]), json!("sf2"), json!(null), json!(3)]);
    assert!(!issues.is_empty());
    assert!(index.resolve("sf2_gm_basic", "flute").is_err());

    let (empty, empty_issues) = SoundSourceIndex::from_manifests(&[]);
    assert!(empty_issues.is_empty());
    assert!(empty.resolve("sf2_gm_basic", "flute").is_err());
}

fn demo_value() -> Value {
    serde_json::from_str(include_str!("fixtures/demo.json")).expect("demo fixture is valid JSON")
}

fn sf2_demo_value() -> Value {
    let mut value = demo_value();
    for (i, preset) in ["flute", "string_ensemble", "acoustic_bass"]
        .iter()
        .enumerate()
    {
        value["tracks"][i]["instrument_ref"] =
            json!({ "source_id": "sf2_gm_basic", "preset": preset });
    }
    value
}

#[test]
fn builtin_manifest_is_valid() {
    let manifest: Value =
        serde_json::from_str(BUILTIN_SYNTH_MANIFEST).expect("built-in manifest is valid JSON");
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);
}

#[test]
fn builtin_index_resolves_its_presets() {
    let index = builtin_sound_sources();
    for preset in ["square_lead", "triangle_bass", "noise_perc"] {
        assert!(
            index.resolve("synth_8bit", preset).is_ok(),
            "preset {preset} should resolve"
        );
    }
    assert!(index.resolve("synth_8bit", "ghost_preset").is_err());
}

#[test]
fn validate_project_with_builtin_sources_resolves_demo_sources() {
    let index = builtin_sound_sources();
    let report = validate_project_with_sources(&demo_value(), &index);

    // Instrument resolution only adds warnings; validity and errors are unaffected.
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED"),
        "got {:?}",
        report.warnings
    );
}

#[test]
fn validate_project_with_builtin_sources_warns_for_uninstalled_sf2_sources() {
    let index = builtin_sound_sources();
    let report = validate_project_with_sources(&sf2_demo_value(), &index);

    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());

    let unresolved: Vec<&ValidationIssue> = report
        .warnings
        .iter()
        .filter(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED")
        .collect();
    assert_eq!(unresolved.len(), 3, "got {:?}", report.warnings);
    for (i, warning) in unresolved.iter().enumerate() {
        assert_eq!(warning.path, format!("/tracks/{i}/instrument_ref"));
        assert!(warning.message.contains("sf2_gm_basic"));
        assert!(warning.hint.is_some());
    }
}

#[test]
fn validate_project_with_sources_keeps_existing_warnings() {
    let mut value = sf2_demo_value();
    value["tracks"][0]["notes"] = json!([]);
    let base = validate_document(&value);
    assert!(
        base.warnings.iter().any(|w| w.code == "W_EMPTY_TRACK"),
        "got {:?}",
        base.warnings
    );

    let report = validate_project_with_sources(&value, &builtin_sound_sources());
    assert!(
        report.warnings.starts_with(&base.warnings),
        "document warnings must be preserved in order, got {:?}",
        report.warnings
    );
    assert_eq!(
        report
            .warnings
            .iter()
            .filter(|w| w.code == "W_INSTRUMENT_UNRESOLVED")
            .count(),
        3
    );
}

#[test]
fn validate_project_with_builtin_sources_resolves_synth_assignments() {
    let mut value = demo_value();
    for (i, preset) in ["square_lead", "triangle_bass", "noise_perc"]
        .iter()
        .enumerate()
    {
        value["tracks"][i]["instrument_ref"] =
            json!({ "source_id": "synth_8bit", "preset": preset });
    }

    let report = validate_project_with_sources(&value, &builtin_sound_sources());
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(
        !report
            .warnings
            .iter()
            .any(|w| w.code == "W_INSTRUMENT_UNRESOLVED"),
        "got {:?}",
        report.warnings
    );
}

#[test]
fn validate_project_with_sources_does_not_panic_on_non_documents() {
    let index = builtin_sound_sources();
    for value in [json!([]), json!("demo"), json!(null), json!(3)] {
        let report = validate_project_with_sources(&value, &index);
        assert!(!report.valid);
        assert!(
            !report
                .warnings
                .iter()
                .any(|w| w.code == "W_INSTRUMENT_UNRESOLVED"),
            "unexpected warning for {value}: {:?}",
            report.warnings
        );
    }
}

fn write_source(dir: &Path, name: &str, manifest: &Value) {
    let text = serde_json::to_string_pretty(manifest).expect("manifest serializes");
    std::fs::write(dir.join(name), text).expect("write manifest");
}

#[test]
fn from_directory_loads_valid_sources_and_ignores_the_rest() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path();

    // Created in reverse name order; the loader must not depend on read_dir order.
    write_source(path, "z-synth.source.json", &synth());
    write_source(path, "a-sf2.source.json", &sf2());
    // Non-`.source.json` files are ignored silently.
    std::fs::write(path.join("readme.txt"), "hello").expect("write text");
    std::fs::write(path.join("notes.json"), "{\"x\":1}").expect("write json");
    // A subdirectory holding a valid manifest is ignored (no recursion).
    std::fs::create_dir(path.join("nested")).expect("create dir");
    write_source(&path.join("nested"), "inner.source.json", &sf2());
    // A broken JSON file reports once.
    std::fs::write(path.join("broken.source.json"), "{ not json").expect("write broken");
    // An invalid manifest reports once.
    write_source(
        path,
        "invalid.source.json",
        &json!({ "id": "broken_manifest" }),
    );

    let (index, issues) = SoundSourceIndex::from_directory(path);

    assert!(index.resolve("sf2_gm_basic", "flute").is_ok());
    assert!(index.resolve("synth_8bit", "square_lead").is_ok());

    // Exactly the bad JSON and the invalid manifest; non-matching files and the
    // subdirectory add nothing, and the nested sf2 is not read as a duplicate.
    assert_eq!(issues.len(), 2, "got {issues:?}");
    assert!(issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"
            && issue.message.contains("broken.source.json")));
    assert!(issues
        .iter()
        .any(|issue| issue.message.contains("invalid.source.json")));
    // File names only; no absolute path leaks into the messages.
    let dir_text = path.to_string_lossy().into_owned();
    for issue in &issues {
        assert!(!issue.message.contains(&dir_text), "leaked path: {issue:?}");
    }
}

#[test]
fn from_directory_handles_missing_and_unreadable_paths() {
    let dir = tempfile::tempdir().expect("temp dir");

    // Missing directory is the normal first-run state: empty index, no issues.
    let (index, issues) = SoundSourceIndex::from_directory(&dir.path().join("does_not_exist"));
    assert!(issues.is_empty(), "got {issues:?}");
    assert!(index.resolve("synth_8bit", "square_lead").is_err());

    // Pointing at a regular file makes read_dir fail; one E_LOAD_FAILED, no panic.
    let file = dir.path().join("not_a_dir");
    std::fs::write(&file, "x").expect("write file");
    let (index, issues) = SoundSourceIndex::from_directory(&file);
    assert_eq!(issues.len(), 1, "got {issues:?}");
    assert_eq!(issues[0].code, "E_LOAD_FAILED");
    assert!(index.resolve("synth_8bit", "square_lead").is_err());
}

#[test]
fn from_directory_keeps_first_duplicate_and_names_the_later_file() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path();

    write_source(path, "a.source.json", &synth());

    // Same id, different preset: proves the first (a) manifest was kept.
    let mut later = synth();
    later["presets"] = json!([{ "id": "other_lead", "name": "Other Lead" }]);
    later["default_preset"] = json!("other_lead");
    later["role_defaults"] = json!({ "melody": "other_lead" });
    write_source(path, "b.source.json", &later);

    let (index, issues) = SoundSourceIndex::from_directory(path);
    assert_eq!(issues.len(), 1, "got {issues:?}");
    assert_eq!(issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(
        issues[0].message.contains("b.source.json"),
        "got {:?}",
        issues[0].message
    );

    assert!(index.resolve("synth_8bit", "square_lead").is_ok());
    assert!(index.resolve("synth_8bit", "other_lead").is_err());
}

#[test]
fn resolve_playable_gates_on_available_provider_types() {
    let (index, issues) = SoundSourceIndex::from_manifests(&[sf2(), synth()]);
    assert!(issues.is_empty(), "got {issues:?}");

    assert!(index
        .resolve_playable("synth_8bit", "square_lead", &["synth"])
        .is_ok());

    let sf2_error = index
        .resolve_playable("sf2_gm_basic", "flute", &["synth"])
        .unwrap_err();
    assert_eq!(sf2_error.code, "E_LOAD_FAILED");
    assert!(
        sf2_error.message.contains("sf2"),
        "got {:?}",
        sf2_error.message
    );
    assert!(sf2_error.hint.is_some());

    let none = index
        .resolve_playable("synth_8bit", "square_lead", &[])
        .unwrap_err();
    assert_eq!(none.code, "E_LOAD_FAILED");

    let missing_source = index
        .resolve_playable("ghost_source", "flute", &["synth"])
        .unwrap_err();
    assert_eq!(missing_source.code, "E_SOURCE_NOT_FOUND");

    let missing_preset = index
        .resolve_playable("synth_8bit", "ghost_preset", &["synth"])
        .unwrap_err();
    assert_eq!(missing_preset.code, "E_PRESET_NOT_FOUND");
}

#[test]
fn provider_aware_warnings_gate_unavailable_types() {
    let builtin = builtin_sound_sources();

    // Default demo tracks use synth_8bit, which resolves when the synth provider is available.
    let project = demo_project();
    assert!(
        unresolved_instrument_warnings_with_providers(&project, &builtin, &["synth"]).is_empty()
    );
    let gated = unresolved_instrument_warnings_with_providers(&project, &builtin, &[]);
    assert_eq!(gated.len(), 3, "got {gated:?}");
    for (i, warning) in gated.iter().enumerate() {
        assert_eq!(warning.code, "W_INSTRUMENT_UNRESOLVED");
        assert_eq!(warning.path, format!("/tracks/{i}/instrument_ref"));
    }

    // SF2 demo tracks use sf2_gm_basic, which the builtin index does not contain.
    let sf2_project = sf2_demo_project();
    let warnings =
        unresolved_instrument_warnings_with_providers(&sf2_project, &builtin, &["synth"]);
    assert_eq!(warnings.len(), 3, "got {warnings:?}");
    for (i, warning) in warnings.iter().enumerate() {
        assert_eq!(warning.code, "W_INSTRUMENT_UNRESOLVED");
        assert_eq!(warning.path, format!("/tracks/{i}/instrument_ref"));
    }

    // Adding the sf2 provider does not help: the builtin index has no sf2 source.
    let still =
        unresolved_instrument_warnings_with_providers(&sf2_project, &builtin, &["sf2", "synth"]);
    assert_eq!(still.len(), 3, "got {still:?}");

    // With an sf2 source present and its provider available, sf2 resolves.
    let dir = tempfile::tempdir().expect("temp dir");
    write_source(dir.path(), "sf2.source.json", &sf2());
    let (dir_index, dir_issues) = SoundSourceIndex::from_directory(dir.path());
    assert!(dir_issues.is_empty(), "got {dir_issues:?}");
    let resolved =
        unresolved_instrument_warnings_with_providers(&sf2_project, &dir_index, &["sf2", "synth"]);
    assert!(resolved.is_empty(), "got {resolved:?}");
}

#[test]
fn validate_project_with_available_sources_only_gates_provider_types() {
    let demo = sf2_demo_value();
    let builtin = builtin_sound_sources();

    let report = validate_project_with_available_sources(&demo, &builtin, &["synth"]);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    let unresolved = report
        .warnings
        .iter()
        .filter(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED")
        .count();
    assert_eq!(unresolved, 3, "got {:?}", report.warnings);

    // With an sf2 source and the sf2 provider available, the warnings disappear.
    let dir = tempfile::tempdir().expect("temp dir");
    write_source(dir.path(), "sf2.source.json", &sf2());
    let (index, _) = SoundSourceIndex::from_directory(dir.path());
    let report = validate_project_with_available_sources(&demo, &index, &["sf2", "synth"]);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED"),
        "got {:?}",
        report.warnings
    );

    // The default demo resolves with the builtin synth index and the synth provider.
    let default_demo = demo_value();
    let report = validate_project_with_available_sources(&default_demo, &builtin, &["synth"]);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(
        !report
            .warnings
            .iter()
            .any(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED"),
        "got {:?}",
        report.warnings
    );

    // Without the synth provider the same tracks are gated.
    let report = validate_project_with_available_sources(&default_demo, &builtin, &[]);
    let unresolved = report
        .warnings
        .iter()
        .filter(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED")
        .count();
    assert_eq!(unresolved, 3, "got {:?}", report.warnings);
}

#[test]
fn provider_gate_is_isolated_from_source_presence() {
    // A single-track demo referencing an sf2 source + a valid preset.
    let mut value = sf2_demo_value();
    let first_track = value["tracks"][0].clone();
    value["tracks"] = json!([first_track]);
    let project: Project = serde_json::from_value(value.clone()).expect("valid project");

    // The sf2 source exists in the index and resolves its preset...
    let dir = tempfile::tempdir().expect("temp dir");
    write_source(dir.path(), "sf2.source.json", &sf2());
    let (index, issues) = SoundSourceIndex::from_directory(dir.path());
    assert!(issues.is_empty(), "got {issues:?}");

    // ...so the provider-agnostic path reports nothing...
    assert!(unresolved_instrument_warnings(&project, &index).is_empty());

    // ...but the sf2 provider is unavailable, so the provider-aware path warns once.
    let warnings = unresolved_instrument_warnings_with_providers(&project, &index, &["synth"]);
    assert_eq!(warnings.len(), 1, "got {warnings:?}");
    assert_eq!(warnings[0].code, "W_INSTRUMENT_UNRESOLVED");
    assert_eq!(warnings[0].path, "/tracks/0/instrument_ref");

    // Same split at the document level: ignoring `available_types` must break these.
    let gated = validate_project_with_available_sources(&value, &index, &["synth"]);
    assert!(gated.valid, "errors: {:?}", gated.errors);
    assert!(gated
        .warnings
        .iter()
        .any(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED"));

    let ungated = validate_project_with_sources(&value, &index);
    assert!(!ungated
        .warnings
        .iter()
        .any(|warning| warning.code == "W_INSTRUMENT_UNRESOLVED"));
}

#[test]
fn from_directory_reports_the_primary_validation_code() {
    // Valid shape, only the license is missing → E_LICENSE_MISSING, not a format error.
    let dir = tempfile::tempdir().expect("temp dir");
    write_source(
        dir.path(),
        "no-license.source.json",
        &without(sf2(), "license"),
    );

    let (index, issues) = SoundSourceIndex::from_directory(dir.path());
    assert_eq!(issues.len(), 1, "got {issues:?}");
    assert_eq!(issues[0].code, "E_LICENSE_MISSING");
    assert!(issues[0].message.contains("no-license.source.json"));
    assert!(index.resolve("sf2_gm_basic", "flute").is_err());
}

#[test]
fn from_directory_empty_directory_yields_empty_index() {
    let dir = tempfile::tempdir().expect("temp dir");
    let (index, issues) = SoundSourceIndex::from_directory(dir.path());
    assert!(issues.is_empty(), "got {issues:?}");
    assert!(index.resolve("synth_8bit", "square_lead").is_err());
}

#[test]
fn app_sound_sources_merges_directory_after_builtins() {
    let dir = tempfile::tempdir().expect("temp dir");
    write_source(dir.path(), "sf2.source.json", &sf2());

    let (index, issues) = app_sound_sources(Some(dir.path()));
    assert!(issues.is_empty(), "got {issues:?}");
    assert!(index.resolve("sf2_gm_basic", "flute").is_ok());
    assert!(index.resolve("synth_8bit", "square_lead").is_ok());

    // Summaries are id-sorted and expose only the UI fields.
    let summaries = index.summaries();
    let ids: Vec<&str> = summaries
        .iter()
        .map(|summary| summary.id.as_str())
        .collect();
    assert_eq!(ids, ["sf2_gm_basic", "synth_8bit"]);

    let sf2_summary = summaries
        .iter()
        .find(|summary| summary.id == "sf2_gm_basic")
        .expect("directory sf2 source is summarized");
    assert_eq!(sf2_summary.version, "1.0.0");
    assert!(!sf2_summary.builtin);
    assert_eq!(sf2_summary.license_name, "CC0 1.0 (placeholder)");
    assert_eq!(
        sf2_summary.license_url,
        "https://creativecommons.org/publicdomain/zero/1.0/"
    );
    assert_eq!(
        sf2_summary.license_attribution,
        "Placeholder entry; verify before shipping"
    );
    assert_eq!(sf2_summary.tags, Vec::<String>::new());
    assert_eq!(sf2_summary.import_group, "");
    assert_eq!(sf2_summary.default_preset, "flute");
    assert_eq!(sf2_summary.presets[0].id, "acoustic_bass");
    assert_eq!(sf2_summary.presets[0].tags, ["bass"]);
    assert_eq!(sf2_summary.presets[1].id, "flute");
    assert_eq!(sf2_summary.presets[1].tags, ["melody"]);
    assert_eq!(sf2_summary.presets[2].id, "string_ensemble");
    assert_eq!(sf2_summary.presets[2].tags, ["pad"]);

    let synth = summaries
        .iter()
        .find(|summary| summary.id == "synth_8bit")
        .expect("built-in synth is summarized");
    assert_eq!(synth.name, "Built-in 8-bit Synth");
    assert_eq!(synth.version, "0.1.0");
    assert!(synth.builtin);
    assert_eq!(synth.source_type, "synth");
    assert_eq!(synth.license_name, "Project license (TBD)");
    assert_eq!(synth.license_url, "");
    assert_eq!(synth.license_attribution, "");
    assert_eq!(synth.commercial_use, "allowed");
    assert_eq!(
        synth.tags,
        ["8-bit", "chiptune", "synth", "retro", "electronic"]
    );
    assert_eq!(synth.import_group, "");
    assert_eq!(synth.default_preset, "square_lead");
    let preset_ids: Vec<&str> = synth
        .presets
        .iter()
        .map(|preset| preset.id.as_str())
        .collect();
    assert_eq!(preset_ids, ["noise_perc", "square_lead", "triangle_bass"]);
    assert_eq!(synth.presets[0].tags, ["percussion"]);
    assert_eq!(synth.presets[1].tags, ["lead"]);
    assert_eq!(synth.presets[2].tags, ["bass"]);

    // Serialized summary carries no manifest content beyond the allowed fields.
    let json = serde_json::to_value(&summaries).expect("summaries serialize");
    let synth_json = &json[1];
    for field in [
        "id",
        "name",
        "version",
        "builtin",
        "type",
        "license_name",
        "license_url",
        "license_attribution",
        "commercial_use",
        "tags",
        "import_group",
        "default_preset",
        "presets",
    ] {
        assert!(
            synth_json.get(field).is_some(),
            "missing {field}: {synth_json}"
        );
    }
    assert_eq!(synth_json["version"], json!("0.1.0"));
    assert_eq!(synth_json["builtin"], json!(true));
    assert_eq!(synth_json["license_name"], json!("Project license (TBD)"));
    assert_eq!(synth_json["license_url"], json!(""));
    assert_eq!(synth_json["license_attribution"], json!(""));
    assert_eq!(json[0]["license_name"], json!("CC0 1.0 (placeholder)"));
    assert_eq!(
        json[0]["license_url"],
        json!("https://creativecommons.org/publicdomain/zero/1.0/")
    );
    assert_eq!(
        json[0]["license_attribution"],
        json!("Placeholder entry; verify before shipping")
    );
    assert_eq!(
        synth_json["tags"],
        json!(["8-bit", "chiptune", "synth", "retro", "electronic"])
    );
    assert_eq!(synth_json["import_group"], json!(""));
    assert_eq!(synth_json["default_preset"], json!("square_lead"));
    assert_eq!(synth_json["presets"][1]["tags"], json!(["lead"]));
    assert_eq!(json[0]["builtin"], json!(false));
    assert_eq!(json[0]["tags"], json!([]));
    assert_eq!(json[0]["import_group"], json!(""));
    assert_eq!(json[0]["default_preset"], json!("flute"));
    assert!(synth_json.get("path").is_none());
    assert!(synth_json.get("license").is_none());
}

#[test]
fn app_sound_sources_keeps_builtin_on_duplicate_id() {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut duplicate = synth();
    duplicate["presets"] = json!([{ "id": "other_lead", "name": "Other Lead" }]);
    duplicate["default_preset"] = json!("other_lead");
    duplicate["role_defaults"] = json!({ "melody": "other_lead" });
    write_source(dir.path(), "dup.source.json", &duplicate);

    let (index, issues) = app_sound_sources(Some(dir.path()));
    assert_eq!(issues.len(), 1, "got {issues:?}");
    assert_eq!(issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(issues[0].message.contains("synth_8bit"));
    assert!(issues[0].message.contains("dup.source.json"));

    // The built-in manifest is kept: its preset resolves, the directory one does not.
    assert!(index.resolve("synth_8bit", "square_lead").is_ok());
    assert!(index.resolve("synth_8bit", "other_lead").is_err());
    assert_eq!(
        index
            .summaries()
            .iter()
            .filter(|summary| summary.id == "synth_8bit")
            .count(),
        1
    );
}

#[test]
fn app_sound_sources_missing_or_none_directory_keeps_only_builtins() {
    let dir = tempfile::tempdir().expect("temp dir");

    let (missing, missing_issues) = app_sound_sources(Some(&dir.path().join("does_not_exist")));
    assert!(missing_issues.is_empty(), "got {missing_issues:?}");
    assert_eq!(missing.summaries().len(), 1);
    assert!(missing.resolve("synth_8bit", "square_lead").is_ok());

    let (none, none_issues) = app_sound_sources(None);
    assert!(none_issues.is_empty(), "got {none_issues:?}");
    assert_eq!(none.summaries().len(), 1);
    assert!(none.resolve("synth_8bit", "square_lead").is_ok());
}

#[test]
fn app_sound_sources_reports_bad_directory_files_and_keeps_builtins() {
    let dir = tempfile::tempdir().expect("temp dir");
    std::fs::write(dir.path().join("broken.source.json"), "{ not json").expect("write broken");

    let (index, issues) = app_sound_sources(Some(dir.path()));
    assert_eq!(issues.len(), 1, "got {issues:?}");
    assert_eq!(issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(issues[0].message.contains("broken.source.json"));
    assert!(index.resolve("synth_8bit", "square_lead").is_ok());
}

#[test]
fn top_level_tags_missing_empty_and_canonical_are_valid() {
    let base = sf2();
    assert!(validate_sound_source(&base).valid);

    let mut manifest = sf2();
    manifest["tags"] = json!([]);
    assert!(validate_sound_source(&manifest).valid);

    manifest["tags"] = json!(["piano", "warm", "8-bit", "lo-fi", "Ä"]);
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);

    // Exactly 40 Unicode characters is allowed per tag.
    manifest["tags"] = json!(["é".repeat(40), "a".repeat(40)]);
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);
}

#[test]
fn top_level_tags_reject_whitespace_and_case_insensitive_duplicates() {
    let cases = [
        (json!([" lead"]), "/tags/0"),
        (json!(["lead "]), "/tags/0"),
        (json!(["\tlead"]), "/tags/0"),
        (json!(["   "]), "/tags/0"),
        (json!(["Lead", "lead"]), "/tags/1"),
        (json!(["a", "b", "A"]), "/tags/2"),
        (json!(["Ä", "ä"]), "/tags/1"),
    ];
    for (tags, path) in cases {
        let mut manifest = sf2();
        manifest["tags"] = tags.clone();
        assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", path);
    }
}

#[test]
fn top_level_tags_enforce_schema_limits_and_types() {
    let mut manifest = sf2();
    manifest["tags"] = json!(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]);
    let report = validate_sound_source(&manifest);
    assert_error(&report, "E_FORMAT_UNSUPPORTED");
    assert!(
        report
            .errors
            .iter()
            .any(|issue| issue.path.starts_with("/tags")),
        "got {:?}",
        report.errors
    );

    let mut manifest = sf2();
    manifest["tags"] = json!(["a".repeat(41)]);
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/tags/0");

    let mut manifest = sf2();
    manifest["tags"] = json!(["é".repeat(41)]);
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/tags/0");

    let mut manifest = sf2();
    manifest["tags"] = json!(["ok", 3]);
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/tags/1");

    let mut manifest = sf2();
    manifest["tags"] = json!("piano");
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/tags");

    // Empty tag string is rejected by the schema.
    let mut manifest = sf2();
    manifest["tags"] = json!([""]);
    assert_error_at(&manifest, "E_FORMAT_UNSUPPORTED", "/tags/0");
}

#[test]
fn preset_level_tags_keep_their_existing_behavior() {
    let mut manifest = sf2();
    manifest["presets"][0]["tags"] = json!(["  lead  ", "Lead", "lead"]);
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);
}

#[test]
fn top_level_import_group_is_optional_and_valid_when_canonical() {
    // Old manifests without `import_group` stay valid.
    assert!(validate_sound_source(&sf2()).valid);

    for group in ["Piano Pack", "a", &"é".repeat(120)] {
        let mut manifest = sf2();
        manifest["import_group"] = json!(group);
        let report = validate_sound_source(&manifest);
        assert!(report.valid, "errors: {:?}", report.errors);
    }
}

#[test]
fn top_level_import_group_rejects_shape_length_and_whitespace() {
    let cases: [(&str, Value); 7] = [
        ("non-string", json!(42)),
        ("null", json!(Value::Null)),
        ("empty", json!("")),
        ("too long", json!("a".repeat(121))),
        ("too long unicode", json!("é".repeat(121))),
        ("leading whitespace", json!(" Pack")),
        ("trailing whitespace", json!("Pack ")),
    ];
    for (label, value) in cases {
        let mut manifest = sf2();
        manifest["import_group"] = value;
        let original = manifest.clone();
        let report = validate_sound_source(&manifest);
        assert!(!report.valid, "{label}: expected invalid");
        assert!(
            report
                .errors
                .iter()
                .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "/import_group"),
            "{label}: got {:?}",
            report.errors
        );
        // Validation never repairs the input.
        assert_eq!(manifest, original);
    }

    let mut whitespace_only = sf2();
    whitespace_only["import_group"] = json!("   ");
    assert_error_at(&whitespace_only, "E_FORMAT_UNSUPPORTED", "/import_group");
}

#[test]
fn summaries_fall_back_when_tags_default_preset_or_preset_tags_are_missing() {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut manifest = sf2();
    manifest
        .as_object_mut()
        .expect("manifest object")
        .remove("default_preset");
    for preset in manifest["presets"].as_array_mut().expect("presets array") {
        preset
            .as_object_mut()
            .expect("preset object")
            .remove("tags");
    }
    write_source(dir.path(), "bare.source.json", &manifest);

    let (index, issues) = SoundSourceIndex::from_directory(dir.path());
    assert!(issues.is_empty(), "got {issues:?}");
    let summaries = index.summaries();
    let summary = summaries
        .iter()
        .find(|summary| summary.id == "sf2_gm_basic")
        .expect("source summarized");
    assert_eq!(summary.tags, Vec::<String>::new());
    assert_eq!(summary.default_preset, "");
    assert!(summary.presets.iter().all(|preset| preset.tags.is_empty()));
    // Preset ordering stays id-sorted even when default_preset is missing.
    let preset_ids: Vec<&str> = summary
        .presets
        .iter()
        .map(|preset| preset.id.as_str())
        .collect();
    assert_eq!(preset_ids, ["acoustic_bass", "flute", "string_ensemble"]);
}

#[test]
fn summaries_expose_manifest_top_level_tags_in_manifest_order() {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut manifest = sf2();
    manifest["tags"] = json!(["orchestral", "warm", "8-bit"]);
    manifest["import_group"] = json!("GeneralUser Pack");
    write_source(dir.path(), "tagged.source.json", &manifest);

    let (index, issues) = SoundSourceIndex::from_directory(dir.path());
    assert!(issues.is_empty(), "got {issues:?}");
    let summaries = index.summaries();
    let summary = summaries
        .iter()
        .find(|summary| summary.id == "sf2_gm_basic")
        .expect("source summarized");
    assert_eq!(summary.tags, ["orchestral", "warm", "8-bit"]);
    assert_eq!(summary.import_group, "GeneralUser Pack");
    assert_eq!(summary.default_preset, "flute");
}

#[test]
fn summaries_fall_back_when_license_url_and_attribution_are_missing() {
    let dir = tempfile::tempdir().expect("temp dir");
    let mut manifest = sf2();
    manifest["license"] = json!({ "name": "Unknown" });
    write_source(dir.path(), "bare-license.source.json", &manifest);

    let (index, issues) = SoundSourceIndex::from_directory(dir.path());
    assert!(issues.is_empty(), "got {issues:?}");
    let summaries = index.summaries();
    let summary = summaries
        .iter()
        .find(|summary| summary.id == "sf2_gm_basic")
        .expect("source summarized");
    assert_eq!(summary.license_name, "Unknown");
    assert_eq!(summary.license_url, "");
    assert_eq!(summary.license_attribution, "");
    assert_eq!(summary.commercial_use, "unknown");
}

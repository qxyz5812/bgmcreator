use music_core::{
    export_blocked_by_license, validate_sound_source, ValidationIssue, ValidationReport,
};
use serde_json::{json, Value};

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
fn contract_sf2_example_is_valid_but_blocks_export() {
    let report = validate_sound_source(&sf2());
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    // §8.1 declares commercial_use = unknown: preview yes, export no.
    assert!(export_blocked_by_license(&sf2()));
}

#[test]
fn contract_synth_example_is_valid_and_exportable() {
    let report = validate_sound_source(&synth());
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    assert!(!export_blocked_by_license(&synth()));
}

#[test]
fn missing_license_is_reported_as_license_missing() {
    assert_error_at(&without(sf2(), "license"), "E_LICENSE_MISSING", "/license");
    // An unusable license also blocks export.
    assert!(export_blocked_by_license(&without(sf2(), "license")));
}

#[test]
fn missing_commercial_use_is_reported_as_license_missing() {
    assert_error_at(
        &without(sf2(), "commercial_use"),
        "E_LICENSE_MISSING",
        "/commercial_use",
    );
    assert!(export_blocked_by_license(&without(sf2(), "commercial_use")));
}

#[test]
fn commercial_use_controls_export_only() {
    for value in ["unknown", "not_allowed"] {
        let mut manifest = sf2();
        manifest["commercial_use"] = json!(value);
        assert!(validate_sound_source(&manifest).valid);
        assert!(export_blocked_by_license(&manifest), "{value} must block");
    }

    let mut manifest = sf2();
    manifest["commercial_use"] = json!("allowed");
    assert!(validate_sound_source(&manifest).valid);
    assert!(!export_blocked_by_license(&manifest));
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
fn malformed_license_blocks_export() {
    for license in [json!({}), json!("CC0"), json!({ "name": "" })] {
        let mut manifest = sf2();
        manifest["license"] = license.clone();
        manifest["commercial_use"] = json!("allowed");
        assert!(
            export_blocked_by_license(&manifest),
            "license {license} must block export"
        );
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
        // Missing license info means export stays blocked.
        assert!(export_blocked_by_license(&value));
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

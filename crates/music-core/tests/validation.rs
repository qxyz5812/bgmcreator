use music_core::{
    validate_document, ProjectDocument, ValidationIssue, ValidationReport, SCHEMA_JSON,
};
use serde_json::{json, Value};

fn demo() -> Value {
    serde_json::from_str(include_str!("fixtures/demo.json")).expect("demo fixture is valid JSON")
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

#[test]
fn demo_project_is_valid() {
    let report = validate_document(&demo());
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(report.errors.is_empty());
    assert!(
        report.warnings.is_empty(),
        "warnings: {:?}",
        report.warnings
    );
}

#[test]
fn duplicate_track_id_is_rejected() {
    let mut document = demo();
    document["tracks"][1]["id"] = json!("t_lead");
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");
    assert_eq!(
        report
            .errors
            .iter()
            .find(|issue| issue.code == "E_DUPLICATE_ID")
            .map(|issue| issue.path.as_str()),
        Some("/tracks/1/id")
    );
}

#[test]
fn dangling_section_id_is_rejected() {
    let mut document = demo();
    document["harmony"]["chords"][0]["section_id"] = json!("sec_missing");
    let report = validate_document(&document);
    assert_error(&report, "E_REF");
    assert!(report
        .errors
        .iter()
        .any(|issue| { issue.code == "E_REF" && issue.path == "/harmony/chords/0/section_id" }));
}

#[test]
fn note_past_length_ticks_is_rejected() {
    let mut document = demo();
    document["tracks"][0]["notes"][0]["duration_ticks"] = json!(100_000);
    let report = validate_document(&document);
    assert_error(&report, "E_LENGTH");
}

#[test]
fn invalid_loop_is_rejected() {
    let mut document = demo();
    document["loop"] = json!({ "start_tick": 3840, "end_tick": 1920 });
    let report = validate_document(&document);
    assert_error(&report, "E_LOOP");
}

#[test]
fn overlapping_sections_are_rejected() {
    let mut document = demo();
    // Swap the two demo sections so they are out of order and overlap.
    document["sections"][0]["start_tick"] = json!(3840);
    document["sections"][0]["end_tick"] = json!(7680);
    document["sections"][1]["start_tick"] = json!(0);
    document["sections"][1]["end_tick"] = json!(3840);
    let report = validate_document(&document);
    assert_error(&report, "E_SECTION");
}

#[test]
fn unknown_top_level_field_is_rejected() {
    // v1.0 is the strict write/validation mode, so unknown fields are errors here.
    // Tolerant reading (`W_UNKNOWN_FIELD`) arrives with the first minor version bump.
    let mut document = demo();
    document["unexpected"] = json!(true);
    let report = validate_document(&document);
    assert_error(&report, "E_SHAPE");
    assert!(
        report
            .errors
            .iter()
            .any(|issue| issue.code == "E_SHAPE" && issue.path.is_empty()),
        "errors: {:?}",
        report.errors
    );
}

#[test]
fn adaptive_parameter_bounds_are_checked() {
    let mut document = demo();
    document["adaptive"] = json!({
        "parameters": [
            { "id": "p1", "name": "intensity", "min": 0, "max": 1, "default": 2 }
        ]
    });
    let report = validate_document(&document);
    assert_error(&report, "E_RANGE");

    let mut document = demo();
    document["adaptive"] = json!({
        "parameters": [
            { "id": "p1", "name": "intensity", "min": "low", "max": 1, "default": 0 }
        ]
    });
    let report = validate_document(&document);
    // A non-numeric bound is a shape problem; either code is acceptable per the task.
    assert!(
        has_code(&report.errors, "E_SHAPE") || has_code(&report.errors, "E_RANGE"),
        "errors: {:?}",
        report.errors
    );
    assert!(!report.valid);
}

#[test]
fn note_outside_track_range_only_warns() {
    let mut document = demo();
    document["tracks"][0]["notes"][0]["pitch"] = json!(100);
    let report = validate_document(&document);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(has_code(&report.warnings, "W_OUT_OF_RANGE"));
}

#[test]
fn invalid_datetime_is_rejected_by_schema_format() {
    let mut document = demo();
    document["updated_at"] = json!("not-a-timestamp");
    let report = validate_document(&document);
    assert_error(&report, "E_SHAPE");
}

#[test]
fn schema_version_mismatch_uses_its_own_code() {
    let mut document = demo();
    document["schema_version"] = json!("2.0");
    let report = validate_document(&document);
    assert_error(&report, "E_SCHEMA_VERSION");
}

#[test]
fn embedded_schema_is_draft_2020_12() {
    let schema: Value = serde_json::from_str(SCHEMA_JSON).expect("embedded schema is valid JSON");
    assert_eq!(
        schema["$schema"].as_str(),
        Some("https://json-schema.org/draft/2020-12/schema")
    );
    assert_eq!(schema["additionalProperties"], json!(false));
}

#[test]
fn document_round_trip_keeps_unknown_fields_and_provides_typed_view() {
    let mut value = demo();
    value["future_block"] = json!({ "kept": true });
    let document = ProjectDocument::from_value(value.clone());
    let pretty = document.to_pretty_string().expect("pretty print");
    assert!(pretty.contains("future_block"));

    let reparsed = ProjectDocument::parse(&pretty).expect("reparse");
    assert_eq!(reparsed.as_value(), &value);

    let project = document.project().expect("typed view");
    assert_eq!(project.title, "Village Theme (demo)");
    assert_eq!(project.tracks.len(), 3);
    assert_eq!(project.tempo, 96.0);
    assert_eq!(project.length_ticks, 7680);
}

// --- zero / invalid timing must never panic (bar_ticks division guard) ---

#[test]
fn zero_ppq_does_not_panic() {
    let mut document = demo();
    document["ppq"] = json!(0);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        validate_document(&document)
    }));
    let report = result.expect("validation must not panic");
    assert!(!report.valid);
}

#[test]
fn zero_numerator_does_not_panic() {
    let mut document = demo();
    document["time_signature"]["numerator"] = json!(0);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        validate_document(&document)
    }));
    let report = result.expect("validation must not panic");
    assert!(!report.valid);
}

#[test]
fn time_signature_without_whole_bar_ticks_is_reported() {
    let mut document = demo();
    // 480 * 4 * 4 / 7 is not a whole number of ticks.
    document["time_signature"]["denominator"] = json!(7);
    let report = validate_document(&document);
    assert_error(&report, "E_TIME_SIGNATURE");
}

// --- integral floats (schema `integer` accepts 7680.0) ---

#[test]
fn integral_float_ticks_still_run_length_checks() {
    let mut document = demo();
    document["length_ticks"] = json!(7680.0);
    document["tracks"][0]["notes"][0]["start_tick"] = json!(0.0);
    document["tracks"][0]["notes"][0]["duration_ticks"] = json!(100_000);
    let report = validate_document(&document);
    assert_error(&report, "E_LENGTH");

    let project = ProjectDocument::from_value(document)
        .project()
        .expect("typed view accepts integral floats");
    assert_eq!(project.length_ticks, 7680);
    assert_eq!(project.tracks[0].notes[0].start_tick, 0);
}

// --- bar alignment ---

#[test]
fn length_ticks_that_is_not_bar_aligned_is_rejected() {
    let mut document = demo();
    document["length_ticks"] = json!(7690);
    let report = validate_document(&document);
    assert_error(&report, "E_LENGTH");
    assert!(report
        .errors
        .iter()
        .any(|issue| issue.code == "E_LENGTH" && issue.path == "/length_ticks"));
}

#[test]
fn section_boundary_that_is_not_bar_aligned_is_rejected() {
    let mut document = demo();
    document["sections"][0]["end_tick"] = json!(3841);
    let report = validate_document(&document);
    assert_error(&report, "E_SECTION");
}

#[test]
fn loop_boundary_that_is_not_bar_aligned_is_rejected() {
    let mut document = demo();
    document["loop"]["end_tick"] = json!(7679);
    let report = validate_document(&document);
    assert_error(&report, "E_LOOP");
}

// --- notes, chords and slides past length_ticks ---

#[test]
fn chord_past_length_ticks_is_rejected() {
    let mut document = demo();
    document["harmony"]["chords"][3]["duration_ticks"] = json!(3000);
    let report = validate_document(&document);
    assert_error(&report, "E_LENGTH");
}

#[test]
fn slide_past_length_ticks_is_rejected() {
    let mut document = demo();
    document["tracks"][0]["notes"][4]["slide"] = json!({ "to_pitch": 60, "duration_ticks": 2000 });
    let report = validate_document(&document);
    assert_error(&report, "E_LENGTH");
}

// --- intensity points ---

#[test]
fn intensity_points_must_ascend() {
    let mut document = demo();
    document["sections"][0]["intensity"] = json!({
        "points": [
            { "tick": 3840, "value": 0.2 },
            { "tick": 1920, "value": 0.8 }
        ]
    });
    let report = validate_document(&document);
    assert_error(&report, "E_RANGE");
}

#[test]
fn intensity_first_point_must_not_precede_section_start() {
    let mut document = demo();
    document["sections"][1]["intensity"] = json!({
        "points": [
            { "tick": 0, "value": 0.2 },
            { "tick": 7680, "value": 0.8 }
        ]
    });
    let report = validate_document(&document);
    assert_error(&report, "E_RANGE");
}

#[test]
fn intensity_last_point_must_not_follow_section_end() {
    let mut document = demo();
    document["sections"][0]["intensity"] = json!({
        "points": [
            { "tick": 0, "value": 0.2 },
            { "tick": 5760, "value": 0.8 }
        ]
    });
    let report = validate_document(&document);
    assert_error(&report, "E_RANGE");
}

// --- ranges ---

#[test]
fn inverted_track_range_is_rejected() {
    let mut document = demo();
    document["tracks"][0]["range"] = json!({ "min_pitch": 84, "max_pitch": 60 });
    let report = validate_document(&document);
    assert_error(&report, "E_RANGE");
}

// --- ids are unique across the whole document ---

#[test]
fn duplicate_note_ids_are_rejected() {
    let mut document = demo();
    document["tracks"][0]["notes"][1]["id"] = json!("n_1");
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");
}

#[test]
fn ids_are_unique_across_categories() {
    let mut document = demo();
    // Track id colliding with a section id.
    document["tracks"][0]["id"] = json!("sec_a");
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");

    let mut document = demo();
    // Progression id colliding with a chord id.
    document["harmony"]["progressions"][0]["id"] = json!("ch_1");
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");

    let mut document = demo();
    // Stem id colliding with a layer id.
    document["adaptive"] = json!({
        "stems": [{ "id": "dup", "name": "Stem" }],
        "layers": [{ "id": "dup", "name": "Layer" }]
    });
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");
}

#[test]
fn ids_are_unique_within_sections_and_chords() {
    let mut document = demo();
    document["sections"][1]["id"] = json!("sec_a");
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");

    let mut document = demo();
    document["harmony"]["chords"][1]["id"] = json!("ch_1");
    let report = validate_document(&document);
    assert_error(&report, "E_DUPLICATE_ID");
}

// --- dangling references ---

#[test]
fn dangling_progression_chord_id_is_rejected() {
    let mut document = demo();
    document["harmony"]["progressions"][0]["chord_ids"][0] = json!("ch_missing");
    let report = validate_document(&document);
    assert_error(&report, "E_REF");
}

#[test]
fn dangling_transition_segments_are_rejected() {
    let mut document = demo();
    document["adaptive"] = json!({
        "transitions": [
            {
                "id": "tr_1",
                "from_segment_id": "seg_missing",
                "to_segment_id": "seg_also_missing",
                "kind": "cut",
                "duration_ticks": 0
            }
        ]
    });
    let report = validate_document(&document);
    assert_error(&report, "E_REF");
    assert_eq!(
        report
            .errors
            .iter()
            .filter(|issue| issue.code == "E_REF")
            .count(),
        2
    );
}

// --- warnings and parse errors ---

#[test]
fn empty_track_only_warns() {
    let mut document = demo();
    document["tracks"][0]["notes"] = json!([]);
    let report = validate_document(&document);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(has_code(&report.warnings, "W_EMPTY_TRACK"));
}

#[test]
fn overlapping_chords_only_warn() {
    let mut document = demo();
    document["harmony"]["chords"][0]["duration_ticks"] = json!(2400);
    let report = validate_document(&document);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert!(has_code(&report.warnings, "W_CHORD_OVERLAP"));
}

#[test]
fn parse_error_report_has_code_and_empty_path() {
    let report = ValidationReport::parse_error("invalid JSON: expected value");
    assert!(!report.valid);
    assert_eq!(report.errors.len(), 1);
    assert_eq!(report.errors[0].code, "E_PARSE");
    assert_eq!(report.errors[0].path, "");
    assert!(report.warnings.is_empty());
}

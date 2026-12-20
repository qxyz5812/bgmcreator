use music_core::{apply_patch, validate_document, ValidationReport};
use serde_json::{json, Value};

fn demo() -> Value {
    serde_json::from_str(include_str!("fixtures/demo.json")).expect("demo fixture is valid JSON")
}

/// Contract §10.2: replace the flute notes of bar 2.
fn contract_example() -> Value {
    json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_lead"], "from_bar": 2, "to_bar": 3 },
        "payload": {
            "notes": [
                { "pitch": 76, "start_tick": 1920, "duration_ticks": 480, "velocity": 100, "articulation": "staccato" },
                { "pitch": 79, "start_tick": 2400, "duration_ticks": 480, "velocity": 88 },
                { "pitch": 76, "start_tick": 2880, "duration_ticks": 960, "velocity": 92 }
            ]
        }
    })
}

fn track<'a>(document: &'a Value, id: &str) -> &'a Value {
    document["tracks"]
        .as_array()
        .expect("tracks is an array")
        .iter()
        .find(|track| track["id"] == id)
        .unwrap_or_else(|| panic!("track {id} exists"))
}

fn notes<'a>(document: &'a Value, id: &str) -> &'a [Value] {
    track(document, id)["notes"]
        .as_array()
        .expect("notes is an array")
}

fn starts(document: &Value, id: &str) -> Vec<u64> {
    notes(document, id)
        .iter()
        .map(|note| {
            note["start_tick"]
                .as_u64()
                .expect("start_tick is an integer")
        })
        .collect()
}

fn apply_ok(document: &Value, patch: &Value) -> Value {
    match apply_patch(document, patch) {
        Ok(value) => value,
        Err(report) => panic!("expected success, got {report:?}"),
    }
}

fn apply_err(document: &Value, patch: &Value) -> ValidationReport {
    match apply_patch(document, patch) {
        Ok(value) => panic!("expected failure, got {value}"),
        Err(report) => {
            assert!(!report.valid);
            assert!(
                report.warnings.is_empty(),
                "warnings: {:?}",
                report.warnings
            );
            assert!(!report.errors.is_empty());
            report
        }
    }
}

fn has_code(report: &ValidationReport, code: &str) -> bool {
    report.errors.iter().any(|issue| issue.code == code)
}

fn assert_error_at(report: &ValidationReport, code: &str, path: &str) {
    assert!(
        report
            .errors
            .iter()
            .any(|issue| issue.code == code && issue.path == path),
        "expected {code} at {path}, got {:?}",
        report.errors
    );
}

fn assert_shape(report: &ValidationReport, path: &str) {
    let issue = report
        .errors
        .iter()
        .find(|issue| issue.code == "E_SHAPE" && issue.path == path)
        .unwrap_or_else(|| panic!("expected E_SHAPE at {path}, got {:?}", report.errors));
    assert!(
        issue.message.starts_with("patch: "),
        "message: {}",
        issue.message
    );
    assert!(issue.hint.is_some(), "hint missing at {path}");
}

#[test]
fn contract_example_replaces_second_bar_of_lead() {
    let before = demo();
    let output = apply_ok(&before, &contract_example());

    let lead = notes(&output, "t_lead");
    assert_eq!(lead.len(), 8, "5 original + 3 payload notes");
    for (index, note) in notes(&before, "t_lead").iter().enumerate() {
        assert_eq!(&lead[index], note, "original note {index} changed");
    }
    assert_eq!(lead[5]["pitch"], 76);
    assert_eq!(lead[5]["articulation"], "staccato");
    assert_eq!(lead[6]["pitch"], 79);
    assert_eq!(lead[7]["start_tick"], 2880);

    for key in ["sections", "harmony", "metadata", "loop"] {
        assert_eq!(output[key], before[key], "{key} changed");
    }
    for key in ["name", "instrument_ref", "role", "range", "mixer"] {
        assert_eq!(track(&output, "t_lead")[key], track(&before, "t_lead")[key]);
    }
    assert_eq!(track(&output, "t_pad"), track(&before, "t_pad"));
    assert_eq!(track(&output, "t_bass"), track(&before, "t_bass"));

    assert!(
        validate_document(&output).valid,
        "errors: {:?}",
        validate_document(&output).errors
    );
    assert_eq!(before, demo(), "input document must not be mutated");
}

#[test]
fn half_open_interval_keeps_note_at_to_bar_and_drops_note_at_from_bar() {
    // t_pad notes start at 0, 1920, 3840, 5760; bar 2 is [1920, 3840).
    let patch = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_pad"], "from_bar": 2, "to_bar": 3 },
        "payload": { "notes": [] }
    });
    let output = apply_ok(&demo(), &patch);
    assert_eq!(starts(&output, "t_pad"), vec![0, 3840, 5760]);
}

#[test]
fn payload_note_ending_at_to_bar_is_allowed() {
    let patch = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_lead"], "from_bar": 2, "to_bar": 3 },
        "payload": { "notes": [
            { "pitch": 76, "start_tick": 3360, "duration_ticks": 480, "velocity": 90 }
        ]}
    });
    let output = apply_ok(&demo(), &patch);
    assert_eq!(starts(&output, "t_lead").last(), Some(&3360));
}

#[test]
fn empty_payload_clears_notes_inside_range() {
    let patch = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_pad"], "from_bar": 2, "to_bar": 3 },
        "payload": { "notes": [] }
    });
    let output = apply_ok(&demo(), &patch);
    assert_eq!(starts(&output, "t_pad"), vec![0, 3840, 5760]);
    assert!(starts(&output, "t_pad")
        .iter()
        .all(|start| *start < 1920 || *start >= 3840));
}

#[test]
fn multiple_tracks_are_replaced_with_the_same_payload() {
    let before = demo();
    let patch = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_pad", "t_bass"], "from_bar": 2, "to_bar": 3 },
        "payload": { "notes": [
            { "pitch": 40, "start_tick": 1920, "duration_ticks": 960, "velocity": 70 }
        ]}
    });
    let output = apply_ok(&before, &patch);

    // both tracks lose their note starting at 1920 and gain the payload note
    assert_eq!(notes(&output, "t_pad").len(), 4);
    assert_eq!(notes(&output, "t_bass").len(), 5);
    for id in ["t_pad", "t_bass"] {
        let at_1920 = notes(&output, id)
            .iter()
            .filter(|note| note["start_tick"] == 1920)
            .collect::<Vec<_>>();
        assert_eq!(at_1920.len(), 1, "{id} kept a note at 1920");
        assert_eq!(at_1920[0]["pitch"], 40);
        assert_eq!(at_1920[0]["velocity"], 70);
    }
    assert_eq!(track(&output, "t_lead"), track(&before, "t_lead"));

    assert!(validate_document(&output).valid);
}

#[test]
fn notes_outside_range_keep_every_field() {
    let mut before = demo();
    // n_5 starts at 5760, outside bar 2 [1920, 3840); give it an extra known field.
    before["tracks"][0]["notes"][4]["slide"] = json!({ "to_pitch": 65, "duration_ticks": 480 });
    assert!(validate_document(&before).valid);
    let original = before["tracks"][0]["notes"][4].clone();

    let output = apply_ok(&before, &contract_example());
    assert_eq!(
        &notes(&output, "t_lead")[4],
        &original,
        "out-of-range note must be preserved verbatim"
    );
}

#[test]
fn wrong_op_is_rejected() {
    let mut patch = contract_example();
    patch["op"] = json!("append_notes");
    assert_shape(&apply_err(&demo(), &patch), "/op");
}

#[test]
fn empty_track_ids_is_rejected() {
    let mut patch = contract_example();
    patch["target"]["track_ids"] = json!([]);
    assert_shape(&apply_err(&demo(), &patch), "/target/track_ids");
}

#[test]
fn non_array_track_ids_is_rejected() {
    let mut patch = contract_example();
    patch["target"]["track_ids"] = json!("t_lead");
    assert_shape(&apply_err(&demo(), &patch), "/target/track_ids");
}

#[test]
fn duplicate_track_ids_is_rejected() {
    let mut patch = contract_example();
    patch["target"]["track_ids"] = json!(["t_lead", "t_lead"]);
    assert_shape(&apply_err(&demo(), &patch), "/target/track_ids/1");
}

#[test]
fn from_bar_must_be_less_than_to_bar() {
    let mut patch = contract_example();
    patch["target"]["from_bar"] = json!(3); // to_bar is 3
    assert_shape(&apply_err(&demo(), &patch), "/target/to_bar");
}

#[test]
fn from_bar_must_start_at_one() {
    let mut patch = contract_example();
    patch["target"]["from_bar"] = json!(0);
    assert_shape(&apply_err(&demo(), &patch), "/target/from_bar");
}

#[test]
fn last_bar_is_targetable_with_exclusive_to_bar_equal_to_bars_plus_one() {
    let before = demo();
    let patch = json!({
        "op": "replace_range",
        // 4-bar demo: last bar (bar 4) covers ticks [5760, 7680), so to_bar = 4 + 1.
        "target": { "track_ids": ["t_lead"], "from_bar": 4, "to_bar": 5 },
        "payload": { "notes": [
            { "pitch": 72, "start_tick": 5760, "duration_ticks": 1920, "velocity": 90 }
        ]}
    });
    let output = apply_ok(&before, &patch);
    let lead = notes(&output, "t_lead");
    assert_eq!(lead.len(), 5, "bars 1-3 notes kept (4) + 1 payload note");
    for (index, note) in notes(&before, "t_lead").iter().take(4).enumerate() {
        assert_eq!(&lead[index], note, "out-of-range note {index} changed");
    }
    assert_eq!(lead[4]["start_tick"], 5760);
    assert_eq!(lead[4]["duration_ticks"], 1920);
    assert_eq!(track(&output, "t_pad"), track(&before, "t_pad"));
    assert_eq!(track(&output, "t_bass"), track(&before, "t_bass"));
    for key in ["sections", "harmony", "metadata", "loop"] {
        assert_eq!(output[key], before[key], "{key} changed");
    }
    assert!(
        validate_document(&output).valid,
        "errors: {:?}",
        validate_document(&output).errors
    );
    assert_eq!(before, demo(), "input document must not be mutated");
}

#[test]
fn last_bar_replacement_drops_notes_starting_inside_the_last_bar() {
    let patch = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_pad"], "from_bar": 4, "to_bar": 5 },
        "payload": { "notes": [] }
    });
    let output = apply_ok(&demo(), &patch);
    // t_pad starts at 0, 1920, 3840, 5760: only the bar-4 note at 5760 is removed.
    assert_eq!(starts(&output, "t_pad"), vec![0, 1920, 3840]);
}

#[test]
fn to_bar_beyond_project_plus_one_is_rejected() {
    let mut patch = contract_example();
    patch["target"]["from_bar"] = json!(4);
    patch["target"]["to_bar"] = json!(6);
    let report = apply_err(&demo(), &patch);
    assert_error_at(&report, "E_RANGE", "/length_ticks");
    assert!(
        report
            .errors
            .iter()
            .any(|issue| issue.message.contains("4 bars") && issue.message.contains("5")),
        "message should explain the bars + 1 exclusive limit: {:?}",
        report.errors
    );
}

#[test]
fn last_bar_payload_note_cannot_pass_length_ticks() {
    let mut patch = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_lead"], "from_bar": 4, "to_bar": 5 },
        "payload": { "notes": [
            { "pitch": 72, "start_tick": 5760, "duration_ticks": 1921, "velocity": 90 }
        ]}
    });
    assert_error_at(&apply_err(&demo(), &patch), "E_LENGTH", "/payload/notes/0");

    patch["payload"]["notes"] = json!([
        { "pitch": 72, "start_tick": 7680, "duration_ticks": 480, "velocity": 90 }
    ]);
    assert_error_at(&apply_err(&demo(), &patch), "E_LENGTH", "/payload/notes/0");
}

#[test]
fn payload_must_be_an_object() {
    let mut patch = contract_example();
    patch["payload"] = json!([]);
    assert_shape(&apply_err(&demo(), &patch), "/payload");
}

#[test]
fn payload_notes_must_be_an_array() {
    let mut patch = contract_example();
    patch["payload"]["notes"] = json!({});
    assert_shape(&apply_err(&demo(), &patch), "/payload/notes");
}

#[test]
fn unknown_track_is_rejected() {
    let mut patch = contract_example();
    patch["target"]["track_ids"] = json!(["t_missing"]);
    let report = apply_err(&demo(), &patch);
    assert_error_at(&report, "E_REF", "/tracks");
    assert!(report
        .errors
        .iter()
        .any(|issue| issue.code == "E_REF" && issue.message.contains("t_missing")));
}

#[test]
fn payload_note_before_range_is_rejected() {
    let mut patch = contract_example();
    patch["payload"]["notes"] = json!([
        { "pitch": 76, "start_tick": 0, "duration_ticks": 480, "velocity": 90 }
    ]);
    assert_error_at(&apply_err(&demo(), &patch), "E_LENGTH", "/payload/notes/0");
}

#[test]
fn payload_note_at_exclusive_end_is_rejected() {
    let mut patch = contract_example();
    patch["payload"]["notes"] = json!([
        { "pitch": 76, "start_tick": 3840, "duration_ticks": 480, "velocity": 90 }
    ]);
    assert_error_at(&apply_err(&demo(), &patch), "E_LENGTH", "/payload/notes/0");
}

#[test]
fn payload_note_crossing_next_bar_is_rejected() {
    let mut patch = contract_example();
    patch["payload"]["notes"] = json!([
        { "pitch": 76, "start_tick": 3600, "duration_ticks": 480, "velocity": 90 }
    ]);
    assert_error_at(&apply_err(&demo(), &patch), "E_LENGTH", "/payload/notes/0");
}

#[test]
fn payload_note_range_values_are_rejected() {
    let mut patch = contract_example();
    patch["payload"]["notes"] = json!([
        { "pitch": 128, "start_tick": 1920, "duration_ticks": 0, "velocity": 0 }
    ]);
    let report = apply_err(&demo(), &patch);
    assert_eq!(
        report
            .errors
            .iter()
            .filter(|issue| issue.code == "E_RANGE")
            .count(),
        3,
        "pitch, duration and velocity each report E_RANGE: {:?}",
        report.errors
    );
    assert!(report
        .errors
        .iter()
        .all(|issue| issue.path == "/payload/notes/0"));
}

fn six_eight() -> Value {
    json!({
        "schema_version": "1.0",
        "id": "prj_68",
        "title": "6/8 demo",
        "ppq": 480,
        "tempo": 100,
        "time_signature": { "numerator": 6, "denominator": 8 },
        "key": { "tonic": "D", "mode": "minor" },
        "length_ticks": 2880,
        "metadata": { "version": "1", "source": { "kind": "human" } },
        "created_at": "2026-12-11T00:00:00Z",
        "updated_at": "2026-12-11T00:00:00Z",
        "tracks": [{
            "id": "t_a",
            "name": "Lead",
            "role": "melody",
            "instrument_ref": { "source_id": "sf2_gm_basic", "preset": "flute" },
            "notes": [
                { "pitch": 60, "start_tick": 0, "duration_ticks": 1440, "velocity": 80 }
            ]
        }]
    })
}

#[test]
fn six_eight_bars_are_1440_ticks() {
    let before = six_eight();
    let report = validate_document(&before);
    assert!(report.valid, "fixture errors: {:?}", report.errors);

    let inside = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_a"], "from_bar": 1, "to_bar": 2 },
        "payload": { "notes": [
            { "pitch": 62, "start_tick": 960, "duration_ticks": 480, "velocity": 80 }
        ]}
    });
    let output = apply_ok(&before, &inside);
    assert_eq!(starts(&output, "t_a"), vec![960]);

    // 1440 = 480 * 6 * 4 / 8, the exclusive end of bar 1 in 6/8.
    let outside = json!({
        "op": "replace_range",
        "target": { "track_ids": ["t_a"], "from_bar": 1, "to_bar": 2 },
        "payload": { "notes": [
            { "pitch": 62, "start_tick": 1440, "duration_ticks": 480, "velocity": 80 }
        ]}
    });
    let report = apply_err(&before, &outside);
    assert_error_at(&report, "E_LENGTH", "/payload/notes/0");
    assert!(report
        .errors
        .iter()
        .any(|issue| issue.message.contains("1440")));
}

#[test]
fn failed_patch_leaves_document_unchanged() {
    let before = demo();
    let snapshot = serde_json::to_string(&before).expect("serializable");
    let mut patch = contract_example();
    patch["target"]["to_bar"] = json!(9);
    let report = apply_err(&before, &patch);
    assert_error_at(&report, "E_RANGE", "/length_ticks");
    assert_eq!(
        serde_json::to_string(&before).expect("serializable"),
        snapshot
    );
}

#[test]
fn result_must_pass_full_validation() {
    let mut patch = contract_example();
    // Reusing an existing note id only fails the full-document validation.
    patch["payload"]["notes"] = json!([
        { "id": "n_1", "pitch": 76, "start_tick": 1920, "duration_ticks": 480, "velocity": 90 }
    ]);
    let report = apply_err(&demo(), &patch);
    assert!(has_code(&report, "E_DUPLICATE_ID"), "{:?}", report.errors);
}

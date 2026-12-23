use std::fs;
use std::path::Path;

use hound::{SampleFormat, WavSpec, WavWriter};
use music_core::{
    encode_render_container, render_project_tracks, ProjectRenderOutcome, ProjectRenderTrack,
    ValidationIssue, BUILTIN_SOURCE_ID,
};
use serde_json::{json, Value};

// Fixture `tests/fixtures/dummy.sf3` comes from
// https://github.com/beicause/rustysynth `samples/dummy.sf3`; its ICOP chunk declares
// "Licensed Creative Commons Zero" (CC0). It contains one preset `dummy_preset`
// at bank 0 program 0.
const DUMMY_SF3: &[u8] = include_bytes!("fixtures/dummy.sf3");

fn manifest(id: &str, source_type: &str, path: &str, presets: Value) -> Value {
    let default_preset = presets[0]["id"].as_str().unwrap_or("default").to_owned();
    json!({
        "manifest_version": "1.0",
        "id": id,
        "name": format!("Source {id}"),
        "version": "1.0.0",
        "type": source_type,
        "license": { "name": "Unknown" },
        "commercial_use": "unknown",
        "path": path,
        "presets": presets,
        "default_preset": default_preset,
        "capabilities": { "polyphony": 64, "channels": 2 }
    })
}

fn install_manifest(library: &Path, folder: &str, manifest: &Value) {
    fs::create_dir_all(library).expect("create library");
    fs::write(
        library.join(format!("{folder}.source.json")),
        serde_json::to_string_pretty(manifest).expect("serialize manifest"),
    )
    .expect("write manifest");
}

fn project_json(ppq: u64, tempo: f64, length_ticks: u64, tracks: Vec<Value>) -> String {
    json!({
        "ppq": ppq,
        "tempo": tempo,
        "length_ticks": length_ticks,
        "tracks": tracks,
    })
    .to_string()
}

fn track(id: &str, source_id: &str, preset: &str, notes: Vec<Value>) -> Value {
    json!({
        "id": id,
        "name": id,
        "instrument_ref": { "source_id": source_id, "preset": preset },
        "role": "melody",
        "notes": notes,
    })
}

fn note(pitch: u8, start_tick: u64, duration_ticks: u64, velocity: u8) -> Value {
    json!({
        "pitch": pitch,
        "start_tick": start_tick,
        "duration_ticks": duration_ticks,
        "velocity": velocity,
    })
}

fn write_wav_i16(path: &Path, sample_rate: u32, channels: u16, samples: &[i16]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create wav parent");
    }
    let spec = WavSpec {
        channels,
        sample_rate,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut writer = WavWriter::create(path, spec).expect("create wav");
    for sample in samples {
        writer.write_sample(*sample).expect("write wav sample");
    }
    writer.finalize().expect("finalize wav");
}

fn write_constant_wav(path: &Path, sample_rate: u32, amplitude: f32, frames: usize) {
    let sample = (amplitude * 32_767.0).round() as i16;
    write_wav_i16(path, sample_rate, 1, &vec![sample; frames]);
}

fn assert_request_failure(outcome: &ProjectRenderOutcome, code: &str, path: &str) {
    assert!(!outcome.ok);
    assert_eq!(outcome.frames, 0);
    assert!(outcome.tracks.is_empty());
    assert!(!outcome.issues.is_empty());
    assert!(
        outcome
            .issues
            .iter()
            .any(|issue| issue.code == code && issue.path == path),
        "expected {code} at '{path}', got {:?}",
        outcome.issues
    );
    assert_eq!(outcome.sample_rate, 44_100);
    assert_eq!(outcome.channels, 1);
    assert_eq!(outcome.encoding, "i16le");
}

fn assert_english_and_no_absolute_paths(issues: &[ValidationIssue], paths: &[&Path]) {
    for issue in issues {
        assert!(!issue.message.is_empty());
        assert!(
            issue.message.is_ascii(),
            "issue message must be English ASCII: {issue:?}"
        );
        let hint = issue.hint.as_deref().unwrap_or("");
        assert!(
            hint.is_ascii(),
            "issue hint must be English ASCII: {issue:?}"
        );
        assert!(
            !issue.path.starts_with("./"),
            "path must not start with ./: {issue:?}"
        );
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

fn assert_sorted_issues(issues: &[ValidationIssue]) {
    let mut sorted = issues.to_vec();
    sorted.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.message.cmp(&b.message)));
    assert_eq!(issues, sorted.as_slice());
}

// ---------------------------------------------------------------------------
// Minimal SF2 builder (reused from tests/sound_source_preview.rs)
// ---------------------------------------------------------------------------

fn riff_chunk(id: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(id);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
    out
}

fn riff_list(kind: &[u8; 4], children: &[u8]) -> Vec<u8> {
    let mut data = Vec::new();
    data.extend_from_slice(kind);
    data.extend_from_slice(children);
    riff_chunk(b"LIST", &data)
}

fn riff_sfbk(children: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((4 + children.len()) as u32).to_le_bytes());
    out.extend_from_slice(b"sfbk");
    out.extend_from_slice(children);
    out
}

fn fixed_name(name: &str, length: usize) -> Vec<u8> {
    let mut out = vec![0u8; length];
    let bytes = name.as_bytes();
    let count = bytes.len().min(length);
    out[..count].copy_from_slice(&bytes[..count]);
    out
}

fn preset_record(name: &str, program: u16, bank: u16, zone_start: u16) -> Vec<u8> {
    let mut record = fixed_name(name, 20);
    record.extend_from_slice(&program.to_le_bytes());
    record.extend_from_slice(&bank.to_le_bytes());
    record.extend_from_slice(&zone_start.to_le_bytes());
    record.extend_from_slice(&0i32.to_le_bytes());
    record.extend_from_slice(&0i32.to_le_bytes());
    record.extend_from_slice(&0i32.to_le_bytes());
    record
}

fn zone_record(generator_index: u16) -> Vec<u8> {
    let mut record = Vec::new();
    record.extend_from_slice(&generator_index.to_le_bytes());
    record.extend_from_slice(&0u16.to_le_bytes());
    record
}

fn generator_record(generator_type: u16, value: u16) -> Vec<u8> {
    let mut record = Vec::new();
    record.extend_from_slice(&generator_type.to_le_bytes());
    record.extend_from_slice(&value.to_le_bytes());
    record
}

fn instrument_record(name: &str, zone_start: u16) -> Vec<u8> {
    let mut record = fixed_name(name, 20);
    record.extend_from_slice(&zone_start.to_le_bytes());
    record
}

fn sample_header(name: &str, start: i32, end: i32) -> Vec<u8> {
    let mut record = fixed_name(name, 20);
    record.extend_from_slice(&start.to_le_bytes());
    record.extend_from_slice(&end.to_le_bytes());
    record.extend_from_slice(&0i32.to_le_bytes());
    record.extend_from_slice(&0i32.to_le_bytes());
    record.extend_from_slice(&44_100i32.to_le_bytes());
    record.push(60);
    record.push(0);
    record.extend_from_slice(&0u16.to_le_bytes());
    record.extend_from_slice(&1u16.to_le_bytes());
    record
}

fn build_sf2_custom(samples: &[f64], presets: &[(&str, u16, u16, usize)]) -> Vec<u8> {
    const SAMPLE_FRAMES: i32 = 4_000;
    let mut ifil = Vec::new();
    ifil.extend_from_slice(&2i16.to_le_bytes());
    ifil.extend_from_slice(&1i16.to_le_bytes());
    let info = riff_list(b"INFO", &riff_chunk(b"ifil", &ifil));

    let mut sample_bytes = Vec::new();
    let mut inst = Vec::new();
    let mut ibag = Vec::new();
    let mut igen = Vec::new();
    let mut shdr = Vec::new();
    for (index, frequency) in samples.iter().enumerate() {
        let start = index as i32 * SAMPLE_FRAMES;
        let end = start + SAMPLE_FRAMES - 1;
        for frame in 0..SAMPLE_FRAMES {
            let t = frame as f64 / 44_100.0;
            let value = (t * frequency * std::f64::consts::TAU).sin() * 20_000.0;
            sample_bytes.extend_from_slice(&(value.round() as i16).to_le_bytes());
        }
        shdr.extend_from_slice(&sample_header(&format!("Sample{index}"), start, end));
        inst.extend_from_slice(&instrument_record(&format!("Inst{index}"), index as u16));
        ibag.extend_from_slice(&zone_record(index as u16));
        igen.extend_from_slice(&generator_record(53, index as u16));
    }
    shdr.extend_from_slice(&fixed_name("EOS", 46));
    inst.extend_from_slice(&instrument_record("EOI", samples.len() as u16));
    ibag.extend_from_slice(&zone_record(samples.len() as u16));
    igen.extend_from_slice(&generator_record(0, 0));
    let sdta = riff_list(b"sdta", &riff_chunk(b"smpl", &sample_bytes));

    let mut phdr = Vec::new();
    let mut pbag = Vec::new();
    let mut pgen = Vec::new();
    for (index, (name, program, bank, instrument)) in presets.iter().enumerate() {
        phdr.extend_from_slice(&preset_record(name, *program, *bank, index as u16));
        pbag.extend_from_slice(&zone_record(index as u16));
        pgen.extend_from_slice(&generator_record(41, *instrument as u16));
    }
    let count = presets.len() as u16;
    phdr.extend_from_slice(&preset_record("EOP", 0, 0, count));
    pbag.extend_from_slice(&zone_record(count));
    pgen.extend_from_slice(&generator_record(0, 0));

    let mut pdta_children = Vec::new();
    for (id, data) in [
        (&b"phdr"[..], phdr.as_slice()),
        (&b"pbag"[..], pbag.as_slice()),
        (&b"pgen"[..], pgen.as_slice()),
        (&b"inst"[..], inst.as_slice()),
        (&b"ibag"[..], ibag.as_slice()),
        (&b"igen"[..], igen.as_slice()),
        (&b"shdr"[..], shdr.as_slice()),
    ] {
        pdta_children.extend_from_slice(&riff_chunk(id.try_into().expect("4-byte chunk id"), data));
    }
    let pdta = riff_list(b"pdta", &pdta_children);

    let mut children = Vec::new();
    children.extend_from_slice(&info);
    children.extend_from_slice(&sdta);
    children.extend_from_slice(&pdta);
    riff_sfbk(&children)
}

// ---------------------------------------------------------------------------
// Request-level validation, frames and bounds
// ---------------------------------------------------------------------------

#[test]
fn parse_shape_duplicate_range_and_length_errors_use_contract_paths() {
    let cases: Vec<(String, &str, &str)> = vec![
        ("not json".to_owned(), "E_PARSE", ""),
        ("[]".to_owned(), "E_SHAPE", ""),
        (
            json!({ "tempo": 120, "length_ticks": 480, "tracks": [] }).to_string(),
            "E_SHAPE",
            "/ppq",
        ),
        (
            json!({ "ppq": 480, "tempo": 120, "length_ticks": 480 }).to_string(),
            "E_SHAPE",
            "/tracks",
        ),
        (
            json!({ "ppq": "480", "tempo": 120, "length_ticks": 480, "tracks": [] }).to_string(),
            "E_SHAPE",
            "/ppq",
        ),
        (
            json!({ "ppq": 480, "tempo": "120", "length_ticks": 480, "tracks": [] }).to_string(),
            "E_SHAPE",
            "/tempo",
        ),
        (
            json!({ "ppq": 480, "tempo": 120, "length_ticks": 480.5, "tracks": [] }).to_string(),
            "E_RANGE",
            "/length_ticks",
        ),
        (
            json!({ "ppq": 0, "tempo": 120, "length_ticks": 480, "tracks": [] }).to_string(),
            "E_RANGE",
            "/ppq",
        ),
        (
            json!({ "ppq": 480, "tempo": 19.9, "length_ticks": 480, "tracks": [] }).to_string(),
            "E_RANGE",
            "/tempo",
        ),
        (
            json!({ "ppq": 480, "tempo": 400.1, "length_ticks": 480, "tracks": [] }).to_string(),
            "E_RANGE",
            "/tempo",
        ),
        (
            json!({ "ppq": 480, "tempo": 120, "length_ticks": 0, "tracks": [] }).to_string(),
            "E_RANGE",
            "/length_ticks",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "notes": [] }]
            })
            .to_string(),
            "E_SHAPE",
            "/tracks/0/instrument_ref",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s" }, "notes": [] }]
            })
            .to_string(),
            "E_SHAPE",
            "/tracks/0/instrument_ref/preset",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" } }]
            })
            .to_string(),
            "E_SHAPE",
            "/tracks/0/notes",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" }, "notes": "x" }]
            })
            .to_string(),
            "E_SHAPE",
            "/tracks/0/notes",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "a", "instrument_ref": { "source_id": "s", "preset": "p" }, "notes": [] },
                           { "id": "a", "instrument_ref": { "source_id": "s", "preset": "p" }, "notes": [] }]
            })
            .to_string(),
            "E_DUPLICATE_ID",
            "/tracks/1/id",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": 128, "start_tick": 0, "duration_ticks": 1, "velocity": 100 }] }]
            })
            .to_string(),
            "E_RANGE",
            "/tracks/0/notes/0/pitch",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": 60, "start_tick": -1, "duration_ticks": 1, "velocity": 100 }] }]
            })
            .to_string(),
            "E_RANGE",
            "/tracks/0/notes/0/start_tick",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": 60, "start_tick": 0, "duration_ticks": 1, "velocity": 0 }] }]
            })
            .to_string(),
            "E_RANGE",
            "/tracks/0/notes/0/velocity",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": 60, "start_tick": 0, "duration_ticks": 0, "velocity": 100 }] }]
            })
            .to_string(),
            "E_RANGE",
            "/tracks/0/notes/0/duration_ticks",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": 60, "start_tick": 479, "duration_ticks": 2, "velocity": 100 }] }]
            })
            .to_string(),
            "E_LENGTH",
            "/tracks/0/notes/0",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": "60", "start_tick": 0, "duration_ticks": 1, "velocity": 100 }] }]
            })
            .to_string(),
            "E_SHAPE",
            "/tracks/0/notes/0/pitch",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [null] }]
            })
            .to_string(),
            "E_SHAPE",
            "/tracks/0/notes/0",
        ),
        (
            json!({
                "ppq": 1e30, "tempo": 120, "length_ticks": 480, "tracks": []
            })
            .to_string(),
            "E_RANGE",
            "/ppq",
        ),
        (
            json!({
                "ppq": 480, "tempo": 120, "length_ticks": 480,
                "tracks": [{ "id": "t", "instrument_ref": { "source_id": "s", "preset": "p" },
                             "notes": [{ "pitch": 60, "start_tick": u64::MAX, "duration_ticks": 1, "velocity": 100 }] }]
            })
            .to_string(),
            "E_LENGTH",
            "/tracks/0/notes/0",
        ),
    ];
    for (json, code, path) in cases {
        let outcome = render_project_tracks(&json, None);
        assert_request_failure(&outcome, code, path);
        assert_english_and_no_absolute_paths(&outcome.issues, &[]);
        assert_sorted_issues(&outcome.issues);
    }
}

#[test]
fn request_shape_accepts_integral_floats_and_ignores_unknown_fields() {
    let json = json!({
        "schema_version": "1.0",
        "ppq": 480.0,
        "tempo": 120.0,
        "length_ticks": 480.0,
        "unknown_top": { "anything": true },
        "tracks": [{
            "id": "t",
            "unknown_track": 1,
            "instrument_ref": { "source_id": "missing", "preset": "p", "extra": "x" },
            "notes": [{ "pitch": 60.0, "start_tick": 0.0, "duration_ticks": 240.0, "velocity": 100.0 }]
        }]
    })
    .to_string();
    let outcome = render_project_tracks(&json, None);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.frames, 22_050);
    assert_eq!(outcome.tracks.len(), 1);
    assert!(!outcome.tracks[0].ok);
    assert_eq!(outcome.tracks[0].issues[0].code, "E_LOAD_FAILED");
}

#[test]
fn ten_minute_cap_fails_before_track_resolution_or_allocation() {
    let json = project_json(
        480,
        60.0,
        480 * 601,
        vec![track("t", "missing", "p", vec![note(60, 0, 480, 100)])],
    );
    let outcome = render_project_tracks(&json, None);
    assert_request_failure(&outcome, "E_RENDER_FAILED", "");
    assert_eq!(outcome.issues.len(), 1);
    assert!(outcome.issues[0].message.contains("10 minutes"));
    // Even with no tracks the duration cap fails at request level.
    let empty = render_project_tracks(&project_json(480, 60.0, 480 * 601, Vec::new()), None);
    assert_request_failure(&empty, "E_RENDER_FAILED", "");
}

#[test]
fn frames_formula_empty_tracks_and_synth_only_projects_succeed() {
    // Contract §10.1 example: 7680 ticks at 480 PPQ / 96 BPM = 10 seconds.
    let outcome = render_project_tracks(&project_json(480, 96.0, 7680, Vec::new()), None);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.frames, 441_000);
    assert!(outcome.tracks.is_empty());
    assert!(outcome.issues.is_empty());

    // 481 ticks at 480 PPQ / 120 BPM = 0.50104166... s -> ceil * 44100.
    let outcome = render_project_tracks(&project_json(480, 120.0, 481, Vec::new()), None);
    assert!(outcome.ok);
    assert_eq!(outcome.frames, 22_096);
    assert_eq!(outcome.sample_rate, 44_100);
    assert_eq!(outcome.channels, 1);
    assert_eq!(outcome.encoding, "i16le");

    // Only synth_8bit tracks: excluded from result, no issues.
    let synth_track = track(
        "lead",
        BUILTIN_SOURCE_ID,
        "square_lead",
        vec![note(60, 0, 240, 100)],
    );
    let outcome = render_project_tracks(&project_json(480, 120.0, 480, vec![synth_track]), None);
    assert!(outcome.ok);
    assert_eq!(outcome.frames, 22_050);
    assert!(outcome.tracks.is_empty());
    assert!(outcome.issues.is_empty());
}

// ---------------------------------------------------------------------------
// wav-folder rendering, unit gain, tick frames, ordering and failures
// ---------------------------------------------------------------------------

#[test]
fn wav_folder_renders_unit_gain_and_ignores_mixer_fields() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Tone");
    write_constant_wav(&folder.join("tone.wav"), 44_100, 0.5, 8_000);
    install_manifest(
        &library,
        "Tone",
        &manifest(
            "tone",
            "wav-folder",
            "Tone",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let track = json!({
        "id": "pad",
        "instrument_ref": { "source_id": "tone", "preset": "default" },
        "mixer": { "gain_db": -12.0, "pan": 0.75, "mute": true, "solo": true },
        "notes": [note(60, 0, 480, 100)],
    });
    let outcome =
        render_project_tracks(&project_json(480, 120.0, 480, vec![track]), Some(&library));
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.frames, 22_050);
    let rendered = &outcome.tracks[0];
    assert!(rendered.ok, "issues: {:?}", rendered.issues);
    let pcm = rendered.pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 22_050);
    // Sample 0.5 -> 0.5 * 32767 = 16383.5 -> 16384; no 0.9 master factor or -12 dB gain.
    assert_eq!(pcm[0], 16_384);
    assert_eq!(pcm[4_000], 16_384);
    assert!(rendered.issues.is_empty());
}

#[test]
fn wav_folder_follows_tick_to_frame_half_up_and_hard_stops_at_note_off() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Impulse");
    write_wav_i16(&folder.join("tone.wav"), 44_100, 1, &vec![16_384i16; 1_000]);
    install_manifest(
        &library,
        "Impulse",
        &manifest(
            "impulse",
            "wav-folder",
            "Impulse",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    // ppq=480, tempo=120: 1 tick = 45.9375 frames; tick 10 -> floor(459.375+0.5)=459,
    // tick 20 -> floor(918.75+0.5)=919.
    let track = track("t", "impulse", "default", vec![note(60, 10, 10, 100)]);
    let outcome =
        render_project_tracks(&project_json(480, 120.0, 480, vec![track]), Some(&library));
    assert!(outcome.ok);
    let pcm = outcome.tracks[0].pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 22_050);
    assert_eq!(pcm[458], 0);
    assert_eq!(pcm[459], 16_384);
    assert_eq!(pcm[460], 16_384);
    assert_eq!(pcm[918], 16_384);
    // Hard stop at note_off frame 919 even though the sample has more data left.
    assert_eq!(pcm[919], 0);
    assert_eq!(pcm[920], 0);
}

#[test]
fn wav_folder_uses_sorted_first_wav_and_root_c4_and_averages_channels() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Sorted by relative UTF-8 path: a.wav wins over b_bad.wav (corrupt).
    let sorted = library.join("Sorted");
    write_constant_wav(&sorted.join("a.wav"), 44_100, 0.5, 8_000);
    fs::write(sorted.join("b_bad.wav"), b"not a wav").expect("write corrupt wav");
    install_manifest(
        &library,
        "Sorted",
        &manifest(
            "sorted",
            "wav-folder",
            "Sorted",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track("t", "sorted", "default", vec![note(60, 0, 240, 100)])],
        ),
        Some(&library),
    );
    assert!(outcome.tracks[0].ok, "{:?}", outcome.tracks[0].issues);
    assert_eq!(outcome.tracks[0].pcm.as_ref().expect("pcm")[0], 16_384);

    // C4 is MIDI 60: pattern [0.5, 0, 0.5, 0...] at 60 plays every sample,
    // at 72 (one octave up) step 2 skips every other sample.
    let root_note = library.join("Root");
    write_wav_i16(
        &root_note.join("tone.wav"),
        44_100,
        1,
        &[16_384, 0, 16_384, 0, 16_384, 0],
    );
    install_manifest(
        &library,
        "Root",
        &manifest(
            "root",
            "wav-folder",
            "Root",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![
                track("c4", "root", "default", vec![note(60, 0, 48, 100)]),
                track("c5", "root", "default", vec![note(72, 0, 48, 100)]),
            ],
        ),
        Some(&library),
    );
    assert!(outcome.ok);
    let c4 = outcome.tracks[0].pcm.as_ref().expect("c4 pcm");
    let c5 = outcome.tracks[1].pcm.as_ref().expect("c5 pcm");
    assert_eq!((c4[0], c4[1], c4[2]), (16_384, 0, 16_384));
    assert_eq!((c5[0], c5[1], c5[2]), (16_384, 16_384, 16_384));

    // Stereo averaging: left 0, right 16384 -> 0.25 -> 8192.
    let stereo = library.join("Stereo");
    let mut samples = Vec::new();
    for _ in 0..64 {
        samples.push(0i16);
        samples.push(16_384i16);
    }
    write_wav_i16(&stereo.join("tone.wav"), 44_100, 2, &samples);
    install_manifest(
        &library,
        "Stereo",
        &manifest(
            "stereo",
            "wav-folder",
            "Stereo",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track("t", "stereo", "default", vec![note(60, 0, 48, 100)])],
        ),
        Some(&library),
    );
    assert!(outcome.tracks[0].ok, "{:?}", outcome.tracks[0].issues);
    assert_eq!(outcome.tracks[0].pcm.as_ref().expect("pcm")[0], 8_192);
}

#[test]
fn wav_folder_reports_missing_corrupt_and_symlinked_sources_without_absolute_paths() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    install_manifest(
        &library,
        "Missing",
        &manifest(
            "missing_dir",
            "wav-folder",
            "Missing",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let corrupt = library.join("Corrupt");
    fs::create_dir_all(&corrupt).expect("create corrupt dir");
    fs::write(corrupt.join("bad.wav"), b"not a wav").expect("write corrupt wav");
    install_manifest(
        &library,
        "Corrupt",
        &manifest(
            "corrupt_dir",
            "wav-folder",
            "Corrupt",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let empty = library.join("Empty");
    fs::create_dir_all(&empty).expect("create empty dir");
    install_manifest(
        &library,
        "Empty",
        &manifest(
            "empty_dir",
            "wav-folder",
            "Empty",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );

    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![
                track("a", "missing_dir", "default", vec![note(60, 0, 48, 100)]),
                track("b", "corrupt_dir", "default", vec![note(60, 0, 48, 100)]),
                track("c", "empty_dir", "default", vec![note(60, 0, 48, 100)]),
            ],
        ),
        Some(&library),
    );
    assert!(outcome.ok, "per-track failures keep top-level ok");
    for rendered in &outcome.tracks {
        assert!(!rendered.ok);
        assert!(rendered.pcm.is_none());
        assert!(rendered
            .issues
            .iter()
            .any(|issue| issue.code == "E_LOAD_FAILED"));
        assert_english_and_no_absolute_paths(&rendered.issues, &[&library, root.path()]);
        assert_sorted_issues(&rendered.issues);
    }
    let corrupt_track = &outcome.tracks[1];
    assert!(corrupt_track
        .issues
        .iter()
        .any(|issue| issue.path == "bad.wav"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = root.path().join("outside.wav");
        write_constant_wav(&outside, 44_100, 0.5, 64);
        let linked = library.join("Linked");
        fs::create_dir_all(&linked).expect("create linked dir");
        symlink(&outside, linked.join("tone.wav")).expect("symlink wav");
        install_manifest(
            &library,
            "Linked",
            &manifest(
                "linked_dir",
                "wav-folder",
                "Linked",
                json!([{ "id": "default", "name": "Default" }]),
            ),
        );
        let outcome = render_project_tracks(
            &project_json(
                480,
                120.0,
                480,
                vec![track(
                    "t",
                    "linked_dir",
                    "default",
                    vec![note(60, 0, 48, 100)],
                )],
            ),
            Some(&library),
        );
        assert!(outcome.ok);
        assert!(!outcome.tracks[0].ok);
        assert_english_and_no_absolute_paths(
            &outcome.tracks[0].issues,
            &[&library, &outside, root.path()],
        );
    }
}

#[test]
fn empty_note_track_still_validates_source_and_preset() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Tone");
    write_constant_wav(&folder.join("tone.wav"), 44_100, 0.5, 64);
    install_manifest(
        &library,
        "Tone",
        &manifest(
            "tone",
            "wav-folder",
            "Tone",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![
                track("ok", "tone", "default", Vec::new()),
                track("missing_preset", "tone", "ghost", Vec::new()),
                track("missing_source", "ghost_source", "default", Vec::new()),
            ],
        ),
        Some(&library),
    );
    assert!(outcome.ok);
    assert!(outcome.tracks[0].ok);
    let pcm = outcome.tracks[0].pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 22_050);
    assert!(pcm.iter().all(|&sample| sample == 0));
    assert_eq!(outcome.tracks[1].issues[0].code, "E_PRESET_NOT_FOUND");
    assert_eq!(outcome.tracks[1].issues[0].path, "");
    assert_eq!(outcome.tracks[2].issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.tracks[2].issues[0].path, "");
    assert_english_and_no_absolute_paths(&outcome.tracks[1].issues, &[&library, root.path()]);
    assert_english_and_no_absolute_paths(&outcome.tracks[2].issues, &[&library, root.path()]);
}

#[test]
fn missing_library_directory_fails_each_external_track_with_load_failed() {
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![
                track("a", "tone", "default", vec![note(60, 0, 48, 100)]),
                track(
                    "b",
                    BUILTIN_SOURCE_ID,
                    "square_lead",
                    vec![note(60, 0, 48, 100)],
                ),
            ],
        ),
        None,
    );
    assert!(outcome.ok);
    assert_eq!(outcome.tracks.len(), 1);
    assert_eq!(outcome.tracks[0].track_id, "a");
    assert!(!outcome.tracks[0].ok);
    assert!(outcome.tracks[0].pcm.is_none());
    assert_eq!(outcome.tracks[0].issues[0].code, "E_LOAD_FAILED");
    assert_eq!(outcome.tracks[0].issues[0].path, "");
    assert!(outcome.tracks[0].issues[0]
        .message
        .contains("library directory"));
}

#[test]
fn missing_library_io_failure_and_non_builtin_synth_type_fail_tracks() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // A regular file where the library directory is expected: I/O failure for every track.
    let blocker = root.path().join("blocker");
    fs::write(&blocker, b"file").expect("write blocker");
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track("t", "tone", "default", vec![note(60, 0, 48, 100)])],
        ),
        Some(&blocker),
    );
    assert!(outcome.ok);
    assert!(!outcome.tracks[0].ok);
    assert!(outcome.tracks[0]
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path.is_empty()));
    assert_english_and_no_absolute_paths(&outcome.tracks[0].issues, &[&blocker, root.path()]);

    // Non-builtin type "synth" is not supported for project rendering.
    install_manifest(
        &library,
        "FakeSynth",
        &manifest(
            "fake_synth",
            "synth",
            "",
            json!([{ "id": "lead", "name": "Lead" }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track("t", "fake_synth", "lead", vec![note(60, 0, 48, 100)])],
        ),
        Some(&library),
    );
    assert!(outcome.ok);
    assert!(!outcome.tracks[0].ok);
    let issue = &outcome.tracks[0].issues[0];
    assert_eq!(issue.code, "E_LOAD_FAILED");
    assert_eq!(issue.path, "");
    assert!(issue
        .message
        .contains("not supported for project rendering"));
}

// ---------------------------------------------------------------------------
// SF2 / SF3 rendering
// ---------------------------------------------------------------------------

#[test]
fn sf2_renders_bank_program_and_isolates_failures_and_tails_are_truncated() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Font");
    fs::create_dir_all(&folder).expect("create folder");
    // Bank 1 program 3 maps to the 880 Hz sample; bank 0 program 0 to 440 Hz.
    fs::write(
        folder.join("Test.sf2"),
        build_sf2_custom(&[440.0, 880.0], &[("Low", 0, 0, 0), ("High", 3, 1, 1)]),
    )
    .expect("write sf2");
    install_manifest(
        &library,
        "Font",
        &manifest(
            "font",
            "sf2",
            "Font/Test.sf2",
            json!([
                { "id": "low", "name": "Low", "program": 0, "bank": 0 },
                { "id": "high", "name": "High", "program": 3.0, "bank": 1.0 },
                { "id": "wrong", "name": "Wrong", "program": 4, "bank": 1 }
            ]),
        ),
    );

    // 0.2 s length with a 0.05 s note: release tail continues past note_off.
    let json = project_json(
        480,
        120.0,
        192,
        vec![
            track("high", "font", "high", vec![note(60, 0, 48, 100)]),
            track("low", "font", "low", vec![note(60, 0, 48, 100)]),
            track("wrong", "font", "wrong", vec![note(60, 0, 48, 100)]),
        ],
    );
    let outcome = render_project_tracks(&json, Some(&library));
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.frames, 8_820);
    let high = outcome.tracks[0].pcm.as_ref().expect("high pcm");
    let low = outcome.tracks[1].pcm.as_ref().expect("low pcm");
    assert_eq!(high.len(), 8_820);
    assert_eq!(low.len(), 8_820);
    assert!(high.iter().any(|sample| sample.unsigned_abs() >= 1_000));
    assert_ne!(high, low, "bank/program must select different instruments");
    // note_off at 48 ticks = 0.05 s = 2205 frames; default 10 ms release tail remains audible.
    assert!(high[2_210..2_260]
        .iter()
        .any(|sample| sample.unsigned_abs() > 100));
    // Output is truncated at frames: still exactly the requested length and no panic.
    assert_eq!(high.len(), 8_820);

    // A release tail that would continue past the project end is cut at `frames`:
    // 48 ticks = 0.05 s = 2205 frames; note_off at 44 ticks = 2021, release goes past 2205.
    let truncated = render_project_tracks(
        &project_json(
            480,
            120.0,
            48,
            vec![track("t", "font", "high", vec![note(60, 0, 44, 100)])],
        ),
        Some(&library),
    );
    assert!(truncated.ok, "issues: {:?}", truncated.issues);
    let pcm = truncated.tracks[0].pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 2_205);
    assert!(pcm[2_021..2_205]
        .iter()
        .any(|sample| sample.unsigned_abs() > 100));
    assert!(pcm.iter().any(|sample| sample.unsigned_abs() >= 1_000));

    let wrong = &outcome.tracks[2];
    assert!(!wrong.ok);
    assert!(wrong.pcm.is_none());
    assert!(wrong
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path == "Test.sf2"));
    assert_english_and_no_absolute_paths(&wrong.issues, &[&library, root.path()]);
}

#[test]
fn sf3_fixture_renders_non_silent_pcm_with_exact_length() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("DummySf3");
    fs::create_dir_all(&folder).expect("create folder");
    fs::write(folder.join("dummy.sf3"), DUMMY_SF3).expect("write sf3");
    install_manifest(
        &library,
        "DummySf3",
        &manifest(
            "sf3_src",
            "sf2",
            "DummySf3/dummy.sf3",
            json!([{ "id": "dummy", "name": "Dummy", "program": 0, "bank": 0 }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track("t", "sf3_src", "dummy", vec![note(60, 0, 240, 100)])],
        ),
        Some(&library),
    );
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.frames, 22_050);
    let rendered = &outcome.tracks[0];
    assert!(rendered.ok, "issues: {:?}", rendered.issues);
    let pcm = rendered.pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 22_050);
    assert!(
        pcm.iter().any(|sample| sample.unsigned_abs() >= 1_000),
        "dummy.sf3 render must not be silent"
    );
}

// ---------------------------------------------------------------------------
// SFZ rendering
// ---------------------------------------------------------------------------

#[test]
fn sfz_matches_velocity_and_resamples_with_linear_interpolation() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Sfz");
    fs::create_dir_all(&folder).expect("create sfz folder");
    // 22050 Hz impulse: step for pitch 60 is 0.5, so frame 1 interpolates to 0.25.
    write_wav_i16(&folder.join("impulse.wav"), 22_050, 1, &[16_384, 0, 0, 0]);
    write_constant_wav(&folder.join("soft.wav"), 44_100, 0.25, 4_000);
    write_constant_wav(&folder.join("loud.wav"), 44_100, 0.5, 4_000);
    fs::write(
        folder.join("inst.sfz"),
        "<region> sample=impulse.wav pitch_keycenter=60\n\
         <region> sample=loud.wav pitch_keycenter=60 lovel=1 hivel=99\n\
         <region> sample=soft.wav pitch_keycenter=60 lovel=100 hivel=127\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "Sfz",
        &manifest(
            "sfz_src",
            "sfz",
            "Sfz/inst.sfz",
            json!([{ "id": "custom", "name": "Custom" }]),
        ),
    );
    // First region matches pitch 60 velocity 100; for impulse resampling check use
    // a separate sfz file with only the impulse region.
    fs::write(
        folder.join("impulse.sfz"),
        "<region> sample=impulse.wav pitch_keycenter=60\n",
    )
    .expect("write impulse sfz");

    let json = project_json(
        480,
        120.0,
        480,
        vec![
            // Track 1: impulse at pitch 60 (velocity 100 -> impulse region first in inst.sfz).
            track("resample", "sfz_src", "custom", vec![note(60, 0, 48, 100)]),
        ],
    );
    let outcome = render_project_tracks(&json, Some(&library));
    assert!(outcome.ok);
    assert!(outcome.tracks[0].ok, "{:?}", outcome.tracks[0].issues);
    let pcm = outcome.tracks[0].pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 22_050);
    assert_eq!(pcm[0], 16_384);
    assert!(
        (8_000..=8_400).contains(&i32::from(pcm[1])),
        "expected interpolated 0.25 sample, got {}",
        pcm[1]
    );
    assert_eq!(pcm[2], 0);
    // Hard stop at 48 ticks = 0.05 s = 2205 frames; sample/region has no tail.
    assert_eq!(pcm[2_205], 0);

    // Velocity selection: 50 -> loud.wav (0.5), 100 -> soft.wav (0.25).
    fs::write(
        folder.join("velocity.sfz"),
        "<region> sample=loud.wav pitch_keycenter=60 lovel=1 hivel=99\n\
         <region> sample=soft.wav pitch_keycenter=60 lovel=100 hivel=127\n",
    )
    .expect("write velocity sfz");
    install_manifest(
        &library,
        "Sfz",
        &manifest(
            "sfz_src",
            "sfz",
            "Sfz",
            json!([
                { "id": "inst", "name": "Inst" },
                { "id": "impulse", "name": "Impulse" },
                { "id": "velocity", "name": "Velocity" }
            ]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track(
                "t",
                "sfz_src",
                "velocity",
                vec![note(60, 0, 48, 50), note(60, 96, 48, 100)],
            )],
        ),
        Some(&library),
    );
    assert!(outcome.tracks[0].ok, "{:?}", outcome.tracks[0].issues);
    let pcm = outcome.tracks[0].pcm.as_ref().expect("pcm");
    assert_eq!(pcm[0], 16_384);
    assert_eq!(pcm[2_204], 16_384);
    assert_eq!(pcm[2_205], 0, "note 1 hard stops at note_off");
    assert_eq!(pcm[3_000], 0, "gap before second note");
    assert_eq!(pcm[4_410], 8_192);
}

#[test]
fn sfz_fallback_uses_next_matching_region_when_first_sample_is_corrupt() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("SfzFallback");
    fs::create_dir_all(&folder).expect("create sfz folder");
    fs::write(folder.join("bad.wav"), b"not a wav").expect("write bad wav");
    write_constant_wav(&folder.join("good.wav"), 44_100, 0.5, 4_000);
    fs::write(
        folder.join("fallback.sfz"),
        "<region> sample=bad.wav pitch_keycenter=60\n\
         <region> sample=good.wav pitch_keycenter=60\n",
    )
    .expect("write fallback sfz");
    install_manifest(
        &library,
        "SfzFallback",
        &manifest(
            "sfz_fallback",
            "sfz",
            "SfzFallback",
            json!([{ "id": "fallback", "name": "Fallback" }]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track(
                "t",
                "sfz_fallback",
                "fallback",
                vec![note(60, 0, 48, 100)],
            )],
        ),
        Some(&library),
    );
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let rendered = &outcome.tracks[0];
    assert!(rendered.ok, "issues: {:?}", rendered.issues);
    let pcm = rendered.pcm.as_ref().expect("pcm");
    assert_eq!(pcm.len(), 22_050);
    assert!(
        pcm.iter().any(|sample| sample.unsigned_abs() >= 1_000),
        "fallback sample must produce non-silent output"
    );
    assert_eq!(pcm[0], 16_384, "output must come from good.wav");
}

#[test]
fn sfz_fails_whole_track_without_usable_region_or_with_unsafe_sample() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("SfzFail");
    fs::create_dir_all(&folder).expect("create sfz folder");
    write_constant_wav(&root.path().join("outside.wav"), 44_100, 0.5, 4_000);
    fs::write(
        folder.join("range.sfz"),
        "<region> sample=missing_sample.wav pitch_keycenter=60 lokey=100 hikey=127\n",
    )
    .expect("write range sfz");
    fs::write(
        folder.join("unsafe.sfz"),
        "<region> sample=../outside.wav pitch_keycenter=60\n",
    )
    .expect("write unsafe sfz");
    install_manifest(
        &library,
        "SfzFail",
        &manifest(
            "sfz_fail",
            "sfz",
            "SfzFail",
            json!([
                { "id": "range", "name": "Range" },
                { "id": "unsafe", "name": "Unsafe" }
            ]),
        ),
    );
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![
                track("range", "sfz_fail", "range", vec![note(60, 0, 48, 100)]),
                track("unsafe", "sfz_fail", "unsafe", vec![note(60, 0, 48, 100)]),
            ],
        ),
        Some(&library),
    );
    assert!(outcome.ok);
    for (track, path) in outcome.tracks.iter().zip(["range.sfz", "unsafe.sfz"]) {
        assert!(!track.ok);
        assert!(track.pcm.is_none());
        assert!(track
            .issues
            .iter()
            .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path == path));
        assert_english_and_no_absolute_paths(&track.issues, &[&library, root.path()]);
    }
}

// ---------------------------------------------------------------------------
// BTPR binary container
// ---------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
struct ParsedContainer {
    header: Value,
    payload: Vec<u8>,
}

fn parse_container(bytes: &[u8]) -> ParsedContainer {
    assert!(bytes.len() >= 8, "container too short");
    assert_eq!(&bytes[0..4], b"BTPR");
    let header_length = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    assert!(
        8 + header_length <= bytes.len(),
        "header_length out of bounds"
    );
    let header: Value =
        serde_json::from_slice(&bytes[8..8 + header_length]).expect("header is JSON");
    let payload = bytes[8 + header_length..].to_vec();

    assert_eq!(header["version"], json!(1));
    assert_eq!(header["sample_rate"], json!(44_100));
    assert_eq!(header["channels"], json!(1));
    assert_eq!(header["encoding"], json!("i16le"));
    let tracks = header["tracks"].as_array().expect("tracks array");
    let mut total_payload = 0usize;
    if header["ok"] == json!(true) {
        assert_eq!(header["issues"], json!([]));
        let frames = header["frames"].as_u64().expect("frames") as usize;
        for track in tracks {
            assert!(track["track_id"].is_string());
            let ok = track["ok"].as_bool().expect("track ok");
            let byte_length = track["byte_length"].as_u64().expect("byte_length") as usize;
            let issues = track["issues"].as_array().expect("track issues");
            if ok {
                assert_eq!(byte_length, frames * 2);
                assert!(issues.is_empty());
            } else {
                assert_eq!(byte_length, 0);
                assert!(!issues.is_empty());
            }
            total_payload += byte_length;
        }
    } else {
        assert_eq!(header["frames"], json!(0));
        assert!(tracks.is_empty());
        assert!(!header["issues"].as_array().expect("issues").is_empty());
        total_payload = 0;
    }
    assert_eq!(payload.len(), total_payload);
    assert_eq!(8 + header_length + payload.len(), bytes.len());
    ParsedContainer { header, payload }
}

#[test]
fn encode_render_container_writes_payload_in_track_order_and_failure_shape() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Tone");
    write_constant_wav(&folder.join("tone.wav"), 44_100, 0.5, 64);
    install_manifest(
        &library,
        "Tone",
        &manifest(
            "tone",
            "wav-folder",
            "Tone",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let json = project_json(
        480,
        120.0,
        480,
        vec![
            track("ok_track", "tone", "default", vec![note(60, 0, 48, 100)]),
            track("bad_track", "missing", "p", vec![note(60, 0, 48, 100)]),
        ],
    );
    let outcome = render_project_tracks(&json, Some(&library));
    let bytes = encode_render_container(&outcome);
    let parsed = parse_container(&bytes);
    assert_eq!(parsed.header["ok"], json!(true));
    assert_eq!(parsed.header["frames"], json!(22_050));
    let tracks = parsed.header["tracks"].as_array().expect("tracks");
    assert_eq!(tracks.len(), 2);
    assert_eq!(tracks[0]["track_id"], json!("ok_track"));
    assert_eq!(tracks[0]["ok"], json!(true));
    assert_eq!(tracks[0]["byte_length"], json!(22_050 * 2));
    assert_eq!(tracks[1]["track_id"], json!("bad_track"));
    assert_eq!(tracks[1]["ok"], json!(false));
    assert_eq!(tracks[1]["byte_length"], json!(0));
    assert!(!tracks[1]["issues"].as_array().expect("issues").is_empty());

    let pcm = outcome.tracks[0].pcm.as_ref().expect("pcm");
    let mut expected_payload = Vec::new();
    for sample in pcm {
        expected_payload.extend_from_slice(&sample.to_le_bytes());
    }
    assert_eq!(parsed.payload, expected_payload);

    // Per-track JSON serialization for direct callers omits `pcm`.
    let serialized = serde_json::to_value(&outcome).expect("serialize outcome");
    for track in serialized["tracks"].as_array().expect("tracks") {
        assert!(track.get("pcm").is_none());
    }
    assert_eq!(serialized["encoding"], json!("i16le"));

    // Request failure container: empty tracks, frames 0, payload empty, issues present.
    let failed = render_project_tracks("not json", None);
    let failed_parsed = parse_container(&encode_render_container(&failed));
    assert_eq!(failed_parsed.header["ok"], json!(false));
    assert_eq!(failed_parsed.header["tracks"], json!([]));
    assert!(failed_parsed.payload.is_empty());
    assert_eq!(failed_parsed.header["encoding"], json!("i16le"));
}

#[test]
fn failed_track_pcm_is_none_and_ok_track_pcm_has_exact_frames() {
    let outcome = render_project_tracks(
        &project_json(
            480,
            120.0,
            480,
            vec![track("f", "missing", "p", vec![note(60, 0, 48, 100)])],
        ),
        None,
    );
    assert!(outcome.ok);
    let track: &ProjectRenderTrack = &outcome.tracks[0];
    assert!(!track.ok);
    assert!(track.pcm.is_none());
    assert!(!track.issues.is_empty());
    assert_eq!(outcome.frames, 22_050);
}

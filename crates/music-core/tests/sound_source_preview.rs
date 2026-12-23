use std::fs;
use std::io::Cursor;
use std::path::Path;

use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use music_core::{preview_sound_source, SoundSourcePreview, ValidationIssue, BUILTIN_SOURCE_ID};
use serde_json::{json, Value};

const PREVIEW_SAMPLE_RATE: u32 = 44_100;
const PREVIEW_TOTAL_FRAMES: usize = 154_350;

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

fn write_tone(path: &Path, sample_rate: u32, frequency: f64, frames: usize) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create wav parent");
    }
    let spec = WavSpec {
        channels: 1,
        sample_rate,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut writer = WavWriter::create(path, spec).expect("create wav");
    for index in 0..frames {
        let t = index as f64 / sample_rate as f64;
        let value = (t * frequency * std::f64::consts::TAU).sin() * 0.5;
        writer
            .write_sample((value * 32_767.0).round() as i16)
            .expect("write wav sample");
    }
    writer.finalize().expect("finalize wav");
}

fn base64_decode(input: &str) -> Vec<u8> {
    assert_eq!(input.len() % 4, 0, "base64 length must be a multiple of 4");
    assert!(!input.contains('\n'), "base64 must not contain newlines");
    assert!(!input.contains('\r'), "base64 must not contain newlines");
    fn value(byte: u8) -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some((byte - b'A') as u32),
            b'a'..=b'z' => Some((byte - b'a' + 26) as u32),
            b'0'..=b'9' => Some((byte - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            b'=' => Some(0),
            _ => None,
        }
    }
    let bytes = input.as_bytes();
    let mut output = Vec::new();
    for chunk in bytes.chunks(4) {
        let values: Vec<u32> = chunk
            .iter()
            .map(|byte| value(*byte).expect("base64 alphabet"))
            .collect();
        output.push(((values[0] << 2) | (values[1] >> 4)) as u8);
        if chunk[2] != b'=' {
            output.push(((values[1] << 4) | (values[2] >> 2)) as u8);
        }
        if chunk[3] != b'=' {
            output.push(((values[2] << 6) | values[3]) as u8);
        }
    }
    output
}

fn decode_preview_audio(preview: &SoundSourcePreview) -> Vec<i16> {
    assert!(preview.ok, "issues: {:?}", preview.issues);
    assert_eq!(preview.mime, "audio/wav");
    assert!(preview.issues.is_empty());
    assert!(!preview.audio_base64.is_empty());
    let wav = base64_decode(&preview.audio_base64);
    assert_eq!(wav.len(), 44 + PREVIEW_TOTAL_FRAMES * 2);
    let mut reader = WavReader::new(Cursor::new(wav)).expect("valid WAV");
    let spec = reader.spec();
    assert_eq!(spec.channels, 1);
    assert_eq!(spec.sample_rate, PREVIEW_SAMPLE_RATE);
    assert_eq!(spec.bits_per_sample, 16);
    assert_eq!(spec.sample_format, SampleFormat::Int);
    assert_eq!(reader.len(), PREVIEW_TOTAL_FRAMES as u32);
    let samples: Vec<i16> = reader
        .samples::<i16>()
        .map(|sample| sample.expect("decode sample"))
        .collect();
    assert_eq!(samples.len(), PREVIEW_TOTAL_FRAMES);
    assert!(
        samples.iter().any(|sample| sample.unsigned_abs() >= 1000),
        "preview must not be silent"
    );
    samples
}

fn assert_failed(preview: &SoundSourcePreview, code: &str, expected_path: Option<&str>) {
    assert!(!preview.ok, "expected failure, got ok");
    assert_eq!(preview.mime, "");
    assert_eq!(preview.audio_base64, "");
    assert!(!preview.issues.is_empty());
    let issue = preview
        .issues
        .iter()
        .find(|issue| issue.code == code)
        .unwrap_or_else(|| panic!("expected {code}, got {:?}", preview.issues));
    if let Some(path) = expected_path {
        assert_eq!(issue.path, path, "issues: {:?}", preview.issues);
    }
    assert!(issue.hint.as_deref().is_some_and(|hint| !hint.is_empty()));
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

// ---------------------------------------------------------------------------
// Minimal SF2 builder (one preset mapped to one sample)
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
    assert_eq!(record.len(), 38);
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
    assert_eq!(record.len(), 22);
    record
}

fn sample_header(name: &str, start: i32, end: i32) -> Vec<u8> {
    let mut record = fixed_name(name, 20);
    record.extend_from_slice(&start.to_le_bytes());
    record.extend_from_slice(&end.to_le_bytes());
    record.extend_from_slice(&0i32.to_le_bytes()); // loop start
    record.extend_from_slice(&0i32.to_le_bytes()); // loop end
    record.extend_from_slice(&44_100i32.to_le_bytes());
    record.push(60); // original_pitch
    record.push(0); // pitch_correction
    record.extend_from_slice(&0u16.to_le_bytes()); // link
    record.extend_from_slice(&1u16.to_le_bytes()); // sample_type mono
    assert_eq!(record.len(), 46);
    record
}

/// Build a minimal SF2 with one instrument per sample (one region each) and presets
/// mapping to instrument indices: `(name, program, bank, instrument_index)`.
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
        igen.extend_from_slice(&generator_record(53, index as u16)); // SAMPLE_ID
    }
    shdr.extend_from_slice(&fixed_name("EOS", 46));
    inst.extend_from_slice(&instrument_record("EOI", samples.len() as u16));
    ibag.extend_from_slice(&zone_record(samples.len() as u16));
    igen.extend_from_slice(&generator_record(0, 0)); // generator terminator
    let sdta = riff_list(b"sdta", &riff_chunk(b"smpl", &sample_bytes));

    let mut phdr = Vec::new();
    let mut pbag = Vec::new();
    let mut pgen = Vec::new();
    for (index, (name, program, bank, instrument)) in presets.iter().enumerate() {
        phdr.extend_from_slice(&preset_record(name, *program, *bank, index as u16));
        pbag.extend_from_slice(&zone_record(index as u16));
        pgen.extend_from_slice(&generator_record(41, *instrument as u16)); // INSTRUMENT
    }
    let count = presets.len() as u16;
    phdr.extend_from_slice(&preset_record("EOP", 0, 0, count));
    pbag.extend_from_slice(&zone_record(count));
    pgen.extend_from_slice(&generator_record(0, 0)); // generator terminator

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

fn build_minimal_sf2(program: u16, bank: u16) -> Vec<u8> {
    build_sf2_custom(&[440.0], &[("Piano", program, bank, 0)])
}

// ---------------------------------------------------------------------------
// Synth preview + source/preset resolution
// ---------------------------------------------------------------------------

#[test]
fn builtin_synth_preview_renders_valid_fixed_length_wav_without_library() {
    for preset in ["square_lead", "triangle_bass", "noise_perc"] {
        let preview = preview_sound_source(BUILTIN_SOURCE_ID, preset, None);
        let samples = decode_preview_audio(&preview);
        assert_eq!(samples.len(), PREVIEW_TOTAL_FRAMES);
    }
    // A broken/unset library directory does not affect the built-in synth.
    let missing = tempfile::tempdir()
        .expect("temp dir")
        .path()
        .join("missing");
    let preview = preview_sound_source(BUILTIN_SOURCE_ID, "square_lead", Some(&missing));
    decode_preview_audio(&preview);
}

#[test]
fn preview_reports_source_and_preset_errors_without_panicking() {
    let builtin_missing_preset = preview_sound_source(BUILTIN_SOURCE_ID, "ghost", None);
    assert_failed(&builtin_missing_preset, "E_PRESET_NOT_FOUND", Some(""));
    assert_no_absolute_paths(&builtin_missing_preset.issues, &[Path::new("/tmp")]);

    // Non-builtin source requires a library directory.
    let no_library = preview_sound_source("missing_source", "default", None);
    assert_failed(&no_library, "E_LOAD_FAILED", Some(""));

    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    fs::create_dir_all(&library).expect("create library");
    let unknown = preview_sound_source("missing_source", "default", Some(&library));
    assert_failed(&unknown, "E_SOURCE_NOT_FOUND", Some(""));

    // A missing library path (resolved, but absent on disk) is "not installed".
    let absent = preview_sound_source(
        "missing_source",
        "default",
        Some(&root.path().join("absent")),
    );
    assert_failed(&absent, "E_SOURCE_NOT_FOUND", Some(""));

    // A library path that is a regular file is an I/O failure.
    let blocker = root.path().join("blocker");
    fs::write(&blocker, b"file").expect("write blocker");
    let io_failure = preview_sound_source("missing_source", "default", Some(&blocker));
    assert_failed(&io_failure, "E_LOAD_FAILED", None);
    assert_no_absolute_paths(&io_failure.issues, &[&blocker, &library]);

    // Invalid manifests are ignored (reported by list_sound_sources instead).
    install_manifest(
        &library,
        "invalid",
        &json!({ "id": "only_invalid", "version": "1.0.0" }),
    );
    let invalid_only = preview_sound_source("only_invalid", "default", Some(&library));
    assert_failed(&invalid_only, "E_SOURCE_NOT_FOUND", Some(""));

    // Preset lookup happens before resource resolution.
    let folder = library.join("MissingAsset");
    fs::create_dir_all(&folder).expect("create folder");
    install_manifest(
        &library,
        "MissingAsset",
        &manifest(
            "preset_first",
            "wav-folder",
            "MissingAsset",
            json!([{ "id": "known", "name": "Known" }]),
        ),
    );
    let missing_preset = preview_sound_source("preset_first", "unknown", Some(&library));
    assert_failed(&missing_preset, "E_PRESET_NOT_FOUND", Some(""));
    let missing_asset = preview_sound_source("preset_first", "known", Some(&library));
    assert_failed(&missing_asset, "E_LOAD_FAILED", None);
}

#[test]
fn duplicate_ids_keep_the_first_valid_manifest_by_file_name() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let first_folder = library.join("a");
    fs::create_dir_all(&first_folder).expect("create first folder");
    write_tone(&first_folder.join("a.wav"), 44_100, 440.0, 8_000);
    install_manifest(
        &library,
        "a",
        &manifest(
            "dup_id",
            "wav-folder",
            "a",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );

    let second_folder = library.join("b");
    fs::create_dir_all(&second_folder).expect("create second folder");
    fs::write(second_folder.join("b.wav"), b"not a wav").expect("write bad wav");
    install_manifest(
        &library,
        "b",
        &manifest(
            "dup_id",
            "wav-folder",
            "b",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );

    let preview = preview_sound_source("dup_id", "default", Some(&library));
    decode_preview_audio(&preview);
}

// ---------------------------------------------------------------------------
// WAV-folder preview
// ---------------------------------------------------------------------------

#[test]
fn wav_folder_preview_uses_sorted_first_wav_and_supports_flat_layout() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Tone");
    fs::create_dir_all(&folder).expect("create folder");
    write_tone(&folder.join("a_good.wav"), 44_100, 440.0, 8_000);
    fs::write(folder.join("z_bad.wav"), b"not a wav").expect("write corrupt wav");
    install_manifest(
        &library,
        "Tone",
        &manifest(
            "tone_wav",
            "wav-folder",
            "Tone",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let preview = preview_sound_source("tone_wav", "default", Some(&library));
    decode_preview_audio(&preview);

    // Legacy v1.1 flat layout: manifest at library root pointing at a root directory.
    let flat_folder = library.join("wavs");
    fs::create_dir_all(&flat_folder).expect("create flat dir");
    write_tone(&flat_folder.join("tone.wav"), 22_050, 330.0, 4_000);
    install_manifest(
        &library,
        "legacy",
        &manifest(
            "legacy_wav",
            "wav-folder",
            "wavs",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let preview = preview_sound_source("legacy_wav", "default", Some(&library));
    decode_preview_audio(&preview);
}

#[test]
fn wav_folder_preview_sorts_nested_wavs_by_relative_utf8_path() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Nested");
    fs::create_dir_all(folder.join("a")).expect("create a dir");
    fs::create_dir_all(folder.join("b")).expect("create b dir");
    // "a/x.wav" sorts before "b/a.wav" by relative `/`-joined UTF-8 path.
    write_tone(&folder.join("a/x.wav"), 44_100, 440.0, 8_000);
    fs::write(folder.join("b/a.wav"), b"not a wav").expect("write corrupt wav");
    install_manifest(
        &library,
        "Nested",
        &manifest(
            "nested_wav",
            "wav-folder",
            "Nested",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let first = preview_sound_source("nested_wav", "default", Some(&library));
    decode_preview_audio(&first);
    let second = preview_sound_source("nested_wav", "default", Some(&library));
    assert!(second.ok, "issues: {:?}", second.issues);
    assert_eq!(first.audio_base64, second.audio_base64);
}

#[test]
fn wav_folder_preview_rejects_missing_corrupt_and_empty_sources() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let corrupt_folder = library.join("Corrupt");
    fs::create_dir_all(&corrupt_folder).expect("create folder");
    fs::write(corrupt_folder.join("bad.wav"), b"not a wav").expect("write corrupt wav");
    install_manifest(
        &library,
        "Corrupt",
        &manifest(
            "corrupt_wav",
            "wav-folder",
            "Corrupt",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let corrupt = preview_sound_source("corrupt_wav", "default", Some(&library));
    assert_failed(&corrupt, "E_LOAD_FAILED", Some("bad.wav"));
    assert_no_absolute_paths(&corrupt.issues, &[&library, root.path()]);

    let empty_folder = library.join("Empty");
    fs::create_dir_all(&empty_folder).expect("create folder");
    install_manifest(
        &library,
        "Empty",
        &manifest(
            "empty_wav",
            "wav-folder",
            "Empty",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let empty = preview_sound_source("empty_wav", "default", Some(&library));
    assert_failed(&empty, "E_LOAD_FAILED", None);

    install_manifest(
        &library,
        "MissingDir",
        &manifest(
            "missing_dir_wav",
            "wav-folder",
            "MissingDir",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let missing = preview_sound_source("missing_dir_wav", "default", Some(&library));
    assert_failed(&missing, "E_LOAD_FAILED", None);
}

// ---------------------------------------------------------------------------
// SFZ preview
// ---------------------------------------------------------------------------

#[test]
fn sfz_preview_renders_from_directory_and_single_file_with_unknown_opcodes() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let folder = library.join("Sfz");
    fs::create_dir_all(&folder).expect("create sfz folder");
    write_tone(&folder.join("samples/tone.wav"), 44_100, 440.0, 8_000);
    fs::write(
        folder.join("instrument.sfz"),
        "// comment\n<global> unknown_global=1\n<group> lovel=10\n<region> sample=samples\\\\tone.wav pitch_keycenter=60 lokey=0 hikey=127 lovel=100 hivel=127 unknown_opcode=ignored\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "Sfz",
        &manifest(
            "sfz_dir",
            "sfz",
            "Sfz",
            json!([{ "id": "instrument", "name": "Instrument" }]),
        ),
    );
    let preview = preview_sound_source("sfz_dir", "instrument", Some(&library));
    decode_preview_audio(&preview);

    // Single-file manifest path uses that file and the manifest preset id.
    let single = library.join("Single");
    fs::create_dir_all(&single).expect("create single folder");
    write_tone(&single.join("tone.wav"), 44_100, 550.0, 8_000);
    fs::write(
        single.join("inst.sfz"),
        "<region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write single sfz");
    install_manifest(
        &library,
        "Single",
        &manifest(
            "sfz_single",
            "sfz",
            "Single/inst.sfz",
            json!([{ "id": "custom_preset", "name": "Custom" }]),
        ),
    );
    let preview = preview_sound_source("sfz_single", "custom_preset", Some(&library));
    decode_preview_audio(&preview);
}

#[test]
fn sfz_preview_selects_derived_preset_id_in_directory() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Multi");
    fs::create_dir_all(folder.join("sub")).expect("create folder");
    write_tone(&folder.join("sub/tone.wav"), 44_100, 440.0, 8_000);
    // The root file would fail if selected (missing sample); the derived `sub_a` file is good.
    fs::write(
        folder.join("a.sfz"),
        "<region> sample=missing.wav pitch_keycenter=60\n",
    )
    .expect("write root sfz");
    fs::write(
        folder.join("sub/a.sfz"),
        "<region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write sub sfz");
    install_manifest(
        &library,
        "Multi",
        &manifest(
            "sfz_multi",
            "sfz",
            "Multi",
            json!([
                { "id": "a", "name": "A" },
                { "id": "sub_a", "name": "Sub A" }
            ]),
        ),
    );
    let preview = preview_sound_source("sfz_multi", "sub_a", Some(&library));
    decode_preview_audio(&preview);

    let missing_id = preview_sound_source("sfz_multi", "ghost", Some(&library));
    assert_failed(&missing_id, "E_PRESET_NOT_FOUND", Some(""));
}

#[test]
fn sfz_preview_rejects_unsafe_samples_and_unmatched_regions() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    // Outside sample must never be read.
    write_tone(&root.path().join("outside.wav"), 44_100, 440.0, 8_000);

    let unsafe_folder = library.join("Unsafe");
    fs::create_dir_all(&unsafe_folder).expect("create folder");
    fs::write(
        unsafe_folder.join("unsafe.sfz"),
        "<region> sample=../outside.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "Unsafe",
        &manifest(
            "sfz_unsafe",
            "sfz",
            "Unsafe",
            json!([{ "id": "unsafe", "name": "Unsafe" }]),
        ),
    );
    let unsafe_preview = preview_sound_source("sfz_unsafe", "unsafe", Some(&library));
    assert_failed(&unsafe_preview, "E_LOAD_FAILED", Some("unsafe.sfz"));
    assert_no_absolute_paths(&unsafe_preview.issues, &[&library, root.path()]);

    let absolute_folder = library.join("Absolute");
    fs::create_dir_all(&absolute_folder).expect("create folder");
    fs::write(
        absolute_folder.join("abs.sfz"),
        "<region> sample=/tmp/outside.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "Absolute",
        &manifest(
            "sfz_absolute",
            "sfz",
            "Absolute",
            json!([{ "id": "abs", "name": "Absolute" }]),
        ),
    );
    let absolute = preview_sound_source("sfz_absolute", "abs", Some(&library));
    assert_failed(&absolute, "E_LOAD_FAILED", Some("abs.sfz"));

    let bad_range = library.join("Range");
    fs::create_dir_all(&bad_range).expect("create folder");
    write_tone(&bad_range.join("tone.wav"), 44_100, 440.0, 8_000);
    fs::write(
        bad_range.join("range.sfz"),
        "<region> sample=tone.wav lokey=100 hikey=127\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "Range",
        &manifest(
            "sfz_range",
            "sfz",
            "Range",
            json!([{ "id": "range", "name": "Range" }]),
        ),
    );
    let range_preview = preview_sound_source("sfz_range", "range", Some(&library));
    assert_failed(&range_preview, "E_LOAD_FAILED", Some("range.sfz"));

    let bad_sample = library.join("BadSample");
    fs::create_dir_all(&bad_sample).expect("create folder");
    fs::write(bad_sample.join("bad.wav"), b"not a wav").expect("write bad wav");
    fs::write(
        bad_sample.join("bad.sfz"),
        "<region> sample=bad.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "BadSample",
        &manifest(
            "sfz_bad_sample",
            "sfz",
            "BadSample",
            json!([{ "id": "bad", "name": "Bad" }]),
        ),
    );
    let bad_preview = preview_sound_source("sfz_bad_sample", "bad", Some(&library));
    assert_failed(&bad_preview, "E_LOAD_FAILED", Some("bad.sfz"));

    // Present but non-numeric numeric opcodes make the region unusable.
    let bad_numeric = library.join("BadNumeric");
    fs::create_dir_all(&bad_numeric).expect("create folder");
    write_tone(&bad_numeric.join("tone.wav"), 44_100, 440.0, 8_000);
    fs::write(
        bad_numeric.join("bad_numeric.sfz"),
        "<region> sample=tone.wav pitch_keycenter=60 hikey=abc\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "BadNumeric",
        &manifest(
            "sfz_bad_numeric",
            "sfz",
            "BadNumeric",
            json!([{ "id": "bad_numeric", "name": "Bad Numeric" }]),
        ),
    );
    let bad_numeric_preview =
        preview_sound_source("sfz_bad_numeric", "bad_numeric", Some(&library));
    assert_failed(
        &bad_numeric_preview,
        "E_LOAD_FAILED",
        Some("bad_numeric.sfz"),
    );
}

#[test]
fn preview_rejects_colon_paths_in_manifest_and_sfz_samples() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let colon_folder = library.join("ColonPath");
    fs::create_dir_all(&colon_folder).expect("create folder");
    install_manifest(
        &library,
        "ColonPath",
        &manifest(
            "colon_manifest",
            "wav-folder",
            "ColonPath/sub/C:evil.wav",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let colon_manifest = preview_sound_source("colon_manifest", "default", Some(&library));
    assert_failed(&colon_manifest, "E_LOAD_FAILED", Some(""));

    let sfz_folder = library.join("ColonSample");
    fs::create_dir_all(sfz_folder.join("samples")).expect("create sfz folder");
    write_tone(&sfz_folder.join("samples/tone.wav"), 44_100, 440.0, 8_000);
    fs::write(
        sfz_folder.join("colon.sfz"),
        "<region> sample=samples/C:evil.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "ColonSample",
        &manifest(
            "colon_sfz",
            "sfz",
            "ColonSample",
            json!([{ "id": "colon", "name": "Colon" }]),
        ),
    );
    let colon_sfz = preview_sound_source("colon_sfz", "colon", Some(&library));
    assert_failed(&colon_sfz, "E_LOAD_FAILED", Some("colon.sfz"));
    assert_no_absolute_paths(&colon_sfz.issues, &[&library, root.path()]);
}

#[test]
fn preview_rejects_windows_reserved_device_names_in_manifest_and_sfz_samples() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let folder = library.join("ReservedName");
    fs::create_dir_all(&folder).expect("create folder");
    install_manifest(
        &library,
        "ReservedName",
        &manifest(
            "reserved_manifest",
            "wav-folder",
            "ReservedName/sub/NUL.wav",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let reserved_manifest = preview_sound_source("reserved_manifest", "default", Some(&library));
    assert_failed(&reserved_manifest, "E_LOAD_FAILED", Some(""));

    let sfz_folder = library.join("ReservedSample");
    fs::create_dir_all(sfz_folder.join("samples")).expect("create sfz folder");
    // On Unix a real `COM1.wav` exists so the sample would render without the reserved-name
    // check; Windows cannot create reserved device names, so the literal path is enough.
    #[cfg(unix)]
    write_tone(&sfz_folder.join("samples/COM1.wav"), 44_100, 440.0, 8_000);
    fs::write(
        sfz_folder.join("reserved.sfz"),
        "<region> sample=samples/COM1.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "ReservedSample",
        &manifest(
            "reserved_sfz",
            "sfz",
            "ReservedSample",
            json!([{ "id": "reserved", "name": "Reserved" }]),
        ),
    );
    let reserved_sfz = preview_sound_source("reserved_sfz", "reserved", Some(&library));
    assert_failed(&reserved_sfz, "E_LOAD_FAILED", Some("reserved.sfz"));
    assert_no_absolute_paths(&reserved_sfz.issues, &[&library, root.path()]);
}

#[test]
fn sfz_preview_excludes_regions_outside_velocity_range() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Velocity");
    fs::create_dir_all(&folder).expect("create folder");
    // 22050 Hz sample exercises resampling while staying audible.
    write_tone(&folder.join("tone.wav"), 22_050, 440.0, 8_000);
    write_tone(&folder.join("unmatched.wav"), 44_100, 880.0, 8_000);
    fs::write(
        folder.join("excluded.sfz"),
        "<region> sample=unmatched.wav pitch_keycenter=72 hivel=99\n\
         <region> sample=unmatched.wav pitch_keycenter=76 lovel=101\n\
         <region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write excluded sfz");
    fs::write(
        folder.join("plain.sfz"),
        "<region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write plain sfz");
    install_manifest(
        &library,
        "Velocity",
        &manifest(
            "sfz_velocity",
            "sfz",
            "Velocity",
            json!([
                { "id": "excluded", "name": "Excluded" },
                { "id": "plain", "name": "Plain" }
            ]),
        ),
    );
    let excluded = preview_sound_source("sfz_velocity", "excluded", Some(&library));
    decode_preview_audio(&excluded);
    let plain = preview_sound_source("sfz_velocity", "plain", Some(&library));
    decode_preview_audio(&plain);
    assert_eq!(
        excluded.audio_base64, plain.audio_base64,
        "regions with hivel < 100 or lovel > 100 must not match velocity 100"
    );
}

#[test]
fn sfz_preview_skips_nonmatching_missing_sample_and_falls_back_from_bad_match() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("Fallback");
    fs::create_dir_all(&folder).expect("create folder");
    write_tone(&folder.join("tone.wav"), 44_100, 440.0, 8_000);
    fs::write(folder.join("bad.wav"), b"not a wav").expect("write bad wav");
    fs::write(
        folder.join("fallback.sfz"),
        "<region> sample=missing-nonmatch.wav pitch_keycenter=72 lokey=100 hikey=127\n\
         <region> sample=bad.wav pitch_keycenter=60\n\
         <region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write fallback sfz");
    fs::write(
        folder.join("plain.sfz"),
        "<region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write plain sfz");
    install_manifest(
        &library,
        "Fallback",
        &manifest(
            "sfz_fallback",
            "sfz",
            "Fallback",
            json!([
                { "id": "fallback", "name": "Fallback" },
                { "id": "plain", "name": "Plain" }
            ]),
        ),
    );
    let fallback = preview_sound_source("sfz_fallback", "fallback", Some(&library));
    let plain = preview_sound_source("sfz_fallback", "plain", Some(&library));
    decode_preview_audio(&fallback);
    decode_preview_audio(&plain);
    assert_eq!(fallback.audio_base64, plain.audio_base64);
}

#[test]
fn preview_rejects_trailing_space_or_dot_segments_in_manifest_and_sfz_samples() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    write_tone(&root.path().join("outside.wav"), 44_100, 440.0, 8_000);

    // Manifest path with a trailing-space parent-like segment.
    let space_folder = library.join("TrailSpace");
    fs::create_dir_all(&space_folder).expect("create folder");
    install_manifest(
        &library,
        "TrailSpace",
        &manifest(
            "trail_space",
            "wav-folder",
            "TrailSpace/sub/.. /x.wav",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let space_manifest = preview_sound_source("trail_space", "default", Some(&library));
    assert_failed(&space_manifest, "E_LOAD_FAILED", Some(""));

    // Manifest path with a trailing-dot parent-like segment.
    let dot_folder = library.join("TrailDot");
    fs::create_dir_all(&dot_folder).expect("create folder");
    install_manifest(
        &library,
        "TrailDot",
        &manifest(
            "trail_dot",
            "wav-folder",
            "TrailDot/.../x.wav",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let dot_manifest = preview_sound_source("trail_dot", "default", Some(&library));
    assert_failed(&dot_manifest, "E_LOAD_FAILED", Some(""));

    // SFZ sample path with a trailing-space parent-like segment.
    let sfz_folder = library.join("TrailSample");
    fs::create_dir_all(&sfz_folder).expect("create folder");
    fs::write(
        sfz_folder.join("trail.sfz"),
        "<region> sample=.. /outside.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "TrailSample",
        &manifest(
            "trail_sfz",
            "sfz",
            "TrailSample",
            json!([{ "id": "trail", "name": "Trail" }]),
        ),
    );
    let trail_sfz = preview_sound_source("trail_sfz", "trail", Some(&library));
    assert_failed(&trail_sfz, "E_LOAD_FAILED", Some("trail.sfz"));

    // SFZ sample path with a trailing-dot segment.
    let sfz_dot_folder = library.join("TrailSampleDot");
    fs::create_dir_all(&sfz_dot_folder).expect("create folder");
    fs::write(
        sfz_dot_folder.join("trail_dot.sfz"),
        "<region> sample=sub/... /outside.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "TrailSampleDot",
        &manifest(
            "trail_sfz_dot",
            "sfz",
            "TrailSampleDot",
            json!([{ "id": "trail_dot", "name": "Trail Dot" }]),
        ),
    );
    let trail_sfz_dot = preview_sound_source("trail_sfz_dot", "trail_dot", Some(&library));
    assert_failed(&trail_sfz_dot, "E_LOAD_FAILED", Some("trail_dot.sfz"));
    assert_no_absolute_paths(&trail_sfz_dot.issues, &[&library, root.path()]);
}

#[test]
fn sfz_path_with_trailing_slash_treats_sfz_named_directory_as_directory() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("DirSfz");
    let inner = folder.join("dir.sfz");
    fs::create_dir_all(&inner).expect("create inner dir");
    write_tone(&inner.join("tone.wav"), 44_100, 440.0, 8_000);
    fs::write(
        inner.join("inst.sfz"),
        "<region> sample=tone.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "DirSfz",
        &manifest(
            "sfz_dir_slash",
            "sfz",
            "DirSfz/dir.sfz/",
            json!([{ "id": "inst", "name": "Inst" }]),
        ),
    );
    let preview = preview_sound_source("sfz_dir_slash", "inst", Some(&library));
    decode_preview_audio(&preview);
}

// ---------------------------------------------------------------------------
// SF2 preview
// ---------------------------------------------------------------------------

#[test]
fn sf2_preview_renders_minimal_soundfont_and_defaults_bank_program() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("SoundFont");
    fs::create_dir_all(&folder).expect("create folder");
    fs::write(folder.join("Test.sf2"), build_minimal_sf2(0, 0)).expect("write sf2");
    install_manifest(
        &library,
        "SoundFont",
        &manifest(
            "sf2_src",
            "sf2",
            "SoundFont/Test.sf2",
            json!([{ "id": "piano", "name": "Piano" }]),
        ),
    );
    let preview = preview_sound_source("sf2_src", "piano", Some(&library));
    decode_preview_audio(&preview);
}

#[test]
fn sf2_preview_accepts_integral_float_program_and_nonzero_bank() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("FloatFont");
    fs::create_dir_all(&folder).expect("create folder");
    fs::write(folder.join("Float.sf2"), build_minimal_sf2(73, 1)).expect("write sf2");
    install_manifest(
        &library,
        "FloatFont",
        &manifest(
            "sf2_float",
            "sf2",
            "FloatFont/Float.sf2",
            json!([{ "id": "piano73", "name": "Piano 73", "program": 73.0, "bank": 1.0 }]),
        ),
    );
    let preview = preview_sound_source("sf2_float", "piano73", Some(&library));
    decode_preview_audio(&preview);
}

#[test]
fn sf2_preview_is_deterministic_with_duplicate_bank_program_presets() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Two presets share bank/program 0/0 but map to different samples (440 Hz vs 880 Hz).
    let duplicate_folder = library.join("DupFont");
    fs::create_dir_all(&duplicate_folder).expect("create duplicate folder");
    fs::write(
        duplicate_folder.join("Dup.sf2"),
        build_sf2_custom(
            &[440.0, 880.0],
            &[("Piano Low", 0, 0, 0), ("Piano High", 0, 0, 1)],
        ),
    )
    .expect("write duplicate sf2");
    install_manifest(
        &library,
        "DupFont",
        &manifest(
            "sf2_dup",
            "sf2",
            "DupFont/Dup.sf2",
            json!([{ "id": "piano", "name": "Piano" }]),
        ),
    );

    // Reference single-preset fonts for each instrument so we can prove the duplicate
    // render chose one concrete instrument deterministically (without assuming the first).
    let ref_a_folder = library.join("RefA");
    fs::create_dir_all(&ref_a_folder).expect("create ref A folder");
    fs::write(
        ref_a_folder.join("RefA.sf2"),
        build_sf2_custom(&[440.0], &[("Piano Low", 0, 0, 0)]),
    )
    .expect("write ref A sf2");
    install_manifest(
        &library,
        "RefA",
        &manifest(
            "sf2_ref_a",
            "sf2",
            "RefA/RefA.sf2",
            json!([{ "id": "piano", "name": "Piano" }]),
        ),
    );
    let ref_b_folder = library.join("RefB");
    fs::create_dir_all(&ref_b_folder).expect("create ref B folder");
    fs::write(
        ref_b_folder.join("RefB.sf2"),
        build_sf2_custom(&[880.0], &[("Piano High", 0, 0, 0)]),
    )
    .expect("write ref B sf2");
    install_manifest(
        &library,
        "RefB",
        &manifest(
            "sf2_ref_b",
            "sf2",
            "RefB/RefB.sf2",
            json!([{ "id": "piano", "name": "Piano" }]),
        ),
    );

    let first = preview_sound_source("sf2_dup", "piano", Some(&library));
    decode_preview_audio(&first);
    let second = preview_sound_source("sf2_dup", "piano", Some(&library));
    assert!(second.ok, "issues: {:?}", second.issues);
    assert_eq!(first.audio_base64, second.audio_base64);

    let ref_a = preview_sound_source("sf2_ref_a", "piano", Some(&library));
    decode_preview_audio(&ref_a);
    let ref_b = preview_sound_source("sf2_ref_b", "piano", Some(&library));
    decode_preview_audio(&ref_b);
    assert_ne!(
        ref_a.audio_base64, ref_b.audio_base64,
        "different sample frequencies must render differently"
    );
    assert!(
        first.audio_base64 == ref_a.audio_base64 || first.audio_base64 == ref_b.audio_base64,
        "duplicate bank/program render must match one of the two concrete presets"
    );
}

// Fixture `tests/fixtures/dummy.sf3` comes from
// https://github.com/beicause/rustysynth `samples/dummy.sf3`; its ICOP chunk declares
// "Licensed Creative Commons Zero" (CC0). It contains one preset `dummy_preset`
// at bank 0 program 0.
const DUMMY_SF3: &[u8] = include_bytes!("fixtures/dummy.sf3");

#[test]
fn sf3_preview_renders_dummy_soundfont_through_rustysynth_ext() {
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
    let preview = preview_sound_source("sf3_src", "dummy", Some(&library));
    decode_preview_audio(&preview);
}

#[test]
fn sf2_preview_reports_missing_corrupt_and_unmatched_bank_program() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let folder = library.join("BrokenFont");
    fs::create_dir_all(&folder).expect("create folder");
    install_manifest(
        &library,
        "BrokenFont",
        &manifest(
            "sf2_missing",
            "sf2",
            "BrokenFont/Missing.sf2",
            json!([{ "id": "piano", "name": "Piano", "program": 0, "bank": 0 }]),
        ),
    );
    let missing = preview_sound_source("sf2_missing", "piano", Some(&library));
    assert_failed(&missing, "E_LOAD_FAILED", Some("Missing.sf2"));

    let bad_font = library.join("BadFont");
    fs::create_dir_all(&bad_font).expect("create bad font folder");
    fs::write(bad_font.join("Bad.sf2"), b"not a soundfont").expect("write corrupt sf2");
    install_manifest(
        &library,
        "BadFont",
        &manifest(
            "sf2_corrupt",
            "sf2",
            "BadFont/Bad.sf2",
            json!([{ "id": "piano", "name": "Piano" }]),
        ),
    );
    let corrupt = preview_sound_source("sf2_corrupt", "piano", Some(&library));
    assert_failed(&corrupt, "E_LOAD_FAILED", Some("Bad.sf2"));
    assert_no_absolute_paths(&corrupt.issues, &[&library, root.path()]);

    let no_match_font = library.join("NoMatch");
    fs::create_dir_all(&no_match_font).expect("create no match folder");
    fs::write(no_match_font.join("Good.sf2"), build_minimal_sf2(0, 0)).expect("write good sf2");
    install_manifest(
        &library,
        "NoMatch",
        &manifest(
            "sf2_nomatch",
            "sf2",
            "NoMatch/Good.sf2",
            json!([{ "id": "piano", "name": "Piano", "program": 1, "bank": 0 }]),
        ),
    );
    let no_match = preview_sound_source("sf2_nomatch", "piano", Some(&library));
    assert_failed(&no_match, "E_LOAD_FAILED", Some("Good.sf2"));
}

#[cfg(unix)]
#[test]
fn preview_paths_reject_symlinks_and_escapes() {
    use std::os::unix::fs::symlink;

    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let outside_wav = root.path().join("outside.wav");
    write_tone(&outside_wav, 44_100, 440.0, 8_000);

    // Symlinked WAV file inside a wav-folder is skipped (not followed).
    let folder = library.join("Linked");
    fs::create_dir_all(&folder).expect("create folder");
    symlink(&outside_wav, folder.join("link.wav")).expect("create wav symlink");
    install_manifest(
        &library,
        "Linked",
        &manifest(
            "linked_wav",
            "wav-folder",
            "Linked",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let linked = preview_sound_source("linked_wav", "default", Some(&library));
    assert_failed(&linked, "E_LOAD_FAILED", None);
    assert_no_absolute_paths(&linked.issues, &[&library, &outside_wav, root.path()]);

    // Symlinked SF2 resource is rejected, not followed.
    let sf2_folder = library.join("LinkedFont");
    fs::create_dir_all(&sf2_folder).expect("create folder");
    let outside_sf2 = root.path().join("outside.sf2");
    fs::write(&outside_sf2, build_minimal_sf2(0, 0)).expect("write outside sf2");
    symlink(&outside_sf2, sf2_folder.join("Test.sf2")).expect("create sf2 symlink");
    install_manifest(
        &library,
        "LinkedFont",
        &manifest(
            "linked_sf2",
            "sf2",
            "LinkedFont/Test.sf2",
            json!([{ "id": "piano", "name": "Piano" }]),
        ),
    );
    let linked_sf2 = preview_sound_source("linked_sf2", "piano", Some(&library));
    assert_failed(&linked_sf2, "E_LOAD_FAILED", Some("Test.sf2"));
    assert_no_absolute_paths(&linked_sf2.issues, &[&library, &outside_sf2, root.path()]);

    // Symlinked source folder itself is rejected.
    let outside_dir = root.path().join("outside-dir");
    fs::create_dir_all(&outside_dir).expect("create outside dir");
    write_tone(&outside_dir.join("tone.wav"), 44_100, 440.0, 8_000);
    symlink(&outside_dir, library.join("LinkedDir")).expect("create folder symlink");
    install_manifest(
        &library,
        "LinkedDir",
        &manifest(
            "linked_dir",
            "wav-folder",
            "LinkedDir",
            json!([{ "id": "default", "name": "Default" }]),
        ),
    );
    let linked_dir = preview_sound_source("linked_dir", "default", Some(&library));
    assert_failed(&linked_dir, "E_LOAD_FAILED", None);
    assert_no_absolute_paths(&linked_dir.issues, &[&library, &outside_dir, root.path()]);

    // Symlinked intermediate directory in an SFZ sample path is rejected, not followed.
    let outside_samples = root.path().join("outside-samples");
    fs::create_dir_all(&outside_samples).expect("create outside samples dir");
    write_tone(&outside_samples.join("tone.wav"), 44_100, 440.0, 8_000);
    let sfz_folder = library.join("LinkedSample");
    fs::create_dir_all(&sfz_folder).expect("create sfz folder");
    symlink(&outside_samples, sfz_folder.join("samples")).expect("create samples symlink");
    fs::write(
        sfz_folder.join("linked.sfz"),
        "<region> sample=samples/tone.wav pitch_keycenter=60\n",
    )
    .expect("write sfz");
    install_manifest(
        &library,
        "LinkedSample",
        &manifest(
            "sfz_linked_sample",
            "sfz",
            "LinkedSample",
            json!([{ "id": "linked", "name": "Linked" }]),
        ),
    );
    let linked_sample = preview_sound_source("sfz_linked_sample", "linked", Some(&library));
    assert_failed(&linked_sample, "E_LOAD_FAILED", Some("linked.sfz"));
    assert_no_absolute_paths(
        &linked_sample.issues,
        &[&library, &outside_samples, root.path()],
    );
}

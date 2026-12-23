use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;

use music_core::{
    app_sound_sources, delete_sound_source, import_sound_source, validate_sound_source,
    ValidationIssue, BUILTIN_SOURCE_ID,
};
use serde_json::{json, Value};
use zip::write::SimpleFileOptions;
use zip::{DateTime, ZipWriter};

fn write_file(root: &Path, rel: &str, bytes: &[u8]) {
    let path = root.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create parent dirs");
    }
    fs::write(path, bytes).expect("write file");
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

fn manifest_in(library: &Path, folder: &str) -> Value {
    let text = fs::read_to_string(library.join(format!("{folder}.source.json")))
        .expect("read generated manifest");
    serde_json::from_str(&text).expect("manifest is JSON")
}

fn assert_generated_manifest_valid(library: &Path, folder: &str) -> Value {
    let manifest = manifest_in(library, folder);
    let report = validate_sound_source(&manifest);
    assert!(report.valid, "errors: {:?}", report.errors);
    assert_eq!(manifest["tags"], json!([]));
    manifest
}

// ---------------------------------------------------------------------------
// Minimal SF2 and zip builders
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

fn ifil_chunk(major: u16, minor: u16) -> Vec<u8> {
    let mut data = Vec::new();
    data.extend_from_slice(&major.to_le_bytes());
    data.extend_from_slice(&minor.to_le_bytes());
    riff_chunk(b"ifil", &data)
}

fn phdr_record(name: &str, program: u16, bank: u16) -> Vec<u8> {
    let mut record = vec![0u8; 38];
    let bytes = name.as_bytes();
    let len = bytes.len().min(20);
    record[..len].copy_from_slice(&bytes[..len]);
    record[20..22].copy_from_slice(&program.to_le_bytes());
    record[22..24].copy_from_slice(&bank.to_le_bytes());
    record
}

fn phdr_terminator() -> Vec<u8> {
    phdr_record("EOP", 0, 0)
}

fn phdr_data(presets: &[(&str, u16, u16)]) -> Vec<u8> {
    let mut phdr = Vec::new();
    for (name, program, bank) in presets {
        phdr.extend_from_slice(&phdr_record(name, *program, *bank));
    }
    phdr.extend_from_slice(&phdr_terminator());
    phdr
}

fn build_sf2(ifil_major: Option<u16>, phdr: Option<&[u8]>) -> Vec<u8> {
    let mut children = Vec::new();
    if let Some(major) = ifil_major {
        children.extend_from_slice(&riff_list(b"INFO", &ifil_chunk(major, 1)));
    }
    if let Some(phdr) = phdr {
        children.extend_from_slice(&riff_list(b"pdta", &riff_chunk(b"phdr", phdr)));
    }
    riff_sfbk(&children)
}

fn minimal_sf2(presets: &[(&str, u16, u16)]) -> Vec<u8> {
    build_sf2(Some(2), Some(&phdr_data(presets)))
}

fn zip_datetime() -> DateTime {
    DateTime::from_date_and_time(2025, 3, 4, 12, 0, 0).expect("valid zip datetime")
}

fn zip_options() -> SimpleFileOptions {
    SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .last_modified_time(zip_datetime())
}

fn make_zip(build: impl FnOnce(&mut ZipWriter<Cursor<Vec<u8>>>)) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    build(&mut writer);
    writer.finish().expect("finish zip").into_inner()
}

fn add_zip_file(writer: &mut ZipWriter<Cursor<Vec<u8>>>, name: &str, data: &[u8]) {
    writer
        .start_file(name, zip_options())
        .expect("start zip file");
    writer.write_all(data).expect("write zip file");
}

fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let bytes = make_zip(|writer| {
        for (name, data) in entries {
            add_zip_file(writer, name, data);
        }
    });
    fs::write(path, bytes).expect("write zip");
}

/// Rewrite the central directory header of one entry (46 fixed bytes before the name).
fn patch_central_entry(bytes: &mut [u8], name: &str, patch: impl FnOnce(&mut [u8])) {
    let mut offset = 0usize;
    while offset + 46 <= bytes.len() {
        if &bytes[offset..offset + 4] == b"PK\x01\x02" {
            let name_len = u16::from_le_bytes([bytes[offset + 28], bytes[offset + 29]]) as usize;
            let extra_len = u16::from_le_bytes([bytes[offset + 30], bytes[offset + 31]]) as usize;
            let comment_len = u16::from_le_bytes([bytes[offset + 32], bytes[offset + 33]]) as usize;
            let name_start = offset + 46;
            if name_start + name_len <= bytes.len()
                && &bytes[name_start..name_start + name_len] == name.as_bytes()
            {
                patch(&mut bytes[offset..offset + 46]);
                return;
            }
            offset = name_start + name_len + extra_len + comment_len;
        } else {
            offset += 1;
        }
    }
    panic!("central entry not found: {name}");
}

// ---------------------------------------------------------------------------
// SFZ / folder import
// ---------------------------------------------------------------------------

#[test]
fn import_folder_sfz_generates_manifest_copies_tree_and_ignores_junk() {
    let root = tempfile::tempdir().expect("temp dir");
    let source = root.path().join("Piano Pack 1.2");
    fs::create_dir_all(source.join("samples")).expect("create source");
    write_file(&source, "instrument.sfz", b"<region> sample=samples/a.wav");
    write_file(&source, "samples/a.wav", b"wavdata");
    write_file(&source, "docs/readme.txt", b"hello");
    write_file(&source, "legacy.source.json", b"{ not json");
    // Ignored junk entries, including a nested __MACOSX subtree.
    write_file(&source, ".DS_Store", b"junk");
    write_file(&source, "Thumbs.db", b"junk");
    write_file(&source, "desktop.ini", b"junk");
    write_file(&source, "._hidden", b"junk");
    write_file(&source, "__MACOSX/._instrument.sfz", b"junk");
    write_file(&source, "docs/__MACOSX/._readme.txt", b"junk");
    let library = root.path().join("sound-sources");

    let outcome = import_sound_source(&source, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert!(outcome.issues.is_empty());
    assert!(outcome.conflicts.is_empty());
    assert_eq!(outcome.imported, ["PianoPack1.2"]);

    let folder = library.join("Piano Pack 1.2");
    assert_eq!(
        fs::read(folder.join("instrument.sfz")).expect("copied sfz"),
        b"<region> sample=samples/a.wav"
    );
    assert_eq!(
        fs::read(folder.join("samples/a.wav")).expect("copied sample"),
        b"wavdata"
    );
    assert_eq!(
        fs::read(folder.join("docs/readme.txt")).expect("copied docs"),
        b"hello"
    );
    // Input manifests are ordinary files, not interpreted.
    assert_eq!(
        fs::read(folder.join("legacy.source.json")).expect("copied legacy manifest"),
        b"{ not json"
    );
    for ignored in [
        ".DS_Store",
        "Thumbs.db",
        "desktop.ini",
        "._hidden",
        "__MACOSX",
        "docs/__MACOSX",
    ] {
        assert!(
            !folder.join(ignored).exists(),
            "{ignored} must not be copied"
        );
    }

    let manifest = assert_generated_manifest_valid(&library, "Piano Pack 1.2");
    assert_eq!(manifest["manifest_version"], json!("1.0"));
    assert_eq!(manifest["id"], json!("PianoPack1.2"));
    assert_eq!(manifest["name"], json!("Piano Pack 1.2"));
    assert_eq!(manifest["version"], json!("1.2"));
    assert_eq!(manifest["type"], json!("sfz"));
    assert_eq!(manifest["license"], json!({ "name": "Unknown" }));
    assert_eq!(manifest["commercial_use"], json!("unknown"));
    assert_eq!(manifest["path"], json!("Piano Pack 1.2/instrument.sfz"));
    assert_eq!(
        manifest["presets"],
        json!([{ "id": "instrument", "name": "instrument" }])
    );
    assert_eq!(manifest["default_preset"], json!("instrument"));
    assert_eq!(
        manifest["capabilities"],
        json!({ "polyphony": 64, "channels": 2 })
    );
    assert!(manifest.get("role_defaults").is_none());
    assert!(manifest.get("description").is_none());
    assert!(manifest.get("homepage").is_none());

    let (index, issues) = app_sound_sources(Some(&library));
    assert!(issues.is_empty(), "got {issues:?}");
    assert!(index.resolve("PianoPack1.2", "instrument").is_ok());
    let summaries = index.summaries();
    let summary = summaries
        .iter()
        .find(|summary| summary.id == "PianoPack1.2")
        .expect("imported source is summarized");
    assert_eq!(summary.version, "1.2");
    assert!(!summary.builtin);
}

#[test]
fn import_sfz_single_uses_relative_path_and_multiple_uses_folder_path() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Single sfz in a subdirectory, with a sibling file so the folder is not unwrapped.
    let single = root.path().join("Keys");
    write_file(&single, "notes.txt", b"notes");
    write_file(&single, "sub/my.instrument.sfz", b"<region>");
    let outcome = import_sound_source(&single, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Keys"]);
    let manifest = assert_generated_manifest_valid(&library, "Keys");
    assert_eq!(manifest["type"], json!("sfz"));
    assert_eq!(manifest["path"], json!("Keys/sub/my.instrument.sfz"));
    assert_eq!(
        manifest["presets"],
        json!([{ "id": "sub_my.instrument", "name": "my.instrument" }])
    );
    assert!(library.join("Keys/sub/my.instrument.sfz").exists());

    // Multiple sfz files: presets sorted by relative path, duplicate ids suffixed.
    let multi = root.path().join("Multi");
    write_file(&multi, "a.sfz", b"a");
    write_file(&multi, "a_b.sfz", b"a_b");
    write_file(&multi, "sub/b.sfz", b"b");
    write_file(&multi, "sub/a/b.sfz", b"sub-a-b");
    write_file(&multi, "sub_a_b.sfz", b"dup");
    let outcome = import_sound_source(&multi, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Multi");
    assert_eq!(manifest["type"], json!("sfz"));
    assert_eq!(manifest["path"], json!("Multi"));
    assert_eq!(
        manifest["presets"],
        json!([
            { "id": "a", "name": "a" },
            { "id": "a_b", "name": "a_b" },
            { "id": "sub_a_b", "name": "b" },
            { "id": "sub_b", "name": "b" },
            { "id": "sub_a_b-2", "name": "sub_a_b" },
        ])
    );
}

#[test]
fn single_layer_unwrap_rules_and_display_names() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Zip with a single top-level folder: unwrap once, use that folder name (not the zip name).
    let zip_path = root.path().join("Packed 9.9.zip");
    let zip_bytes = make_zip(|writer| {
        add_zip_file(writer, "Album 2.1/inst.sfz", b"sfz");
        add_zip_file(writer, "Album 2.1/samples/a.wav", b"wav");
        add_zip_file(writer, "__MACOSX/._inst.sfz", b"junk");
        add_zip_file(writer, ".DS_Store", b"junk");
    });
    fs::write(&zip_path, zip_bytes).expect("write zip");
    let outcome = import_sound_source(&zip_path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Album2.1"]);
    let manifest = assert_generated_manifest_valid(&library, "Album 2.1");
    assert_eq!(manifest["name"], json!("Album 2.1"));
    assert_eq!(manifest["version"], json!("2.1"));
    assert_eq!(manifest["path"], json!("Album 2.1/inst.sfz"));
    assert!(library.join("Album 2.1/inst.sfz").exists());
    assert!(library.join("Album 2.1/samples/a.wav").exists());
    assert!(!library.join("Album 2.1/Album 2.1").exists());
    assert!(!library.join("Album 2.1/__MACOSX").exists());

    // Single sf2 inside an unwrapped folder: same unwrapped display-name rule.
    let sf2_zip = root.path().join("GeneralUser-GS-1.471.zip");
    let sf2_bytes = minimal_sf2(&[("Piano", 0, 0)]);
    let zip_bytes = make_zip(|writer| {
        writer
            .start_file("GeneralUser GS 1.472/Piano.sf2", zip_options())
            .expect("start sf2");
        writer.write_all(&sf2_bytes).expect("write sf2");
    });
    fs::write(&sf2_zip, zip_bytes).expect("write sf2 zip");
    let outcome = import_sound_source(&sf2_zip, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "GeneralUser GS 1.472");
    assert_eq!(manifest["type"], json!("sf2"));
    assert_eq!(manifest["version"], json!("1.472"));
    assert_eq!(manifest["path"], json!("GeneralUser GS 1.472/Piano.sf2"));
    assert!(library.join("GeneralUser GS 1.472/Piano.sf2").exists());

    // Zip without a single top-level folder: display name is the zip stem.
    let flat_zip = root.path().join("Zip Mix 3.0.zip");
    write_zip(&flat_zip, &[("a.sfz", b"a"), ("b.sfz", b"b")]);
    let outcome = import_sound_source(&flat_zip, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Zip Mix 3.0");
    assert_eq!(manifest["name"], json!("Zip Mix 3.0"));
    assert_eq!(manifest["version"], json!("3.0"));
    assert_eq!(manifest["path"], json!("Zip Mix 3.0"));
    assert_eq!(
        manifest["presets"],
        json!([
            { "id": "a", "name": "a" },
            { "id": "b", "name": "b" },
        ])
    );
}

// ---------------------------------------------------------------------------
// SF2 input and parser
// ---------------------------------------------------------------------------

#[test]
fn import_single_sf2_file_parses_presets_and_filters_invalid_records() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let sf2_path = root.path().join("Nice Piano 3.1.0.SF2");
    let bytes = minimal_sf2(&[
        ("Piano", 0, 0),
        ("", 1, 0),
        ("   ", 2, 0),
        ("BadProgram", 128, 0),
        ("BadBank", 0, 129),
        ("Piano", 1, 0),
        ("Grand Piano!", 5, 2),
    ]);
    fs::write(&sf2_path, bytes).expect("write sf2");

    let outcome = import_sound_source(&sf2_path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["NicePiano3.1.0"]);
    let manifest = assert_generated_manifest_valid(&library, "Nice Piano 3.1.0");
    assert_eq!(manifest["type"], json!("sf2"));
    assert_eq!(manifest["version"], json!("3.1.0"));
    assert!(manifest.get("import_group").is_none());
    assert_eq!(
        manifest["path"],
        json!("Nice Piano 3.1.0/Nice Piano 3.1.0.SF2")
    );
    assert_eq!(
        manifest["presets"],
        json!([
            { "id": "Piano", "name": "Piano", "program": 0, "bank": 0 },
            { "id": "Piano-2", "name": "Piano", "program": 1, "bank": 0 },
            { "id": "GrandPiano", "name": "Grand Piano!", "program": 5, "bank": 2 },
        ])
    );
    assert_eq!(manifest["default_preset"], json!("Piano"));
    assert!(library
        .join("Nice Piano 3.1.0/Nice Piano 3.1.0.SF2")
        .exists());
    let entries: Vec<_> = fs::read_dir(library.join("Nice Piano 3.1.0"))
        .expect("read folder")
        .collect();
    assert_eq!(entries.len(), 1, "sf2 folder contains only the sf2 file");
}

#[test]
fn sf2_parse_failures_reject_the_whole_import() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let valid_phdr = phdr_data(&[("Piano", 0, 0)]);
    let mut truncated_phdr = valid_phdr.clone();
    truncated_phdr.push(0);
    let mut not_riff = vec![0u8; 16];
    not_riff[..4].copy_from_slice(b"OggS");
    let mut rifx = riff_sfbk(&riff_list(b"pdta", &riff_chunk(b"phdr", &valid_phdr)));
    rifx[..4].copy_from_slice(b"RIFX");
    let valid = minimal_sf2(&[("Piano", 0, 0)]);
    let truncated = valid[..valid.len() - 20].to_vec();
    let only_terminator = phdr_terminator();
    let all_invalid = phdr_data(&[("Bad", 200, 0), ("BadBank", 0, 200)]);

    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("not_riff", not_riff),
        ("rifx", rifx),
        ("missing_phdr", build_sf2(Some(2), None)),
        ("truncated_riff", truncated),
        ("truncated_phdr", build_sf2(Some(2), Some(&truncated_phdr))),
        ("sf1_version", build_sf2(Some(1), Some(&valid_phdr))),
        ("sf4_version", build_sf2(Some(4), Some(&valid_phdr))),
        (
            "only_terminator",
            build_sf2(Some(2), Some(&only_terminator)),
        ),
        ("all_invalid", build_sf2(Some(2), Some(&all_invalid))),
    ];
    for (case, bytes) in cases {
        let case_dir = root.path().join(case);
        fs::create_dir_all(&case_dir).expect("create case dir");
        let file_name = format!("{case}.sf2");
        let sf2_path = case_dir.join(&file_name);
        fs::write(&sf2_path, bytes).expect("write sf2");
        let outcome = import_sound_source(&sf2_path, &library, false);
        assert!(!outcome.ok, "{case} must fail");
        assert!(outcome.imported.is_empty(), "{case}");
        assert!(outcome.conflicts.is_empty(), "{case}");
        assert!(
            outcome
                .issues
                .iter()
                .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == file_name),
            "{case}: {:?}",
            outcome.issues
        );
        assert_no_absolute_paths(&outcome.issues, &[&sf2_path, &library]);
        assert!(!library.exists(), "{case} must not write anything");
    }
}

#[test]
fn import_single_sf3_and_zip_containing_sf3_generate_sf2_sources() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Single `.sf3` file: ifil major 3 is accepted and `type` stays `sf2`.
    let sf3_path = root.path().join("Dummy SF3 1.0.SF3");
    let bytes = build_sf2(Some(3), Some(&phdr_data(&[("DummyPreset", 3, 1)])));
    fs::write(&sf3_path, bytes).expect("write sf3");
    let outcome = import_sound_source(&sf3_path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["DummySF31.0"]);
    let manifest = assert_generated_manifest_valid(&library, "Dummy SF3 1.0");
    assert_eq!(manifest["type"], json!("sf2"));
    assert_eq!(manifest["path"], json!("Dummy SF3 1.0/Dummy SF3 1.0.SF3"));
    assert!(manifest.get("import_group").is_none());
    assert_eq!(
        manifest["presets"],
        json!([{ "id": "DummyPreset", "name": "DummyPreset", "program": 3, "bank": 1 }])
    );
    assert!(library.join("Dummy SF3 1.0/Dummy SF3 1.0.SF3").exists());

    // Zip with one `.sf2` and one `.sf3`: one sf2 source per file.
    let zip_path = root.path().join("Mixed Fonts.zip");
    let sf2_bytes = minimal_sf2(&[("Piano", 0, 0)]);
    let sf3_bytes = build_sf2(Some(3), Some(&phdr_data(&[("Synth", 5, 0)])));
    write_zip(
        &zip_path,
        &[
            ("Fonts/Piano.sf2", &sf2_bytes),
            ("Fonts/Keys.SF3", &sf3_bytes),
        ],
    );
    let outcome = import_sound_source(&zip_path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Keys", "Piano"]);
    for (folder, file, preset) in [
        ("Keys", "Keys.SF3", "Synth"),
        ("Piano", "Piano.sf2", "Piano"),
    ] {
        let manifest = assert_generated_manifest_valid(&library, folder);
        assert_eq!(manifest["type"], json!("sf2"));
        assert_eq!(manifest["path"], json!(format!("{folder}/{file}")));
        assert_eq!(manifest["presets"][0]["id"], json!(preset));
        assert_eq!(manifest["import_group"], json!("Fonts"));
        assert!(library.join(folder).join(file).exists());
    }

    // Folder with only `.sf3` is detected as an sf2 source too.
    let folder_source = root.path().join("Folder Sf3");
    write_file(&folder_source, "Inst.sf3", &sf3_bytes);
    let outcome = import_sound_source(&folder_source, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Folder Sf3");
    assert_eq!(manifest["type"], json!("sf2"));
    assert_eq!(manifest["path"], json!("Folder Sf3/Inst.sf3"));
    assert!(manifest.get("import_group").is_none());
}

// Fixture `tests/fixtures/dummy.sf3` comes from
// https://github.com/beicause/rustysynth `samples/dummy.sf3`; its ICOP chunk declares
// "Licensed Creative Commons Zero" (CC0). It contains one preset `dummy_preset`
// at bank 0 program 0.
const DUMMY_SF3: &[u8] = include_bytes!("fixtures/dummy.sf3");

#[test]
fn import_real_sf3_fixture_parses_phdr_presets() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let sf3_path = root.path().join("Dummy.sf3");
    fs::write(&sf3_path, DUMMY_SF3).expect("write dummy sf3");
    let outcome = import_sound_source(&sf3_path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Dummy"]);
    let manifest = assert_generated_manifest_valid(&library, "Dummy");
    assert_eq!(manifest["type"], json!("sf2"));
    assert_eq!(manifest["path"], json!("Dummy/Dummy.sf3"));
    assert_eq!(
        manifest["presets"],
        json!([{ "id": "dummy_preset", "name": "dummy_preset", "program": 0, "bank": 0 }])
    );
    assert_eq!(
        fs::read(library.join("Dummy/Dummy.sf3")).expect("copied sf3"),
        DUMMY_SF3
    );
}

#[test]
fn import_multiple_sf2_creates_one_source_per_file_with_dedupe() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let source = root.path().join("Duo");
    let bytes = minimal_sf2(&[("Piano", 0, 0)]);
    write_file(&source, "sub1/Grand.sf2", &bytes);
    write_file(&source, "sub2/Grand.sf2", &bytes);

    let outcome = import_sound_source(&source, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Grand", "Grand-2"]);
    for folder in ["Grand", "Grand-2"] {
        let manifest = assert_generated_manifest_valid(&library, folder);
        assert_eq!(manifest["type"], json!("sf2"));
        assert_eq!(manifest["id"], json!(folder));
        assert_eq!(manifest["path"], json!(format!("{folder}/Grand.sf2")));
        assert_eq!(manifest["import_group"], json!("Duo"));
        assert!(library.join(folder).join("Grand.sf2").exists());
    }
}

#[test]
fn import_group_is_written_for_multi_source_zip_and_recomputed_on_overwrite() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let bytes = minimal_sf2(&[("Piano", 0, 0)]);

    // Flat multi-sf2 zip: group name is the cleaned zip stem.
    let zip_path = root.path().join("Zip Pack .zip");
    write_zip(&zip_path, &[("A.sf2", &bytes), ("B.sf2", &bytes)]);
    let outcome = import_sound_source(&zip_path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let a = assert_generated_manifest_valid(&library, "A");
    let b = assert_generated_manifest_valid(&library, "B");
    assert_eq!(a["import_group"], json!("Zip Pack"));
    assert_eq!(b["import_group"], json!("Zip Pack"));

    // Overwriting the multi-source folder with a single-source input omits the field.
    let single_root = root.path().join("single");
    write_file(&single_root.join("A"), "A.sf2", &bytes);
    let outcome = import_sound_source(&single_root.join("A"), &library, true);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let overwritten = assert_generated_manifest_valid(&library, "A");
    assert!(overwritten.get("import_group").is_none());
    // Unrelated source in the same batch keeps its group.
    assert_eq!(
        assert_generated_manifest_valid(&library, "B")["import_group"],
        json!("Zip Pack")
    );

    // Overwriting again with a multi-source input writes the new group name.
    let multi_root = root.path().join("multi");
    write_file(&multi_root.join("Fresh Group"), "A.sf2", &bytes);
    write_file(&multi_root.join("Fresh Group"), "B.sf2", &bytes);
    let outcome = import_sound_source(&multi_root.join("Fresh Group"), &library, true);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    for folder in ["A", "B"] {
        let manifest = assert_generated_manifest_valid(&library, folder);
        assert_eq!(manifest["import_group"], json!("Fresh Group"));
    }
}

#[test]
fn import_multiple_sf2_parse_error_rejects_entire_input() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let source = root.path().join("Mixed");
    write_file(&source, "Good.sf2", &minimal_sf2(&[("Piano", 0, 0)]));
    write_file(&source, "Bad.sf2", b"not a soundfont at all");

    let outcome = import_sound_source(&source, &library, false);
    assert!(!outcome.ok);
    assert!(outcome.imported.is_empty());
    assert!(outcome.conflicts.is_empty());
    assert!(
        outcome
            .issues
            .iter()
            .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "Bad.sf2"),
        "got {:?}",
        outcome.issues
    );
    assert!(!library.exists());
}

// ---------------------------------------------------------------------------
// Detection priority and WAV folders
// ---------------------------------------------------------------------------

#[test]
fn detection_priority_sfz_then_sf2_then_wav() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let all = root.path().join("All Formats");
    write_file(&all, "inst.sfz", b"sfz");
    write_file(&all, "Piano.sf2", &minimal_sf2(&[("Piano", 0, 0)]));
    write_file(&all, "sample.wav", b"wav");
    let outcome = import_sound_source(&all, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "All Formats");
    assert_eq!(manifest["type"], json!("sfz"));

    let sf2_and_wav = root.path().join("Sf2 And Wav");
    write_file(&sf2_and_wav, "Piano.sf2", &minimal_sf2(&[("Piano", 0, 0)]));
    write_file(&sf2_and_wav, "sample.wav", b"wav");
    let outcome = import_sound_source(&sf2_and_wav, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Sf2 And Wav");
    assert_eq!(manifest["type"], json!("sf2"));

    let wav_only = root.path().join("Wav Kit 2.0");
    write_file(&wav_only, "a.wav", b"wav");
    write_file(&wav_only, "sub/b.wav", b"wav");
    let outcome = import_sound_source(&wav_only, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Wav Kit 2.0");
    assert_eq!(manifest["type"], json!("wav-folder"));
    assert_eq!(manifest["version"], json!("2.0"));
    assert_eq!(manifest["path"], json!("Wav Kit 2.0"));
    assert_eq!(
        manifest["presets"],
        json!([{ "id": "default", "name": "Wav Kit 2.0" }])
    );
    assert_eq!(manifest["default_preset"], json!("default"));
    assert!(library.join("Wav Kit 2.0/a.wav").exists());
    assert!(library.join("Wav Kit 2.0/sub/b.wav").exists());

    let unsupported = root.path().join("Nothing Useful");
    write_file(&unsupported, "readme.txt", b"hello");
    write_file(&unsupported, "already.source.json", b"{}");
    let outcome = import_sound_source(&unsupported, &library, false);
    assert!(!outcome.ok);
    assert!(outcome.imported.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path.is_empty()));
}

// ---------------------------------------------------------------------------
// Input validation and security
// ---------------------------------------------------------------------------

#[test]
fn import_rejects_bad_input_paths_and_types_without_creating_library() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let empty = import_sound_source(Path::new(""), &library, false);
    assert!(!empty.ok);
    assert_eq!(empty.issues[0].code, "E_LOAD_FAILED");
    assert_eq!(empty.issues[0].path, "");
    assert!(!library.exists());

    let missing = import_sound_source(&root.path().join("missing"), &library, false);
    assert!(!missing.ok);
    assert!(missing
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED"));
    assert!(!library.exists());

    let sfz_file = root.path().join("single.sfz");
    fs::write(&sfz_file, b"sfz").expect("write sfz file");
    let unsupported_file = import_sound_source(&sfz_file, &library, false);
    assert!(!unsupported_file.ok);
    assert!(unsupported_file
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert!(!library.exists());

    let txt_file = root.path().join("readme.txt");
    fs::write(&txt_file, b"hi").expect("write txt");
    let unsupported_txt = import_sound_source(&txt_file, &library, false);
    assert!(!unsupported_txt.ok);
    assert!(unsupported_txt
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert!(!library.exists());
}

#[test]
fn zip_unsafe_entries_and_bad_archives_are_rejected() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    let cases: Vec<(&str, Vec<u8>)> = vec![
        (
            "parent_dir",
            make_zip(|writer| add_zip_file(writer, "../evil.sfz", b"x")),
        ),
        (
            "absolute",
            make_zip(|writer| add_zip_file(writer, "/abs.sfz", b"x")),
        ),
        (
            "drive",
            make_zip(|writer| add_zip_file(writer, "C:/drive.sfz", b"x")),
        ),
        (
            "drive_relative",
            make_zip(|writer| add_zip_file(writer, "C:drive.sfz", b"x")),
        ),
        (
            "backslash_parent",
            make_zip(|writer| add_zip_file(writer, "..\\evil.sfz", b"x")),
        ),
        (
            "duplicate_normalized",
            make_zip(|writer| {
                add_zip_file(writer, "dir/a.sfz", b"a");
                add_zip_file(writer, "dir\\a.sfz", b"b");
            }),
        ),
        (
            "duplicate_case",
            make_zip(|writer| {
                add_zip_file(writer, "A.sfz", b"a");
                add_zip_file(writer, "a.sfz", b"b");
            }),
        ),
        (
            "parent_trailing_space",
            make_zip(|writer| add_zip_file(writer, ".. /evil.sfz", b"x")),
        ),
        (
            "trailing_dot_segment",
            make_zip(|writer| add_zip_file(writer, "evil./x.sfz", b"x")),
        ),
        (
            "reserved_device",
            make_zip(|writer| add_zip_file(writer, "CON.sfz", b"x")),
        ),
        (
            "reserved_device_with_ext",
            make_zip(|writer| add_zip_file(writer, "sub/nul.txt", b"x")),
        ),
        (
            "invalid_char",
            make_zip(|writer| add_zip_file(writer, "dir/a:b.sfz", b"x")),
        ),
        (
            "symlink_entry",
            make_zip(|writer| {
                add_zip_file(writer, "a.sfz", b"a");
                writer
                    .add_symlink("link.sfz", "/etc/passwd", zip_options())
                    .expect("add symlink");
            }),
        ),
        (
            "non_utf8_name",
            make_zip(|writer| {
                let options = zip_options().name(b"bad\xff.sfz");
                writer
                    .start_file_with_options(options)
                    .expect("start raw file");
                writer.write_all(b"x").expect("write raw file");
            }),
        ),
        ("not_a_zip", b"this is definitely not a zip".to_vec()),
        ("empty_zip_bytes", Vec::new()),
    ];

    for (case, bytes) in cases {
        let path = root.path().join(format!("{case}.zip"));
        fs::write(&path, &bytes).expect("write zip");
        let outcome = import_sound_source(&path, &library, false);
        assert!(!outcome.ok, "{case} must fail");
        assert!(outcome.imported.is_empty(), "{case}");
        assert!(outcome.conflicts.is_empty(), "{case}");
        assert!(
            outcome
                .issues
                .iter()
                .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"),
            "{case}: {:?}",
            outcome.issues
        );
        assert_no_absolute_paths(&outcome.issues, &[&path, &library]);
        assert!(!library.exists(), "{case} must not write anything");
    }

    // Truncated zip archive.
    let valid = make_zip(|writer| add_zip_file(writer, "a.sfz", b"a"));
    let truncated_path = root.path().join("truncated.zip");
    fs::write(&truncated_path, &valid[..valid.len() - 10]).expect("write truncated zip");
    let outcome = import_sound_source(&truncated_path, &library, false);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert!(!library.exists());

    // Special file entry: patch the central directory mode to a FIFO.
    let mut special = make_zip(|writer| add_zip_file(writer, "weird.sfz", b"x"));
    patch_central_entry(&mut special, "weird.sfz", |header| {
        header[5] = 3; // version made by system = Unix
        header[38..42].copy_from_slice(&((0o010_644u32) << 16).to_le_bytes());
    });
    let special_path = root.path().join("special.zip");
    fs::write(&special_path, &special).expect("write special zip");
    let outcome = import_sound_source(&special_path, &library, false);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "weird.sfz"));
    assert!(!library.exists());

    // Encrypted entry flag: patch the central directory flags bit 0.
    let mut encrypted = make_zip(|writer| add_zip_file(writer, "secret.sfz", b"x"));
    patch_central_entry(&mut encrypted, "secret.sfz", |header| {
        header[8] |= 1;
    });
    let encrypted_path = root.path().join("encrypted.zip");
    fs::write(&encrypted_path, &encrypted).expect("write encrypted zip");
    let outcome = import_sound_source(&encrypted_path, &library, false);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert!(!library.exists());
}

#[test]
fn zip_normalizes_backslashes_and_ignores_junk_entries() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let path = root.path().join("Mix 2.0.zip");
    let bytes = make_zip(|writer| {
        add_zip_file(writer, "Piano\\inst.sfz", b"sfz");
        add_zip_file(writer, "docs/readme.txt", b"docs");
        add_zip_file(writer, "__MACOSX/Piano/._inst.sfz", b"junk");
        add_zip_file(writer, "desktop.ini", b"junk");
        writer
            .add_symlink("__MACOSX/link.sfz", "/etc/passwd", zip_options())
            .expect("ignored symlink");
    });
    fs::write(&path, bytes).expect("write zip");
    let outcome = import_sound_source(&path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Mix 2.0");
    assert_eq!(manifest["path"], json!("Mix 2.0/Piano/inst.sfz"));
    assert_eq!(
        manifest["presets"],
        json!([{ "id": "Piano_inst", "name": "inst" }])
    );
    assert!(library.join("Mix 2.0/Piano/inst.sfz").exists());
    assert!(library.join("Mix 2.0/docs/readme.txt").exists());
    assert!(!library.join("Mix 2.0/__MACOSX").exists());
    assert!(!library.join("Mix 2.0/desktop.ini").exists());
}

#[cfg(unix)]
#[test]
fn folder_security_checks_and_ignored_symlinks() {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    use std::os::unix::fs::symlink;
    use std::os::unix::net::UnixListener;

    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let outside = root.path().join("outside.txt");
    fs::write(&outside, b"outside").expect("write outside");

    // Ignored entries are skipped before symlink/special checks.
    let ok_folder = root.path().join("Ignored Links");
    write_file(&ok_folder, "inst.sfz", b"sfz");
    symlink(&outside, ok_folder.join(".DS_Store")).expect("create ignored symlink");
    symlink(&outside, ok_folder.join("__MACOSX")).expect("create ignored dir symlink");
    let outcome = import_sound_source(&ok_folder, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert!(!library.join("Ignored Links/.DS_Store").exists());

    // Non-ignored symlink rejects the whole folder.
    let linked = root.path().join("Linked");
    write_file(&linked, "inst.sfz", b"sfz");
    symlink(&outside, linked.join("link.sfz")).expect("create symlink");
    let outcome = import_sound_source(&linked, &library, false);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "link.sfz"));
    assert_no_absolute_paths(&outcome.issues, &[&linked, &library]);

    // Symlinked input path itself is rejected.
    let input_link = root.path().join("input-link");
    symlink(&linked, &input_link).expect("create input symlink");
    let outcome = import_sound_source(&input_link, &library, false);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(!library.join("Linked").exists());

    // Non-UTF-8 entry name rejects the folder.
    let non_utf8 = root.path().join("NonUtf8");
    fs::create_dir_all(&non_utf8).expect("create folder");
    let bad_name = OsString::from_vec(b"bad\xff.sfz".to_vec());
    fs::write(non_utf8.join(&bad_name), b"sfz").expect("write non-utf8 file");
    let outcome = import_sound_source(&non_utf8, &library, false);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert_no_absolute_paths(&outcome.issues, &[&non_utf8, &library]);

    // Special entry (Unix socket) rejects the folder.
    let special = root.path().join("Special");
    fs::create_dir_all(&special).expect("create folder");
    write_file(&special, "inst.sfz", b"sfz");
    let _listener = UnixListener::bind(special.join("socket.sfz")).expect("bind socket");
    let outcome = import_sound_source(&special, &library, false);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "socket.sfz"));
}

// ---------------------------------------------------------------------------
// Dates, versions, conflicts and overwrite
// ---------------------------------------------------------------------------

#[test]
fn version_falls_back_to_zip_entry_date_when_display_name_has_no_token() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let path = root.path().join("NoVersion.zip");
    // Entries recorded with the 2025-03-04 zip timestamp (see zip_datetime()).
    write_zip(&path, &[("inst.sfz", b"sfz"), ("samples/a.wav", b"wav")]);
    let outcome = import_sound_source(&path, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "NoVersion");
    assert_eq!(manifest["version"], json!("2025-03-04"));
}

fn existing_manifest(
    id: &str,
    name: &str,
    version: &str,
    _folder: &str,
    source_type: &str,
    path: &str,
) -> Value {
    let presets = if source_type == "sf2" {
        json!([{ "id": "preset", "name": "Preset", "program": 0, "bank": 0 }])
    } else {
        json!([{ "id": "preset", "name": "Preset" }])
    };
    json!({
        "manifest_version": "1.0",
        "id": id,
        "name": name,
        "version": version,
        "type": source_type,
        "license": { "name": "Unknown" },
        "commercial_use": "unknown",
        "path": path,
        "presets": presets,
        "default_preset": "preset",
        "capabilities": { "polyphony": 64, "channels": 2 },
    })
}

fn install_existing(library: &Path, folder: &str, manifest: &Value) {
    fs::create_dir_all(library.join(folder)).expect("create existing folder");
    fs::write(
        library.join(format!("{folder}.source.json")),
        serde_json::to_string_pretty(manifest).expect("serialize manifest"),
    )
    .expect("write existing manifest");
}

#[test]
fn conflict_detection_reports_metadata_and_does_not_write() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    install_existing(
        &library,
        "Piano 1.10",
        &existing_manifest(
            "album_existing",
            "Piano 1.10",
            "1.9",
            "Piano 1.10",
            "sfz",
            "Piano 1.10",
        ),
    );
    write_file(&library.join("Piano 1.10"), "a.sfz", b"12345");
    write_file(&library.join("Piano 1.10"), "sub/b.wav", b"123");
    let manifest_before =
        fs::read(library.join("Piano 1.10.source.json")).expect("read old manifest");

    let incoming = root.path().join("Piano 1.10");
    write_file(&incoming, "inst.sfz", b"123456789012");

    let outcome = import_sound_source(&incoming, &library, false);
    assert!(!outcome.ok);
    assert!(outcome.issues.is_empty());
    assert!(outcome.imported.is_empty());
    assert_eq!(outcome.conflicts.len(), 1, "got {:?}", outcome.conflicts);
    let conflict = &outcome.conflicts[0];
    assert_eq!(conflict.name, "Piano 1.10");
    assert_eq!(conflict.folder, "Piano 1.10");
    assert_eq!(conflict.existing.version, "1.9");
    assert_eq!(conflict.existing.file_count, 2);
    assert_eq!(conflict.existing.total_bytes, 8);
    assert_eq!(conflict.incoming.version, "1.10");
    assert_eq!(conflict.incoming.file_count, 1);
    assert_eq!(conflict.incoming.total_bytes, 12);
    assert_eq!(conflict.comparison, "newer");

    // Nothing was written.
    assert_eq!(
        fs::read(library.join("Piano 1.10.source.json")).expect("read manifest"),
        manifest_before
    );
    assert_eq!(
        fs::read(library.join("Piano 1.10/a.sfz")).expect("read old file"),
        b"12345"
    );
    assert!(!library.join("Piano 1.10/inst.sfz").exists());
    let entries: Vec<String> = fs::read_dir(&library)
        .expect("read library")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(entries.len(), 2, "no staging/backup leftovers: {entries:?}");

    // Serialized shape follows contract §10.7.
    let json = serde_json::to_value(&outcome).expect("outcome serializes");
    assert_eq!(json["ok"], json!(false));
    assert_eq!(json["imported"], json!([]));
    assert_eq!(json["issues"], json!([]));
    let conflict_json = &json["conflicts"][0];
    assert_eq!(conflict_json["existing"]["version"], json!("1.9"));
    assert_eq!(conflict_json["existing"]["file_count"], json!(2));
    assert_eq!(conflict_json["existing"]["total_bytes"], json!(8));
    assert_eq!(conflict_json["incoming"]["version"], json!("1.10"));
    assert_eq!(conflict_json["comparison"], json!("newer"));
}

#[test]
fn conflict_comparison_edge_cases_and_partial_targets() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Numeric equality with different segment counts: 1.2 == 1.2.0.
    install_existing(
        &library,
        "Equal 1.2",
        &existing_manifest(
            "equal",
            "Equal 1.2",
            "1.2.0",
            "Equal 1.2",
            "sfz",
            "Equal 1.2",
        ),
    );
    let incoming = root.path().join("Equal 1.2");
    write_file(&incoming, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&incoming, &library, false);
    assert_eq!(outcome.conflicts[0].comparison, "same");

    // Date comparison between existing manifest and incoming zip timestamp date.
    install_existing(
        &library,
        "Dated",
        &existing_manifest("dated", "Dated", "2025-01-01", "Dated", "sfz", "Dated"),
    );
    let incoming_zip = root.path().join("Dated.zip");
    write_zip(&incoming_zip, &[("inst.sfz", b"sfz")]);
    let outcome = import_sound_source(&incoming_zip, &library, false);
    assert_eq!(outcome.conflicts.len(), 1);
    assert_eq!(outcome.conflicts[0].existing.version, "2025-01-01");
    assert_eq!(outcome.conflicts[0].incoming.version, "2025-03-04");
    assert_eq!(outcome.conflicts[0].comparison, "newer");

    // Unknown comparison: existing manifest version is not comparable.
    install_existing(
        &library,
        "Weird",
        &existing_manifest("weird", "Weird", "nightly", "Weird", "sfz", "Weird"),
    );
    let incoming = root.path().join("Weird");
    write_file(&incoming, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&incoming, &library, false);
    assert_eq!(outcome.conflicts[0].comparison, "unknown");

    // Folder-only target: existing version is "" and files are counted.
    fs::create_dir_all(library.join("Folder Only")).expect("create folder");
    write_file(&library.join("Folder Only"), "old.txt", b"old");
    let incoming = root.path().join("Folder Only");
    write_file(&incoming, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&incoming, &library, false);
    assert_eq!(outcome.conflicts.len(), 1);
    assert_eq!(outcome.conflicts[0].existing.version, "");
    assert_eq!(outcome.conflicts[0].existing.file_count, 1);
    assert_eq!(outcome.conflicts[0].existing.total_bytes, 3);
    assert_eq!(outcome.conflicts[0].comparison, "unknown");

    // Manifest-only target: existing file stats are zero.
    let manifest = existing_manifest(
        "manifest_only",
        "Manifest Only 2.0",
        "1.0",
        "Manifest Only 2.0",
        "sfz",
        "Manifest Only 2.0",
    );
    fs::write(
        library.join("Manifest Only 2.0.source.json"),
        serde_json::to_string_pretty(&manifest).expect("serialize"),
    )
    .expect("write manifest");
    let incoming = root.path().join("Manifest Only 2.0");
    write_file(&incoming, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&incoming, &library, false);
    assert_eq!(outcome.conflicts.len(), 1);
    assert_eq!(outcome.conflicts[0].existing.file_count, 0);
    assert_eq!(outcome.conflicts[0].existing.total_bytes, 0);
    assert_eq!(outcome.conflicts[0].existing.version, "1.0");
    assert_eq!(outcome.conflicts[0].incoming.version, "2.0");
    assert_eq!(outcome.conflicts[0].comparison, "newer");

    // Invalid existing manifest: version is "" and comparison is unknown.
    let incoming = root.path().join("Broken 9.9");
    write_file(&incoming, "inst.sfz", b"sfz");
    install_existing(
        &library,
        "Broken 9.9",
        &json!({ "id": "broken", "version": "9.9" }),
    );
    let outcome = import_sound_source(&incoming, &library, false);
    assert_eq!(outcome.conflicts.len(), 1);
    assert_eq!(outcome.conflicts[0].existing.version, "");
    assert_eq!(outcome.conflicts[0].comparison, "unknown");

    // Existing folder is a symlink: still counts as a conflict, files not counted.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = root.path().join("outside-dir");
        fs::create_dir_all(&outside).expect("create outside");
        fs::write(outside.join("big.bin"), b"12345").expect("write outside file");
        symlink(&outside, library.join("Symlinked")).expect("create symlink");
        let incoming = root.path().join("Symlinked");
        write_file(&incoming, "inst.sfz", b"sfz");
        let outcome = import_sound_source(&incoming, &library, false);
        assert_eq!(outcome.conflicts.len(), 1);
        assert_eq!(outcome.conflicts[0].existing.file_count, 0);
        assert_eq!(outcome.conflicts[0].existing.total_bytes, 0);
    }
}

#[test]
fn overwrite_replaces_target_reuses_valid_id_and_updates_version() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let mut old_manifest = existing_manifest(
        "legacy_piano",
        "Old Piano",
        "1.9",
        "Piano 1.10",
        "sfz",
        "Piano 1.10/old.sfz",
    );
    old_manifest["tags"] = json!(["old_tag", "Legacy"]);
    install_existing(&library, "Piano 1.10", &old_manifest);
    write_file(&library.join("Piano 1.10"), "old.sfz", b"old");
    let incoming = root.path().join("Piano 1.10");
    write_file(&incoming, "inst.sfz", b"new");

    let outcome = import_sound_source(&incoming, &library, true);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["legacy_piano"]);
    assert!(outcome.conflicts.is_empty());
    assert!(outcome.issues.is_empty());
    let manifest = assert_generated_manifest_valid(&library, "Piano 1.10");
    assert_eq!(manifest["id"], json!("legacy_piano"));
    assert_eq!(manifest["name"], json!("Piano 1.10"));
    assert_eq!(manifest["version"], json!("1.10"));
    assert_eq!(manifest["path"], json!("Piano 1.10/inst.sfz"));
    assert!(library.join("Piano 1.10/inst.sfz").exists());
    assert!(!library.join("Piano 1.10/old.sfz").exists());
    let entries: Vec<String> = fs::read_dir(&library)
        .expect("read library")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    let mut sorted = entries.clone();
    sorted.sort();
    assert_eq!(sorted, ["Piano 1.10", "Piano 1.10.source.json"]);
}

#[test]
fn overwrite_does_not_reuse_id_conflicting_with_builtin_or_other_manifest() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");

    // Original id collides with the built-in synth.
    install_existing(
        &library,
        "Piano 1.10",
        &existing_manifest(
            "synth_8bit",
            "Fake",
            "1.0",
            "Piano 1.10",
            "sfz",
            "Piano 1.10/old.sfz",
        ),
    );
    let incoming = root.path().join("Piano 1.10");
    write_file(&incoming, "inst.sfz", b"new");
    let outcome = import_sound_source(&incoming, &library, true);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Piano 1.10");
    assert_eq!(manifest["id"], json!("Piano1.10"));

    // Original id is also used by another valid installed manifest.
    install_existing(
        &library,
        "Other",
        &existing_manifest("shared_id", "Other", "1.0", "Other", "sfz", "Other"),
    );
    install_existing(
        &library,
        "Piano 1.10",
        &existing_manifest(
            "shared_id",
            "Shared",
            "1.0",
            "Piano 1.10",
            "sfz",
            "Piano 1.10/old.sfz",
        ),
    );
    let outcome = import_sound_source(&incoming, &library, true);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    let manifest = assert_generated_manifest_valid(&library, "Piano 1.10");
    assert_eq!(manifest["id"], json!("Piano1.10"));
}

#[test]
fn overwrite_rejects_symlinked_or_wrong_type_targets() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let incoming = root.path().join("Piano 1.10");
    write_file(&incoming, "inst.sfz", b"new");

    // Existing target folder is a regular file.
    fs::create_dir_all(&library).expect("create library");
    fs::write(library.join("Piano 1.10"), b"not a directory").expect("write target file");
    let outcome = import_sound_source(&incoming, &library, true);
    assert!(!outcome.ok);
    assert!(outcome.imported.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "Piano 1.10"));
    assert_eq!(
        fs::read(library.join("Piano 1.10")).expect("target unchanged"),
        b"not a directory"
    );
    assert!(!library.join("Piano 1.10.source.json").exists());
    fs::remove_file(library.join("Piano 1.10")).expect("cleanup target file");

    // Existing manifest path is a directory.
    fs::create_dir(library.join("Piano 1.10.source.json")).expect("create manifest dir");
    let outcome = import_sound_source(&incoming, &library, true);
    assert!(!outcome.ok);
    assert!(outcome.issues.iter().any(
        |issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "Piano 1.10.source.json"
    ));
    assert!(library.join("Piano 1.10.source.json").is_dir());
    assert!(!library.join("Piano 1.10").exists());
    fs::remove_dir(library.join("Piano 1.10.source.json")).expect("cleanup manifest dir");

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = root.path().join("outside-dir");
        fs::create_dir_all(&outside).expect("create outside");
        fs::write(outside.join("keep.txt"), b"keep").expect("write outside file");
        symlink(&outside, library.join("Piano 1.10")).expect("create symlink target");
        let outcome = import_sound_source(&incoming, &library, true);
        assert!(!outcome.ok);
        assert!(outcome
            .issues
            .iter()
            .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "Piano 1.10"));
        assert_eq!(
            fs::read(outside.join("keep.txt")).expect("outside unchanged"),
            b"keep"
        );
        assert!(library.join("Piano 1.10").symlink_metadata().is_ok());
        assert!(!library.join("Piano 1.10.source.json").exists());
    }
}

#[test]
fn import_dedupes_ids_against_builtin_and_installed_sources() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let builtin_named = root.path().join("synth_8bit");
    write_file(&builtin_named, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&builtin_named, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["synth_8bit-2"]);
    let manifest = assert_generated_manifest_valid(&library, "synth_8bit");
    assert_eq!(manifest["id"], json!("synth_8bit-2"));

    let installed = existing_manifest("Piano", "Piano", "1.0", "Existing", "sfz", "Existing");
    fs::write(
        library.join("Existing.source.json"),
        serde_json::to_string_pretty(&installed).expect("serialize"),
    )
    .expect("write installed manifest");
    let incoming = root.path().join("Piano");
    write_file(&incoming, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&incoming, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Piano-2"]);
}

#[test]
fn import_failure_creates_no_library_directory() {
    let root = tempfile::tempdir().expect("temp dir");
    let blocker = root.path().join("blocker");
    fs::write(&blocker, b"file").expect("write blocker");
    let library = blocker.join("sound-sources");
    let source = root.path().join("Piano");
    write_file(&source, "inst.sfz", b"sfz");
    let outcome = import_sound_source(&source, &library, false);
    assert!(!outcome.ok);
    assert!(outcome.imported.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path.is_empty()));
    assert!(!library.exists());
}

#[test]
fn import_multi_source_partial_commit_keeps_earlier_successes() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let source = root.path().join("Pair");
    let bytes = minimal_sf2(&[("Piano", 0, 0)]);
    write_file(&source, "A.sf2", &bytes);
    write_file(&source, "B.sf2", &bytes);
    // Target for B is a regular file: overwrite must reject it and keep A.
    fs::create_dir_all(&library).expect("create library");
    fs::write(library.join("B"), b"blocker").expect("write blocker");

    let outcome = import_sound_source(&source, &library, true);
    assert!(!outcome.ok);
    assert_eq!(outcome.imported, ["A"]);
    assert!(outcome.conflicts.is_empty());
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED" && issue.path == "B"));
    let manifest = assert_generated_manifest_valid(&library, "A");
    assert_eq!(manifest["type"], json!("sf2"));
    assert_eq!(
        fs::read(library.join("B")).expect("blocker intact"),
        b"blocker"
    );
    assert!(!library.join("B.source.json").exists());
    let leftovers: Vec<String> = fs::read_dir(&library)
        .expect("read library")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .filter(|name| name.starts_with(".import-"))
        .collect();
    assert!(leftovers.is_empty(), "leftovers: {leftovers:?}");
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

#[test]
fn delete_builtin_is_rejected_even_when_library_missing_or_present() {
    assert_eq!(BUILTIN_SOURCE_ID, "synth_8bit");
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let outcome = delete_sound_source(BUILTIN_SOURCE_ID, &library);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert!(!library.exists());

    fs::create_dir_all(&library).expect("create library");
    let fake = existing_manifest("synth_8bit", "Fake Synth", "1.0", "Fake", "sfz", "Fake");
    fs::write(
        library.join("Fake.source.json"),
        serde_json::to_string_pretty(&fake).expect("serialize"),
    )
    .expect("write fake manifest");
    let outcome = delete_sound_source(BUILTIN_SOURCE_ID, &library);
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    assert!(library.join("Fake.source.json").exists());
}

#[test]
fn delete_unknown_id_returns_source_not_found_without_creating_library() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let outcome = delete_sound_source("ghost", &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues.len(), 1);
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert_eq!(outcome.issues[0].path, "");
    assert!(!library.exists());

    fs::create_dir_all(&library).expect("create library");
    fs::write(library.join("broken.source.json"), b"{ not json").expect("write broken");
    let outcome = delete_sound_source("ghost", &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_SOURCE_NOT_FOUND");
    assert!(library.join("broken.source.json").exists());
}

#[test]
fn delete_managed_source_removes_folder_and_manifest_only() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let first = root.path().join("First");
    write_file(&first, "inst.sfz", b"sfz");
    let second = root.path().join("Second");
    write_file(&second, "inst.sfz", b"sfz");
    assert!(import_sound_source(&first, &library, false).ok);
    assert!(import_sound_source(&second, &library, false).ok);

    let outcome = delete_sound_source("First", &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert!(outcome.issues.is_empty());
    assert!(!library.join("First").exists());
    assert!(!library.join("First.source.json").exists());
    assert!(library.join("Second").exists());
    assert!(library.join("Second.source.json").exists());
    assert!(library.exists());

    // Manifest present but folder already gone: still succeeds.
    fs::remove_dir_all(library.join("Second")).expect("remove folder manually");
    let outcome = delete_sound_source("Second", &library);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert!(!library.join("Second.source.json").exists());
}

#[test]
fn delete_rejects_non_managed_layouts() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    fs::create_dir_all(&library).expect("create library");

    let write_manifest = |name: &str, manifest: &Value| {
        fs::write(
            library.join(name),
            serde_json::to_string_pretty(manifest).expect("serialize"),
        )
        .expect("write manifest");
    };

    // v1.1 flat layout: manifest at the library root pointing at a root-level file.
    let flat = existing_manifest("flat", "Flat", "1.0", "flat", "sf2", "GM_Basic.sf2");
    write_manifest("flat.source.json", &flat);
    fs::write(library.join("GM_Basic.sf2"), b"sf2").expect("write flat file");
    let outcome = delete_sound_source("flat", &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(library.join("flat.source.json").exists());
    assert!(library.join("GM_Basic.sf2").exists());

    // Path outside the target folder.
    let outside = existing_manifest("outside", "Outside", "1.0", "A", "sfz", "B/x.sfz");
    write_manifest("A.source.json", &outside);
    let outcome = delete_sound_source("outside", &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(library.join("A.source.json").exists());

    // Path prefix that is not a folder boundary ("AB" vs folder "A").
    let prefix = existing_manifest("prefix", "Prefix", "1.0", "C", "sfz", "CD/x.sfz");
    write_manifest("C.source.json", &prefix);
    fs::create_dir_all(library.join("CD")).expect("create CD");
    fs::write(library.join("CD/x.sfz"), b"x").expect("write CD file");
    let outcome = delete_sound_source("prefix", &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(library.join("CD/x.sfz").exists());
    assert!(library.join("C.source.json").exists());

    // Folder target is a regular file.
    let wrong_type = existing_manifest("wrong_type", "Wrong", "1.0", "D", "sfz", "D");
    write_manifest("D.source.json", &wrong_type);
    fs::write(library.join("D"), b"not a dir").expect("write D file");
    let outcome = delete_sound_source("wrong_type", &library);
    assert!(!outcome.ok);
    assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
    assert!(library.join("D.source.json").exists());
    assert_eq!(fs::read(library.join("D")).expect("D intact"), b"not a dir");

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside_dir = root.path().join("outside-delete");
        fs::create_dir_all(&outside_dir).expect("create outside");
        fs::write(outside_dir.join("keep.txt"), b"keep").expect("write keep");
        symlink(&outside_dir, library.join("E")).expect("create symlink");
        let linked = existing_manifest("linked", "Linked", "1.0", "E", "sfz", "E");
        write_manifest("E.source.json", &linked);
        let outcome = delete_sound_source("linked", &library);
        assert!(!outcome.ok);
        assert_eq!(outcome.issues[0].code, "E_FORMAT_UNSUPPORTED");
        assert!(library.join("E").symlink_metadata().is_ok());
        assert!(library.join("E.source.json").exists());
        assert!(outside_dir.join("keep.txt").exists());
        assert_no_absolute_paths(&outcome.issues, &[&library, &outside_dir]);
    }
}

#[cfg(target_os = "linux")]
#[test]
fn delete_folder_removal_failure_keeps_manifest() {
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
    let source = root.path().join("Locked");
    write_file(&source, "inst.sfz", b"sfz");
    assert!(import_sound_source(&source, &library, false).ok);

    let folder = library.join("Locked");
    fs::set_permissions(&folder, fs::Permissions::from_mode(0o555)).expect("chmod folder");
    let outcome = delete_sound_source("Locked", &library);
    // Restore permissions before asserting/cleanup.
    let _ = fs::set_permissions(&folder, fs::Permissions::from_mode(0o755));
    assert!(!outcome.ok);
    assert!(outcome
        .issues
        .iter()
        .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path == "Locked"));
    assert!(folder.exists());
    assert!(library.join("Locked.source.json").exists());
    assert_no_absolute_paths(&outcome.issues, &[&source, &library]);
}

#[cfg(unix)]
#[test]
fn generated_manifest_validation_failure_uses_empty_path() {
    let root = tempfile::tempdir().expect("temp dir");
    let source = root.path().join("Bad Name");
    // A literal backslash is legal in a Linux filename but invalid in manifest `path`.
    write_file(&source, "bad\\name.sfz", b"sfz");
    let library = root.path().join("sound-sources");
    let outcome = import_sound_source(&source, &library, false);
    assert!(!outcome.ok);
    assert!(outcome.imported.is_empty());
    assert!(outcome.conflicts.is_empty());
    let issue = outcome
        .issues
        .iter()
        .find(|issue| issue.code == "E_FORMAT_UNSUPPORTED")
        .expect("manifest validation issue");
    assert_eq!(issue.path, "");
    assert!(issue.message.contains("Bad Name"), "{}", issue.message);
    assert_no_absolute_paths(&outcome.issues, &[&source, &library]);
    assert!(!library.exists());
}

#[test]
fn same_batch_folders_reserve_manifest_names_and_case() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let bytes = minimal_sf2(&[("Piano", 0, 0)]);
    let source = root.path().join("Mixed Names");
    write_file(&source, "X.sf2", &bytes);
    write_file(&source, "X.source.json.sf2", &bytes);
    let outcome = import_sound_source(&source, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["X", "X.source.json"]);
    assert!(library.join("X").is_dir());
    assert!(library.join("X.source.json").is_file());
    assert!(library.join("X.source.json-2").is_dir());
    assert!(library.join("X.source.json-2.source.json").is_file());
    let manifest = assert_generated_manifest_valid(&library, "X.source.json-2");
    assert_eq!(manifest["path"], json!("X.source.json-2/X.source.json.sf2"));
}

#[cfg(unix)]
#[test]
fn same_batch_folders_are_case_insensitively_deduplicated() {
    let root = tempfile::tempdir().expect("temp dir");
    let library = root.path().join("sound-sources");
    let bytes = minimal_sf2(&[("Piano", 0, 0)]);
    let source = root.path().join("Case Pair");
    write_file(&source, "Piano.sf2", &bytes);
    write_file(&source, "piano.sf2", &bytes);
    let outcome = import_sound_source(&source, &library, false);
    assert!(outcome.ok, "issues: {:?}", outcome.issues);
    assert_eq!(outcome.imported, ["Piano", "piano"]);
    assert!(library.join("Piano").is_dir());
    assert!(library.join("Piano.source.json").is_file());
    assert!(library.join("piano-2").is_dir());
    assert!(library.join("piano-2.source.json").is_file());
}

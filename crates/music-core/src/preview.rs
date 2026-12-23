//! Fixed-melody sound source preview rendering (contract `docs/contracts/sound-source.md` §11).
//!
//! Pure core module: resolves a source/preset, renders the §11.2 melody for `synth`, `sf2`,
//! `sfz` or `wav-folder`, encodes a PCM16 mono 44100 Hz WAV and base64-encodes it. No
//! provider interface changes and no main playback/export integration.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, BufReader, Cursor};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

#[cfg(test)]
use std::sync::atomic::{AtomicUsize, Ordering};

use hound::{SampleFormat, WavReader, WavSpec, WavWriter};
use rustysynth_ext::{SoundFont, Synthesizer, SynthesizerSettings};
use serde::Serialize;
use serde_json::Value;

use crate::provider::SoundSourceProvider;
use crate::sound_source::{read_directory_manifests, BUILTIN_SOURCE_ID, BUILTIN_SYNTH_MANIFEST};
use crate::sound_source_import::{
    is_id_char, is_valid_folder_name, is_windows_reserved_name, strip_sfz_extension,
    truncate_chars, unique_name,
};
use crate::synth::BuiltinSynth;
use crate::validation::ValidationIssue;

const PREVIEW_MIME: &str = "audio/wav";
const PREVIEW_SAMPLE_RATE: u32 = 44_100;
const PREVIEW_SAMPLE_RATE_I32: i32 = 44_100;
const PREVIEW_TOTAL_FRAMES: usize = 154_350;
const PREVIEW_VELOCITY: u8 = 100;
const PREVIEW_CHANNEL: u8 = 0;
const AUDIBLE_THRESHOLD: i16 = 1_000;

/// §11.2 fixed melody: (MIDI pitch, note_on frame, note_off frame).
const PREVIEW_NOTES: [(u8, usize, usize); 7] = [
    (60, 0, 15_435),
    (64, 17_640, 33_075),
    (67, 35_280, 50_715),
    (72, 52_920, 68_355),
    (67, 70_560, 85_995),
    (64, 88_200, 103_635),
    (60, 105_840, 141_120),
];

/// Result of rendering one fixed-melody preview (contract §11.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourcePreview {
    pub ok: bool,
    pub mime: String,
    pub audio_base64: String,
    pub issues: Vec<ValidationIssue>,
}

/// Render a fixed-melody preview for `source_id`/`preset` (contract §11).
///
/// Built-in `synth_8bit` never touches `library_dir`; other sources need `Some(library_dir)`
/// and only read the library root manifests. Expected failures return `ok: false` with an
/// English issue and never panic.
pub fn preview_sound_source(
    source_id: &str,
    preset: &str,
    library_dir: Option<&Path>,
) -> SoundSourcePreview {
    match render_preview(source_id, preset, library_dir) {
        Ok(audio_base64) => SoundSourcePreview {
            ok: true,
            mime: PREVIEW_MIME.to_owned(),
            audio_base64,
            issues: Vec::new(),
        },
        Err(issues) => SoundSourcePreview {
            ok: false,
            mime: String::new(),
            audio_base64: String::new(),
            issues: normalize_issues(issues),
        },
    }
}

fn normalize_issues(mut issues: Vec<ValidationIssue>) -> Vec<ValidationIssue> {
    issues.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.message.cmp(&b.message)));
    issues.dedup_by(|a, b| a.code == b.code && a.path == b.path && a.message == b.message);
    if issues.is_empty() {
        issues.push(preview_issue(
            "E_LOAD_FAILED",
            "",
            "failed to render the sound source preview",
            "Check the sound source files and try again.",
        ));
    }
    issues
}

pub(crate) fn preview_issue(
    code: &str,
    path: impl Into<String>,
    message: impl Into<String>,
    hint: impl Into<String>,
) -> ValidationIssue {
    ValidationIssue {
        code: code.to_owned(),
        path: path.into(),
        message: message.into(),
        hint: Some(hint.into()),
    }
}

pub(crate) fn io_error_kind(error: &io::Error) -> String {
    format!("{:?}", error.kind())
}

fn render_preview(
    source_id: &str,
    preset: &str,
    library_dir: Option<&Path>,
) -> Result<String, Vec<ValidationIssue>> {
    if source_id == BUILTIN_SOURCE_ID {
        let manifest: Value = serde_json::from_str(BUILTIN_SYNTH_MANIFEST).map_err(|error| {
            vec![preview_issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to read the built-in synth manifest: {error}"),
                "The built-in synth manifest is missing or invalid; retry after reinstalling.",
            )]
        })?;
        let _ = find_manifest_preset(&manifest, source_id, preset)?;
        let mono = render_synth_preview(&manifest, preset)?;
        return finish_preview(&mono);
    }

    let Some(library_dir) = library_dir else {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            "sound source library directory is not available",
            "Resolve the sound source library directory and retry the preview.",
        )]);
    };
    let (file_name, manifest) = load_manifest_by_id(library_dir, source_id)?;
    let preset_value = find_manifest_preset(&manifest, source_id, preset)?.clone();
    let layout = source_layout(library_dir, &file_name, &manifest);
    let mono = match manifest
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
    {
        "synth" => render_synth_preview(&manifest, preset)?,
        "sf2" => render_sf2_preview(&layout, &preset_value)?,
        "sfz" => render_sfz_preview(&layout, preset)?,
        "wav-folder" => render_wav_folder_preview(&layout)?,
        other => {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                "",
                format!("sound source '{source_id}' has unsupported type '{other}' for preview"),
                "Use a synth, sf2, sfz or wav-folder sound source.",
            )]);
        }
    };
    finish_preview(&mono)
}

fn load_manifest_by_id(
    library_dir: &Path,
    source_id: &str,
) -> Result<(String, Value), Vec<ValidationIssue>> {
    let (manifests, manifest_issues) = read_directory_manifests(library_dir);
    let load_issues: Vec<ValidationIssue> = manifest_issues
        .into_iter()
        .filter(|issue| issue.code == "E_LOAD_FAILED")
        .map(|mut issue| {
            issue.hint = Some(
                "Check that the sound source library is readable and retry the preview.".to_owned(),
            );
            issue
        })
        .collect();
    if !load_issues.is_empty() {
        return Err(load_issues);
    }
    for (name, manifest) in manifests {
        if manifest.get("id").and_then(Value::as_str) == Some(source_id) {
            return Ok((name, manifest));
        }
    }
    Err(vec![preview_issue(
        "E_SOURCE_NOT_FOUND",
        "",
        format!("sound source '{source_id}' not found in the sound source library"),
        "Check the source id or refresh the sound source list.",
    )])
}

fn find_manifest_preset<'a>(
    manifest: &'a Value,
    source_id: &str,
    preset: &str,
) -> Result<&'a Value, Vec<ValidationIssue>> {
    manifest
        .get("presets")
        .and_then(Value::as_array)
        .and_then(|presets| {
            presets
                .iter()
                .find(|value| value.get("id").and_then(Value::as_str) == Some(preset))
        })
        .ok_or_else(|| {
            vec![preview_issue(
                "E_PRESET_NOT_FOUND",
                "",
                format!("preset '{preset}' not found in sound source '{source_id}'"),
                "Choose a preset listed in the sound source manifest.",
            )]
        })
}

// ---------------------------------------------------------------------------
// Source layout, path safety and file helpers
// ---------------------------------------------------------------------------

pub(crate) struct SourceLayout {
    pub(crate) source_folder: PathBuf,
    pub(crate) managed_folder: Option<String>,
    pub(crate) manifest_path: String,
}

pub(crate) fn source_layout(library_dir: &Path, file_name: &str, manifest: &Value) -> SourceLayout {
    let manifest_path = manifest
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let managed_folder = file_name
        .strip_suffix(".source.json")
        .filter(|folder| is_valid_folder_name(folder))
        .filter(|folder| {
            manifest_path == *folder || manifest_path.starts_with(&format!("{folder}/"))
        })
        .map(str::to_owned);
    let source_folder = match &managed_folder {
        Some(folder) => library_dir.join(folder),
        None => library_dir.to_path_buf(),
    };
    SourceLayout {
        source_folder,
        managed_folder,
        manifest_path,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ResourceKind {
    File,
    Dir,
}

pub(crate) struct ResolvedResource {
    pub(crate) path: PathBuf,
    pub(crate) display_rel: String,
}

pub(crate) fn resolve_manifest_resource(
    layout: &SourceLayout,
    expected: ResourceKind,
) -> Result<ResolvedResource, Vec<ValidationIssue>> {
    let relative = match &layout.managed_folder {
        Some(folder) => {
            if layout.manifest_path == *folder {
                String::new()
            } else {
                layout.manifest_path[folder.len() + 1..].to_owned()
            }
        }
        None => layout.manifest_path.clone(),
    };
    let segments = safe_relative_segments(&relative).ok_or_else(|| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            "manifest path is not a safe relative path",
            "Use a relative path inside the sound source folder.",
        )]
    })?;
    let display_rel = segments.join("/");
    let path = checked_resolve(&layout.source_folder, &segments, expected, &display_rel)?;
    Ok(ResolvedResource { path, display_rel })
}

/// Split a relative resource path (manifest path or SFZ sample path) into safe segments.
pub(crate) fn safe_relative_segments(raw: &str) -> Option<Vec<String>> {
    let normalized = raw.replace('\\', "/");
    if normalized.contains('\0') || normalized.starts_with('/') {
        return None;
    }
    let mut segments = Vec::new();
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return None;
        }
        // Win32 strips trailing spaces and dots, so `.. ` / `...` could otherwise be
        // interpreted as a parent segment; reject them like `normalize_zip_name`.
        if segment.ends_with(' ') || segment.ends_with('.') {
            return None;
        }
        // Reject `:` in every segment (drive letters, alternate data streams, and
        // Windows path prefixes such as `sub/C:evil.wav`). Each remaining segment must
        // also be a single ordinary path component.
        if segment.contains(':') {
            return None;
        }
        // Windows device names (`CON`, `NUL`, `COM1`, ...) are not ordinary files even on
        // Linux, and `CON.wav` resolves to the device on Windows; reject like import does.
        if is_windows_reserved_name(segment) {
            return None;
        }
        let mut components = Path::new(segment).components();
        match (components.next(), components.next()) {
            (Some(std::path::Component::Normal(_)), None) => {}
            _ => return None,
        }
        segments.push(segment.to_owned());
    }
    Some(segments)
}

pub(crate) fn checked_resolve(
    base: &Path,
    segments: &[String],
    expected: ResourceKind,
    display_rel: &str,
) -> Result<PathBuf, Vec<ValidationIssue>> {
    let base_meta = fs::symlink_metadata(base).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            format!(
                "failed to inspect sound source folder: {}",
                io_error_kind(&error)
            ),
            "Check that the sound source folder exists and is readable.",
        )]
    })?;
    if base_meta.file_type().is_symlink() || !base_meta.file_type().is_dir() {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            "sound source folder is not a regular directory",
            "Restore the sound source folder and retry the preview.",
        )]);
    }
    if segments.is_empty() {
        if expected == ResourceKind::Dir {
            return Ok(base.to_path_buf());
        }
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            "manifest path points to a directory where a file is required",
            "Fix the manifest path to point to a regular file inside the sound source folder.",
        )]);
    }
    let mut current = base.to_path_buf();
    for (index, segment) in segments.iter().enumerate() {
        current.push(segment);
        let metadata = fs::symlink_metadata(&current).map_err(|error| {
            vec![preview_issue(
                "E_LOAD_FAILED",
                display_rel,
                format!(
                    "failed to read sound source resource '{display_rel}': {}",
                    io_error_kind(&error)
                ),
                "Check that the resource exists as a regular file inside the sound source folder.",
            )]
        })?;
        let file_type = metadata.file_type();
        if file_type.is_symlink() {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                display_rel,
                format!("sound source resource '{display_rel}' is a symbolic link"),
                "Replace symbolic links with regular files inside the sound source folder.",
            )]);
        }
        let last = index + 1 == segments.len();
        if last {
            match expected {
                ResourceKind::File if !file_type.is_file() => {
                    return Err(vec![preview_issue(
                        "E_LOAD_FAILED",
                        display_rel,
                        format!("sound source resource '{display_rel}' is not a regular file"),
                        "Point the manifest path at a regular file inside the sound source folder.",
                    )]);
                }
                ResourceKind::Dir if !file_type.is_dir() => {
                    return Err(vec![preview_issue(
                        "E_LOAD_FAILED",
                        display_rel,
                        format!("sound source resource '{display_rel}' is not a directory"),
                        "Point the manifest path at a directory inside the sound source folder.",
                    )]);
                }
                _ => {}
            }
        } else if !file_type.is_dir() {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                display_rel,
                format!(
                    "a path component of sound source resource '{display_rel}' is not a directory"
                ),
                "Use a relative path whose parent components are regular directories.",
            )]);
        }
    }
    Ok(current)
}

pub(crate) fn read_utf8_file(
    path: &Path,
    display_rel: &str,
) -> Result<String, Vec<ValidationIssue>> {
    fs::read_to_string(path).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            format!("failed to read '{display_rel}': {}", io_error_kind(&error)),
            "Check that the file exists and is readable UTF-8 text inside the sound source folder.",
        )]
    })
}

pub(crate) struct CollectedFile {
    pub(crate) rel_base: String,
    pub(crate) display_rel: String,
    pub(crate) path: PathBuf,
}

pub(crate) fn collect_files_under(
    base: &Path,
    base_display: &str,
    extension: &str,
) -> Result<Vec<CollectedFile>, Vec<ValidationIssue>> {
    let mut files = Vec::new();
    walk_collect(base, base_display, "", extension, &mut files)?;
    files.sort_by(|a, b| a.rel_base.cmp(&b.rel_base));
    Ok(files)
}

fn walk_collect(
    dir: &Path,
    base_display: &str,
    rel_dir: &str,
    extension: &str,
    files: &mut Vec<CollectedFile>,
) -> Result<(), Vec<ValidationIssue>> {
    let entries = fs::read_dir(dir).map_err(|error| {
        let display = if rel_dir.is_empty() {
            base_display.to_owned()
        } else if base_display.is_empty() {
            rel_dir.to_owned()
        } else {
            format!("{base_display}/{rel_dir}")
        };
        vec![preview_issue(
            "E_LOAD_FAILED",
            display,
            format!(
                "failed to read sound source folder '{}': {}",
                if rel_dir.is_empty() { "." } else { rel_dir },
                io_error_kind(&error)
            ),
            "Check that the sound source folder is readable.",
        )]
    })?;
    for entry in entries {
        let entry = entry.map_err(|error| {
            vec![preview_issue(
                "E_LOAD_FAILED",
                base_display,
                format!(
                    "failed to read a sound source folder entry: {}",
                    io_error_kind(&error)
                ),
                "Check that the sound source folder is readable.",
            )]
        })?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let file_type = entry.file_type().map_err(|error| {
            let display = join_display(base_display, rel_dir, &name, rel_dir.is_empty());
            vec![preview_issue(
                "E_LOAD_FAILED",
                display,
                format!(
                    "failed to inspect sound source entry: {}",
                    io_error_kind(&error)
                ),
                "Check that the sound source folder is readable.",
            )]
        })?;
        if file_type.is_symlink() {
            continue;
        }
        let rel = if rel_dir.is_empty() {
            name.clone()
        } else {
            format!("{rel_dir}/{name}")
        };
        let display_rel = if base_display.is_empty() {
            rel.clone()
        } else {
            format!("{base_display}/{rel}")
        };
        if file_type.is_dir() {
            walk_collect(&entry.path(), base_display, &rel, extension, files)?;
        } else if file_type.is_file() && extension_matches(&name, extension) {
            files.push(CollectedFile {
                rel_base: rel,
                display_rel,
                path: entry.path(),
            });
        }
    }
    Ok(())
}

fn join_display(base_display: &str, rel_dir: &str, name: &str, rel_dir_empty: bool) -> String {
    let rel = if rel_dir_empty {
        name.to_owned()
    } else {
        format!("{rel_dir}/{name}")
    };
    if base_display.is_empty() {
        rel
    } else {
        format!("{base_display}/{rel}")
    }
}

pub(crate) fn has_sfz_suffix(path: &str) -> bool {
    path.len() >= 4
        && path
            .get(path.len() - 4..)
            .is_some_and(|suffix| suffix.eq_ignore_ascii_case(".sfz"))
}

pub(crate) fn extension_matches(name: &str, extension: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
}

// ---------------------------------------------------------------------------
// Synth preview (reuses BuiltinSynth provider)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
enum NoteEvent {
    On(u8),
    Off(u8),
}

fn preview_events() -> Vec<(usize, NoteEvent)> {
    let mut events = Vec::new();
    for (pitch, start, end) in PREVIEW_NOTES {
        events.push((start, NoteEvent::On(pitch)));
        events.push((end, NoteEvent::Off(pitch)));
    }
    events.sort_by_key(|(frame, _)| *frame);
    events
}

fn render_synth_preview(manifest: &Value, preset: &str) -> Result<Vec<f32>, Vec<ValidationIssue>> {
    let mut synth = BuiltinSynth::default();
    let handle = synth.load(manifest).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            format!("failed to load synth source for preview: {}", error.message),
            "Check the synth manifest fields and retry the preview.",
        )]
    })?;
    let channels = manifest
        .get("capabilities")
        .and_then(|capabilities| capabilities.get("channels"))
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let mut output = vec![0.0f32; PREVIEW_TOTAL_FRAMES];
    let mut current = 0usize;
    for (frame, event) in preview_events() {
        if frame > current {
            render_synth_chunk(&mut synth, handle, channels, &mut output[current..frame])?;
            current = frame;
        }
        match event {
            NoteEvent::On(pitch) => {
                synth.note_on(handle, preset, pitch, PREVIEW_VELOCITY, PREVIEW_CHANNEL)
            }
            NoteEvent::Off(pitch) => synth.note_off(handle, preset, pitch, PREVIEW_CHANNEL),
        }
    }
    if current < PREVIEW_TOTAL_FRAMES {
        render_synth_chunk(
            &mut synth,
            handle,
            channels,
            &mut output[current..PREVIEW_TOTAL_FRAMES],
        )?;
    }
    synth.unload(handle);
    Ok(output)
}

fn render_synth_chunk(
    synth: &mut BuiltinSynth,
    handle: crate::provider::Handle,
    channels: usize,
    out: &mut [f32],
) -> Result<(), Vec<ValidationIssue>> {
    if out.is_empty() {
        return Ok(());
    }
    let rendered = synth
        .render_block(handle, out.len(), PREVIEW_SAMPLE_RATE)
        .map_err(|error| {
            vec![preview_issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to render synth preview: {}", error.message),
                "Retry the preview; if the problem persists, report the synth source.",
            )]
        })?;
    if rendered.len() != out.len() * channels {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            "synth provider returned an unexpected audio buffer length",
            "Retry the preview; if the problem persists, report the synth source.",
        )]);
    }
    for (frame_index, slot) in out.iter_mut().enumerate() {
        let base = frame_index * channels;
        let mut sum = 0.0f32;
        for channel in 0..channels {
            sum += rendered[base + channel];
        }
        *slot = sum / channels as f32;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// WAV decoding and sample-based previews
// ---------------------------------------------------------------------------

pub(crate) struct DecodedSample {
    pub(crate) samples: Vec<f32>,
    pub(crate) sample_rate: f64,
}

pub(crate) fn decode_wav(
    path: &Path,
    display_rel: &str,
) -> Result<DecodedSample, Vec<ValidationIssue>> {
    let file = fs::File::open(path).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            format!(
                "failed to open WAV '{display_rel}': {}",
                io_error_kind(&error)
            ),
            "Check that the WAV file exists and is readable inside the sound source folder.",
        )]
    })?;
    let mut reader = WavReader::new(file).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            format!("failed to decode WAV '{display_rel}': {error}"),
            "Use a standard PCM 8/16/24/32-bit or 32-bit float WAV file.",
        )]
    })?;
    let spec = reader.spec();
    if spec.channels == 0 || spec.sample_rate == 0 {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            format!("WAV '{display_rel}' has an invalid channel count or sample rate"),
            "Use a standard WAV file with at least one channel and a positive sample rate.",
        )]);
    }
    let channels = spec.channels as usize;
    let mut mono: Vec<f32> = Vec::new();
    match spec.sample_format {
        SampleFormat::Int => {
            let scale = match spec.bits_per_sample {
                8 => 128.0f32,
                16 => 32_768.0,
                24 => 8_388_608.0,
                32 => 2_147_483_648.0,
                other => {
                    return Err(vec![preview_issue(
                        "E_LOAD_FAILED",
                        display_rel,
                        format!("WAV '{display_rel}' uses unsupported {other}-bit integer samples"),
                        "Use PCM 8/16/24/32-bit or 32-bit float WAV files.",
                    )]);
                }
            };
            let mut sum = 0.0f32;
            let mut count = 0usize;
            for sample in reader.samples::<i32>() {
                let value = sample.map_err(|error| {
                    vec![preview_issue(
                        "E_LOAD_FAILED",
                        display_rel,
                        format!("failed to decode WAV '{display_rel}': {error}"),
                        "Use a standard PCM 8/16/24/32-bit or 32-bit float WAV file.",
                    )]
                })?;
                sum += value as f32 / scale;
                count += 1;
                if count == channels {
                    mono.push(sum / channels as f32);
                    sum = 0.0;
                    count = 0;
                }
            }
            if count != 0 {
                return Err(vec![preview_issue(
                    "E_LOAD_FAILED",
                    display_rel,
                    format!("WAV '{display_rel}' has truncated sample data"),
                    "Use a complete standard WAV file.",
                )]);
            }
        }
        SampleFormat::Float => {
            if spec.bits_per_sample != 32 {
                return Err(vec![preview_issue(
                    "E_LOAD_FAILED",
                    display_rel,
                    format!(
                        "WAV '{display_rel}' uses unsupported {}-bit float samples",
                        spec.bits_per_sample
                    ),
                    "Use 32-bit float or PCM 8/16/24/32-bit WAV files.",
                )]);
            }
            let mut sum = 0.0f32;
            let mut count = 0usize;
            for sample in reader.samples::<f32>() {
                let value = sample.map_err(|error| {
                    vec![preview_issue(
                        "E_LOAD_FAILED",
                        display_rel,
                        format!("failed to decode WAV '{display_rel}': {error}"),
                        "Use a standard PCM 8/16/24/32-bit or 32-bit float WAV file.",
                    )]
                })?;
                sum += value;
                count += 1;
                if count == channels {
                    mono.push(sum / channels as f32);
                    sum = 0.0;
                    count = 0;
                }
            }
            if count != 0 {
                return Err(vec![preview_issue(
                    "E_LOAD_FAILED",
                    display_rel,
                    format!("WAV '{display_rel}' has truncated sample data"),
                    "Use a complete standard WAV file.",
                )]);
            }
        }
    }
    if mono.is_empty() {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel,
            format!("WAV '{display_rel}' contains no samples"),
            "Use a non-empty WAV file.",
        )]);
    }
    Ok(DecodedSample {
        samples: mono,
        sample_rate: spec.sample_rate as f64,
    })
}

pub(crate) fn add_resampled_note(
    out: &mut [f32],
    sample: &DecodedSample,
    root_pitch: f64,
    pitch: u8,
    start: usize,
    end: usize,
) {
    let rate_ratio = sample.sample_rate / PREVIEW_SAMPLE_RATE as f64;
    let step = rate_ratio * 2f64.powf((pitch as f64 - root_pitch) / 12.0);
    if !step.is_finite() || step <= 0.0 {
        return;
    }
    let frames = end.saturating_sub(start);
    for offset in 0..frames {
        let position = offset as f64 * step;
        let index = position.floor() as usize;
        if index >= sample.samples.len() {
            break;
        }
        let fraction = (position - index as f64) as f32;
        let next = if index + 1 < sample.samples.len() {
            sample.samples[index + 1]
        } else {
            0.0
        };
        let value = sample.samples[index] * (1.0 - fraction) + next * fraction;
        if let Some(slot) = out.get_mut(start + offset) {
            *slot += value;
        }
    }
}

fn render_single_sample_preview(sample: &DecodedSample, root_pitch: f64) -> Vec<f32> {
    let mut output = vec![0.0f32; PREVIEW_TOTAL_FRAMES];
    for (pitch, start, end) in PREVIEW_NOTES {
        add_resampled_note(&mut output, sample, root_pitch, pitch, start, end);
    }
    output
}

pub(crate) fn load_wav_folder_sample(
    layout: &SourceLayout,
) -> Result<(DecodedSample, String), Vec<ValidationIssue>> {
    let dir = resolve_manifest_resource(layout, ResourceKind::Dir)?;
    let files = collect_files_under(&dir.path, &dir.display_rel, "wav")?;
    let Some(first) = files.first() else {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            dir.display_rel,
            "wav-folder source contains no .wav files",
            "Place at least one read-only WAV file inside the wav-folder source directory.",
        )]);
    };
    let sample = decode_wav(&first.path, &first.display_rel)?;
    Ok((sample, first.display_rel.clone()))
}

fn render_wav_folder_preview(layout: &SourceLayout) -> Result<Vec<f32>, Vec<ValidationIssue>> {
    let (sample, _) = load_wav_folder_sample(layout)?;
    Ok(render_single_sample_preview(&sample, 60.0))
}

// ---------------------------------------------------------------------------
// SFZ preview (minimal region parser)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub(crate) struct SfzRegionSpec {
    pub(crate) sample: Option<String>,
    pub(crate) pitch_keycenter: i32,
    pub(crate) lokey: i32,
    pub(crate) hikey: i32,
    pub(crate) lovel: i32,
    pub(crate) hivel: i32,
    pub(crate) valid: bool,
}

fn sfz_tokens(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut tokens = Vec::new();
    let mut index = 0usize;
    while index < chars.len() {
        while index < chars.len() && chars[index].is_whitespace() {
            index += 1;
        }
        if index >= chars.len() {
            break;
        }
        if chars[index] == '/' && index + 1 < chars.len() && chars[index + 1] == '/' {
            break;
        }
        let mut token = String::new();
        let mut quote: Option<char> = None;
        while index < chars.len() {
            let character = chars[index];
            if let Some(active) = quote {
                if character == active {
                    quote = None;
                } else {
                    token.push(character);
                }
                index += 1;
                continue;
            }
            if character == '"' || character == '\'' {
                quote = Some(character);
                index += 1;
                continue;
            }
            if character == '/' && index + 1 < chars.len() && chars[index + 1] == '/' {
                break;
            }
            if character.is_whitespace() {
                break;
            }
            token.push(character);
            index += 1;
        }
        if !token.is_empty() {
            tokens.push(token);
        }
    }
    tokens
}

fn parse_sfz_region_map(
    global: &HashMap<String, String>,
    group: &HashMap<String, String>,
    local: &HashMap<String, String>,
) -> SfzRegionSpec {
    let value_for = |key: &str| -> Option<&str> {
        local
            .get(key)
            .or_else(|| group.get(key))
            .or_else(|| global.get(key))
            .map(String::as_str)
    };
    let int_for = |key: &str, default: i32| -> Option<i32> {
        match value_for(key) {
            None => Some(default),
            Some(value) => value.trim().parse::<i32>().ok(),
        }
    };
    let pitch_keycenter = int_for("pitch_keycenter", 60);
    let lokey = int_for("lokey", 0);
    let hikey = int_for("hikey", 127);
    let lovel = int_for("lovel", 0);
    let hivel = int_for("hivel", 127);
    let valid = [pitch_keycenter, lokey, hikey, lovel, hivel]
        .iter()
        .all(Option::is_some);
    let sample = value_for("sample").and_then(|value| {
        let trimmed = value
            .trim()
            .trim_matches('"')
            .trim_matches('\'')
            .trim()
            .to_owned();
        (!trimmed.is_empty()).then_some(trimmed)
    });
    SfzRegionSpec {
        sample,
        pitch_keycenter: pitch_keycenter.unwrap_or(60),
        lokey: lokey.unwrap_or(0),
        hikey: hikey.unwrap_or(127),
        lovel: lovel.unwrap_or(0),
        hivel: hivel.unwrap_or(127),
        valid,
    }
}

pub(crate) fn parse_sfz_regions(text: &str) -> Vec<SfzRegionSpec> {
    let mut global: HashMap<String, String> = HashMap::new();
    let mut group: HashMap<String, String> = HashMap::new();
    let mut local: Option<HashMap<String, String>> = None;
    let mut section = String::new();
    let mut regions = Vec::new();
    for line in text.lines() {
        for token in sfz_tokens(line) {
            if token.starts_with('<') && token.ends_with('>') && token.len() >= 2 {
                if section == "region" {
                    if let Some(map) = local.take() {
                        regions.push(parse_sfz_region_map(&global, &group, &map));
                    }
                }
                let name = token[1..token.len() - 1].trim().to_ascii_lowercase();
                match name.as_str() {
                    "global" => {
                        global.clear();
                        group.clear();
                        local = None;
                    }
                    "group" => {
                        group.clear();
                        local = None;
                    }
                    "region" => {
                        local = Some(HashMap::new());
                    }
                    _ => {
                        local = None;
                    }
                }
                section = name;
                continue;
            }
            let Some((key, value)) = token.split_once('=') else {
                continue;
            };
            let key = key.trim().to_ascii_lowercase();
            let value = value.trim().to_owned();
            match section.as_str() {
                "global" => {
                    global.insert(key, value);
                }
                "group" => {
                    group.insert(key, value);
                }
                "region" => {
                    if let Some(map) = local.as_mut() {
                        map.insert(key, value);
                    }
                }
                _ => {}
            }
        }
    }
    if section == "region" {
        if let Some(map) = local.take() {
            regions.push(parse_sfz_region_map(&global, &group, &map));
        }
    }
    regions
}

type SfzDecodeFn<'a> = dyn FnMut(&Path, &str) -> Result<DecodedSample, Vec<ValidationIssue>> + 'a;

/// Resolve one SFZ `sample=` value to a safe regular WAV inside the source folder.
fn resolve_sfz_sample_path(
    raw: &str,
    sfz_dir: &Path,
    source_folder: &Path,
) -> Option<(PathBuf, String)> {
    let cleaned = raw
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_owned();
    let segments = safe_relative_segments(&cleaned)?;
    let last = segments.last()?;
    if !extension_matches(last, "wav") {
        return None;
    }
    // `sfz_dir` must itself stay inside the source folder.
    if !path_starts_with(sfz_dir, source_folder) {
        return None;
    }
    let display = segments.join("/");
    let path = checked_resolve(sfz_dir, &segments, ResourceKind::File, &display).ok()?;
    Some((path, display))
}

/// Per-call SFZ sample decode cache (contract §11.3 v1.5): each normalized sample path is
/// decoded at most once, caching both successes and failures for this call only.
pub(crate) struct SfzSampleCache {
    samples: Vec<DecodedSample>,
    by_path: HashMap<PathBuf, Option<usize>>,
}

impl SfzSampleCache {
    pub(crate) fn new() -> Self {
        Self {
            samples: Vec::new(),
            by_path: HashMap::new(),
        }
    }

    pub(crate) fn sample(&self, index: usize) -> Option<&DecodedSample> {
        self.samples.get(index)
    }

    fn load(
        &mut self,
        raw: &str,
        sfz_dir: &Path,
        source_folder: &Path,
        decode: &mut SfzDecodeFn<'_>,
    ) -> Option<usize> {
        let (path, display) = resolve_sfz_sample_path(raw, sfz_dir, source_folder)?;
        if let Some(cached) = self.by_path.get(&path) {
            return *cached;
        }
        let entry = match decode(&path, &display) {
            Ok(sample) => {
                let index = self.samples.len();
                self.samples.push(sample);
                Some(index)
            }
            Err(_) => None,
        };
        self.by_path.insert(path, entry);
        entry
    }
}

fn path_starts_with(path: &Path, base: &Path) -> bool {
    let path_segments: Vec<_> = path.components().collect();
    let base_segments: Vec<_> = base.components().collect();
    path_segments.len() >= base_segments.len()
        && path_segments[..base_segments.len()] == base_segments[..]
}

fn region_spec_matches(region: &SfzRegionSpec, pitch: u8, velocity: u8) -> bool {
    let pitch = pitch as i32;
    let velocity = velocity as i32;
    region.valid
        && region.lokey <= pitch
        && pitch <= region.hikey
        && region.lovel <= velocity
        && velocity <= region.hivel
}

/// Pick the first matching SFZ region whose sample decodes, resolving/decoding lazily
/// (contract §11.3 v1.5): non-matching regions never touch their sample files.
pub(crate) fn find_sfz_region_sample(
    specs: &[SfzRegionSpec],
    sfz_path: &Path,
    source_folder: &Path,
    pitch: u8,
    velocity: u8,
    cache: &mut SfzSampleCache,
    decode: &mut SfzDecodeFn<'_>,
) -> Option<(usize, f64)> {
    let sfz_dir = sfz_path.parent().unwrap_or(source_folder);
    for spec in specs {
        if !region_spec_matches(spec, pitch, velocity) {
            continue;
        }
        let Some(raw) = spec.sample.as_deref() else {
            continue;
        };
        if let Some(index) = cache.load(raw, sfz_dir, source_folder, decode) {
            return Some((index, spec.pitch_keycenter as f64));
        }
    }
    None
}

pub(crate) fn resolve_sfz_target(
    layout: &SourceLayout,
    preset: &str,
) -> Result<(PathBuf, String), Vec<ValidationIssue>> {
    if has_sfz_suffix(&layout.manifest_path) {
        let resolved = resolve_manifest_resource(layout, ResourceKind::File)?;
        Ok((resolved.path, resolved.display_rel))
    } else {
        let dir = resolve_manifest_resource(layout, ResourceKind::Dir)?;
        let files = collect_files_under(&dir.path, &dir.display_rel, "sfz")?;
        if files.is_empty() {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                dir.display_rel,
                "sfz source contains no .sfz files",
                "Place at least one .sfz file inside the sfz source directory.",
            )]);
        }
        let mut used_ids = HashSet::new();
        let mut matched = None;
        for file in &files {
            let stripped = strip_sfz_extension(&file.rel_base);
            let candidate: String = stripped
                .chars()
                .map(|character| if character == '/' { '_' } else { character })
                .filter(|character| is_id_char(*character))
                .collect();
            let base = if candidate.is_empty() {
                "preset".to_owned()
            } else {
                truncate_chars(&candidate, 64)
            };
            let id = unique_name(&base, 64, &mut used_ids);
            if id == preset {
                matched = Some((file.path.clone(), file.display_rel.clone()));
                break;
            }
        }
        let Some(target) = matched else {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                dir.display_rel,
                format!("no .sfz file maps to preset '{preset}'"),
                "Use a preset id derived from an existing .sfz file path.",
            )]);
        };
        Ok(target)
    }
}

fn render_sfz_preview(
    layout: &SourceLayout,
    preset: &str,
) -> Result<Vec<f32>, Vec<ValidationIssue>> {
    render_sfz_preview_with_decoder(layout, preset, &mut |path, display| {
        decode_wav(path, display)
    })
}

fn render_sfz_preview_with_decoder(
    layout: &SourceLayout,
    preset: &str,
    decode: &mut SfzDecodeFn<'_>,
) -> Result<Vec<f32>, Vec<ValidationIssue>> {
    let (sfz_path, sfz_display) = resolve_sfz_target(layout, preset)?;

    let text = read_utf8_file(&sfz_path, &sfz_display)?;
    let specs = parse_sfz_regions(&text);
    let mut cache = SfzSampleCache::new();
    let mut output = vec![0.0f32; PREVIEW_TOTAL_FRAMES];
    for (pitch, start, end) in PREVIEW_NOTES {
        let Some((sample_index, root_pitch)) = find_sfz_region_sample(
            &specs,
            &sfz_path,
            &layout.source_folder,
            pitch,
            PREVIEW_VELOCITY,
            &mut cache,
            decode,
        ) else {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                sfz_display,
                format!("no usable SFZ region found for pitch {pitch}"),
                "Check the region key/velocity ranges and sample files in the SFZ source.",
            )]);
        };
        let Some(sample) = cache.sample(sample_index) else {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                sfz_display,
                format!("no usable SFZ region found for pitch {pitch}"),
                "Check the region key/velocity ranges and sample files in the SFZ source.",
            )]);
        };
        add_resampled_note(&mut output, sample, root_pitch, pitch, start, end);
    }
    Ok(output)
}

// ---------------------------------------------------------------------------
// SF2 preview (rustysynth)
// ---------------------------------------------------------------------------

/// Read an integral manifest field the same way as `sound_source::byte_field`
/// (JSON Schema `integer` also accepts `73.0`), or `None` when missing/invalid.
pub(crate) fn preset_int_field(value: &Value, key: &str, bounds: (i32, i32)) -> Option<i32> {
    let number = value.get(key)?.as_f64()?;
    (number.is_finite()
        && number.fract() == 0.0
        && number >= bounds.0 as f64
        && number <= bounds.1 as f64)
        .then_some(number as i32)
}

const SOUNDFONT_CACHE_CAPACITY: usize = 2;

#[derive(Clone, PartialEq, Eq)]
struct SoundFontCacheKey {
    path: PathBuf,
    len: u64,
    modified: Option<SystemTime>,
}

/// Bounded, process-wide read-only `Arc<SoundFont>` cache shared by preview and project
/// render (contract `sound-source.md` §11.4, `project-render.md` §3.5).
///
/// Only the parsed immutable SoundFont is cached; synthesizer/voice/PCM state never is.
static SOUNDFONT_CACHE: Mutex<Vec<(SoundFontCacheKey, Arc<SoundFont>)>> = Mutex::new(Vec::new());

#[cfg(test)]
static SOUNDFONT_PARSE_COUNT: AtomicUsize = AtomicUsize::new(0);

fn soundfont_cache_lock() -> std::sync::MutexGuard<'static, Vec<(SoundFontCacheKey, Arc<SoundFont>)>>
{
    SOUNDFONT_CACHE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn soundfont_cache_get(key: &SoundFontCacheKey) -> Option<Arc<SoundFont>> {
    let mut cache = soundfont_cache_lock();
    let position = cache.iter().position(|(cached, _)| cached == key)?;
    let entry = cache.remove(position);
    let sound_font = Arc::clone(&entry.1);
    cache.push(entry);
    Some(sound_font)
}

fn soundfont_cache_insert(key: SoundFontCacheKey, sound_font: Arc<SoundFont>) {
    let mut cache = soundfont_cache_lock();
    if let Some(position) = cache.iter().position(|(cached, _)| cached == &key) {
        cache.remove(position);
    }
    while cache.len() >= SOUNDFONT_CACHE_CAPACITY {
        cache.remove(0);
    }
    cache.push((key, sound_font));
}

pub(crate) fn load_soundfont(
    layout: &SourceLayout,
) -> Result<(Arc<SoundFont>, String), Vec<ValidationIssue>> {
    let resource = resolve_manifest_resource(layout, ResourceKind::File)?;
    let display_rel = resource.display_rel.clone();
    let metadata = fs::metadata(&resource.path).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel.clone(),
            format!(
                "failed to open SoundFont '{display_rel}': {}",
                io_error_kind(&error)
            ),
            "Check that the SoundFont file exists inside the sound source folder.",
        )]
    })?;
    let key = SoundFontCacheKey {
        path: resource.path,
        len: metadata.len(),
        modified: metadata.modified().ok(),
    };
    if let Some(sound_font) = soundfont_cache_get(&key) {
        return Ok((sound_font, display_rel));
    }
    let file = fs::File::open(&key.path).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel.clone(),
            format!(
                "failed to open SoundFont '{display_rel}': {}",
                io_error_kind(&error)
            ),
            "Check that the SoundFont file exists inside the sound source folder.",
        )]
    })?;
    let mut reader = BufReader::new(file);
    #[cfg(test)]
    SOUNDFONT_PARSE_COUNT.fetch_add(1, Ordering::SeqCst);
    let sound_font = SoundFont::new(&mut reader).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel.clone(),
            format!("failed to parse SoundFont '{display_rel}': {error}"),
            "Use a standard SF2 or SF3 SoundFont file; damaged files are not supported.",
        )]
    })?;
    let sound_font = Arc::new(sound_font);
    soundfont_cache_insert(key, Arc::clone(&sound_font));
    Ok((sound_font, display_rel))
}

fn render_sf2_preview(
    layout: &SourceLayout,
    preset_value: &Value,
) -> Result<Vec<f32>, Vec<ValidationIssue>> {
    let (sound_font, display_rel) = load_soundfont(layout)?;
    let bank = preset_int_field(preset_value, "bank", (0, 128)).unwrap_or(0);
    let program = preset_int_field(preset_value, "program", (0, 127)).unwrap_or(0);
    // If several presets share a bank/program, rustysynth's internal bank/program lookup
    // chooses the concrete preset (contract §11.3).
    let has_preset = sound_font
        .get_presets()
        .iter()
        .any(|preset| preset.get_bank_number() == bank && preset.get_patch_number() == program);
    if !has_preset {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel.clone(),
            format!("SoundFont '{display_rel}' has no preset for bank {bank} program {program}"),
            "Check the preset bank/program in the manifest, or use a SoundFont that contains it.",
        )]);
    }
    let mut settings = SynthesizerSettings::new(PREVIEW_SAMPLE_RATE_I32);
    settings.block_size = 8;
    settings.enable_reverb_and_chorus = false;
    let mut synth = Synthesizer::new(&sound_font, &settings).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel.clone(),
            format!("failed to initialize SoundFont synthesizer: {error}"),
            "Retry the preview or use a different SoundFont file.",
        )]
    })?;
    synth.process_midi_message(0, 0xB0, 0x00, bank);
    synth.process_midi_message(0, 0xC0, program, 0);
    let mut output = vec![0.0f32; PREVIEW_TOTAL_FRAMES];
    let mut current = 0usize;
    for (frame, event) in preview_events() {
        if frame > current {
            render_sf2_chunk(&mut synth, &mut output[current..frame]);
            current = frame;
        }
        match event {
            NoteEvent::On(pitch) => {
                synth.note_on(0, pitch as i32, PREVIEW_VELOCITY as i32);
            }
            NoteEvent::Off(pitch) => {
                synth.note_off(0, pitch as i32);
            }
        }
    }
    if current < PREVIEW_TOTAL_FRAMES {
        render_sf2_chunk(&mut synth, &mut output[current..PREVIEW_TOTAL_FRAMES]);
    }
    Ok(output)
}

pub(crate) fn render_sf2_chunk(synth: &mut Synthesizer, out: &mut [f32]) {
    if out.is_empty() {
        return;
    }
    let mut left = vec![0.0f32; out.len()];
    let mut right = vec![0.0f32; out.len()];
    synth.render(&mut left, &mut right);
    for ((slot, left), right) in out.iter_mut().zip(left).zip(right) {
        *slot = (left + right) * 0.5;
    }
}

// ---------------------------------------------------------------------------
// Final WAV + base64 output
// ---------------------------------------------------------------------------

fn finish_preview(mono: &[f32]) -> Result<String, Vec<ValidationIssue>> {
    let mut samples = vec![0i16; PREVIEW_TOTAL_FRAMES];
    for (index, slot) in samples.iter_mut().enumerate() {
        let value = mono.get(index).copied().unwrap_or(0.0);
        let clamped = if value.is_finite() {
            value.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        *slot = (clamped * 32_767.0).round() as i16;
    }
    if !has_audible_sample(&samples) {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            "preview audio is silent or below the audibility threshold",
            "Check that the sound source produces audible samples for the fixed melody.",
        )]);
    }
    let wav = encode_wav_pcm16_mono(&samples)?;
    Ok(base64_encode(&wav))
}

fn has_audible_sample(samples: &[i16]) -> bool {
    samples
        .iter()
        .any(|sample| sample.unsigned_abs() >= AUDIBLE_THRESHOLD as u16)
}

fn encode_wav_pcm16_mono(samples: &[i16]) -> Result<Vec<u8>, Vec<ValidationIssue>> {
    let spec = WavSpec {
        channels: 1,
        sample_rate: PREVIEW_SAMPLE_RATE,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut cursor = Cursor::new(Vec::new());
    let result: Result<(), hound::Error> = (|| {
        let mut writer = WavWriter::new(&mut cursor, spec)?;
        for sample in samples {
            writer.write_sample(*sample)?;
        }
        writer.finalize()?;
        Ok(())
    })();
    if let Err(error) = result {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            format!("failed to encode preview WAV: {error}"),
            "Retry the preview; if the problem persists, report the sound source.",
        )]);
    }
    Ok(cursor.into_inner())
}

fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let third = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (first << 16) | (second << 8) | third;
        output.push(ALPHABET[((triple >> 18) & 0x3f) as usize] as char);
        output.push(ALPHABET[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            output.push(ALPHABET[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(ALPHABET[(triple & 0x3f) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_encoder_matches_rfc4648_with_padding() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0, 255, 128]), "AP+A");
        assert!(!base64_encode(&[1, 2, 3, 4]).contains('\n'));
    }

    #[test]
    fn audible_threshold_requires_at_least_one_sample_at_1000() {
        assert!(!has_audible_sample(&[]));
        assert!(!has_audible_sample(&[0, 999, -999]));
        assert!(has_audible_sample(&[1000]));
        assert!(has_audible_sample(&[-1000]));
        assert!(has_audible_sample(&[0, 0, 1000, 0]));
    }

    #[test]
    fn silent_or_short_renders_fail_and_audible_renders_pad_to_fixed_length() {
        let silent = finish_preview(&vec![0.0f32; PREVIEW_TOTAL_FRAMES]).unwrap_err();
        assert!(silent
            .iter()
            .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path.is_empty()));

        // A single audible sample is padded to the fixed 154350-frame length.
        let encoded = finish_preview(&[0.5f32]).expect("audible short render");
        let expected_len = (44 + PREVIEW_TOTAL_FRAMES * 2).div_ceil(3) * 4;
        assert_eq!(encoded.len(), expected_len);
        // Longer input is truncated to the same fixed length.
        let truncated =
            finish_preview(&vec![0.5f32; PREVIEW_TOTAL_FRAMES + 100]).expect("audible long render");
        assert_eq!(truncated.len(), expected_len);
        // Silent threshold boundary: 999/32767 must fail, 1000/32767 succeeds.
        let below = finish_preview(&[999.0 / 32_767.0]).unwrap_err();
        assert!(below.iter().any(|issue| issue.code == "E_LOAD_FAILED"));
        let at_threshold = finish_preview(&[1000.0 / 32_767.0]).expect("threshold sample");
        assert_eq!(at_threshold.len(), expected_len);
    }

    #[test]
    fn wav_encoder_has_fixed_pcm16_header_and_frame_count() {
        let samples = vec![0i16; PREVIEW_TOTAL_FRAMES];
        let wav = encode_wav_pcm16_mono(&samples).expect("encode wav");
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(wav.len(), 44 + PREVIEW_TOTAL_FRAMES * 2);
        let reader = WavReader::new(Cursor::new(wav)).expect("decode wav");
        let spec = reader.spec();
        assert_eq!(spec.channels, 1);
        assert_eq!(spec.sample_rate, 44_100);
        assert_eq!(spec.bits_per_sample, 16);
        assert_eq!(spec.sample_format, SampleFormat::Int);
        assert_eq!(reader.len(), PREVIEW_TOTAL_FRAMES as u32);
    }

    #[test]
    fn sfz_parser_handles_regions_quotes_comments_and_unknown_opcodes() {
        let text = "\
// comment line
<global> volume=0.5 unknown=1
<group> lovel=10
<region> sample=\"samples/a b.wav\" pitch_keycenter=72 lokey=60 hikey=72 lovel=100 hivel=127 mystery=ignored
<region> sample=samples/c.wav
";
        let regions = parse_sfz_regions(text);
        assert_eq!(regions.len(), 2);
        assert!(regions[0].valid);
        assert_eq!(regions[0].sample.as_deref(), Some("samples/a b.wav"));
        assert_eq!(regions[0].pitch_keycenter, 72);
        assert_eq!(regions[0].lokey, 60);
        assert_eq!(regions[0].hivel, 127);
        assert_eq!(regions[0].lovel, 100);
        assert!(regions[1].valid);
        assert_eq!(regions[1].sample.as_deref(), Some("samples/c.wav"));
        assert_eq!(regions[1].lovel, 10);
        assert_eq!(regions[1].pitch_keycenter, 60);
    }

    #[test]
    fn sfz_parser_marks_invalid_numeric_opcodes_as_unusable() {
        let regions = parse_sfz_regions(
            "<region> sample=a.wav hikey=abc\n<region> sample=b.wav pitch_keycenter=1.5\n<region> sample=c.wav hikey=72\n",
        );
        assert_eq!(regions.len(), 3);
        assert!(!regions[0].valid);
        assert!(!regions[1].valid);
        assert!(regions[2].valid);
        assert_eq!(regions[2].hikey, 72);
    }

    #[test]
    fn sf2_preset_integer_fields_accept_integral_floats() {
        let preset = serde_json::json!({ "program": 73.0, "bank": 1.0 });
        assert_eq!(preset_int_field(&preset, "program", (0, 127)), Some(73));
        assert_eq!(preset_int_field(&preset, "bank", (0, 128)), Some(1));
        assert_eq!(preset_int_field(&preset, "missing", (0, 127)), None);
        let bad = serde_json::json!({ "program": 1.5, "bank": "x" });
        assert_eq!(preset_int_field(&bad, "program", (0, 127)), None);
        assert_eq!(preset_int_field(&bad, "bank", (0, 128)), None);
        let out_of_range = serde_json::json!({ "program": 200, "bank": -1 });
        assert_eq!(preset_int_field(&out_of_range, "program", (0, 127)), None);
        assert_eq!(preset_int_field(&out_of_range, "bank", (0, 128)), None);
    }

    #[test]
    fn sfz_file_suffix_ignores_trailing_slash() {
        assert!(has_sfz_suffix("inst.sfz"));
        assert!(has_sfz_suffix("dir/inst.SFZ"));
        assert!(!has_sfz_suffix("dir.sfz/"));
        assert!(!has_sfz_suffix("dir"));
    }

    #[test]
    fn wav_decoder_supports_pcm_8_16_24_32_float_and_stereo() {
        let dir = tempfile::tempdir().expect("temp dir");
        for (name, bits, format) in [
            ("pcm8", 8, SampleFormat::Int),
            ("pcm16", 16, SampleFormat::Int),
            ("pcm24", 24, SampleFormat::Int),
            ("pcm32", 32, SampleFormat::Int),
            ("float32", 32, SampleFormat::Float),
        ] {
            let path = dir.path().join(format!("{name}.wav"));
            let spec = WavSpec {
                channels: 1,
                sample_rate: 44_100,
                bits_per_sample: bits,
                sample_format: format,
            };
            let mut writer = WavWriter::create(&path, spec).expect("create wav");
            match (format, bits) {
                (SampleFormat::Int, 8) => {
                    for _ in 0..16 {
                        writer.write_sample(64i8).expect("write 8-bit");
                    }
                }
                (SampleFormat::Int, 16) => {
                    for _ in 0..16 {
                        writer.write_sample(16_384i16).expect("write 16-bit");
                    }
                }
                (SampleFormat::Int, 24) => {
                    for _ in 0..16 {
                        writer.write_sample(4_194_304i32).expect("write 24-bit");
                    }
                }
                (SampleFormat::Int, 32) => {
                    for _ in 0..16 {
                        writer.write_sample(1_073_741_824i32).expect("write 32-bit");
                    }
                }
                (SampleFormat::Float, 32) => {
                    for _ in 0..16 {
                        writer.write_sample(0.5f32).expect("write float");
                    }
                }
                _ => unreachable!(),
            }
            writer.finalize().expect("finalize wav");
            let decoded = decode_wav(&path, name).expect("decode wav");
            assert_eq!(decoded.samples.len(), 16, "{name}");
            assert!(
                (decoded.samples[0] - 0.5).abs() < 0.01,
                "{name}: {}",
                decoded.samples[0]
            );
        }

        let stereo_path = dir.path().join("stereo.wav");
        let spec = WavSpec {
            channels: 2,
            sample_rate: 44_100,
            bits_per_sample: 16,
            sample_format: SampleFormat::Int,
        };
        let mut writer = WavWriter::create(&stereo_path, spec).expect("create stereo");
        for _ in 0..4 {
            writer.write_sample(0i16).expect("left");
            writer.write_sample(16_384i16).expect("right");
        }
        writer.finalize().expect("finalize stereo");
        let decoded = decode_wav(&stereo_path, "stereo.wav").expect("decode stereo");
        assert_eq!(decoded.samples.len(), 4);
        assert!((decoded.samples[0] - 0.25).abs() < 0.01);
    }

    #[test]
    fn safe_relative_segments_rejects_windows_reserved_names() {
        assert!(safe_relative_segments("CON").is_none());
        assert!(safe_relative_segments("nul.txt").is_none());
        assert!(safe_relative_segments("sub/COM1.wav").is_none());
        assert!(safe_relative_segments("LPT9.x").is_none());
        assert!(safe_relative_segments("aux").is_none());
        assert!(safe_relative_segments("Prn.tar.wav").is_none());
        assert_eq!(
            safe_relative_segments("console.txt"),
            Some(vec!["console.txt".to_owned()])
        );
        assert_eq!(
            safe_relative_segments("samples/com10.wav"),
            Some(vec!["samples".to_owned(), "com10.wav".to_owned()])
        );
    }

    #[test]
    fn safe_relative_segments_rejects_escapes() {
        assert_eq!(
            safe_relative_segments("samples/a.wav"),
            Some(vec!["samples".to_owned(), "a.wav".to_owned()])
        );
        assert_eq!(
            safe_relative_segments("./samples\\a.wav"),
            Some(vec!["samples".to_owned(), "a.wav".to_owned()])
        );
        assert!(safe_relative_segments("../a.wav").is_none());
        assert!(safe_relative_segments("samples/../../a.wav").is_none());
        assert!(safe_relative_segments("/abs/a.wav").is_none());
        assert!(safe_relative_segments("C:/abs/a.wav").is_none());
        assert!(safe_relative_segments("sub/C:evil.wav").is_none());
        assert!(safe_relative_segments("sub/C:..").is_none());
        assert!(safe_relative_segments("sub/a:b.wav").is_none());
        assert!(safe_relative_segments(".. /x.wav").is_none());
        assert!(safe_relative_segments("sub/... /x").is_none());
        assert!(safe_relative_segments("sub/trail.").is_none());
        assert!(safe_relative_segments("sub/trail ").is_none());
        assert!(safe_relative_segments("sub/.../x.wav").is_none());
    }

    // -----------------------------------------------------------------------
    // SFZ on-demand decoding with an injected decoder
    // -----------------------------------------------------------------------

    fn sfz_test_layout(root: &Path, sfz_text: &str, files: &[&str]) -> SourceLayout {
        let source_folder = root.join("sound-sources").join("Sfz");
        fs::create_dir_all(&source_folder).expect("create sfz folder");
        fs::write(source_folder.join("inst.sfz"), sfz_text).expect("write sfz");
        for file in files {
            let path = source_folder.join(file);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).expect("create sample parent");
            }
            fs::write(path, b"stub").expect("write sample stub");
        }
        SourceLayout {
            source_folder,
            managed_folder: Some("Sfz".to_owned()),
            manifest_path: "Sfz".to_owned(),
        }
    }

    fn fake_sample(amplitude: f32) -> DecodedSample {
        DecodedSample {
            samples: vec![amplitude; 64],
            sample_rate: 44_100.0,
        }
    }

    #[test]
    fn sfz_preview_decodes_only_matching_regions_and_caches_one_path_once() {
        let root = tempfile::tempdir().expect("temp dir");
        let layout = sfz_test_layout(
            root.path(),
            "<region> sample=unmatched.wav lokey=100 hikey=127\n\
             <region> sample=unmatched.wav hivel=99\n\
             <region> sample=missing-unmatched.wav lokey=100 hikey=127\n\
             <region> sample=../outside.wav lokey=100 hikey=127\n\
             <region> sample=tone.wav pitch_keycenter=60\n\
             <region> sample=./tone.wav pitch_keycenter=60\n",
            &["tone.wav", "unmatched.wav"],
        );
        let mut calls: Vec<String> = Vec::new();
        let mut decoder = |_path: &Path, display: &str| {
            calls.push(display.to_owned());
            Ok(fake_sample(0.25))
        };
        let output =
            render_sfz_preview_with_decoder(&layout, "inst", &mut decoder).expect("preview ok");
        // Real non-matching samples exist and are decodable, yet are never decoded; the
        // two path spellings of the matching sample share one decode.
        assert_eq!(calls, ["tone.wav"]);
        assert!(!calls.iter().any(|call| call == "unmatched.wav"));
        assert!(output.iter().any(|value| *value > 0.0));
    }

    #[test]
    fn sfz_preview_falls_back_after_failed_region_and_caches_failures() {
        let root = tempfile::tempdir().expect("temp dir");
        let layout = sfz_test_layout(
            root.path(),
            "<region> sample=bad.wav pitch_keycenter=60\n\
             <region> sample=good.wav pitch_keycenter=60\n",
            &["bad.wav", "good.wav"],
        );
        let mut calls: Vec<String> = Vec::new();
        let mut decoder = |_path: &Path, display: &str| {
            calls.push(display.to_owned());
            if display == "bad.wav" {
                Err(vec![preview_issue(
                    "E_LOAD_FAILED",
                    display,
                    "bad sample",
                    "fix sample",
                )])
            } else {
                Ok(fake_sample(0.5))
            }
        };
        let output =
            render_sfz_preview_with_decoder(&layout, "inst", &mut decoder).expect("fallback ok");
        // The failing region is tried once and cached; the good sample is decoded once.
        assert_eq!(calls, ["bad.wav", "good.wav"]);
        assert!(output.iter().any(|value| *value >= 0.5));
    }

    #[test]
    fn sfz_preview_fails_when_all_matching_regions_fail() {
        let root = tempfile::tempdir().expect("temp dir");
        let layout = sfz_test_layout(
            root.path(),
            "<region> sample=bad1.wav pitch_keycenter=60\n\
             <region> sample=bad2.wav pitch_keycenter=60\n",
            &["bad1.wav", "bad2.wav"],
        );
        let mut calls: Vec<String> = Vec::new();
        let mut decoder = |_path: &Path, display: &str| {
            calls.push(display.to_owned());
            Err(vec![preview_issue(
                "E_LOAD_FAILED",
                display,
                "bad sample",
                "fix sample",
            )])
        };
        let issues = render_sfz_preview_with_decoder(&layout, "inst", &mut decoder)
            .expect_err("all regions fail");
        assert_eq!(calls, ["bad1.wav", "bad2.wav"]);
        assert!(issues
            .iter()
            .any(|issue| issue.code == "E_LOAD_FAILED" && issue.path == "inst.sfz"));
    }

    // -----------------------------------------------------------------------
    // SoundFont cache
    // -----------------------------------------------------------------------

    static CACHE_TEST_LOCK: Mutex<()> = Mutex::new(());
    const DUMMY_SF3_TEST: &[u8] = include_bytes!("../tests/fixtures/dummy.sf3");

    fn cache_test_guard() -> std::sync::MutexGuard<'static, ()> {
        CACHE_TEST_LOCK
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn reset_soundfont_cache_for_test() {
        soundfont_cache_lock().clear();
        SOUNDFONT_PARSE_COUNT.store(0, Ordering::SeqCst);
    }

    fn parse_count() -> usize {
        SOUNDFONT_PARSE_COUNT.load(Ordering::SeqCst)
    }

    fn cache_len() -> usize {
        soundfont_cache_lock().len()
    }

    fn soundfont_layout(root: &Path, folder: &str, file_name: &str, bytes: &[u8]) -> SourceLayout {
        let source_folder = root.join("sound-sources").join(folder);
        fs::create_dir_all(&source_folder).expect("create soundfont folder");
        fs::write(source_folder.join(file_name), bytes).expect("write soundfont");
        SourceLayout {
            source_folder,
            managed_folder: Some(folder.to_owned()),
            manifest_path: format!("{folder}/{file_name}"),
        }
    }

    #[test]
    fn soundfont_cache_reuses_parsed_font_and_reloads_after_file_change() {
        let _guard = cache_test_guard();
        reset_soundfont_cache_for_test();
        let root = tempfile::tempdir().expect("temp dir");
        let layout = soundfont_layout(root.path(), "Dummy", "dummy.sf3", DUMMY_SF3_TEST);

        let (first, display) = load_soundfont(&layout).expect("first load");
        assert_eq!(display, "dummy.sf3");
        let (second, _) = load_soundfont(&layout).expect("cached load");
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(parse_count(), 1);

        // mtime change invalidates the cache entry even with identical bytes.
        let path = layout.source_folder.join("dummy.sf3");
        let file = fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("open sf3");
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_234_567))
            .expect("set mtime");
        drop(file);
        let (third, _) = load_soundfont(&layout).expect("reloaded");
        assert!(!Arc::ptr_eq(&first, &third));
        assert_eq!(parse_count(), 2);

        // Replacing the file with corrupt data misses and fails; failures are not cached.
        fs::write(&path, b"not a soundfont").expect("replace sf3");
        let issues = load_soundfont(&layout).expect_err("corrupt file fails");
        assert!(issues.iter().any(|issue| issue.code == "E_LOAD_FAILED"));
        assert_eq!(parse_count(), 3);
        let _ = load_soundfont(&layout).expect_err("still fails");
        assert_eq!(parse_count(), 4);
    }

    #[test]
    fn soundfont_cache_is_bounded_and_evicts_old_entries() {
        let _guard = cache_test_guard();
        reset_soundfont_cache_for_test();
        let root = tempfile::tempdir().expect("temp dir");
        let layout_a = soundfont_layout(root.path(), "A", "a.sf3", DUMMY_SF3_TEST);
        let layout_b = soundfont_layout(root.path(), "B", "b.sf3", DUMMY_SF3_TEST);
        let layout_c = soundfont_layout(root.path(), "C", "c.sf3", DUMMY_SF3_TEST);

        load_soundfont(&layout_a).expect("load A");
        load_soundfont(&layout_b).expect("load B");
        load_soundfont(&layout_c).expect("load C");
        assert_eq!(parse_count(), 3);
        assert!(cache_len() <= SOUNDFONT_CACHE_CAPACITY);

        // B is still resident; A was evicted as the oldest entry.
        load_soundfont(&layout_b).expect("cached B");
        assert_eq!(parse_count(), 3);
        load_soundfont(&layout_a).expect("reload A");
        assert_eq!(parse_count(), 4);
        assert!(cache_len() <= SOUNDFONT_CACHE_CAPACITY);
    }

    #[test]
    fn soundfont_cache_is_safe_under_concurrent_first_loads() {
        let _guard = cache_test_guard();
        reset_soundfont_cache_for_test();
        let root = tempfile::tempdir().expect("temp dir");
        let layout = soundfont_layout(root.path(), "Concurrent", "font.sf3", DUMMY_SF3_TEST);
        let barrier = Arc::new(std::sync::Barrier::new(4));
        let mut handles = Vec::new();
        for _ in 0..4 {
            let barrier = Arc::clone(&barrier);
            let source_folder = layout.source_folder.clone();
            let managed_folder = layout.managed_folder.clone();
            let manifest_path = layout.manifest_path.clone();
            handles.push(std::thread::spawn(move || {
                let layout = SourceLayout {
                    source_folder,
                    managed_folder,
                    manifest_path,
                };
                barrier.wait();
                load_soundfont(&layout).map(|_| ())
            }));
        }
        for handle in handles {
            handle
                .join()
                .expect("worker must not panic")
                .expect("load must succeed");
        }
        let count_after_threads = parse_count();
        assert!((1..=4).contains(&count_after_threads));
        assert_eq!(cache_len(), 1);

        // Once populated, subsequent loads hit the cache.
        load_soundfont(&layout).expect("cached load");
        assert_eq!(parse_count(), count_after_threads);
    }

    #[test]
    fn soundfont_cache_is_shared_by_preview_and_project_render() {
        let _guard = cache_test_guard();
        reset_soundfont_cache_for_test();
        let root = tempfile::tempdir().expect("temp dir");
        let library = root.path().join("sound-sources");
        let folder = library.join("Dummy");
        fs::create_dir_all(&folder).expect("create folder");
        fs::write(folder.join("dummy.sf3"), DUMMY_SF3_TEST).expect("write sf3");
        let manifest = serde_json::json!({
            "manifest_version": "1.0",
            "id": "sf3_src",
            "name": "Dummy SF3",
            "version": "1.0.0",
            "type": "sf2",
            "license": { "name": "Unknown" },
            "commercial_use": "unknown",
            "path": "Dummy/dummy.sf3",
            "presets": [{ "id": "dummy", "name": "Dummy", "program": 0, "bank": 0 }],
            "default_preset": "dummy",
            "capabilities": { "polyphony": 64, "channels": 2 }
        });
        fs::write(
            library.join("Dummy.source.json"),
            serde_json::to_string_pretty(&manifest).expect("serialize manifest"),
        )
        .expect("write manifest");

        let preview = preview_sound_source("sf3_src", "dummy", Some(&library));
        assert!(preview.ok, "preview issues: {:?}", preview.issues);
        assert_eq!(parse_count(), 1);

        let project = serde_json::json!({
            "ppq": 480,
            "tempo": 120.0,
            "length_ticks": 480,
            "tracks": [
                {
                    "id": "t1",
                    "instrument_ref": { "source_id": "sf3_src", "preset": "dummy" },
                    "notes": [{ "pitch": 60, "start_tick": 0, "duration_ticks": 240, "velocity": 100 }]
                },
                {
                    "id": "t2",
                    "instrument_ref": { "source_id": "sf3_src", "preset": "dummy" },
                    "notes": [{ "pitch": 64, "start_tick": 0, "duration_ticks": 240, "velocity": 100 }]
                }
            ]
        });
        let outcome =
            crate::project_render::render_project_tracks(&project.to_string(), Some(&library));
        assert!(outcome.ok, "render issues: {:?}", outcome.issues);
        assert_eq!(outcome.tracks.len(), 2);
        for track in &outcome.tracks {
            assert!(track.ok, "track issues: {:?}", track.issues);
            assert!(track
                .pcm
                .as_ref()
                .is_some_and(|pcm| pcm.iter().any(|sample| *sample != 0)));
        }
        assert_eq!(
            parse_count(),
            1,
            "project render must reuse the preview cache"
        );
    }
}

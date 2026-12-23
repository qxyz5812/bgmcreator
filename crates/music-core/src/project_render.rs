//! Project-level offline rendering of external tracks (contract `docs/contracts/project-render.md` v1).
//!
//! Renders every non-`synth_8bit` track into mono i16 PCM at 44100 Hz with unit gain,
//! validates the request before allocating PCM, isolates per-track failures and encodes
//! the `BTPR` v1 binary container. No file writes, no provider interface changes.

use std::collections::HashMap;
use std::path::Path;

use rustysynth_ext::{Synthesizer, SynthesizerSettings};
use serde::Serialize;
use serde_json::Value;

use crate::preview::{
    add_resampled_note, decode_wav, find_sfz_region_sample, load_soundfont, load_wav_folder_sample,
    parse_sfz_regions, preset_int_field, preview_issue, read_utf8_file, render_sf2_chunk,
    resolve_sfz_target, source_layout, SfzSampleCache, SourceLayout,
};
use crate::sound_source::{read_directory_manifests, BUILTIN_SOURCE_ID};
use crate::validation::ValidationIssue;

const SAMPLE_RATE: u32 = 44_100;
const CHANNELS: u32 = 1;
const ENCODING: &str = "i16le";
const MAX_SECONDS: f64 = 600.0;

/// Result of rendering all external tracks of one project (contract `project-render.md` §3.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProjectRenderOutcome {
    pub ok: bool,
    pub sample_rate: u32,
    pub channels: u32,
    pub encoding: String,
    pub frames: usize,
    pub tracks: Vec<ProjectRenderTrack>,
    pub issues: Vec<ValidationIssue>,
}

/// One rendered external track (`{ track_id, ok, pcm, issues }`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProjectRenderTrack {
    pub track_id: String,
    pub ok: bool,
    /// PCM samples (length `frames` when `ok`), omitted from compact JSON output.
    #[serde(skip)]
    pub pcm: Option<Vec<i16>>,
    pub issues: Vec<ValidationIssue>,
}

/// Render all non-`synth_8bit` tracks of a project JSON snapshot (contract §3).
///
/// Request-level validation failures return `ok: false`, `frames: 0`, `tracks: []`
/// and non-empty `issues`. Per-track failures keep top-level `ok: true` and only fail
/// that track. Expected failures never panic.
pub fn render_project_tracks(
    project_json: &str,
    library_dir: Option<&Path>,
) -> ProjectRenderOutcome {
    let root: Value = match serde_json::from_str(project_json) {
        Ok(value) => value,
        Err(error) => {
            return render_failure(vec![preview_issue(
                "E_PARSE",
                "",
                format!("invalid project JSON: {error}"),
                "Fix the project JSON syntax and retry.",
            )]);
        }
    };
    let (request, issues) = validate_request(&root);
    if !issues.is_empty() {
        return render_failure(issues);
    }
    let Some(request) = request else {
        return render_failure(vec![preview_issue(
            "E_RENDER_FAILED",
            "",
            "project request is incomplete",
            "Retry the render; if the problem persists, report the project.",
        )]);
    };
    let length_seconds =
        (request.length_ticks as f64 / request.ppq as f64) * (60.0 / request.tempo);
    if length_seconds > MAX_SECONDS {
        return render_failure(vec![preview_issue(
            "E_RENDER_FAILED",
            "",
            format!(
                "project is {length_seconds:.1}s long; project rendering is capped at 10 minutes"
            ),
            "Shorten the project before rendering.",
        )]);
    }
    let frames = ((length_seconds * SAMPLE_RATE as f64).ceil() as i64).max(1) as usize;
    let mut tracks = Vec::new();
    for track in request
        .tracks
        .iter()
        .filter(|track| track.source_id != BUILTIN_SOURCE_ID)
    {
        tracks.push(render_track(track, &request, frames, library_dir));
    }
    ProjectRenderOutcome {
        ok: true,
        sample_rate: SAMPLE_RATE,
        channels: CHANNELS,
        encoding: ENCODING.to_owned(),
        frames,
        tracks,
        issues: Vec::new(),
    }
}

/// Encode a render outcome as the `BTPR` v1 binary container (contract §4.2).
pub fn encode_render_container(outcome: &ProjectRenderOutcome) -> Vec<u8> {
    #[derive(Serialize)]
    struct HeaderTrack<'a> {
        track_id: &'a str,
        ok: bool,
        byte_length: usize,
        issues: &'a [ValidationIssue],
    }

    #[derive(Serialize)]
    struct Header<'a> {
        version: u32,
        ok: bool,
        sample_rate: u32,
        channels: u32,
        encoding: &'a str,
        frames: usize,
        tracks: Vec<HeaderTrack<'a>>,
        issues: &'a [ValidationIssue],
    }

    let tracks: Vec<HeaderTrack> = outcome
        .tracks
        .iter()
        .map(|track| HeaderTrack {
            track_id: &track.track_id,
            ok: track.ok,
            byte_length: if track.ok {
                track.pcm.as_ref().map(|pcm| pcm.len() * 2).unwrap_or(0)
            } else {
                0
            },
            issues: &track.issues,
        })
        .collect();
    let header = Header {
        version: 1,
        ok: outcome.ok,
        sample_rate: outcome.sample_rate,
        channels: outcome.channels,
        encoding: &outcome.encoding,
        frames: outcome.frames,
        tracks,
        issues: &outcome.issues,
    };
    let Ok(header_bytes) = serde_json::to_vec(&header) else {
        return fallback_container();
    };
    let Ok(header_length) = u32::try_from(header_bytes.len()) else {
        return fallback_container();
    };
    let payload_bytes: usize = outcome
        .tracks
        .iter()
        .filter(|track| track.ok)
        .filter_map(|track| track.pcm.as_ref())
        .map(|pcm| pcm.len() * 2)
        .sum();
    let mut out = Vec::with_capacity(8 + header_bytes.len() + payload_bytes);
    out.extend_from_slice(b"BTPR");
    out.extend_from_slice(&header_length.to_le_bytes());
    out.extend_from_slice(&header_bytes);
    for track in outcome.tracks.iter().filter(|track| track.ok) {
        if let Some(pcm) = &track.pcm {
            for sample in pcm {
                out.extend_from_slice(&sample.to_le_bytes());
            }
        }
    }
    out
}

fn fallback_container() -> Vec<u8> {
    let header = concat!(
        "{\"version\":1,\"ok\":false,\"sample_rate\":44100,\"channels\":1,\"encoding\":\"i16le\",",
        "\"frames\":0,\"tracks\":[],\"issues\":[{\"code\":\"E_RENDER_FAILED\",\"path\":\"\",",
        "\"message\":\"failed to encode the render container\"}]}"
    );
    let mut out = Vec::with_capacity(8 + header.len());
    out.extend_from_slice(b"BTPR");
    out.extend_from_slice(&(header.len() as u32).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    out
}

fn render_failure(issues: Vec<ValidationIssue>) -> ProjectRenderOutcome {
    ProjectRenderOutcome {
        ok: false,
        sample_rate: SAMPLE_RATE,
        channels: CHANNELS,
        encoding: ENCODING.to_owned(),
        frames: 0,
        tracks: Vec::new(),
        issues: normalize_issues(issues),
    }
}

fn normalize_issues(mut issues: Vec<ValidationIssue>) -> Vec<ValidationIssue> {
    issues.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.message.cmp(&b.message)));
    issues.dedup_by(|a, b| a.code == b.code && a.path == b.path && a.message == b.message);
    if issues.is_empty() {
        issues.push(preview_issue(
            "E_RENDER_FAILED",
            "",
            "failed to render project tracks",
            "Retry the render; if the problem persists, report the project and sound source.",
        ));
    }
    issues
}

// ---------------------------------------------------------------------------
// Request-level validation (contract §3.1)
// ---------------------------------------------------------------------------

struct NoteInput {
    pitch: u8,
    velocity: u8,
    start_tick: u64,
    duration_ticks: u64,
}

struct TrackInput {
    id: String,
    source_id: String,
    preset: String,
    notes: Vec<NoteInput>,
}

struct RenderRequest {
    ppq: u64,
    tempo: f64,
    length_ticks: u64,
    tracks: Vec<TrackInput>,
}

enum IntParse {
    Ok(u64),
    Shape,
    Range,
}

fn parse_u64_value(value: &Value) -> IntParse {
    let Some(number) = value.as_number() else {
        return IntParse::Shape;
    };
    if let Some(value) = number.as_u64() {
        return IntParse::Ok(value);
    }
    if let Some(value) = number.as_i64() {
        return if value >= 0 {
            IntParse::Ok(value as u64)
        } else {
            IntParse::Range
        };
    }
    let Some(value) = number.as_f64() else {
        return IntParse::Range;
    };
    if !value.is_finite() || value.fract() != 0.0 || value < 0.0 || value > u64::MAX as f64 {
        return IntParse::Range;
    }
    IntParse::Ok(value as u64)
}

fn shape_issue(path: &str, message: impl Into<String>) -> ValidationIssue {
    preview_issue(
        "E_SHAPE",
        path,
        message,
        "Fix the project JSON shape to match the Music Project Schema.",
    )
}

fn range_issue(path: &str, message: impl Into<String>) -> ValidationIssue {
    preview_issue(
        "E_RANGE",
        path,
        message,
        "Fix the value to match the Music Project Schema range.",
    )
}

fn required_string<'a>(
    object: &'a serde_json::Map<String, Value>,
    key: &str,
    path: &str,
    errors: &mut Vec<ValidationIssue>,
) -> Option<&'a str> {
    match object.get(key) {
        None => {
            errors.push(shape_issue(path, format!("missing required field '{key}'")));
            None
        }
        Some(value) => match value.as_str() {
            Some(text) => Some(text),
            None => {
                errors.push(shape_issue(path, format!("field '{key}' must be a string")));
                None
            }
        },
    }
}

fn required_u64(
    object: &serde_json::Map<String, Value>,
    key: &str,
    path: &str,
    errors: &mut Vec<ValidationIssue>,
) -> Option<u64> {
    match object.get(key) {
        None => {
            errors.push(shape_issue(path, format!("missing required field '{key}'")));
            None
        }
        Some(value) => match parse_u64_value(value) {
            IntParse::Ok(parsed) => Some(parsed),
            IntParse::Shape => {
                errors.push(shape_issue(
                    path,
                    format!("field '{key}' must be an integer"),
                ));
                None
            }
            IntParse::Range => {
                errors.push(range_issue(
                    path,
                    format!("field '{key}' must be a non-negative integer"),
                ));
                None
            }
        },
    }
}

fn validate_request(root: &Value) -> (Option<RenderRequest>, Vec<ValidationIssue>) {
    let mut errors = Vec::new();
    let Some(object) = root.as_object() else {
        errors.push(shape_issue("", "project root must be a JSON object"));
        return (None, errors);
    };

    let ppq = match object.get("ppq") {
        None => {
            errors.push(shape_issue("/ppq", "missing required field 'ppq'"));
            None
        }
        Some(value) => match parse_u64_value(value) {
            IntParse::Ok(0) => {
                errors.push(range_issue("/ppq", "ppq must be a positive integer"));
                None
            }
            IntParse::Ok(value) => Some(value),
            IntParse::Shape => {
                errors.push(shape_issue("/ppq", "field 'ppq' must be an integer"));
                None
            }
            IntParse::Range => {
                errors.push(range_issue("/ppq", "ppq must be a positive integer"));
                None
            }
        },
    };

    let tempo = match object.get("tempo") {
        None => {
            errors.push(shape_issue("/tempo", "missing required field 'tempo'"));
            None
        }
        Some(value) => match value.as_f64() {
            None => {
                errors.push(shape_issue("/tempo", "field 'tempo' must be a number"));
                None
            }
            Some(number) if number.is_finite() && (20.0..=400.0).contains(&number) => Some(number),
            Some(_) => {
                errors.push(range_issue("/tempo", "tempo must be between 20 and 400"));
                None
            }
        },
    };

    let length_ticks = match object.get("length_ticks") {
        None => {
            errors.push(shape_issue(
                "/length_ticks",
                "missing required field 'length_ticks'",
            ));
            None
        }
        Some(value) => match parse_u64_value(value) {
            IntParse::Ok(0) => {
                errors.push(range_issue(
                    "/length_ticks",
                    "length_ticks must be at least 1",
                ));
                None
            }
            IntParse::Ok(value) => Some(value),
            IntParse::Shape => {
                errors.push(shape_issue(
                    "/length_ticks",
                    "field 'length_ticks' must be an integer",
                ));
                None
            }
            IntParse::Range => {
                errors.push(range_issue(
                    "/length_ticks",
                    "length_ticks must be at least 1",
                ));
                None
            }
        },
    };

    let tracks_value = object.get("tracks");
    let tracks_array = match tracks_value {
        None => {
            errors.push(shape_issue("/tracks", "missing required field 'tracks'"));
            None
        }
        Some(Value::Array(items)) => Some(items),
        Some(_) => {
            errors.push(shape_issue("/tracks", "field 'tracks' must be an array"));
            None
        }
    };

    let mut tracks = Vec::new();
    if let Some(items) = tracks_array {
        let mut seen_ids: HashMap<String, usize> = HashMap::new();
        for (index, item) in items.iter().enumerate() {
            let base = format!("/tracks/{index}");
            let Some(track_object) = item.as_object() else {
                errors.push(shape_issue(&base, "track must be an object"));
                continue;
            };
            let id_path = format!("{base}/id");
            let id = match required_string(track_object, "id", &id_path, &mut errors) {
                Some(id) => {
                    if let Some(first) = seen_ids.get(id) {
                        errors.push(preview_issue(
                            "E_DUPLICATE_ID",
                            &id_path,
                            format!(
                                "duplicate track id '{id}' (already used at /tracks/{first}/id)"
                            ),
                            "Give every track a unique id.",
                        ));
                    } else {
                        seen_ids.insert(id.to_owned(), index);
                    }
                    Some(id.to_owned())
                }
                None => None,
            };

            let reference_path = format!("{base}/instrument_ref");
            let (source_id, preset) = match track_object.get("instrument_ref") {
                None => {
                    errors.push(shape_issue(
                        &reference_path,
                        "missing required field 'instrument_ref'",
                    ));
                    (None, None)
                }
                Some(value) => match value.as_object() {
                    Some(reference) => {
                        let source_id = required_string(
                            reference,
                            "source_id",
                            &format!("{reference_path}/source_id"),
                            &mut errors,
                        )
                        .map(str::to_owned);
                        let preset = required_string(
                            reference,
                            "preset",
                            &format!("{reference_path}/preset"),
                            &mut errors,
                        )
                        .map(str::to_owned);
                        (source_id, preset)
                    }
                    None => {
                        errors.push(shape_issue(
                            &reference_path,
                            "field 'instrument_ref' must be an object",
                        ));
                        (None, None)
                    }
                },
            };

            let notes_path = format!("{base}/notes");
            let notes_array = match track_object.get("notes") {
                None => {
                    errors.push(shape_issue(&notes_path, "missing required field 'notes'"));
                    None
                }
                Some(Value::Array(notes)) => Some(notes),
                Some(_) => {
                    errors.push(shape_issue(&notes_path, "field 'notes' must be an array"));
                    None
                }
            };

            let mut notes = Vec::new();
            if let Some(array) = notes_array {
                for (note_index, note_item) in array.iter().enumerate() {
                    let note_base = format!("{notes_path}/{note_index}");
                    let Some(note_object) = note_item.as_object() else {
                        errors.push(shape_issue(&note_base, "note must be an object"));
                        continue;
                    };
                    let pitch_path = format!("{note_base}/pitch");
                    let velocity_path = format!("{note_base}/velocity");
                    let start_path = format!("{note_base}/start_tick");
                    let duration_path = format!("{note_base}/duration_ticks");

                    let pitch_raw = required_u64(note_object, "pitch", &pitch_path, &mut errors);
                    let pitch = match pitch_raw {
                        Some(value) if value <= 127 => Some(value as u8),
                        Some(_) => {
                            errors
                                .push(range_issue(&pitch_path, "pitch must be between 0 and 127"));
                            None
                        }
                        None => None,
                    };
                    let velocity_raw =
                        required_u64(note_object, "velocity", &velocity_path, &mut errors);
                    let velocity = match velocity_raw {
                        Some(value) if (1..=127).contains(&value) => Some(value as u8),
                        Some(_) => {
                            errors.push(range_issue(
                                &velocity_path,
                                "velocity must be between 1 and 127",
                            ));
                            None
                        }
                        None => None,
                    };
                    let start_tick =
                        required_u64(note_object, "start_tick", &start_path, &mut errors);
                    let duration_raw =
                        required_u64(note_object, "duration_ticks", &duration_path, &mut errors);
                    let duration_ticks = match duration_raw {
                        Some(0) => {
                            errors.push(range_issue(
                                &duration_path,
                                "duration_ticks must be at least 1",
                            ));
                            None
                        }
                        Some(value) => Some(value),
                        None => None,
                    };
                    if let (Some(start), Some(duration), Some(length)) =
                        (start_tick, duration_ticks, length_ticks)
                    {
                        if start.checked_add(duration).is_none_or(|end| end > length) {
                            errors.push(preview_issue(
                                "E_LENGTH",
                                &note_base,
                                format!(
                                    "note ends at {} but length_ticks is {length}",
                                    start.saturating_add(duration)
                                ),
                                "Shorten the note or extend the project length.",
                            ));
                        }
                    }
                    if let (Some(pitch), Some(velocity), Some(start_tick), Some(duration_ticks)) =
                        (pitch, velocity, start_tick, duration_ticks)
                    {
                        notes.push(NoteInput {
                            pitch,
                            velocity,
                            start_tick,
                            duration_ticks,
                        });
                    }
                }
            }

            if let (Some(id), Some(source_id), Some(preset)) = (id, source_id, preset) {
                tracks.push(TrackInput {
                    id,
                    source_id,
                    preset,
                    notes,
                });
            }
        }
    }

    if errors.is_empty() {
        if let (Some(ppq), Some(tempo), Some(length_ticks)) = (ppq, tempo, length_ticks) {
            return (
                Some(RenderRequest {
                    ppq,
                    tempo,
                    length_ticks,
                    tracks,
                }),
                errors,
            );
        }
        errors.push(shape_issue("", "project request is incomplete"));
    }
    (None, errors)
}

// ---------------------------------------------------------------------------
// Per-track rendering (contract §3.2–§3.4)
// ---------------------------------------------------------------------------

fn render_track(
    track: &TrackInput,
    request: &RenderRequest,
    frames: usize,
    library_dir: Option<&Path>,
) -> ProjectRenderTrack {
    match render_track_pcm(track, request, frames, library_dir) {
        Ok(pcm) if pcm.len() == frames => ProjectRenderTrack {
            track_id: track.id.clone(),
            ok: true,
            pcm: Some(pcm),
            issues: Vec::new(),
        },
        Ok(_) => ProjectRenderTrack {
            track_id: track.id.clone(),
            ok: false,
            pcm: None,
            issues: normalize_issues(vec![preview_issue(
                "E_RENDER_FAILED",
                "",
                "renderer returned an unexpected PCM length",
                "Retry the render; if the problem persists, report the project and sound source.",
            )]),
        },
        Err(issues) => ProjectRenderTrack {
            track_id: track.id.clone(),
            ok: false,
            pcm: None,
            issues: normalize_issues(issues),
        },
    }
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
            issue.hint =
                Some("Check that the sound source library is readable and retry.".to_owned());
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

fn render_track_pcm(
    track: &TrackInput,
    request: &RenderRequest,
    frames: usize,
    library_dir: Option<&Path>,
) -> Result<Vec<i16>, Vec<ValidationIssue>> {
    let Some(library_dir) = library_dir else {
        return Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            "sound source library directory is not available",
            "Resolve the sound source library directory and retry the render.",
        )]);
    };
    let (file_name, manifest) = load_manifest_by_id(library_dir, &track.source_id)?;
    let preset_value = find_manifest_preset(&manifest, &track.source_id, &track.preset)?;
    let layout = source_layout(library_dir, &file_name, &manifest);
    match manifest
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
    {
        "sf2" => render_sf2_track(&layout, preset_value, track, request, frames),
        "sfz" => render_sfz_track(&layout, &track.preset, track, request, frames),
        "wav-folder" => render_wav_folder_track(&layout, track, request, frames),
        "synth" => Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            format!(
                "sound source '{}' has type 'synth' which is not supported for project rendering",
                track.source_id
            ),
            "Use an sf2, sfz or wav-folder sound source, or the built-in synth_8bit track.",
        )]),
        other => Err(vec![preview_issue(
            "E_LOAD_FAILED",
            "",
            format!(
                "sound source '{}' has unsupported type '{other}' for project rendering",
                track.source_id
            ),
            "Use an sf2, sfz or wav-folder sound source.",
        )]),
    }
}

fn tick_frame(tick: u64, ppq: u64, tempo: f64) -> usize {
    let frame = ((tick as f64 / ppq as f64) * (60.0 / tempo) * SAMPLE_RATE as f64 + 0.5).floor();
    if frame.is_finite() && frame >= 0.0 {
        frame as usize
    } else {
        0
    }
}

fn note_frames(note: &NoteInput, request: &RenderRequest, frames: usize) -> (usize, usize) {
    let start = tick_frame(note.start_tick, request.ppq, request.tempo).min(frames);
    let end_tick = note.start_tick.saturating_add(note.duration_ticks);
    let end = tick_frame(end_tick, request.ppq, request.tempo).min(frames);
    (start, end)
}

#[derive(Clone, Copy)]
struct TrackEvent {
    frame: usize,
    /// `0` = note_off (sorts first on the same frame), `1` = note_on.
    kind: u8,
    pitch: u8,
    velocity: u8,
    note_index: usize,
}

fn build_events(track: &TrackInput, request: &RenderRequest, frames: usize) -> Vec<TrackEvent> {
    let mut events = Vec::new();
    for (note_index, note) in track.notes.iter().enumerate() {
        let (on, off) = note_frames(note, request, frames);
        if on < frames {
            events.push(TrackEvent {
                frame: on,
                kind: 1,
                pitch: note.pitch,
                velocity: note.velocity,
                note_index,
            });
        }
        if off < frames {
            events.push(TrackEvent {
                frame: off,
                kind: 0,
                pitch: note.pitch,
                velocity: note.velocity,
                note_index,
            });
        }
    }
    events.sort_by(|a, b| {
        (a.frame, a.kind, a.pitch, a.note_index).cmp(&(b.frame, b.kind, b.pitch, b.note_index))
    });
    events
}

fn render_sf2_track(
    layout: &SourceLayout,
    preset_value: &Value,
    track: &TrackInput,
    request: &RenderRequest,
    frames: usize,
) -> Result<Vec<i16>, Vec<ValidationIssue>> {
    let (sound_font, display_rel) = load_soundfont(layout)?;
    let bank = preset_int_field(preset_value, "bank", (0, 128)).unwrap_or(0);
    let program = preset_int_field(preset_value, "program", (0, 127)).unwrap_or(0);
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
    let mut settings = SynthesizerSettings::new(SAMPLE_RATE as i32);
    settings.block_size = 8;
    settings.enable_reverb_and_chorus = false;
    let mut synth = Synthesizer::new(&sound_font, &settings).map_err(|error| {
        vec![preview_issue(
            "E_LOAD_FAILED",
            display_rel.clone(),
            format!("failed to initialize SoundFont synthesizer: {error}"),
            "Retry the render or use a different SoundFont file.",
        )]
    })?;
    synth.process_midi_message(0, 0xB0, 0x00, bank);
    synth.process_midi_message(0, 0xC0, program, 0);
    let events = build_events(track, request, frames);
    let mut mono = vec![0.0f32; frames];
    let mut current = 0usize;
    for event in events {
        if event.frame > current {
            render_sf2_chunk(&mut synth, &mut mono[current..event.frame]);
            current = event.frame;
        }
        match event.kind {
            1 => synth.note_on(0, event.pitch as i32, event.velocity as i32),
            _ => synth.note_off(0, event.pitch as i32),
        }
    }
    if current < frames {
        render_sf2_chunk(&mut synth, &mut mono[current..frames]);
    }
    Ok(quantize_pcm(&mono))
}

fn render_sfz_track(
    layout: &SourceLayout,
    preset: &str,
    track: &TrackInput,
    request: &RenderRequest,
    frames: usize,
) -> Result<Vec<i16>, Vec<ValidationIssue>> {
    let (sfz_path, sfz_display) = resolve_sfz_target(layout, preset)?;
    let text = read_utf8_file(&sfz_path, &sfz_display)?;
    let specs = parse_sfz_regions(&text);
    let mut cache = SfzSampleCache::new();
    let mut decode = |path: &Path, display: &str| decode_wav(path, display);
    let mut selected = Vec::with_capacity(track.notes.len());
    for note in &track.notes {
        let Some(selection) = find_sfz_region_sample(
            &specs,
            &sfz_path,
            &layout.source_folder,
            note.pitch,
            note.velocity,
            &mut cache,
            &mut decode,
        ) else {
            return Err(vec![preview_issue(
                "E_LOAD_FAILED",
                sfz_display.clone(),
                format!(
                    "no usable SFZ region found for pitch {} velocity {}",
                    note.pitch, note.velocity
                ),
                "Check the region key/velocity ranges and sample files in the SFZ source.",
            )]);
        };
        selected.push(selection);
    }
    let mut output = vec![0.0f32; frames];
    for (note, (sample_index, root_pitch)) in track.notes.iter().zip(selected) {
        let (start, end) = note_frames(note, request, frames);
        if start >= frames || end <= start {
            continue;
        }
        let Some(sample) = cache.sample(sample_index) else {
            continue;
        };
        add_resampled_note(&mut output, sample, root_pitch, note.pitch, start, end);
    }
    Ok(quantize_pcm(&output))
}

fn render_wav_folder_track(
    layout: &SourceLayout,
    track: &TrackInput,
    request: &RenderRequest,
    frames: usize,
) -> Result<Vec<i16>, Vec<ValidationIssue>> {
    let (sample, _display_rel) = load_wav_folder_sample(layout)?;
    let mut output = vec![0.0f32; frames];
    for note in &track.notes {
        let (start, end) = note_frames(note, request, frames);
        if start >= frames || end <= start {
            continue;
        }
        add_resampled_note(&mut output, &sample, 60.0, note.pitch, start, end);
    }
    Ok(quantize_pcm(&output))
}

fn quantize_pcm(mono: &[f32]) -> Vec<i16> {
    mono.iter().map(|&value| quantize_sample(value)).collect()
}

fn quantize_sample(value: f32) -> i16 {
    let clamped = if value.is_finite() {
        f64::from(value).clamp(-1.0, 1.0)
    } else {
        0.0
    };
    let scaled = if clamped < 0.0 {
        (clamped * 32_768.0).round()
    } else {
        (clamped * 32_767.0).round()
    };
    if scaled <= -32_768.0 {
        -32_768
    } else if scaled >= 32_767.0 {
        32_767
    } else {
        scaled as i16
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tick_frame_uses_half_up_rounding() {
        // (1/4) * (60/120) * 44100 = 5512.5 -> half-up 5513.
        assert_eq!(tick_frame(1, 4, 120.0), 5_513);
        assert_eq!(tick_frame(0, 480, 120.0), 0);
        assert_eq!(tick_frame(1, 480, 120.0), 46);
        assert_eq!(tick_frame(10, 480, 120.0), 459);
        assert_eq!(tick_frame(20, 480, 120.0), 919);
        assert_eq!(tick_frame(480, 480, 120.0), 22_050);
    }

    #[test]
    fn build_events_sorts_by_frame_then_off_before_on_then_pitch_then_note_index() {
        let request = RenderRequest {
            ppq: 480,
            tempo: 120.0,
            length_ticks: 960,
            tracks: Vec::new(),
        };
        let mut input = TrackInput {
            id: "t".to_owned(),
            source_id: "s".to_owned(),
            preset: "p".to_owned(),
            notes: Vec::new(),
        };
        input.notes = vec![
            NoteInput {
                pitch: 60,
                velocity: 100,
                start_tick: 0,
                duration_ticks: 480, // on 0, off 22050
            },
            NoteInput {
                pitch: 60,
                velocity: 100,
                start_tick: 480,
                duration_ticks: 480, // on 22050, off == frames (ignored)
            },
            NoteInput {
                pitch: 55,
                velocity: 100,
                start_tick: 480,
                duration_ticks: 10, // on 22050
            },
        ];
        let events = build_events(&input, &request, 44_100);
        let summary: Vec<(usize, u8, u8, usize)> = events
            .iter()
            .map(|event| (event.frame, event.kind, event.pitch, event.note_index))
            .collect();
        assert_eq!(
            summary,
            vec![
                (0, 1, 60, 0),
                (22_050, 0, 60, 0),
                (22_050, 1, 55, 2),
                (22_050, 1, 60, 1),
                (22_509, 0, 55, 2),
            ]
        );
    }

    #[test]
    fn quantize_sample_matches_contract_rounding_and_clamps() {
        assert_eq!(quantize_sample(0.0), 0);
        assert_eq!(quantize_sample(0.5), 16_384); // round(0.5 * 32767) = 16384
        assert_eq!(quantize_sample(-0.5), -16_384); // round(-0.5 * 32768)
        assert_eq!(quantize_sample(1.0), 32_767);
        assert_eq!(quantize_sample(-1.0), -32_768);
        assert_eq!(quantize_sample(2.0), 32_767);
        assert_eq!(quantize_sample(-2.0), -32_768);
        assert_eq!(quantize_sample(f32::NAN), 0);
        assert_eq!(quantize_sample(f32::INFINITY), 0);
    }
}

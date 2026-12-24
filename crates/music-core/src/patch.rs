//! Atomic local edits (contract §8).
//!
//! `apply_patch` replaces the notes of selected tracks inside a bar range and leaves
//! everything else untouched. A patch is all-or-nothing: the input document is never
//! mutated, and any failure returns the same report shape as [`validate_document`].

use std::collections::HashSet;

use serde_json::Value;

use crate::validation::{validate_document, ValidationIssue, ValidationReport};

/// Apply one `replace_range` patch (contract §8) and return the new document.
///
/// On success the returned value is a complete replacement document that passes
/// [`validate_document`]. On failure the input document is left untouched.
pub fn apply_patch(document: &Value, patch: &Value) -> Result<Value, ValidationReport> {
    let target = parse_patch(patch).map_err(failure)?;

    let tracks = document
        .get("tracks")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let known: HashSet<&str> = tracks
        .iter()
        .filter_map(|track| track.get("id")?.as_str())
        .collect();

    let mut errors = Vec::new();
    for id in &target.track_ids {
        if !known.contains(id) {
            errors.push(issue(
                "E_REF",
                "/tracks",
                format!("track '{id}' not found"),
                format!("Create track '{id}' first, or remove it from track_ids."),
            ));
        }
    }

    let Some(bar_ticks) = ticks_per_bar(document) else {
        errors.push(issue(
            "E_TIME_SIGNATURE",
            "/time_signature",
            "time signature does not yield a positive whole number of ticks per bar",
            "Use ppq=480 and a 1/2/4/8/16/32 denominator.",
        ));
        return Err(failure(errors));
    };
    let Some(length) = unsigned(document.get("length_ticks")) else {
        errors.push(issue(
            "E_SHAPE",
            "/length_ticks",
            "project length_ticks is missing or not a non-negative integer",
            "Provide a valid, bar-aligned length_ticks.",
        ));
        return Err(failure(errors));
    };
    if length % bar_ticks != 0 {
        errors.push(issue(
            "E_LENGTH",
            "/length_ticks",
            format!("length_ticks {length} is not aligned to {bar_ticks} ticks per bar"),
            "Round the project length to whole bars.",
        ));
        return Err(failure(errors));
    }
    let bars = length / bar_ticks;
    // Contract §8: 1 ≤ from_bar < to_bar ≤ bars + 1, so to_bar = bars + 1 targets the last bar.
    if target.to_bar > bars.saturating_add(1) {
        errors.push(issue(
            "E_RANGE",
            "/length_ticks",
            format!(
                "patch targets bar {} but the project has only {bars} bars (to_bar may be at most {})",
                target.to_bar,
                bars.saturating_add(1)
            ),
            "Keep to_bar within the project's bar count + 1, or extend the project.",
        ));
        return Err(failure(errors));
    }

    let from_tick = (target.from_bar - 1) * bar_ticks;
    let to_tick = (target.to_bar - 1) * bar_ticks;
    for (index, note) in target.notes.iter().enumerate() {
        check_payload_note(
            note,
            index,
            from_tick,
            to_tick,
            target.from_bar,
            target.to_bar,
            &mut errors,
        );
    }
    if !errors.is_empty() {
        return Err(failure(errors));
    }

    let mut result = document.clone();
    let selected: HashSet<&str> = target.track_ids.iter().copied().collect();
    if let Some(tracks) = result.get_mut("tracks").and_then(Value::as_array_mut) {
        for track in tracks {
            let is_target = track
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| selected.contains(id));
            if !is_target {
                continue;
            }
            let Some(notes) = track.get_mut("notes").and_then(Value::as_array_mut) else {
                continue;
            };
            notes.retain(|note| !starts_inside(note, from_tick, to_tick));
            notes.extend(target.notes.iter().cloned());
        }
    }

    let report = validate_document(&result);
    if report.valid {
        Ok(result)
    } else {
        // Failed patches are atomic: the caller keeps its document (contract §7, §8).
        Err(failure(report.errors))
    }
}

struct Target<'a> {
    track_ids: Vec<&'a str>,
    from_bar: u64,
    to_bar: u64,
    notes: &'a [Value],
}

/// Shape checks for the patch itself (contract §8); paths point inside the patch.
fn parse_patch(patch: &Value) -> Result<Target<'_>, Vec<ValidationIssue>> {
    let Some(root) = patch.as_object() else {
        return Err(vec![issue(
            "E_SHAPE",
            "",
            "patch: patch must be a JSON object",
            "Pass a {\"op\":\"replace_range\", ...} object.",
        )]);
    };

    let mut errors = Vec::new();
    if root.get("op").and_then(Value::as_str) != Some("replace_range") {
        errors.push(issue(
            "E_SHAPE",
            "/op",
            "patch: op must be \"replace_range\"",
            "v1 supports replace_range only.",
        ));
    }

    let mut track_ids = Vec::new();
    let mut from_bar = None;
    let mut to_bar = None;
    match root.get("target").and_then(Value::as_object) {
        None => errors.push(issue(
            "E_SHAPE",
            "/target",
            "patch: target must be an object",
            "Provide { track_ids, from_bar, to_bar }.",
        )),
        Some(target) => {
            match target.get("track_ids").and_then(Value::as_array) {
                None => errors.push(issue(
                    "E_SHAPE",
                    "/target/track_ids",
                    "patch: target.track_ids must be an array",
                    "Use an array of strings such as \"t_lead\".",
                )),
                Some(ids) => collect_track_ids(ids, &mut track_ids, &mut errors),
            }
            from_bar = unsigned(target.get("from_bar"));
            to_bar = unsigned(target.get("to_bar"));
            if from_bar.is_none() {
                errors.push(issue(
                    "E_SHAPE",
                    "/target/from_bar",
                    "patch: from_bar must be an integer",
                    "Set from_bar to a bar number ≥ 1.",
                ));
            } else if from_bar == Some(0) {
                errors.push(issue(
                    "E_SHAPE",
                    "/target/from_bar",
                    "patch: from_bar must be at least 1",
                    "Bars are numbered from 1.",
                ));
            }
            if to_bar.is_none() {
                errors.push(issue(
                    "E_SHAPE",
                    "/target/to_bar",
                    "patch: to_bar must be an integer",
                    "Set to_bar to a bar number greater than from_bar.",
                ));
            }
            if let (Some(from), Some(to)) = (from_bar, to_bar) {
                if from >= 1 && from >= to {
                    errors.push(issue(
                        "E_SHAPE",
                        "/target/to_bar",
                        format!("patch: to_bar {to} must be greater than from_bar {from}"),
                        "to_bar is an exclusive bound and must be greater than from_bar.",
                    ));
                }
            }
        }
    }

    let notes = match root.get("payload").and_then(Value::as_object) {
        None => {
            errors.push(issue(
                "E_SHAPE",
                "/payload",
                "patch: payload must be an object",
                "Provide { \"notes\": [] }.",
            ));
            None
        }
        Some(payload) => match payload.get("notes").and_then(Value::as_array) {
            None => {
                errors.push(issue(
                    "E_SHAPE",
                    "/payload/notes",
                    "patch: payload.notes must be an array",
                    "Use a Note array, which may be empty.",
                ));
                None
            }
            Some(notes) => Some(notes.as_slice()),
        },
    };

    let (Some(from_bar), Some(to_bar), Some(notes)) = (from_bar, to_bar, notes) else {
        return Err(errors);
    };
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(Target {
        track_ids,
        from_bar,
        to_bar,
        notes,
    })
}

fn collect_track_ids<'a>(
    ids: &'a [Value],
    track_ids: &mut Vec<&'a str>,
    errors: &mut Vec<ValidationIssue>,
) {
    if ids.is_empty() {
        errors.push(issue(
            "E_SHAPE",
            "/target/track_ids",
            "patch: target.track_ids must not be empty",
            "List at least one track id.",
        ));
    }
    let mut seen = HashSet::new();
    for (index, id) in ids.iter().enumerate() {
        match id.as_str() {
            None => errors.push(issue(
                "E_SHAPE",
                format!("/target/track_ids/{index}"),
                "patch: track id must be a string",
                "Use a string for each track id.",
            )),
            Some(id) if !seen.insert(id) => errors.push(issue(
                "E_SHAPE",
                format!("/target/track_ids/{index}"),
                format!("patch: duplicate track id '{id}'"),
                "List each track only once.",
            )),
            Some(id) => track_ids.push(id),
        }
    }
}

fn check_payload_note(
    note: &Value,
    index: usize,
    from_tick: u64,
    to_tick: u64,
    from_bar: u64,
    to_bar: u64,
    errors: &mut Vec<ValidationIssue>,
) {
    let path = format!("/payload/notes/{index}");
    if let Some(pitch) = integer(note.get("pitch")) {
        if !(0..=127).contains(&pitch) {
            errors.push(issue(
                "E_RANGE",
                &path,
                format!("patch: pitch {pitch} is outside 0..=127"),
                "Set pitch to 0–127.",
            ));
        }
    }
    if let Some(velocity) = integer(note.get("velocity")) {
        if !(1..=127).contains(&velocity) {
            errors.push(issue(
                "E_RANGE",
                &path,
                format!("patch: velocity {velocity} is outside 1..=127"),
                "Set velocity to 1–127.",
            ));
        }
    }
    let start = integer(note.get("start_tick"));
    let duration = integer(note.get("duration_ticks"));
    if let Some(duration) = duration {
        if duration < 1 {
            errors.push(issue(
                "E_RANGE",
                &path,
                "patch: duration_ticks must be at least 1",
                "Set duration_ticks to at least 1 tick.",
            ));
        }
    }
    let Some(start) = start else {
        return;
    };
    if start < 0 {
        errors.push(issue(
            "E_RANGE",
            &path,
            format!("patch: start_tick {start} must not be negative"),
            "Set start_tick to ≥ 0.",
        ));
        return;
    }
    let start = start as u64;
    if start < from_tick || start >= to_tick {
        errors.push(issue(
            "E_LENGTH",
            &path,
            format!(
                "patch: start_tick {start} is outside [{from_tick}, {to_tick}) for bars {from_bar}..{to_bar}"
            ),
            "Place the note inside the target bar range.",
        ));
    } else if let Some(duration) = duration.filter(|duration| *duration >= 1) {
        let end = start.saturating_add(duration as u64);
        if end > to_tick {
            errors.push(issue(
                "E_LENGTH",
                &path,
                format!("patch: note ends at {end}, beyond the {to_tick} end of bar {to_bar}"),
                "Shorten the note so it stays within to_bar.",
            ));
        }
    }
}

/// Notes entirely outside `[from_tick, to_tick)` keep their object untouched.
fn starts_inside(note: &Value, from_tick: u64, to_tick: u64) -> bool {
    unsigned(note.get("start_tick")).is_some_and(|start| start >= from_tick && start < to_tick)
}

fn issue(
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

fn failure(errors: Vec<ValidationIssue>) -> ValidationReport {
    ValidationReport {
        valid: false,
        errors,
        warnings: Vec::new(),
    }
}

/// Integral JSON number as `i64`; accepts `1920.0`, matching JSON Schema `integer`.
fn integer(value: Option<&Value>) -> Option<i64> {
    let value = value?;
    if let Some(int) = value.as_i64() {
        return Some(int);
    }
    let float = value.as_f64()?;
    if !float.is_finite()
        || float.fract() != 0.0
        || float < i64::MIN as f64
        || float >= i64::MAX as f64
    {
        return None;
    }
    Some(float as i64)
}

fn unsigned(value: Option<&Value>) -> Option<u64> {
    u64::try_from(integer(value)?).ok()
}

/// `bar_ticks = ppq * numerator * 4 / denominator` (contract §2).
fn ticks_per_bar(document: &Value) -> Option<u64> {
    let ppq = unsigned(document.get("ppq"))?;
    let signature = document.get("time_signature")?;
    let numerator = unsigned(signature.get("numerator"))?;
    let denominator = unsigned(signature.get("denominator"))?;
    if ppq == 0 || numerator == 0 || denominator == 0 {
        return None;
    }
    let scaled = ppq.checked_mul(numerator)?.checked_mul(4)?;
    if scaled % denominator != 0 {
        return None;
    }
    (scaled / denominator > 0).then_some(scaled / denominator)
}

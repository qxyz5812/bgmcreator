//! Validation of a parsed Music Project document.
//!
//! Two layers, as defined by `docs/contracts/music-project-schema.md`:
//!
//! 1. the embedded JSON Schema checks everything a single document can decide
//!    (shape, types, enums, ranges, unknown fields);
//! 2. cross-object invariants (unique ids, reference integrity, bar alignment, section
//!    order, tick bounds, loop interval, ranges, intensity and parameter ordering) are
//!    checked here because JSON Schema cannot express them.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The approved schema, embedded so the validator can never drift from the contract.
pub const SCHEMA_JSON: &str = include_str!("../../../schemas/music-project.schema.json");

/// One error or warning surfaced to the UI, AI and logs (contract §7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub code: String,
    /// RFC 6901 JSON Pointer; an empty string points at the whole document.
    pub path: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

impl ValidationIssue {
    fn new(code: &str, path: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            path: path.into(),
            message: message.into(),
            hint: None,
        }
    }

    fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }
}

/// Result of validating one document (contract §7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationReport {
    pub valid: bool,
    pub errors: Vec<ValidationIssue>,
    pub warnings: Vec<ValidationIssue>,
}

impl ValidationReport {
    /// Report used when the input is not JSON at all (`E_PARSE`).
    pub fn parse_error(message: impl Into<String>) -> Self {
        Self {
            valid: false,
            errors: vec![ValidationIssue::new("E_PARSE", "", message)
                .hint("Fix the JSON syntax error, or regenerate the file.")],
            warnings: Vec::new(),
        }
    }
}

/// Validate one parsed project document. Never panics on malformed input.
pub fn validate_document(document: &Value) -> ValidationReport {
    let mut ctx = Context::new(document);
    ctx.check_schema();
    ctx.check_invariants();
    ValidationReport {
        valid: ctx.errors.is_empty(),
        errors: ctx.errors,
        warnings: ctx.warnings,
    }
}

fn validator() -> &'static jsonschema::Validator {
    static VALIDATOR: OnceLock<jsonschema::Validator> = OnceLock::new();
    VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::from_str(SCHEMA_JSON)
            .expect("embedded music-project.schema.json is valid JSON");
        jsonschema::options()
            .should_validate_formats(true)
            .build(&schema)
            .expect("embedded music-project.schema.json compiles")
    })
}

/// Map a JSON Schema keyword failure to a contract error code (contract §7).
fn schema_code(keyword: &str, path: &str, message: &str) -> &'static str {
    // Version mismatches get their own code so the UI can point at migration.
    if path == "/schema_version" || (keyword == "required" && message.contains("schema_version")) {
        return "E_SCHEMA_VERSION";
    }
    match keyword {
        "minimum" | "maximum" | "exclusiveMinimum" | "exclusiveMaximum" | "multipleOf" => "E_RANGE",
        // Contract §7 lists denominator under E_RANGE even though the schema uses an enum.
        "enum" if path == "/time_signature/denominator" => "E_RANGE",
        _ => "E_SHAPE",
    }
}

struct Context<'a> {
    root: &'a Value,
    errors: Vec<ValidationIssue>,
    warnings: Vec<ValidationIssue>,
    /// Instance paths the schema already rejected; cross-object checks skip those.
    schema_paths: HashSet<String>,
    length: Option<u64>,
    bar_ticks: Option<u64>,
}

impl<'a> Context<'a> {
    fn new(root: &'a Value) -> Self {
        let length = uint(root, "length_ticks");
        let bar_ticks = compute_bar_ticks(root);
        let mut ctx = Self {
            root,
            errors: Vec::new(),
            warnings: Vec::new(),
            schema_paths: HashSet::new(),
            length,
            bar_ticks,
        };
        if bar_ticks.is_none() && has_timing_fields(root) {
            ctx.errors.push(
                ValidationIssue::new(
                    "E_TIME_SIGNATURE",
                    "/time_signature",
                    "time signature does not yield a whole number of ticks per bar",
                )
                .hint("Use ppq=480 and a 1/2/4/8/16/32 denominator."),
            );
        }
        ctx
    }

    fn check_schema(&mut self) {
        for error in validator().iter_errors(self.root) {
            let path = error.instance_path().to_string();
            let message = error.to_string();
            let code = schema_code(error.kind().keyword(), &path, &message);
            self.errors
                .push(ValidationIssue::new(code, path.clone(), message));
            self.schema_paths.insert(path);
        }
    }

    fn schema_failed(&self, path: &str) -> bool {
        self.schema_paths.contains(path)
    }

    fn check_invariants(&mut self) {
        self.check_unique_ids();
        self.check_references();
        self.check_bar_alignment();
        self.check_sections();
        self.check_tick_bounds();
        self.check_loop();
        self.check_ranges();
        self.check_intensity();
        self.check_parameters();
        self.collect_warnings();
    }

    // 1. ids are unique across the whole document.
    fn check_unique_ids(&mut self) {
        let root = self.root;
        let mut occurrences: Vec<(String, String)> = Vec::new();
        let mut push = |id: Option<&str>, path: String| {
            if let Some(id) = id {
                occurrences.push((id.to_owned(), path));
            }
        };

        for (i, item) in array(root, "sections").iter().enumerate() {
            push(text(item, "id"), format!("/sections/{i}/id"));
        }
        for (i, track) in array(root, "tracks").iter().enumerate() {
            push(text(track, "id"), format!("/tracks/{i}/id"));
            for (n, note) in array(track, "notes").iter().enumerate() {
                push(text(note, "id"), format!("/tracks/{i}/notes/{n}/id"));
            }
        }
        let harmony = object(root, "harmony");
        for (i, chord) in array(harmony, "chords").iter().enumerate() {
            push(text(chord, "id"), format!("/harmony/chords/{i}/id"));
        }
        for (i, progression) in array(harmony, "progressions").iter().enumerate() {
            push(
                text(progression, "id"),
                format!("/harmony/progressions/{i}/id"),
            );
        }
        let adaptive = object(root, "adaptive");
        for block in ["stems", "layers", "segments", "parameters", "transitions"] {
            for (i, item) in array(adaptive, block).iter().enumerate() {
                push(text(item, "id"), format!("/adaptive/{block}/{i}/id"));
            }
        }

        let mut seen: HashMap<&str, &str> = HashMap::new();
        for (id, path) in &occurrences {
            if let Some(first) = seen.insert(id.as_str(), path.as_str()) {
                self.errors.push(
                    ValidationIssue::new(
                        "E_DUPLICATE_ID",
                        path,
                        format!("duplicate id '{id}' (already used at {first})"),
                    )
                    .hint("Give each object a unique id, or remove the duplicate."),
                );
            }
        }
    }

    // 2. every *_id points at an object in the same document.
    fn check_references(&mut self) {
        let root = self.root;
        let sections = id_set(array(root, "sections"));
        let harmony = object(root, "harmony");
        let chords = array(harmony, "chords");
        let chord_ids = id_set(chords);

        for (i, chord) in chords.iter().enumerate() {
            let Some(section_id) = text(chord, "section_id") else {
                continue;
            };
            let path = format!("/harmony/chords/{i}/section_id");
            if !sections.contains(section_id) && !self.schema_failed(&path) {
                self.errors.push(
                    ValidationIssue::new(
                        "E_REF",
                        path,
                        format!("section '{section_id}' not found"),
                    )
                    .hint("Add this section to sections, or clear the field."),
                );
            }
        }

        for (i, progression) in array(harmony, "progressions").iter().enumerate() {
            for (j, chord_id) in array(progression, "chord_ids").iter().enumerate() {
                let path = format!("/harmony/progressions/{i}/chord_ids/{j}");
                let Some(chord_id) = chord_id.as_str() else {
                    continue;
                };
                if !chord_ids.contains(chord_id) && !self.schema_failed(&path) {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_REF",
                            path,
                            format!("chord '{chord_id}' not found"),
                        )
                        .hint(
                            "Add this chord to harmony.chords, or remove it from the progression.",
                        ),
                    );
                }
            }
        }

        let adaptive = object(root, "adaptive");
        let stem_ids = id_set(array(adaptive, "stems"));
        let layer_ids = id_set(array(adaptive, "layers"));
        let segment_ids = id_set(array(adaptive, "segments"));

        for (i, track) in array(root, "tracks").iter().enumerate() {
            for (field, known) in [("stem_id", &stem_ids), ("layer_id", &layer_ids)] {
                let Some(id) = text(track, field) else {
                    continue;
                };
                let path = format!("/tracks/{i}/{field}");
                if !known.contains(id) && !self.schema_failed(&path) {
                    let block = if field == "stem_id" {
                        "stems"
                    } else {
                        "layers"
                    };
                    self.errors.push(
                        ValidationIssue::new("E_REF", path, format!("{block} '{id}' not found"))
                            .hint("Add the matching entry in adaptive, or clear the field."),
                    );
                }
            }
        }

        for (i, segment) in array(adaptive, "segments").iter().enumerate() {
            let Some(section_id) = text(segment, "section_id") else {
                continue;
            };
            let path = format!("/adaptive/segments/{i}/section_id");
            if !sections.contains(section_id) && !self.schema_failed(&path) {
                self.errors.push(
                    ValidationIssue::new(
                        "E_REF",
                        path,
                        format!("section '{section_id}' not found"),
                    )
                    .hint("Add this section to sections, or clear the field."),
                );
            }
        }

        for (i, transition) in array(adaptive, "transitions").iter().enumerate() {
            for field in ["from_segment_id", "to_segment_id"] {
                let Some(id) = text(transition, field) else {
                    continue;
                };
                let path = format!("/adaptive/transitions/{i}/{field}");
                if !segment_ids.contains(id) && !self.schema_failed(&path) {
                    self.errors.push(
                        ValidationIssue::new("E_REF", path, format!("segment '{id}' not found"))
                            .hint("Add this segment to adaptive.segments, or update the transition reference."),
                    );
                }
            }
        }
    }

    // 3. length, section and loop boundaries sit on bar boundaries.
    fn check_bar_alignment(&mut self) {
        // A zero or missing bar length must never be used as a divisor (invalid ppq /
        // numerator / denominator end up here); schema already reports those values.
        let Some(bar) = self.bar_ticks.filter(|bar| *bar > 0) else {
            return;
        };
        let root = self.root;

        if let Some(length) = self.length {
            if length % bar != 0 && !self.schema_failed("/length_ticks") {
                self.errors.push(
                    ValidationIssue::new(
                        "E_LENGTH",
                        "/length_ticks",
                        format!("length_ticks {length} is not aligned to {bar} ticks per bar"),
                    )
                    .hint("Round the project length to whole bars."),
                );
            }
        }

        for (i, section) in array(root, "sections").iter().enumerate() {
            for field in ["start_tick", "end_tick"] {
                let Some(tick) = uint(section, field) else {
                    continue;
                };
                let path = format!("/sections/{i}/{field}");
                if tick % bar != 0 && !self.schema_failed(&path) {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_SECTION",
                            path,
                            format!("{field} {tick} is not aligned to {bar} ticks per bar"),
                        )
                        .hint("Align section boundaries to whole bars."),
                    );
                }
            }
        }

        if let Some(loop_region) = root.get("loop") {
            for field in ["start_tick", "end_tick"] {
                let Some(tick) = uint(loop_region, field) else {
                    continue;
                };
                let path = format!("/loop/{field}");
                if tick % bar != 0 && !self.schema_failed(&path) {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_LOOP",
                            path,
                            format!("{field} {tick} is not aligned to {bar} ticks per bar"),
                        )
                        .hint("Align loop boundaries to whole bars."),
                    );
                }
            }
        }
    }

    // 4. sections are ordered, non-overlapping and inside [0, length_ticks].
    fn check_sections(&mut self) {
        let mut previous_end: Option<u64> = None;
        for (i, section) in array(self.root, "sections").iter().enumerate() {
            let (Some(start), Some(end)) = (uint(section, "start_tick"), uint(section, "end_tick"))
            else {
                continue;
            };
            if end <= start {
                self.errors.push(
                    ValidationIssue::new(
                        "E_SECTION",
                        format!("/sections/{i}/end_tick"),
                        format!("section end_tick {end} must be greater than start_tick {start}"),
                    )
                    .hint("Make the section end later than its start."),
                );
            }
            if let Some(previous) = previous_end {
                if start < previous {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_SECTION",
                            format!("/sections/{i}/start_tick"),
                            format!("section starts at {start}, before previous section ends at {previous}"),
                        )
                        .hint("Order sections chronologically and do not let them overlap."),
                    );
                }
            }
            if let Some(length) = self.length {
                if end > length {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_SECTION",
                            format!("/sections/{i}/end_tick"),
                            format!("section end_tick {end} is beyond length_ticks {length}"),
                        )
                        .hint("Keep section boundaries within the project length."),
                    );
                }
            }
            previous_end = Some(previous_end.map_or(end, |previous| previous.max(end)));
        }
    }

    // 5. notes, chords and slides do not run past length_ticks.
    fn check_tick_bounds(&mut self) {
        let Some(length) = self.length else {
            return;
        };
        let root = self.root;

        for (t, track) in array(root, "tracks").iter().enumerate() {
            for (n, note) in array(track, "notes").iter().enumerate() {
                let path = format!("/tracks/{t}/notes/{n}");
                if let (Some(start), Some(duration)) =
                    (uint(note, "start_tick"), uint(note, "duration_ticks"))
                {
                    if start.saturating_add(duration) > length && !self.schema_failed(&path) {
                        self.errors.push(
                            ValidationIssue::new(
                                "E_LENGTH",
                                &path,
                                format!(
                                    "note ends at {} but length_ticks is {length}",
                                    start.saturating_add(duration)
                                ),
                            )
                            .hint("Shorten the note, or extend the project length."),
                        );
                    }
                }
                if let Some(slide) = note.get("slide") {
                    if let (Some(start), Some(duration)) =
                        (uint(note, "start_tick"), uint(slide, "duration_ticks"))
                    {
                        let slide_path = format!("{path}/slide/duration_ticks");
                        if start.saturating_add(duration) > length
                            && !self.schema_failed(&slide_path)
                        {
                            self.errors.push(
                                ValidationIssue::new(
                                    "E_LENGTH",
                                    &slide_path,
                                    format!(
                                        "slide ends at {} but length_ticks is {length}",
                                        start.saturating_add(duration)
                                    ),
                                )
                                .hint("Shorten the slide, or extend the project length."),
                            );
                        }
                    }
                }
            }
        }

        for (i, chord) in array(object(root, "harmony"), "chords").iter().enumerate() {
            let path = format!("/harmony/chords/{i}");
            if let (Some(start), Some(duration)) =
                (uint(chord, "start_tick"), uint(chord, "duration_ticks"))
            {
                if start.saturating_add(duration) > length && !self.schema_failed(&path) {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_LENGTH",
                            &path,
                            format!(
                                "chord ends at {} but length_ticks is {length}",
                                start.saturating_add(duration)
                            ),
                        )
                        .hint("Shorten the chord, or extend the project length."),
                    );
                }
            }
        }
    }

    // 6. loop is the half-open interval [start_tick, end_tick).
    fn check_loop(&mut self) {
        let Some(loop_region) = self.root.get("loop") else {
            return;
        };
        let (Some(start), Some(end)) = (
            uint(loop_region, "start_tick"),
            uint(loop_region, "end_tick"),
        ) else {
            return;
        };
        if start >= end {
            self.errors.push(
                ValidationIssue::new(
                    "E_LOOP",
                    "/loop",
                    format!("loop start_tick {start} must be less than end_tick {end}"),
                )
                .hint("Make the loop start earlier than its end."),
            );
        } else if let Some(length) = self.length {
            if end > length {
                self.errors.push(
                    ValidationIssue::new(
                        "E_LOOP",
                        "/loop/end_tick",
                        format!("loop end_tick {end} is beyond length_ticks {length}"),
                    )
                    .hint("Keep the loop end within the project length."),
                );
            }
        }
    }

    // 7. range ordering and notes outside the track range (warning only).
    fn check_ranges(&mut self) {
        for (i, track) in array(self.root, "tracks").iter().enumerate() {
            let Some(range) = track.get("range") else {
                continue;
            };
            let (Some(min), Some(max)) = (uint(range, "min_pitch"), uint(range, "max_pitch"))
            else {
                continue;
            };
            if min > max {
                self.errors.push(
                    ValidationIssue::new(
                        "E_RANGE",
                        format!("/tracks/{i}/range"),
                        format!("range min_pitch {min} is greater than max_pitch {max}"),
                    )
                    .hint("Swap min_pitch and max_pitch."),
                );
                continue;
            }
            for (n, note) in array(track, "notes").iter().enumerate() {
                let Some(pitch) = uint(note, "pitch") else {
                    continue;
                };
                if pitch < min || pitch > max {
                    self.warnings.push(
                        ValidationIssue::new(
                            "W_OUT_OF_RANGE",
                            format!("/tracks/{i}/notes/{n}/pitch"),
                            format!("pitch {pitch} is outside the track range {min}..{max}"),
                        )
                        .hint("Check the track range, or transpose the note."),
                    );
                }
            }
        }
    }

    // 8. intensity points ascend and stay inside their section.
    fn check_intensity(&mut self) {
        for (i, section) in array(self.root, "sections").iter().enumerate() {
            let Some(intensity) = section.get("intensity") else {
                continue;
            };
            let points = array(intensity, "points");
            let mut previous: Option<u64> = None;
            for (j, point) in points.iter().enumerate() {
                let Some(tick) = uint(point, "tick") else {
                    continue;
                };
                if let Some(previous) = previous {
                    if tick <= previous {
                        self.errors.push(
                            ValidationIssue::new(
                                "E_RANGE",
                                format!("/sections/{i}/intensity/points/{j}/tick"),
                                format!("intensity tick {tick} does not increase after {previous}"),
                            )
                            .hint("Keep intensity points in strictly ascending tick order."),
                        );
                    }
                }
                previous = Some(tick);
            }
            let (Some(start), Some(end)) = (uint(section, "start_tick"), uint(section, "end_tick"))
            else {
                continue;
            };
            if let Some(first) = points.first().and_then(|point| uint(point, "tick")) {
                if first < start {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_RANGE",
                            format!("/sections/{i}/intensity/points/0/tick"),
                            format!("first intensity tick {first} is before section start {start}"),
                        )
                        .hint("Move the first intensity point to or after the section start."),
                    );
                }
            }
            if let Some(last) = points.last().and_then(|point| uint(point, "tick")) {
                if last > end {
                    self.errors.push(
                        ValidationIssue::new(
                            "E_RANGE",
                            format!(
                                "/sections/{i}/intensity/points/{}/tick",
                                points.len().saturating_sub(1)
                            ),
                            format!("last intensity tick {last} is after section end {end}"),
                        )
                        .hint("Move the last intensity point to or before the section end."),
                    );
                }
            }
        }
    }

    // 9. adaptive parameter default sits inside [min, max].
    fn check_parameters(&mut self) {
        let adaptive = object(self.root, "adaptive");
        for (i, parameter) in array(adaptive, "parameters").iter().enumerate() {
            let values =
                ["min", "max", "default"].map(|key| parameter.get(key).and_then(Value::as_f64));
            let [Some(min), Some(max), Some(default)] = values else {
                continue;
            };
            if min > max {
                self.errors.push(
                    ValidationIssue::new(
                        "E_RANGE",
                        format!("/adaptive/parameters/{i}"),
                        format!("parameter min {min} is greater than max {max}"),
                    )
                    .hint("Swap the parameter's min and max."),
                );
            } else if default < min || default > max {
                self.errors.push(
                    ValidationIssue::new(
                        "E_RANGE",
                        format!("/adaptive/parameters/{i}/default"),
                        format!("parameter default {default} is outside [{min}, {max}]"),
                    )
                    .hint("Set the parameter default between min and max."),
                );
            }
        }
    }

    // Warning-level findings (contract §7).
    fn collect_warnings(&mut self) {
        let root = self.root;
        for (i, track) in array(root, "tracks").iter().enumerate() {
            if let Some(notes) = track.get("notes").and_then(Value::as_array) {
                if notes.is_empty() {
                    self.warnings.push(
                        ValidationIssue::new(
                            "W_EMPTY_TRACK",
                            format!("/tracks/{i}/notes"),
                            "track has no notes",
                        )
                        .hint("An empty track is valid; remove the track if you do not need it."),
                    );
                }
            }
        }

        let mut chords: Vec<(u64, u64, usize)> = array(object(root, "harmony"), "chords")
            .iter()
            .enumerate()
            .filter_map(|(i, chord)| {
                let start = uint(chord, "start_tick")?;
                let duration = uint(chord, "duration_ticks")?;
                Some((start, start.saturating_add(duration), i))
            })
            .collect();
        chords.sort_unstable();
        let mut reached_end: Option<(u64, usize)> = None;
        for (start, end, i) in chords {
            if let Some((previous_end, previous)) = reached_end {
                if start < previous_end {
                    self.warnings.push(
                        ValidationIssue::new(
                            "W_CHORD_OVERLAP",
                            format!("/harmony/chords/{i}"),
                            format!("chord overlaps the one at /harmony/chords/{previous}"),
                        )
                        .hint("Chord spans may overlap; confirm this is intentional."),
                    );
                }
            }
            if reached_end.is_none_or(|(previous_end, _)| end > previous_end) {
                reached_end = Some((end, i));
            }
        }
    }
}

fn array<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Array(items)) => items,
        _ => &[],
    }
}

fn object<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

/// Read an integer field, accepting a JSON number with an integral value (`7680.0`).
///
/// JSON Schema `integer` accepts `7680.0`, so the cross-object checks must agree with it;
/// otherwise a document the schema accepts could silently skip tick checks.
fn uint(value: &Value, key: &str) -> Option<u64> {
    let number = value.get(key)?.as_f64()?;
    if !number.is_finite() || number < 0.0 || number.fract() != 0.0 {
        return None;
    }
    Some(number as u64)
}

fn id_set(values: &[Value]) -> HashSet<&str> {
    values
        .iter()
        .filter_map(|value| text(value, "id"))
        .collect()
}

fn has_timing_fields(root: &Value) -> bool {
    let signature = root.get("time_signature").unwrap_or(&Value::Null);
    uint(root, "ppq").is_some()
        && uint(signature, "numerator").is_some()
        && uint(signature, "denominator").is_some()
}

/// `bar_ticks = ppq * numerator * 4 / denominator`.
///
/// Returns `None` for zero or non-integral timing values; callers must never divide by
/// the result without checking it is positive.
fn compute_bar_ticks(root: &Value) -> Option<u64> {
    let ppq = uint(root, "ppq")?;
    let signature = root.get("time_signature")?;
    let numerator = uint(signature, "numerator")?;
    let denominator = uint(signature, "denominator")?;
    if ppq == 0 || numerator == 0 || denominator == 0 {
        return None;
    }
    let scaled = ppq.checked_mul(numerator)?.checked_mul(4)?;
    if scaled % denominator != 0 {
        return None;
    }
    let ticks = scaled / denominator;
    (ticks > 0).then_some(ticks)
}

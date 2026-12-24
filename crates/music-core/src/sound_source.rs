//! Validation of a SoundSource manifest (`docs/contracts/sound-source.md` §3).
//!
//! Two layers, like the project validator:
//!
//! 1. the embedded JSON Schema checks everything a single manifest can decide
//!    (shape, types, enums, ranges, unknown fields, path form);
//! 2. cross-object invariants (unique preset ids, `default_preset` / `role_defaults`
//!    pointing at existing presets) are checked here because JSON Schema cannot
//!    express them.
//!
//! The contract (§6) only defines `E_FORMAT_UNSUPPORTED` and `E_LICENSE_MISSING` for
//! the manifest itself, so every structural problem maps to one of those two.
//!
//! `SoundSourceIndex` collects validated manifests and resolves
//! `instrument_ref = {source_id, preset}` (contract §5) without any file IO.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use jsonschema::error::ValidationErrorKind;
use jsonschema::ValidationError;
use serde::Serialize;
use serde_json::Value;

use crate::document::ProjectDocument;
use crate::project::Project;
use crate::validation::{validate_document, ValidationIssue, ValidationReport};

/// The SoundSource schema, embedded so the validator can never drift from the contract.
const SOUND_SOURCE_SCHEMA_JSON: &str = include_str!("../../../schemas/sound-source.schema.json");

/// The id of the built-in 8-bit synth, which cannot be deleted and never occupies a
/// library folder (contract §10.1, §10.5).
pub const BUILTIN_SOURCE_ID: &str = "synth_8bit";

/// The built-in 8-bit synth manifest (`docs/contracts/sound-source.md` §8.2).
pub const BUILTIN_SYNTH_MANIFEST: &str = r#"{
  "manifest_version": "1.0",
  "id": "synth_8bit",
  "name": "Built-in 8-bit Synth",
  "version": "0.1.0",
  "type": "synth",
  "license": {
    "name": "Project license (TBD)"
  },
  "commercial_use": "allowed",
  "path": "",
  "presets": [
    { "id": "square_lead", "name": "Square Lead", "tags": ["lead"] },
    { "id": "triangle_bass", "name": "Triangle Bass", "tags": ["bass"] },
    { "id": "noise_perc", "name": "Noise Percussion", "tags": ["percussion"] }
  ],
  "default_preset": "square_lead",
  "role_defaults": {
    "melody": "square_lead",
    "bass": "triangle_bass",
    "percussion": "noise_perc"
  },
  "capabilities": {
    "polyphony": 16,
    "sample_rate": 48000,
    "channels": 2,
    "effects": []
  },
  "description": "Square/triangle/noise voices implemented in Rust.",
  "tags": ["8-bit", "chiptune", "synth", "retro", "electronic"]
}"#;

/// Index containing the built-in sound sources (currently `synth_8bit`, §8.2).
///
/// The embedded manifest must always be valid; a violation is a build/program bug and
/// panics here rather than silently dropping the built-in source.
pub fn builtin_sound_sources() -> SoundSourceIndex {
    let manifest: Value = serde_json::from_str(BUILTIN_SYNTH_MANIFEST)
        .expect("embedded built-in synth manifest is valid JSON");
    let (index, issues) = SoundSourceIndex::from_manifests(&[manifest]);
    assert!(
        issues.is_empty(),
        "embedded built-in synth manifest must be valid: {issues:?}"
    );
    index
}

/// Built-in sources plus every valid manifest in the app's `sound-sources` directory.
///
/// Built-ins win on a duplicate `id`; the colliding directory manifest is reported as
/// `E_FORMAT_UNSUPPORTED` with its file name. `None` (or a missing directory) yields only
/// the built-in sources with no issues.
pub fn app_sound_sources(dir: Option<&Path>) -> (SoundSourceIndex, Vec<ValidationIssue>) {
    let mut index = builtin_sound_sources();
    let mut issues = Vec::new();
    if let Some(dir) = dir {
        let (manifests, mut file_issues) = read_directory_manifests(dir);
        issues.append(&mut file_issues);
        for (name, manifest) in manifests {
            index.insert_from_file(&name, &manifest, &mut issues);
        }
    }
    (index, issues)
}

/// Validate one parsed SoundSource manifest. Never panics on malformed input.
pub fn validate_sound_source(value: &Value) -> ValidationReport {
    let mut ctx = Context {
        root: value,
        errors: Vec::new(),
        schema_paths: HashSet::new(),
    };
    ctx.check_schema();
    ctx.check_invariants();
    ValidationReport {
        valid: ctx.errors.is_empty(),
        errors: ctx.errors,
        warnings: Vec::new(),
    }
}

/// One preset resolved from the index, ready to be bound to a track (contract §5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedInstrument {
    pub source_id: String,
    pub preset: String,
    pub preset_name: String,
    pub program: Option<u8>,
    pub bank: Option<u8>,
    pub license_name: String,
    /// `allowed` / `not_allowed` / `unknown`, exactly as written in the manifest.
    pub commercial_use: String,
}

/// Minimal, read-only view of one installed source for the UI (contract §3/§5).
///
/// Exposes only the manifest fields the sound-source panel needs; no file paths or other
/// manifest content leaks to the frontend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceSummary {
    pub id: String,
    pub name: String,
    pub version: String,
    pub builtin: bool,
    #[serde(rename = "type")]
    pub source_type: String,
    pub license_name: String,
    pub license_url: String,
    pub license_attribution: String,
    pub commercial_use: String,
    pub tags: Vec<String>,
    pub import_group: String,
    pub default_preset: String,
    pub presets: Vec<SoundSourcePresetSummary>,
}

/// One preset inside a [`SoundSourceSummary`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourcePresetSummary {
    pub id: String,
    pub name: String,
    pub tags: Vec<String>,
}

/// In-memory index of validated SoundSource manifests, keyed by `source_id` (contract §5).
///
/// Invalid manifests never enter the index; `resolve` only answers "what is installed".
/// `license`/`commercial_use` are metadata only and never block loading, playback,
/// preview, export or packaging (contract v1.5 §5).
#[derive(Debug, Clone)]
pub struct SoundSourceIndex {
    sources: HashMap<String, IndexedSource>,
}

impl SoundSourceIndex {
    /// Validate each manifest and index the valid ones; issues describe the rest.
    ///
    /// A duplicate `id` keeps the first manifest and reports each later one at `/id`.
    pub fn from_manifests(manifests: &[Value]) -> (Self, Vec<ValidationIssue>) {
        let mut index = Self {
            sources: HashMap::new(),
        };
        let mut issues = Vec::new();
        for manifest in manifests {
            let report = validate_sound_source(manifest);
            if !report.valid {
                issues.extend(report.errors);
                continue;
            }
            let Some(id) = manifest.get("id").and_then(Value::as_str) else {
                continue;
            };
            if index.sources.contains_key(id) {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    "/id",
                    format!("duplicate sound source id '{id}'"),
                    "source_id must be globally unique; keep the first manifest and rename or remove the duplicate.",
                ));
                continue;
            }
            index
                .sources
                .insert(id.to_owned(), IndexedSource::new(manifest));
        }
        (index, issues)
    }

    /// Load every `*.source.json` manifest in `dir` and index the valid ones (contract §5).
    ///
    /// Only regular files whose name ends with `.source.json` are read, processed in file
    /// name order for a deterministic index; subdirectories are ignored (no recursion). Each
    /// unreadable, unparseable or invalid file adds exactly one issue carrying its file name
    /// (never the absolute path). A missing directory is the normal first-run state and
    /// yields an empty index with no issues.
    pub fn from_directory(dir: &Path) -> (Self, Vec<ValidationIssue>) {
        let (manifests, mut issues) = read_directory_manifests(dir);
        let mut index = Self {
            sources: HashMap::new(),
        };
        for (name, manifest) in manifests {
            index.insert_from_file(&name, &manifest, &mut issues);
        }
        (index, issues)
    }

    /// Insert one already-validated directory manifest unless its id is already indexed.
    ///
    /// `name` is the bare file name used in the duplicate-id message.
    fn insert_from_file(
        &mut self,
        name: &str,
        manifest: &Value,
        issues: &mut Vec<ValidationIssue>,
    ) {
        let Some(id) = manifest.get("id").and_then(Value::as_str) else {
            return;
        };
        if self.sources.contains_key(id) {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                "/id",
                format!("duplicate sound source id '{id}' (in '{name}')"),
                "source_id must be globally unique; keep the first manifest and rename or remove the duplicate.",
            ));
            return;
        }
        self.sources
            .insert(id.to_owned(), IndexedSource::new(manifest));
    }

    /// Find `preset` inside `source_id` (contract §5). Does not mutate the index.
    ///
    /// `path` is empty on failure: the lookup is not tied to a document location.
    pub fn resolve(
        &self,
        source_id: &str,
        preset: &str,
    ) -> Result<ResolvedInstrument, ValidationIssue> {
        let Some(source) = self.sources.get(source_id) else {
            return Err(issue(
                "E_SOURCE_NOT_FOUND",
                "",
                format!(
                    "source '{source_id}' not found in the sound source index (preset '{preset}')"
                ),
                "Install the sound source, or set instrument_ref.source_id to an installed source.",
            ));
        };
        let Some(entry) = source.presets.get(preset) else {
            return Err(issue(
                "E_PRESET_NOT_FOUND",
                "",
                format!("preset '{preset}' not found in sound source '{source_id}'"),
                "Choose a preset that this source contains, or install a source that contains it.",
            ));
        };
        Ok(ResolvedInstrument {
            source_id: source_id.to_owned(),
            preset: preset.to_owned(),
            preset_name: entry.name.clone(),
            program: entry.program,
            bank: entry.bank,
            license_name: source.license_name.clone(),
            commercial_use: source.commercial_use.clone(),
        })
    }

    /// `resolve`, then reject a source whose `type` has no installed provider (contract §5, §7).
    ///
    /// A missing source or preset keeps its own code (`E_SOURCE_NOT_FOUND` /
    /// `E_PRESET_NOT_FOUND`); an existing source whose `type` is not in `available_types`
    /// maps to `E_LOAD_FAILED`, which the project layer turns into `W_INSTRUMENT_UNRESOLVED`.
    pub fn resolve_playable(
        &self,
        source_id: &str,
        preset: &str,
        available_types: &[&str],
    ) -> Result<ResolvedInstrument, ValidationIssue> {
        let resolved = self.resolve(source_id, preset)?;
        let source_type = self
            .sources
            .get(source_id)
            .map(|source| source.source_type.as_str())
            .unwrap_or_default();
        if !available_types.contains(&source_type) {
            return Err(issue(
                "E_LOAD_FAILED",
                "",
                format!(
                    "sound source '{source_id}' (type '{source_type}') has no available provider for preset '{preset}'"
                ),
                "This source type is not available yet; install or enable the matching provider, or use a source of another type.",
            ));
        }
        Ok(resolved)
    }

    /// A stable (id-sorted) summary of every indexed source, for the UI.
    pub fn summaries(&self) -> Vec<SoundSourceSummary> {
        let mut summaries: Vec<SoundSourceSummary> = self
            .sources
            .iter()
            .map(|(id, source)| {
                let mut presets: Vec<SoundSourcePresetSummary> = source
                    .presets
                    .iter()
                    .map(|(preset_id, preset)| SoundSourcePresetSummary {
                        id: preset_id.clone(),
                        name: preset.name.clone(),
                        tags: preset.tags.clone(),
                    })
                    .collect();
                presets.sort_by(|a, b| a.id.cmp(&b.id));
                SoundSourceSummary {
                    id: id.clone(),
                    name: source.name.clone(),
                    version: source.version.clone(),
                    builtin: source.builtin,
                    source_type: source.source_type.clone(),
                    license_name: source.license_name.clone(),
                    license_url: source.license_url.clone(),
                    license_attribution: source.license_attribution.clone(),
                    commercial_use: source.commercial_use.clone(),
                    tags: source.tags.clone(),
                    import_group: source.import_group.clone(),
                    default_preset: source.default_preset.clone(),
                    presets,
                }
            })
            .collect();
        summaries.sort_by(|a, b| a.id.cmp(&b.id));
        summaries
    }
}

/// Read, parse and validate every `*.source.json` in `dir`.
///
/// Returns the valid manifests paired with their bare file names (file-name order) and one
/// issue per unreadable, unparseable or invalid file. A missing directory yields nothing.
pub(crate) fn read_directory_manifests(dir: &Path) -> (Vec<(String, Value)>, Vec<ValidationIssue>) {
    let mut manifests = Vec::new();
    let mut issues = Vec::new();

    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        // No directory yet is expected before the first source is installed.
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return (manifests, issues);
        }
        Err(error) => {
            issues.push(issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to read sound source directory: {error}"),
                "Check that the sound source directory exists and is readable; if it is not, no sources under it are available.",
            ));
            return (manifests, issues);
        }
    };

    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    "",
                    format!("failed to read a directory entry: {error}"),
                    "Check that the sound source directory is readable; entries that fail to read are skipped.",
                ));
                continue;
            }
        };
        let is_file = entry
            .file_type()
            .map(|kind| kind.is_file())
            .unwrap_or(false);
        if !is_file {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if name.ends_with(".source.json") {
            files.push((name, entry.path()));
        }
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));

    for (name, path) in files {
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    "",
                    format!("failed to read sound source '{name}': {error}"),
                    "Check that the file exists and is UTF-8 text; sources that fail to read are not indexed.",
                ));
                continue;
            }
        };
        let manifest: Value = match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(error) => {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    "",
                    format!("sound source '{name}' is not valid JSON: {error}"),
                    "Fix the JSON syntax; a broken manifest is not indexed.",
                ));
                continue;
            }
        };
        let report = validate_sound_source(&manifest);
        if !report.valid {
            // Keep the primary validation code (e.g. `E_LICENSE_MISSING`), one issue per file.
            let first = report.errors.first();
            let code = first
                .map(|error| error.code.as_str())
                .unwrap_or("E_FORMAT_UNSUPPORTED");
            let detail = first
                .map(|error| error.message.as_str())
                .unwrap_or("invalid manifest");
            issues.push(issue(
                code,
                "",
                format!("sound source '{name}' is invalid: {detail}"),
                "Fix the manifest per docs/contracts/sound-source.md §3; invalid sources are not indexed.",
            ));
            continue;
        }
        manifests.push((name, manifest));
    }

    (manifests, issues)
}

#[derive(Debug, Clone)]
struct IndexedSource {
    name: String,
    version: String,
    builtin: bool,
    source_type: String,
    license_name: String,
    license_url: String,
    license_attribution: String,
    commercial_use: String,
    tags: Vec<String>,
    import_group: String,
    default_preset: String,
    presets: HashMap<String, IndexedPreset>,
}

#[derive(Debug, Clone)]
struct IndexedPreset {
    name: String,
    program: Option<u8>,
    bank: Option<u8>,
    tags: Vec<String>,
}

impl IndexedSource {
    /// Read a manifest that `validate_sound_source` already accepted.
    fn new(manifest: &Value) -> Self {
        let name = manifest
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let version = manifest
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let builtin = manifest.get("id").and_then(Value::as_str) == Some(BUILTIN_SOURCE_ID);
        let source_type = manifest
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let license_name = manifest
            .get("license")
            .and_then(|license| license.get("name"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let license_url = manifest
            .get("license")
            .and_then(|license| license.get("url"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let license_attribution = manifest
            .get("license")
            .and_then(|license| license.get("attribution"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let commercial_use = manifest
            .get("commercial_use")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let tags = string_list(manifest, "tags");
        let import_group = manifest
            .get("import_group")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let default_preset = manifest
            .get("default_preset")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let presets = manifest
            .get("presets")
            .and_then(Value::as_array)
            .map(|presets| {
                presets
                    .iter()
                    .filter_map(|preset| {
                        let id = preset.get("id")?.as_str()?.to_owned();
                        let name = preset
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_owned();
                        Some((
                            id,
                            IndexedPreset {
                                name,
                                program: byte_field(preset, "program"),
                                bank: byte_field(preset, "bank"),
                                tags: string_list(preset, "tags"),
                            },
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            name,
            version,
            builtin,
            source_type,
            license_name,
            license_url,
            license_attribution,
            commercial_use,
            tags,
            import_group,
            default_preset,
            presets,
        }
    }
}

/// Read a validated manifest's string array field; missing or non-array yields `[]`.
fn string_list(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Read an integral 0–255 field; JSON Schema `integer` also accepts `73.0`.
fn byte_field(value: &Value, key: &str) -> Option<u8> {
    let number = value.get(key)?.as_f64()?;
    (number.is_finite() && number.fract() == 0.0 && (0.0..=255.0).contains(&number))
        .then_some(number as u8)
}

/// One `W_INSTRUMENT_UNRESOLVED` per track whose `instrument_ref` cannot resolve (contract §5).
///
/// `license`/`commercial_use` are metadata only and never produce warnings or blocks
/// (contract v1.5 §5).
pub fn unresolved_instrument_warnings(
    project: &Project,
    index: &SoundSourceIndex,
) -> Vec<ValidationIssue> {
    instrument_warnings(project, |source_id, preset| {
        index.resolve(source_id, preset)
    })
}

/// Like [`unresolved_instrument_warnings`], but a source whose `type` has no installed
/// provider also counts as unresolved (contract §5, §7).
pub fn unresolved_instrument_warnings_with_providers(
    project: &Project,
    index: &SoundSourceIndex,
    available_types: &[&str],
) -> Vec<ValidationIssue> {
    instrument_warnings(project, |source_id, preset| {
        index.resolve_playable(source_id, preset, available_types)
    })
}

fn instrument_warnings(
    project: &Project,
    resolve: impl Fn(&str, &str) -> Result<ResolvedInstrument, ValidationIssue>,
) -> Vec<ValidationIssue> {
    let mut warnings = Vec::new();
    for (i, track) in project.tracks.iter().enumerate() {
        let instrument_ref = &track.instrument_ref;
        let Err(error) = resolve(&instrument_ref.source_id, &instrument_ref.preset) else {
            continue;
        };
        warnings.push(issue(
            "W_INSTRUMENT_UNRESOLVED",
            format!("/tracks/{i}/instrument_ref"),
            format!(
                "instrument '{}:{}' unresolved: {}",
                instrument_ref.source_id, instrument_ref.preset, error.message
            ),
            "Install the sound source, or set instrument_ref to a preset of an installed source; the track will be muted and the project will still load.",
        ));
    }
    warnings
}

/// `validate_document` plus `W_INSTRUMENT_UNRESOLVED` warnings for uninstalled sources
/// and missing presets (contract §5).
///
/// Warnings are appended after the document's own warnings; `valid`/`errors` are exactly
/// what `validate_document` reports. A document that does not parse as a `Project` (non
/// object, shape-invalid) keeps the `validate_document` result unchanged.
pub fn validate_project_with_sources(
    document: &Value,
    sources: &SoundSourceIndex,
) -> ValidationReport {
    let mut report = validate_document(document);
    if let Ok(project) = ProjectDocument::from_value(document.clone()).project() {
        report
            .warnings
            .extend(unresolved_instrument_warnings(&project, sources));
    }
    report
}

/// `validate_project_with_sources`, but sources whose provider `type` is not in
/// `available_types` also degrade to `W_INSTRUMENT_UNRESOLVED` (contract §5, §7).
pub fn validate_project_with_available_sources(
    document: &Value,
    sources: &SoundSourceIndex,
    available_types: &[&str],
) -> ValidationReport {
    let mut report = validate_document(document);
    if let Ok(project) = ProjectDocument::from_value(document.clone()).project() {
        report
            .warnings
            .extend(unresolved_instrument_warnings_with_providers(
                &project,
                sources,
                available_types,
            ));
    }
    report
}

fn uri_format_validator() -> &'static jsonschema::Validator {
    static VALIDATOR: OnceLock<jsonschema::Validator> = OnceLock::new();
    VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::json!({ "type": "string", "format": "uri" });
        jsonschema::options()
            .should_validate_formats(true)
            .build(&schema)
            .expect("uri format schema compiles")
    })
}

/// Whether `value` satisfies the schema's `format: uri`, using the same validator as the
/// embedded manifest schema (contract §10.7 v1.4 license URL check).
pub(crate) fn is_valid_uri(value: &str) -> bool {
    uri_format_validator().is_valid(&Value::String(value.to_owned()))
}

fn validator() -> &'static jsonschema::Validator {
    static VALIDATOR: OnceLock<jsonschema::Validator> = OnceLock::new();
    VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::from_str(SOUND_SOURCE_SCHEMA_JSON)
            .expect("embedded sound-source.schema.json is valid JSON");
        jsonschema::options()
            .should_validate_formats(true)
            .build(&schema)
            .expect("embedded sound-source.schema.json compiles")
    })
}

pub(crate) fn issue(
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

/// Append one JSON Pointer token, escaping `~` and `/` per RFC 6901.
fn child_path(parent: &str, token: &str) -> String {
    let token = token.replace('~', "~0").replace('/', "~1");
    format!("{parent}/{token}")
}

/// Map a JSON Schema failure to contract issues (contract §6).
///
/// One schema error can yield several issues (`additionalProperties` lists every unknown
/// property under one path).
fn schema_issues(error: &ValidationError) -> Vec<ValidationIssue> {
    let path = error.instance_path().to_string();
    let value = error.instance();

    match error.kind() {
        ValidationErrorKind::Required { property } => {
            let name = property.as_str().unwrap_or_default();
            // `required` fails on the parent object, so the pointer needs the child token.
            let field_path = child_path(&path, name);
            if name == "license" || name == "commercial_use" {
                return vec![issue(
                    "E_LICENSE_MISSING",
                    field_path,
                    format!("sound source has no '{name}'"),
                    "Add license (name required; url/attribution optional) and commercial_use (allowed/not_allowed/unknown); a source without a license is unavailable.",
                )];
            }
            vec![issue(
                "E_FORMAT_UNSUPPORTED",
                field_path,
                format!("missing required field '{name}'"),
                "Add the required field per docs/contracts/sound-source.md §3.",
            )]
        }
        ValidationErrorKind::Enum { .. } if path == "/type" => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("unknown sound source type {value}"),
            "type accepts only sf2, sfz, wav-folder or synth; other formats need a matching provider.",
        )],
        ValidationErrorKind::Enum { .. } => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("{value} is not an allowed value"),
            "Check the field's allowed values (see docs/contracts/sound-source.md §3).",
        )],
        ValidationErrorKind::Not { .. } if path == "/path" => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            "path must be relative and must not contain '..' segments, backslashes or a drive letter",
            "Use a path relative to the manifest directory, such as \"GM_Basic.sf2\" or \"samples/piano/\".",
        )],
        ValidationErrorKind::AdditionalProperties { unexpected } => unexpected
            .iter()
            .map(|name| {
                issue(
                    "E_FORMAT_UNSUPPORTED",
                    child_path(&path, name),
                    format!("unknown field '{name}'"),
                    "Remove the field, or check whether this manifest_version supports it.",
                )
            })
            .collect(),
        _ => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("{error}"),
            "Check field names, types, allowed values and required fields per docs/contracts/sound-source.md §3.",
        )],
    }
}

struct Context<'a> {
    root: &'a Value,
    errors: Vec<ValidationIssue>,
    /// Instance paths the schema already rejected; cross-object checks skip those.
    schema_paths: HashSet<String>,
}

impl<'a> Context<'a> {
    fn check_schema(&mut self) {
        for error in validator().iter_errors(self.root) {
            let path = error.instance_path().to_string();
            self.errors.extend(schema_issues(&error));
            self.schema_paths.insert(path);
        }
    }

    fn schema_failed(&self, path: &str) -> bool {
        self.schema_paths.contains(path)
    }

    fn check_invariants(&mut self) {
        self.check_top_level_tags();
        self.check_import_group();
        let Some(presets) = self.root.get("presets").and_then(Value::as_array) else {
            return;
        };

        // 1. preset ids are unique inside the manifest.
        let mut ids: HashSet<&str> = HashSet::new();
        for (i, preset) in presets.iter().enumerate() {
            let Some(id) = preset.get("id").and_then(Value::as_str) else {
                continue;
            };
            if !ids.insert(id) {
                let path = format!("/presets/{i}/id");
                if !self.schema_failed(&path) {
                    self.errors.push(issue(
                        "E_FORMAT_UNSUPPORTED",
                        path,
                        format!("duplicate preset id '{id}'"),
                        "Preset ids must be unique within the manifest; projects reference presets by them.",
                    ));
                }
            }
        }

        // 2. default_preset and role_defaults values name an existing preset.
        if let Some(id) = self.root.get("default_preset").and_then(Value::as_str) {
            if !ids.contains(id) && !self.schema_failed("/default_preset") {
                self.errors.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    "/default_preset",
                    format!("preset '{id}' not found in presets"),
                    "Set default_preset to an id from presets, or remove the field.",
                ));
            }
        }

        if let Some(defaults) = self.root.get("role_defaults").and_then(Value::as_object) {
            for (role, value) in defaults {
                let Some(id) = value.as_str() else {
                    continue;
                };
                let path = child_path("/role_defaults", role);
                if !ids.contains(id) && !self.schema_failed(&path) {
                    self.errors.push(issue(
                        "E_FORMAT_UNSUPPORTED",
                        path,
                        format!("preset '{id}' not found in presets"),
                        "Set this role's default to an id from presets, or remove the entry.",
                    ));
                }
            }
        }
    }

    /// Top-level `tags` must already be canonical (contract §3): trimmed, unique
    /// case-insensitively (Unicode lowercase), within schema limits.
    fn check_top_level_tags(&mut self) {
        let Some(tags) = self.root.get("tags").and_then(Value::as_array) else {
            return;
        };
        let mut seen: HashSet<String> = HashSet::new();
        for (index, value) in tags.iter().enumerate() {
            let Some(tag) = value.as_str() else {
                continue;
            };
            let path = format!("/tags/{index}");
            if self.schema_failed(&path) {
                continue;
            }
            if tag.trim() != tag {
                self.errors.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    path,
                    format!("tag at index {index} has leading or trailing whitespace"),
                    "tags must be canonical: trim leading and trailing whitespace before writing the manifest.",
                ));
                continue;
            }
            if !seen.insert(tag.to_lowercase()) {
                self.errors.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    path,
                    format!("duplicate tag at index {index} (case-insensitive): '{tag}'"),
                    "tags are deduplicated case-insensitively via Unicode lowercase; keep only the first spelling.",
                ));
            }
        }
    }

    /// Top-level `import_group` must already be canonical (contract §3 v1.5): non-empty,
    /// 1–120 Unicode characters and without leading/trailing whitespace. Shape and length
    /// are enforced by the schema; this handles the whitespace rule.
    fn check_import_group(&mut self) {
        if self.schema_failed("/import_group") {
            return;
        }
        let Some(group) = self.root.get("import_group").and_then(Value::as_str) else {
            return;
        };
        if group.trim() != group {
            self.errors.push(issue(
                "E_FORMAT_UNSUPPORTED",
                "/import_group",
                "import_group has leading or trailing whitespace",
                "import_group must be canonical: trim leading and trailing whitespace before writing the manifest.",
            ));
        }
    }
}

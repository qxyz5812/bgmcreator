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
  "description": "Square/triangle/noise voices implemented in Rust."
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

/// Result of importing one sound source package into the library (contract §10.2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceImportResult {
    pub ok: bool,
    pub issues: Vec<ValidationIssue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PackageEntryKind {
    File,
    Dir,
}

#[derive(Debug, Clone)]
struct PackageEntry {
    /// Relative path with `/` separators, never absolute (contract §10.3).
    rel: String,
    rel_path: PathBuf,
    path: PathBuf,
    kind: PackageEntryKind,
}

/// Validate and copy a sound source package folder into the app-level library directory
/// (contract §10.2, §10.3).
///
/// Every check is read-only. The library directory is created only after all checks pass,
/// and an I/O failure while copying removes the files this import created (best-effort).
/// Issues carry package-relative paths only; no absolute path is ever included.
pub fn import_sound_source(package_dir: &Path, library_dir: &Path) -> SoundSourceImportResult {
    match fs::metadata(package_dir) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => {
            return import_failure(vec![issue(
                "E_LOAD_FAILED",
                "",
                "selected sound source package is not a directory",
                "在文件夹选择框中选中音源包文件夹本身后重试。",
            )]);
        }
        Err(error) => {
            return import_failure(vec![issue(
                "E_LOAD_FAILED",
                "",
                format!("sound source package directory is missing or unreadable: {error}"),
                "确认所选文件夹存在、为目录且可读后重试。",
            )]);
        }
    }

    let mut entries = Vec::new();
    let mut issues = Vec::new();
    walk_package(package_dir, "", Path::new(""), &mut entries, &mut issues);
    // Symlink / non-UTF-8 / unreadable entries reject the whole package; the entry list
    // may be incomplete, so stop here.
    if !issues.is_empty() {
        return import_failure(issues);
    }
    entries.sort_by(|a, b| a.rel.cmp(&b.rel));

    // Validate the existing library directory and collect IDs already in its index
    // (built-ins included).
    match fs::read_dir(library_dir) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return import_failure(vec![issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to read the sound source library directory: {error}"),
                "确认音源库目录可读后重试；未导入任何文件。",
            )]);
        }
    }
    let installed_ids: HashSet<String> = app_sound_sources(Some(library_dir))
        .0
        .summaries()
        .into_iter()
        .map(|summary| summary.id)
        .collect();

    let root_manifests: Vec<&PackageEntry> = entries
        .iter()
        .filter(|entry| {
            entry.kind == PackageEntryKind::File
                && !entry.rel.contains('/')
                && entry.rel.ends_with(".source.json")
        })
        .collect();
    if root_manifests.is_empty() {
        return import_failure(vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            "sound source package contains no *.source.json manifest at its root",
            "把至少一个 *.source.json manifest 放在所选文件夹的根目录后重试。",
        )]);
    }

    let mut seen_package_ids: HashSet<String> = HashSet::new();
    for manifest_entry in root_manifests {
        let manifest_rel = manifest_entry.rel.clone();
        let text = match fs::read_to_string(&manifest_entry.path) {
            Ok(text) => text,
            Err(error) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    manifest_rel.clone(),
                    format!("failed to read manifest '{manifest_rel}': {error}"),
                    "确认 manifest 文件存在、可读且为 UTF-8 文本后重试。",
                ));
                continue;
            }
        };
        let manifest: Value = match serde_json::from_str(&text) {
            Ok(value) => value,
            Err(error) => {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    manifest_rel.clone(),
                    format!("manifest '{manifest_rel}' is not valid JSON: {error}"),
                    "修复该 manifest 的 JSON 语法后重新导入。",
                ));
                continue;
            }
        };
        let report = validate_sound_source(&manifest);
        if !report.valid {
            // Keep the primary validation code, preferring a missing license over
            // unrelated shape errors (contract §10.3).
            let primary = report
                .errors
                .iter()
                .find(|error| error.code == "E_LICENSE_MISSING")
                .or_else(|| report.errors.first());
            let code = primary
                .map(|error| error.code.as_str())
                .unwrap_or("E_FORMAT_UNSUPPORTED");
            let detail = primary
                .map(|error| error.message.as_str())
                .unwrap_or("invalid manifest");
            issues.push(issue(
                code,
                manifest_rel.clone(),
                format!("manifest '{manifest_rel}' is invalid: {detail}"),
                "按 docs/contracts/sound-source.md §3 修复该 manifest 后重新导入。",
            ));
            continue;
        }

        let source_type = manifest
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if source_type != "synth" {
            let raw_path = manifest
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            match normalize_package_resource_path(raw_path) {
                Ok(normalized) => {
                    if let Some(resource_issue) =
                        check_package_resource(package_dir, &manifest_rel, source_type, &normalized)
                    {
                        issues.push(resource_issue);
                    }
                }
                Err(problem) => issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    manifest_rel.clone(),
                    format!("resource path '{raw_path}' is invalid: {problem}"),
                    "把 path 改成音源包内的相对路径，且不要使用 .. 或绝对路径。",
                )),
            }
        }

        if let Some(id) = manifest.get("id").and_then(Value::as_str) {
            if !seen_package_ids.insert(id.to_owned()) {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    manifest_rel.clone(),
                    format!("duplicate sound source id '{id}' in the package"),
                    "source_id 必须全局唯一；重命名或移除包内重复的 manifest。",
                ));
            } else if installed_ids.contains(id) {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    manifest_rel.clone(),
                    format!(
                        "sound source id '{id}' conflicts with an installed or built-in source"
                    ),
                    "换一个唯一的 source_id，或先移除音源库中同 id 的音源。",
                ));
            }
        }
    }

    // Target conflicts: every package entry (files, directories and intermediate
    // directories) maps to `<library>/<relative path>`; any existing target rejects.
    for entry in &entries {
        let target = library_dir.join(&entry.rel_path);
        if fs::symlink_metadata(&target).is_ok() {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                entry.rel.clone(),
                format!(
                    "target path '{}' already exists in the sound source library",
                    entry.rel
                ),
                "移除或重命名音源库中已存在的文件/目录后重试；导入不会覆盖已有内容。",
            ));
        }
    }

    if !issues.is_empty() {
        return import_failure(issues);
    }

    match copy_package_entries(library_dir, &entries) {
        Ok(()) => SoundSourceImportResult {
            ok: true,
            issues: Vec::new(),
        },
        Err(error_issue) => import_failure(vec![error_issue]),
    }
}

fn import_failure(issues: Vec<ValidationIssue>) -> SoundSourceImportResult {
    SoundSourceImportResult { ok: false, issues }
}

fn join_relative(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

fn walk_package(
    dir_path: &Path,
    rel_dir: &str,
    rel_dir_path: &Path,
    entries: &mut Vec<PackageEntry>,
    issues: &mut Vec<ValidationIssue>,
) {
    let read_dir = match fs::read_dir(dir_path) {
        Ok(read_dir) => read_dir,
        Err(error) => {
            issues.push(issue(
                "E_LOAD_FAILED",
                rel_dir.to_owned(),
                if rel_dir.is_empty() {
                    format!("failed to read the sound source package: {error}")
                } else {
                    format!("failed to read package directory '{rel_dir}': {error}")
                },
                "确认所选文件夹存在、为目录且可读后重试。",
            ));
            return;
        }
    };

    let mut children = Vec::new();
    for child in read_dir {
        match child {
            Ok(child) => children.push(child),
            Err(error) => issues.push(issue(
                "E_LOAD_FAILED",
                rel_dir.to_owned(),
                format!("failed to read a package directory entry: {error}"),
                "确认所选文件夹存在、为目录且可读后重试。",
            )),
        }
    }
    children.sort_by_key(|child| child.file_name());

    for child in children {
        let name_os = child.file_name();
        let Some(name) = name_os.to_str() else {
            let lossy = name_os.to_string_lossy();
            let rel = join_relative(rel_dir, &lossy);
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                rel,
                "package entry name is not valid UTF-8",
                "把该条目改成有效 UTF-8 的文件名或目录名后重试。",
            ));
            continue;
        };
        let rel = join_relative(rel_dir, name);
        let rel_path = rel_dir_path.join(name);
        let file_type = match child.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    rel.clone(),
                    format!("failed to inspect package entry '{rel}': {error}"),
                    "确认所选文件夹可读后重试。",
                ));
                continue;
            }
        };
        if file_type.is_symlink() {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                rel.clone(),
                format!("package entry '{rel}' is a symbolic link"),
                "移除符号链接，改为放入真实文件或目录后重试。",
            ));
            continue;
        }
        if file_type.is_dir() {
            entries.push(PackageEntry {
                rel: rel.clone(),
                rel_path: rel_path.clone(),
                path: child.path(),
                kind: PackageEntryKind::Dir,
            });
            walk_package(&child.path(), &rel, &rel_path, entries, issues);
        } else if file_type.is_file() {
            entries.push(PackageEntry {
                rel,
                rel_path,
                path: child.path(),
                kind: PackageEntryKind::File,
            });
        } else {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                rel.clone(),
                format!("package entry '{rel}' is not a regular file or directory"),
                "只保留普通文件和目录后重试。",
            ));
        }
    }
}

/// Normalize a manifest `path` into a safe package-relative `/`-separated path.
fn normalize_package_resource_path(raw: &str) -> Result<String, &'static str> {
    let mut segments = Vec::new();
    for component in Path::new(raw).components() {
        match component {
            std::path::Component::Normal(segment) => {
                let Some(segment) = segment.to_str() else {
                    return Err("path is not valid UTF-8");
                };
                segments.push(segment);
            }
            std::path::Component::CurDir => {}
            _ => return Err("path escapes the package directory"),
        }
    }
    if segments.is_empty() {
        return Err("path is empty");
    }
    Ok(segments.join("/"))
}

fn check_package_resource(
    package_dir: &Path,
    manifest_rel: &str,
    source_type: &str,
    normalized: &str,
) -> Option<ValidationIssue> {
    let target = package_dir.join(normalized);
    let metadata = match fs::symlink_metadata(&target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Some(issue(
                "E_FORMAT_UNSUPPORTED",
                manifest_rel,
                format!("resource path '{normalized}' does not exist in the package"),
                "把 path 指向的文件或目录放进音源包，或修正 manifest 的 path。",
            ));
        }
        Err(error) => {
            return Some(issue(
                "E_LOAD_FAILED",
                manifest_rel,
                format!("failed to inspect resource path '{normalized}': {error}"),
                "确认音源包中的资源文件或目录可读后重试。",
            ));
        }
    };
    let file_type = metadata.file_type();
    let matches_type = !file_type.is_symlink()
        && match source_type {
            "sf2" => file_type.is_file(),
            "sfz" => file_type.is_file() || file_type.is_dir(),
            "wav-folder" => file_type.is_dir(),
            _ => false,
        };
    if matches_type {
        return None;
    }
    let expected = match source_type {
        "sf2" => "a regular file",
        "sfz" => "a regular file or directory",
        "wav-folder" => "a directory",
        _ => "a supported resource",
    };
    Some(issue(
        "E_FORMAT_UNSUPPORTED",
        manifest_rel,
        format!("resource path '{normalized}' must be {expected} for type '{source_type}'"),
        "修正 manifest 的 path，或替换包内对应资源后重试。",
    ))
}

fn copy_package_entries(
    library_dir: &Path,
    entries: &[PackageEntry],
) -> Result<(), ValidationIssue> {
    let library_existed = fs::symlink_metadata(library_dir).is_ok();
    if !library_existed {
        if let Err(error) = fs::create_dir_all(library_dir) {
            return Err(issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to create the sound source library directory: {error}"),
                "确认音源库目录可写（例如不要把应用安装在只读目录），然后重试导入。",
            ));
        }
    }
    let created_root = !library_existed;
    let mut created_files = Vec::new();
    let mut created_dirs = Vec::new();
    for entry in entries {
        let target = library_dir.join(&entry.rel_path);
        match entry.kind {
            PackageEntryKind::Dir => {
                if let Err(error) = fs::create_dir(&target) {
                    cleanup_import(library_dir, created_root, &created_files, &created_dirs);
                    return Err(issue(
                        "E_LOAD_FAILED",
                        entry.rel.clone(),
                        format!(
                            "failed to create directory '{}' in the sound source library: {error}",
                            entry.rel
                        ),
                        "确认音源库目录可写且磁盘空间充足后重试；本次导入已创建的内容会被清理。",
                    ));
                }
                created_dirs.push(target);
            }
            PackageEntryKind::File => {
                created_files.push(target.clone());
                if let Err(error) = fs::copy(&entry.path, &target) {
                    cleanup_import(library_dir, created_root, &created_files, &created_dirs);
                    return Err(issue(
                        "E_LOAD_FAILED",
                        entry.rel.clone(),
                        format!(
                            "failed to copy '{}' into the sound source library: {error}",
                            entry.rel
                        ),
                        "确认音源库目录可写且磁盘空间充足后重试；本次导入已创建的内容会被清理。",
                    ));
                }
            }
        }
    }
    Ok(())
}

/// Best-effort cleanup of paths created by a failed import; never touches pre-existing
/// content and never overrides the original error.
fn cleanup_import(
    library_dir: &Path,
    created_root: bool,
    created_files: &[PathBuf],
    created_dirs: &[PathBuf],
) {
    for file in created_files.iter().rev() {
        let _ = fs::remove_file(file);
    }
    if created_root {
        let _ = fs::remove_dir_all(library_dir);
    } else {
        for dir in created_dirs.iter().rev() {
            let _ = fs::remove_dir(dir);
        }
    }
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

/// Whether the license info forbids export/packaging (contract §5).
///
/// `unknown` and `not_allowed` allow local preview but block export; `allowed` blocks
/// only when the license block is missing.
pub fn export_blocked_by_license(value: &Value) -> bool {
    // Fail closed on a malformed license block: a license is only usable when it is an
    // object with a non-empty name.
    let licensed = value
        .get("license")
        .and_then(Value::as_object)
        .and_then(|license| license.get("name"))
        .and_then(Value::as_str)
        .is_some_and(|name| !name.is_empty());
    let allowed = value.get("commercial_use").and_then(Value::as_str) == Some("allowed");
    !licensed || !allowed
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
    #[serde(rename = "type")]
    pub source_type: String,
    pub commercial_use: String,
    pub presets: Vec<SoundSourcePresetSummary>,
}

/// One preset inside a [`SoundSourceSummary`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourcePresetSummary {
    pub id: String,
    pub name: String,
}

/// In-memory index of validated SoundSource manifests, keyed by `source_id` (contract §5).
///
/// Invalid manifests never enter the index; `resolve` only answers "what is installed",
/// so license blocking stays an export-path concern.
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
                    "source_id 必须全局唯一；保留第一个 manifest，重命名或移除重复项。",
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
                "source_id 必须全局唯一；保留第一个 manifest，重命名或移除重复项。",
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
                "安装该音源，或把 instrument_ref.source_id 改成已安装的音源。",
            ));
        };
        let Some(entry) = source.presets.get(preset) else {
            return Err(issue(
                "E_PRESET_NOT_FOUND",
                "",
                format!("preset '{preset}' not found in sound source '{source_id}'"),
                "换一个该音源包含的音色，或安装包含该音色的音源。",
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
                "该音源类型暂不可用；安装或启用对应 provider，或改用其他类型的音源。",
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
                    })
                    .collect();
                presets.sort_by(|a, b| a.id.cmp(&b.id));
                SoundSourceSummary {
                    id: id.clone(),
                    name: source.name.clone(),
                    source_type: source.source_type.clone(),
                    commercial_use: source.commercial_use.clone(),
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
fn read_directory_manifests(dir: &Path) -> (Vec<(String, Value)>, Vec<ValidationIssue>) {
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
                "确认音源目录存在且可读；目录不可读时其下的音源全部不可用。",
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
                    "确认音源目录可读；读取失败的条目会被跳过。",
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
                    "确认文件存在且为 UTF-8 文本；读失败的音源不会进入索引。",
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
                    "修复 JSON 语法；损坏的 manifest 不会进入索引。",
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
                "按 docs/contracts/sound-source.md §3 修复该 manifest；无效的音源不会进入索引。",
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
    source_type: String,
    license_name: String,
    commercial_use: String,
    presets: HashMap<String, IndexedPreset>,
}

#[derive(Debug, Clone)]
struct IndexedPreset {
    name: String,
    program: Option<u8>,
    bank: Option<u8>,
}

impl IndexedSource {
    /// Read a manifest that `validate_sound_source` already accepted.
    fn new(manifest: &Value) -> Self {
        let name = manifest
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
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
        let commercial_use = manifest
            .get("commercial_use")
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
                            },
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            name,
            source_type,
            license_name,
            commercial_use,
            presets,
        }
    }
}

/// Read an integral 0–255 field; JSON Schema `integer` also accepts `73.0`.
fn byte_field(value: &Value, key: &str) -> Option<u8> {
    let number = value.get(key)?.as_f64()?;
    (number.is_finite() && number.fract() == 0.0 && (0.0..=255.0).contains(&number))
        .then_some(number as u8)
}

/// One `W_INSTRUMENT_UNRESOLVED` per track whose `instrument_ref` cannot resolve (contract §5).
///
/// License restrictions never warn here: they block export, not loading.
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
            "安装该音源，或把 instrument_ref 改成已安装音源中的 preset；该轨会静音，工程仍可载入。",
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
                    "补上 license（name 必填，url/attribution 可选）与 commercial_use（allowed/not_allowed/unknown）；缺许可证的音源不可用。",
                )];
            }
            vec![issue(
                "E_FORMAT_UNSUPPORTED",
                field_path,
                format!("missing required field '{name}'"),
                "按 docs/contracts/sound-source.md §3 补上该必填字段。",
            )]
        }
        ValidationErrorKind::Enum { .. } if path == "/type" => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("unknown sound source type {value}"),
            "type 只接受 sf2、sfz、wav-folder、synth；其他格式需要对应 provider。",
        )],
        ValidationErrorKind::Enum { .. } => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("{value} is not an allowed value"),
            "检查该字段的取值范围（见 docs/contracts/sound-source.md §3）。",
        )],
        ValidationErrorKind::Not { .. } if path == "/path" => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            "path must be relative and must not contain '..' segments, backslashes or a drive letter",
            "使用相对于 manifest 目录的路径，例如 \"GM_Basic.sf2\" 或 \"samples/piano/\"。",
        )],
        ValidationErrorKind::AdditionalProperties { unexpected } => unexpected
            .iter()
            .map(|name| {
                issue(
                    "E_FORMAT_UNSUPPORTED",
                    child_path(&path, name),
                    format!("unknown field '{name}'"),
                    "删除该字段，或确认 manifest_version 是否支持它。",
                )
            })
            .collect(),
        _ => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            path,
            format!("{error}"),
            "按 docs/contracts/sound-source.md §3 检查字段名、类型、取值范围与必填项。",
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
                        "preset id 必须在 manifest 内唯一，工程通过它引用音色。",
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
                    "把 default_preset 改成 presets 中的某个 id，或删掉该字段。",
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
                        "把该声部的默认值改成 presets 中的某个 id，或删掉该条目。",
                    ));
                }
            }
        }
    }
}

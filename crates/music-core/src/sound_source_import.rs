//! Sound source library import/delete (contract `docs/contracts/sound-source.md` §10.2–§10.6).
//!
//! Import accepts a folder, a `.zip` archive or a single `.sf2`/`.sf3` file, auto-detects the
//! sound source type, generates the manifest and writes one `<folder>/` plus its root
//! manifest `<folder>.source.json`. All checks are read-only and complete before anything
//! is written; issues carry relative paths only (never absolute paths).

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Map, Value};
use zip::result::ZipError;
use zip::{CompressionMethod, ZipArchive};

use crate::sound_source::{
    is_valid_uri, issue, read_directory_manifests, validate_sound_source, BUILTIN_SOURCE_ID,
};
use crate::validation::ValidationIssue;

/// Version/file/byte counts used in import conflicts (contract §10.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceImportStats {
    pub version: String,
    pub file_count: u64,
    pub total_bytes: u64,
}

/// One existing target that collides with an incoming source (contract §10.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceImportConflict {
    pub name: String,
    pub folder: String,
    pub existing: SoundSourceImportStats,
    pub incoming: SoundSourceImportStats,
    /// New import relative to existing: `"newer" | "older" | "same" | "unknown"`.
    pub comparison: String,
}

/// Result of importing one input into the library (contract §10.4, §10.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceImportOutcome {
    pub ok: bool,
    pub imported: Vec<String>,
    pub conflicts: Vec<SoundSourceImportConflict>,
    pub issues: Vec<ValidationIssue>,
}

/// Result of deleting one managed source from the library (contract §10.5, §10.7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceDeleteOutcome {
    pub ok: bool,
    pub issues: Vec<ValidationIssue>,
}

type Issues = Vec<ValidationIssue>;

/// Import a folder, `.zip` or single `.sf2`/`.sf3` into the app-level sound source library.
///
/// Never panics on expected failures; errors are returned as `issues`.
pub fn import_sound_source(
    source_path: &Path,
    library_dir: &Path,
    overwrite: bool,
) -> SoundSourceImportOutcome {
    let input = match load_input(source_path) {
        Ok(input) => input,
        Err(issues) => return import_error(issues),
    };
    let unwrapped = single_wrapped_dir(&input.tree);
    let prefix = unwrapped.as_deref();
    let raw_sources = match detect_sources(&input, prefix, unwrapped.as_deref()) {
        Ok(sources) => sources,
        Err(issues) => return import_error(issues),
    };

    let mut used_folders = HashSet::new();
    let mut infos: Vec<SourceInfo> = raw_sources
        .into_iter()
        .map(|raw| {
            let display_name = sanitize_display_name(&raw.display_raw);
            let folder =
                unique_folder_name(&sanitize_folder_name(&display_name), &mut used_folders);
            SourceInfo {
                raw,
                display_name,
                folder,
            }
        })
        .collect();
    infos.sort_by(|a, b| a.folder.cmp(&b.folder));

    // Read-only library inspection: installed valid manifests drive id dedupe and
    // existing versions. Only I/O errors fail the import; invalid unrelated manifests
    // are ignored here, as in `app_sound_sources` indexing.
    let (manifests, manifest_issues) = read_directory_manifests(library_dir);
    let mut read_only_issues: Issues = manifest_issues
        .into_iter()
        .filter(|issue| issue.code == "E_LOAD_FAILED")
        .collect();
    let all_installed_ids = installed_ids(&manifests, None);
    let mut batch_ids: HashSet<String> = HashSet::new();
    let mut prepared: Vec<PreparedSource> = Vec::new();

    for info in infos {
        let manifest_file = format!("{}.source.json", info.folder);
        let folder_path = library_dir.join(&info.folder);
        let manifest_path = library_dir.join(&manifest_file);
        let target_folder_exists = match path_exists(&folder_path) {
            Ok(exists) => exists,
            Err(error) => {
                read_only_issues.push(issue(
                    "E_LOAD_FAILED",
                    info.folder.clone(),
                    format!(
                        "failed to inspect sound source library target '{}': {error}",
                        info.folder
                    ),
                    "Check that the sound source library directory is readable and writable, then retry; no files were imported.",
                ));
                continue;
            }
        };
        let target_manifest_exists = match path_exists(&manifest_path) {
            Ok(exists) => exists,
            Err(error) => {
                read_only_issues.push(issue(
                    "E_LOAD_FAILED",
                    manifest_file.clone(),
                    format!(
                        "failed to inspect sound source library target '{manifest_file}': {error}"
                    ),
                    "Check that the sound source library directory is readable and writable, then retry; no files were imported.",
                ));
                continue;
            }
        };
        let target_exists = target_folder_exists || target_manifest_exists;

        let version = version_from_display_name(&info.display_name)
            .unwrap_or_else(|| info.raw.latest_date.clone().unwrap_or_else(utc_today));

        let reused_id = if overwrite {
            manifests
                .iter()
                .find(|(name, _)| name == &manifest_file)
                .and_then(|(_, manifest)| manifest.get("id").and_then(Value::as_str))
                .filter(|id| *id != BUILTIN_SOURCE_ID)
                .filter(|id| {
                    !manifests.iter().any(|(name, manifest)| {
                        name != &manifest_file
                            && manifest.get("id").and_then(Value::as_str) == Some(*id)
                    })
                })
                .map(str::to_owned)
        } else {
            None
        };
        let id = if let Some(id) = reused_id {
            batch_ids.insert(id.clone());
            id
        } else {
            let mut used_ids = if overwrite {
                installed_ids(&manifests, Some(&manifest_file))
            } else {
                all_installed_ids.clone()
            };
            used_ids.extend(batch_ids.iter().cloned());
            let id = unique_name(&sanitize_id(&info.display_name), 64, &mut used_ids);
            batch_ids.insert(id.clone());
            id
        };

        let path_value = match info.raw.kind {
            SourceKind::Sf2 => format!(
                "{}/{}",
                info.folder,
                info.raw.sf2_basename.as_deref().unwrap_or_default()
            ),
            SourceKind::Sfz => match &info.raw.sfz_single_rel {
                Some(rel) => format!("{}/{}", info.folder, rel),
                None => info.folder.clone(),
            },
            SourceKind::WavFolder => info.folder.clone(),
        };
        let default_preset = info
            .raw
            .presets
            .first()
            .and_then(|preset| preset.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_owned();
        let manifest = {
            let mut manifest = json!({
                "manifest_version": "1.0",
                "id": id,
                "name": info.display_name,
                "version": version,
                "type": info.raw.kind.as_str(),
                "license": { "name": "Unknown" },
                "commercial_use": "unknown",
                "path": path_value,
                "presets": info.raw.presets,
                "default_preset": default_preset,
                "capabilities": { "polyphony": 64, "channels": 2 },
                "tags": [],
            });
            if let Some(group) = &info.raw.import_group {
                if let Some(object) = manifest.as_object_mut() {
                    object.insert("import_group".to_owned(), Value::String(group.clone()));
                }
            }
            manifest
        };
        let report = validate_sound_source(&manifest);
        if !report.valid {
            let detail = report
                .errors
                .first()
                .map(|error| error.message.clone())
                .unwrap_or_else(|| "invalid manifest".to_owned());
            read_only_issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                "",
                format!(
                    "generated manifest for sound source '{}' is invalid: {detail}",
                    info.display_name
                ),
                "This input's name or folder structure cannot produce a valid manifest; rename or reorganize it and retry.",
            ));
            continue;
        }

        let incoming = SoundSourceImportStats {
            version: version.clone(),
            file_count: info.raw.payload.files.len() as u64,
            total_bytes: info.raw.payload.files.iter().map(|file| file.size).sum(),
        };
        let existing = if !overwrite && target_exists {
            match existing_stats(library_dir, &info.folder, &manifest_file, &manifests) {
                Ok(stats) => Some(stats),
                Err(issue) => {
                    read_only_issues.push(issue);
                    None
                }
            }
        } else {
            None
        };

        prepared.push(PreparedSource {
            folder: info.folder,
            display_name: info.display_name,
            manifest,
            manifest_id: id,
            payload: info.raw.payload,
            incoming_version: version,
            incoming,
            target_folder_exists,
            target_manifest_exists,
            existing,
        });
    }

    if !read_only_issues.is_empty() {
        return import_error(read_only_issues);
    }

    if !overwrite {
        let mut conflicts = Vec::new();
        for source in &prepared {
            if source.target_folder_exists || source.target_manifest_exists {
                let existing = source.existing.clone().unwrap_or(SoundSourceImportStats {
                    version: String::new(),
                    file_count: 0,
                    total_bytes: 0,
                });
                let comparison =
                    compare_versions(&existing.version, &source.incoming_version).to_owned();
                conflicts.push(SoundSourceImportConflict {
                    name: source.display_name.clone(),
                    folder: source.folder.clone(),
                    existing,
                    incoming: source.incoming.clone(),
                    comparison,
                });
            }
        }
        if !conflicts.is_empty() {
            return SoundSourceImportOutcome {
                ok: false,
                imported: Vec::new(),
                conflicts,
                issues: Vec::new(),
            };
        }
    }

    commit_sources(library_dir, &prepared, overwrite)
}

/// Delete one managed source (`<folder>/` + `<folder>.source.json`) from the library.
///
/// The built-in `synth_8bit` is rejected before any directory access (contract §10.5).
/// Never creates the library directory and never panics on expected failures.
pub fn delete_sound_source(source_id: &str, library_dir: &Path) -> SoundSourceDeleteOutcome {
    if source_id == BUILTIN_SOURCE_ID {
        return delete_error(vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            format!("built-in sound source '{BUILTIN_SOURCE_ID}' cannot be deleted"),
            "The built-in sound source cannot be deleted; only sources imported into the library can be deleted.",
        )]);
    }

    let (manifests, manifest_issues) = read_directory_manifests(library_dir);
    let load_issues: Issues = manifest_issues
        .into_iter()
        .filter(|issue| issue.code == "E_LOAD_FAILED")
        .collect();
    if !load_issues.is_empty() {
        return delete_error(load_issues);
    }

    let Some((file_name, manifest)) = manifests
        .into_iter()
        .find(|(_, manifest)| manifest.get("id").and_then(Value::as_str) == Some(source_id))
    else {
        return delete_error(vec![issue(
            "E_SOURCE_NOT_FOUND",
            "",
            format!("sound source '{source_id}' is not installed in the sound source library"),
            "Check the source_id or refresh the sound source list and retry.",
        )]);
    };

    let Some(folder) = file_name.strip_suffix(".source.json") else {
        return delete_error(vec![unsupported_layout(
            &file_name,
            "manifest name is not <folder>.source.json",
        )]);
    };
    if !is_valid_folder_name(folder) {
        return delete_error(vec![unsupported_layout(
            &file_name,
            "target folder name is not a single directory name",
        )]);
    }
    let path_value = manifest
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if path_value != folder && !path_value.starts_with(&format!("{folder}/")) {
        return delete_error(vec![unsupported_layout(
            &file_name,
            format!("manifest path '{path_value}' is not inside target folder '{folder}'"),
        )]);
    }

    let manifest_path = library_dir.join(&file_name);
    match fs::symlink_metadata(&manifest_path) {
        Ok(metadata) if metadata.file_type().is_file() => {}
        Ok(_) => {
            return delete_error(vec![unsupported_layout(
                &file_name,
                "manifest is not a regular file (symbolic link or special file)",
            )]);
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return delete_error(vec![unsupported_layout(
                &file_name,
                "manifest no longer exists",
            )]);
        }
        Err(error) => {
            return delete_error(vec![issue(
                "E_LOAD_FAILED",
                file_name.clone(),
                format!("failed to inspect sound source manifest '{file_name}': {error}"),
                "Check that the sound source library directory is readable, then retry; no files were deleted.",
            )]);
        }
    }

    let folder_path = library_dir.join(folder);
    let folder_exists = match fs::symlink_metadata(&folder_path) {
        Ok(metadata) => {
            if !metadata.file_type().is_dir() {
                return delete_error(vec![unsupported_layout(
                    folder,
                    "target is not a regular directory (or is a symbolic link or special file)",
                )]);
            }
            true
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => {
            return delete_error(vec![issue(
                "E_LOAD_FAILED",
                folder.to_owned(),
                format!("failed to inspect sound source directory '{folder}': {error}"),
                "Check that the sound source library directory is readable, then retry; no files were deleted.",
            )]);
        }
    };

    if folder_exists {
        match fs::remove_dir_all(&folder_path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                return delete_error(vec![issue(
                    "E_LOAD_FAILED",
                    folder.to_owned(),
                    format!("failed to delete sound source directory '{folder}': {error}"),
                    "Check that the sound source directory is writable and retry; the manifest was kept so deletion can continue on retry.",
                )]);
            }
        }
    }
    match fs::remove_file(&manifest_path) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return delete_error(vec![issue(
                "E_LOAD_FAILED",
                file_name.clone(),
                format!("failed to delete sound source manifest '{file_name}': {error}"),
                "Check that the sound source library directory is writable and retry; the manifest can still be deleted after the folder is removed.",
            )]);
        }
    }

    SoundSourceDeleteOutcome {
        ok: true,
        issues: Vec::new(),
    }
}

/// Result of updating one managed source's top-level `tags` (contract §10.7 v1.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceTagsUpdate {
    pub ok: bool,
    pub tags: Vec<String>,
    pub issues: Vec<ValidationIssue>,
}

/// Normalize top-level sound source tags (contract §3, §10.7).
///
/// Pure validation with no I/O: more than 10 raw entries is rejected before dedupe;
/// each entry is trimmed and must be 1–40 Unicode characters; entries are deduplicated
/// case-insensitively (Unicode lowercase) keeping the first trimmed spelling.
pub fn normalize_sound_source_tags(raw: &[String]) -> Result<Vec<String>, ValidationIssue> {
    if raw.len() > 10 {
        return Err(issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            format!("too many tags: {} (at most 10 allowed)", raw.len()),
            "Provide at most 10 tags; tags are not truncated.",
        ));
    }
    let mut normalized = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (index, raw_tag) in raw.iter().enumerate() {
        let trimmed = raw_tag.trim();
        let length = trimmed.chars().count();
        if trimmed.is_empty() || length > 40 {
            return Err(issue(
                "E_FORMAT_UNSUPPORTED",
                "",
                format!("tag at index {index} must be 1-40 characters after trimming"),
                "Trim each tag and keep it between 1 and 40 Unicode characters.",
            ));
        }
        if seen.insert(trimmed.to_lowercase()) {
            normalized.push(trimmed.to_owned());
        }
    }
    Ok(normalized)
}

/// Update the top-level `tags` of one managed library source (contract §10.7 v1.3).
///
/// Built-ins are rejected before any directory access; tag input is validated before
/// reading the library; only managed layout sources are rewritten, atomically, with all
/// other manifest fields preserved. Never panics on expected failures.
pub fn update_sound_source_tags(
    source_id: &str,
    tags: &[String],
    library_dir: &Path,
) -> SoundSourceTagsUpdate {
    if source_id == BUILTIN_SOURCE_ID {
        return tags_update_error(vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            format!("built-in sound source '{BUILTIN_SOURCE_ID}' tags cannot be modified"),
            "The built-in sound source is read-only; its tags cannot be edited.",
        )]);
    }
    let normalized = match normalize_sound_source_tags(tags) {
        Ok(tags) => tags,
        Err(issue) => return tags_update_error(vec![issue]),
    };
    let written = normalized.clone();
    let result = rewrite_managed_manifest(library_dir, source_id, "tags", move |object, _| {
        object.insert(
            "tags".to_owned(),
            Value::Array(written.into_iter().map(Value::String).collect()),
        );
        Ok(())
    });
    match result {
        Ok(()) => SoundSourceTagsUpdate {
            ok: true,
            tags: normalized,
            issues: Vec::new(),
        },
        Err(issues) => tags_update_error(issues),
    }
}

/// Result of updating one single preset's `tags` (contract §10.7 v1.6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourcePresetTagsUpdate {
    pub ok: bool,
    pub preset_id: String,
    pub tags: Vec<String>,
    pub issues: Vec<ValidationIssue>,
}

/// Update `tags` of one preset of one managed library source (contract §10.7 v1.6).
///
/// Built-ins are rejected before any directory access; tag input is validated before
/// reading the library; only managed layout sources are rewritten, atomically, with the
/// target preset's other fields and every untouched manifest field preserved. Never
/// panics on expected failures.
pub fn update_sound_source_preset_tags(
    source_id: &str,
    preset_id: &str,
    tags: &[String],
    library_dir: &Path,
) -> SoundSourcePresetTagsUpdate {
    if source_id == BUILTIN_SOURCE_ID {
        return preset_tags_update_error(
            preset_id,
            vec![issue(
                "E_FORMAT_UNSUPPORTED",
                "",
                format!(
                    "built-in sound source '{BUILTIN_SOURCE_ID}' preset tags cannot be modified"
                ),
                "The built-in sound source is read-only; its preset tags cannot be edited.",
            )],
        );
    }
    let normalized = match normalize_sound_source_tags(tags) {
        Ok(tags) => tags,
        Err(issue) => return preset_tags_update_error(preset_id, vec![issue]),
    };
    let written = normalized.clone();
    let result = rewrite_managed_manifest(
        library_dir,
        source_id,
        "preset tags",
        move |object, file_name| {
            let preset = object
                .get_mut("presets")
                .and_then(Value::as_array_mut)
                .and_then(|presets| {
                    presets
                        .iter_mut()
                        .find(|preset| preset.get("id").and_then(Value::as_str) == Some(preset_id))
                });
            let Some(preset) = preset else {
                return Err(vec![issue(
                    "E_PRESET_NOT_FOUND",
                    file_name.to_owned(),
                    format!("preset '{preset_id}' not found in sound source '{source_id}'"),
                    "Check the preset id or refresh the sound source list and retry.",
                )]);
            };
            let Some(preset_object) = preset.as_object_mut() else {
                return Err(vec![issue(
                    "E_LOAD_FAILED",
                    file_name.to_owned(),
                    format!("sound source manifest '{file_name}' has an invalid preset entry"),
                    "The manifest could not be safely updated; no changes were written.",
                )]);
            };
            preset_object.insert(
                "tags".to_owned(),
                Value::Array(written.into_iter().map(Value::String).collect()),
            );
            Ok(())
        },
    );
    match result {
        Ok(()) => SoundSourcePresetTagsUpdate {
            ok: true,
            preset_id: preset_id.to_owned(),
            tags: normalized,
            issues: Vec::new(),
        },
        Err(issues) => preset_tags_update_error(preset_id, issues),
    }
}

/// Re-read one managed source's manifest, apply `mutate`, validate and write it atomically.
///
/// Shared by `update_sound_source_tags`, `update_sound_source_preset_tags` and
/// `update_sound_source_license` (contract §10.7): finds the first valid manifest by file
/// name, enforces the managed layout, preserves every untouched field and leaves the
/// original file unchanged on any failure.
fn rewrite_managed_manifest(
    library_dir: &Path,
    source_id: &str,
    action: &str,
    mutate: impl FnOnce(&mut Map<String, Value>, &str) -> Result<(), Issues>,
) -> Result<(), Issues> {
    let (manifests, manifest_issues) = read_directory_manifests(library_dir);
    let load_issues: Issues = manifest_issues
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

    let Some((file_name, manifest)) = manifests
        .into_iter()
        .find(|(_, manifest)| manifest.get("id").and_then(Value::as_str) == Some(source_id))
    else {
        return Err(vec![issue(
            "E_SOURCE_NOT_FOUND",
            "",
            format!("sound source '{source_id}' is not installed in the sound source library"),
            "Check the source id or refresh the sound source list and retry.",
        )]);
    };

    let Some(folder) = file_name.strip_suffix(".source.json") else {
        return Err(vec![update_layout_issue(
            action,
            &file_name,
            "manifest name is not <folder>.source.json",
        )]);
    };
    if !is_valid_folder_name(folder) {
        return Err(vec![update_layout_issue(
            action,
            &file_name,
            "target folder name is not a single directory name",
        )]);
    }
    let path_value = manifest
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if path_value != folder && !path_value.starts_with(&format!("{folder}/")) {
        return Err(vec![update_layout_issue(
            action,
            &file_name,
            format!("manifest path '{path_value}' is not inside target folder '{folder}'"),
        )]);
    }

    let manifest_path = library_dir.join(&file_name);
    match fs::symlink_metadata(&manifest_path) {
        Ok(metadata) if metadata.file_type().is_file() => {}
        Ok(_) => {
            return Err(vec![update_layout_issue(
                action,
                &file_name,
                "manifest is not a regular file (symbolic link or special file)",
            )]);
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(vec![update_layout_issue(
                action,
                &file_name,
                "manifest no longer exists",
            )]);
        }
        Err(error) => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                file_name.clone(),
                format!(
                    "failed to inspect sound source manifest '{file_name}': {}",
                    io_error_kind(&error)
                ),
                "Check that the sound source library is readable and retry.",
            )]);
        }
    }
    match fs::symlink_metadata(library_dir.join(folder)) {
        Ok(metadata) if metadata.file_type().is_dir() => {}
        Ok(_) => {
            return Err(vec![update_layout_issue(
                action,
                &file_name,
                "target folder is not a regular directory (or is a symbolic link or special file)",
            )]);
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                folder.to_owned(),
                format!(
                    "failed to inspect sound source directory '{folder}': {}",
                    io_error_kind(&error)
                ),
                "Check that the sound source library is readable and retry.",
            )]);
        }
    }

    let text = match fs::read_to_string(&manifest_path) {
        Ok(text) => text,
        Err(error) => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                file_name.clone(),
                format!(
                    "failed to read sound source manifest '{file_name}': {}",
                    io_error_kind(&error)
                ),
                "Check that the sound source library is readable and retry; no changes were written.",
            )]);
        }
    };
    let mut value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(error) => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                file_name.clone(),
                format!("sound source manifest '{file_name}' is no longer valid JSON: {error}"),
                "The manifest changed during the update; no changes were written.",
            )]);
        }
    };
    let Some(object) = value.as_object_mut() else {
        return Err(vec![issue(
            "E_LOAD_FAILED",
            file_name.clone(),
            format!("sound source manifest '{file_name}' is no longer a JSON object"),
            "The manifest changed during the update; no changes were written.",
        )]);
    };
    mutate(object, &file_name)?;

    let report = validate_sound_source(&value);
    if !report.valid {
        let detail = report
            .errors
            .first()
            .map(|error| error.message.clone())
            .unwrap_or_else(|| "invalid manifest".to_owned());
        return Err(vec![issue(
            "E_LOAD_FAILED",
            file_name.clone(),
            format!("updated manifest '{file_name}' is invalid: {detail}"),
            "The manifest could not be safely updated; no changes were written.",
        )]);
    }
    let serialized = match serde_json::to_string_pretty(&value) {
        Ok(text) => text,
        Err(error) => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                file_name.clone(),
                format!("failed to serialize sound source manifest '{file_name}': {error}"),
                "The manifest could not be safely updated; no changes were written.",
            )]);
        }
    };
    if let Err(error) = crate::save::write_atomically(&manifest_path, &serialized) {
        return Err(vec![issue(
            "E_LOAD_FAILED",
            file_name.clone(),
            format!(
                "failed to write sound source manifest '{file_name}': {}",
                io_error_kind(&error)
            ),
            "Check that the sound source library is writable and retry; the original manifest was left unchanged.",
        )]);
    }
    Ok(())
}

/// Normalized license fields ready to be written into a manifest (contract §10.7 v1.4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoundSourceLicenseInput {
    pub name: String,
    pub url: Option<String>,
    pub attribution: Option<String>,
    pub commercial_use: String,
}

/// Result of updating one managed source's license metadata (contract §10.7 v1.4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoundSourceLicenseUpdate {
    pub ok: bool,
    pub license_name: String,
    pub license_url: String,
    pub license_attribution: String,
    pub commercial_use: String,
    pub issues: Vec<ValidationIssue>,
}

/// In-memory validation for `update_sound_source_license` (contract §10.7 v1.4).
///
/// Rejects the built-in `synth_8bit` first, then validates the four inputs without I/O.
/// The URL check reuses the same `format: uri` validator as the embedded manifest schema.
pub fn validate_sound_source_license_request(
    source_id: &str,
    license_name: &str,
    license_url: &str,
    license_attribution: &str,
    commercial_use: &str,
) -> Result<SoundSourceLicenseInput, ValidationIssue> {
    if source_id == BUILTIN_SOURCE_ID {
        return Err(issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            format!("built-in sound source '{BUILTIN_SOURCE_ID}' license cannot be modified"),
            "The built-in sound source is read-only; its license cannot be edited.",
        ));
    }
    let name = license_name.trim();
    let name_length = name.chars().count();
    if name_length == 0 || name_length > 200 {
        return Err(issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            "license name must be 1-200 characters after trimming",
            "Provide a non-empty license name of at most 200 characters.",
        ));
    }
    let url = license_url.trim();
    if !url.is_empty() && !is_valid_uri(url) {
        return Err(issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            "license url must be a valid URI",
            "Use a full URI such as https://example.com/license, or leave the field empty.",
        ));
    }
    let attribution = license_attribution.trim();
    if !matches!(commercial_use, "allowed" | "not_allowed" | "unknown") {
        return Err(issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            "commercial_use must be 'allowed', 'not_allowed' or 'unknown'",
            "Set commercial_use to allowed, not_allowed or unknown.",
        ));
    }
    Ok(SoundSourceLicenseInput {
        name: name.to_owned(),
        url: (!url.is_empty()).then(|| url.to_owned()),
        attribution: (!attribution.is_empty()).then(|| attribution.to_owned()),
        commercial_use: commercial_use.to_owned(),
    })
}

/// Update the `license` and `commercial_use` of one managed library source (contract §10.7 v1.4).
///
/// Built-ins are rejected before any directory access; input is validated before reading
/// the library; only managed layout sources are rewritten, atomically, with all other
/// manifest fields preserved. Never panics on expected failures.
pub fn update_sound_source_license(
    source_id: &str,
    license_name: &str,
    license_url: &str,
    license_attribution: &str,
    commercial_use: &str,
    library_dir: &Path,
) -> SoundSourceLicenseUpdate {
    let normalized = match validate_sound_source_license_request(
        source_id,
        license_name,
        license_url,
        license_attribution,
        commercial_use,
    ) {
        Ok(normalized) => normalized,
        Err(issue) => return license_update_error(vec![issue]),
    };
    let written_name = normalized.name.clone();
    let written_url = normalized.url.clone();
    let written_attribution = normalized.attribution.clone();
    let written_commercial_use = normalized.commercial_use.clone();
    let result = rewrite_managed_manifest(library_dir, source_id, "license", move |object, _| {
        let mut license = Map::new();
        license.insert("name".to_owned(), Value::String(normalized.name));
        if let Some(url) = normalized.url {
            license.insert("url".to_owned(), Value::String(url));
        }
        if let Some(attribution) = normalized.attribution {
            license.insert("attribution".to_owned(), Value::String(attribution));
        }
        object.insert("license".to_owned(), Value::Object(license));
        object.insert(
            "commercial_use".to_owned(),
            Value::String(normalized.commercial_use),
        );
        Ok(())
    });
    match result {
        Ok(()) => SoundSourceLicenseUpdate {
            ok: true,
            license_name: written_name,
            license_url: written_url.unwrap_or_default(),
            license_attribution: written_attribution.unwrap_or_default(),
            commercial_use: written_commercial_use,
            issues: Vec::new(),
        },
        Err(issues) => license_update_error(issues),
    }
}

fn license_update_error(mut issues: Issues) -> SoundSourceLicenseUpdate {
    issues.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.message.cmp(&b.message)));
    SoundSourceLicenseUpdate {
        ok: false,
        license_name: String::new(),
        license_url: String::new(),
        license_attribution: String::new(),
        commercial_use: String::new(),
        issues,
    }
}

fn io_error_kind(error: &io::Error) -> String {
    format!("{:?}", error.kind())
}

fn tags_update_error(mut issues: Issues) -> SoundSourceTagsUpdate {
    issues.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.message.cmp(&b.message)));
    SoundSourceTagsUpdate {
        ok: false,
        tags: Vec::new(),
        issues,
    }
}

fn preset_tags_update_error(preset_id: &str, mut issues: Issues) -> SoundSourcePresetTagsUpdate {
    issues.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.message.cmp(&b.message)));
    SoundSourcePresetTagsUpdate {
        ok: false,
        preset_id: preset_id.to_owned(),
        tags: Vec::new(),
        issues,
    }
}

fn update_layout_issue(action: &str, path: &str, reason: impl Into<String>) -> ValidationIssue {
    issue(
        "E_FORMAT_UNSUPPORTED",
        path.to_owned(),
        format!(
            "cannot update sound source {action}: {}",
            reason.into()
        ),
        "Only managed library sources (<folder>/ plus <folder>.source.json) can be updated; fix the layout manually.",
    )
}

fn delete_error(mut issues: Issues) -> SoundSourceDeleteOutcome {
    issues.sort_by(|a, b| a.path.cmp(&b.path));
    SoundSourceDeleteOutcome { ok: false, issues }
}

fn unsupported_layout(path: &str, reason: impl Into<String>) -> ValidationIssue {
    issue(
        "E_FORMAT_UNSUPPORTED",
        path.to_owned(),
        format!("cannot delete sound source: {}", reason.into()),
        "This manifest is not in the managed layout (<folder>/ paired with <folder>.source.json at the library root); clean it up manually.",
    )
}

pub(crate) fn is_valid_folder_name(folder: &str) -> bool {
    !folder.is_empty()
        && folder != "."
        && folder != ".."
        && !folder.contains('/')
        && !folder.contains('\\')
        && !folder.contains('\0')
}

fn import_error(mut issues: Issues) -> SoundSourceImportOutcome {
    issues.sort_by(|a, b| a.path.cmp(&b.path));
    SoundSourceImportOutcome {
        ok: false,
        imported: Vec::new(),
        conflicts: Vec::new(),
        issues,
    }
}

fn path_exists(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

fn installed_ids(manifests: &[(String, Value)], exclude: Option<&str>) -> HashSet<String> {
    let mut ids = HashSet::new();
    ids.insert(BUILTIN_SOURCE_ID.to_owned());
    for (name, manifest) in manifests {
        if exclude == Some(name.as_str()) {
            continue;
        }
        if let Some(id) = manifest.get("id").and_then(Value::as_str) {
            ids.insert(id.to_owned());
        }
    }
    ids
}

fn existing_stats(
    library_dir: &Path,
    folder: &str,
    manifest_file: &str,
    manifests: &[(String, Value)],
) -> Result<SoundSourceImportStats, ValidationIssue> {
    let version = manifests
        .iter()
        .find(|(name, _)| name == manifest_file)
        .and_then(|(_, manifest)| manifest.get("version").and_then(Value::as_str))
        .unwrap_or_default()
        .to_owned();
    let (file_count, total_bytes) = count_regular_files(&library_dir.join(folder), folder)?;
    Ok(SoundSourceImportStats {
        version,
        file_count,
        total_bytes,
    })
}

fn count_regular_files(path: &Path, rel: &str) -> Result<(u64, u64), ValidationIssue> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok((0, 0)),
        Err(error) => {
            return Err(issue(
                "E_LOAD_FAILED",
                rel.to_owned(),
                format!("failed to inspect existing sound source '{rel}': {error}"),
                "Check that the sound source library directory is readable, then retry; no files were imported.",
            ));
        }
    };
    if !metadata.file_type().is_dir() {
        return Ok((0, 0));
    }
    let mut count = 0;
    let mut bytes = 0;
    walk_count(path, rel, &mut count, &mut bytes)?;
    Ok((count, bytes))
}

fn walk_count(
    dir: &Path,
    rel_dir: &str,
    count: &mut u64,
    bytes: &mut u64,
) -> Result<(), ValidationIssue> {
    let entries = fs::read_dir(dir).map_err(|error| {
        issue(
            "E_LOAD_FAILED",
            rel_dir.to_owned(),
            format!("failed to read existing sound source directory '{rel_dir}': {error}"),
            "Check that the sound source library directory is readable, then retry; no files were imported.",
        )
    })?;
    for entry in entries {
        let entry = entry.map_err(|error| {
            issue(
                "E_LOAD_FAILED",
                rel_dir.to_owned(),
                format!("failed to read existing sound source directory '{rel_dir}': {error}"),
                "Check that the sound source library directory is readable, then retry; no files were imported.",
            )
        })?;
        let file_type = entry.file_type().map_err(|error| {
            issue(
                "E_LOAD_FAILED",
                rel_dir.to_owned(),
                format!("failed to inspect existing sound source entry: {error}"),
                "Check that the sound source library directory is readable, then retry; no files were imported.",
            )
        })?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = if rel_dir.is_empty() {
            name
        } else {
            format!("{rel_dir}/{name}")
        };
        if file_type.is_dir() {
            walk_count(&entry.path(), &rel, count, bytes)?;
        } else if file_type.is_file() {
            let metadata = entry.metadata().map_err(|error| {
                issue(
                    "E_LOAD_FAILED",
                    rel.clone(),
                    format!("failed to inspect existing sound source file '{rel}': {error}"),
                    "Check that the sound source library directory is readable, then retry; no files were imported.",
                )
            })?;
            *count += 1;
            *bytes += metadata.len();
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Input loading and walking
// ---------------------------------------------------------------------------

enum InputKind {
    Zip { stem: String },
    Folder { name: String },
    SingleSf2,
}

struct TreeFile {
    rel: String,
    abs: PathBuf,
    size: u64,
    date: Option<String>,
}

struct Tree {
    dirs: Vec<String>,
    files: Vec<TreeFile>,
}

struct InputData {
    kind: InputKind,
    tree: Tree,
    _temp_dir: Option<tempfile::TempDir>,
}

fn load_input(source_path: &Path) -> Result<InputData, Issues> {
    if source_path.as_os_str().is_empty() {
        return Err(vec![issue(
            "E_LOAD_FAILED",
            "",
            "sound source path is empty",
            "Choose a sound source folder, a .zip archive or a .sf2/.sf3 file and retry.",
        )]);
    }
    let metadata = match fs::symlink_metadata(source_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                "",
                "selected sound source path does not exist",
                "Check that the selected folder or file exists and is readable, then retry.",
            )]);
        }
        Err(error) => {
            return Err(vec![issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to inspect the selected sound source path: {error}"),
                "Check that the selected folder or file exists and is readable, then retry.",
            )]);
        }
    };
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        return Err(vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            "selected sound source path is a symbolic link",
            "Choose a real folder or file, not a symbolic link.",
        )]);
    }
    if file_type.is_dir() {
        let tree = scan_folder(source_path)?;
        let name = source_path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| "source".to_owned());
        return Ok(InputData {
            kind: InputKind::Folder { name },
            tree,
            _temp_dir: None,
        });
    }
    if file_type.is_file() {
        let Some(file_name) = source_path.file_name().and_then(|name| name.to_str()) else {
            return Err(vec![issue(
                "E_FORMAT_UNSUPPORTED",
                "",
                "selected file name is not valid UTF-8",
                "Rename the file to valid UTF-8 and retry.",
            )]);
        };
        let file_name = file_name.to_owned();
        let extension = source_path
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default();
        if extension.eq_ignore_ascii_case("zip") {
            let stem = source_path
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
                .unwrap_or_else(|| "source".to_owned());
            let (temp_dir, tree) = extract_zip(source_path, &file_name)?;
            return Ok(InputData {
                kind: InputKind::Zip { stem },
                tree,
                _temp_dir: Some(temp_dir),
            });
        }
        if extension.eq_ignore_ascii_case("sf2") || extension.eq_ignore_ascii_case("sf3") {
            let date = metadata.modified().ok().and_then(system_time_utc_date);
            let tree = Tree {
                dirs: Vec::new(),
                files: vec![TreeFile {
                    rel: file_name,
                    abs: source_path.to_path_buf(),
                    size: metadata.len(),
                    date,
                }],
            };
            return Ok(InputData {
                kind: InputKind::SingleSf2,
                tree,
                _temp_dir: None,
            });
        }
        return Err(vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            format!(
                "unsupported sound source file type '{file_name}'; expected .zip, .sf2 or .sf3"
            ),
            "Choose a .zip archive, a single .sf2/.sf3 file, or a folder containing .sf2/.sf3/.sfz/.wav files.",
        )]);
    }
    Err(vec![issue(
        "E_FORMAT_UNSUPPORTED",
        "",
        "selected sound source path is not a regular file or directory",
        "Choose a real folder or regular file, not a special file.",
    )])
}

fn join_rel(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_owned()
    } else {
        format!("{parent}/{name}")
    }
}

fn is_ignored_entry_name(name: &str) -> bool {
    name.eq_ignore_ascii_case("__MACOSX")
        || name.eq_ignore_ascii_case(".DS_Store")
        || name.starts_with("._")
        || name.eq_ignore_ascii_case("Thumbs.db")
        || name.eq_ignore_ascii_case("desktop.ini")
}

fn is_ignored_relative_path(path: &str) -> bool {
    path.split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .any(is_ignored_entry_name)
}

fn scan_folder(root: &Path) -> Result<Tree, Issues> {
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    let mut issues = Vec::new();
    walk_folder(root, "", &mut dirs, &mut files, &mut issues);
    if !issues.is_empty() {
        issues.sort_by(|a, b| a.path.cmp(&b.path));
        return Err(issues);
    }
    dirs.sort();
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(Tree { dirs, files })
}

fn walk_folder(
    dir: &Path,
    rel_dir: &str,
    dirs: &mut Vec<String>,
    files: &mut Vec<TreeFile>,
    issues: &mut Issues,
) {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            issues.push(issue(
                "E_LOAD_FAILED",
                rel_dir.to_owned(),
                if rel_dir.is_empty() {
                    format!("failed to read the sound source folder: {error}")
                } else {
                    format!("failed to read sound source folder '{rel_dir}': {error}")
                },
                "Check that the selected folder exists, is a directory and is readable, then retry.",
            ));
            return;
        }
    };
    let mut children = Vec::new();
    for entry in entries {
        match entry {
            Ok(entry) => children.push(entry),
            Err(error) => issues.push(issue(
                "E_LOAD_FAILED",
                rel_dir.to_owned(),
                format!("failed to read a sound source folder entry: {error}"),
                "Check that the selected folder is readable and retry.",
            )),
        }
    }
    children.sort_by_key(|entry| entry.file_name());
    for child in children {
        let name_os = child.file_name();
        let Some(name) = name_os.to_str() else {
            let lossy = name_os.to_string_lossy().into_owned();
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                join_rel(rel_dir, &lossy),
                "sound source entry name is not valid UTF-8",
                "Rename the entry to a valid UTF-8 file or directory name and retry.",
            ));
            continue;
        };
        if is_ignored_entry_name(name) {
            continue;
        }
        let rel = join_rel(rel_dir, name);
        let file_type = match child.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    rel.clone(),
                    format!("failed to inspect sound source entry '{rel}': {error}"),
                    "Check that the selected folder is readable and retry.",
                ));
                continue;
            }
        };
        if file_type.is_symlink() {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                rel.clone(),
                format!("sound source entry '{rel}' is a symbolic link"),
                "Remove the symbolic link, add a real file or directory, and retry.",
            ));
            continue;
        }
        if file_type.is_dir() {
            dirs.push(rel.clone());
            walk_folder(&child.path(), &rel, dirs, files, issues);
        } else if file_type.is_file() {
            let metadata = match child.metadata() {
                Ok(metadata) => metadata,
                Err(error) => {
                    issues.push(issue(
                        "E_LOAD_FAILED",
                        rel.clone(),
                        format!("failed to inspect sound source file '{rel}': {error}"),
                        "Check that the selected folder is readable and retry.",
                    ));
                    continue;
                }
            };
            let date = metadata.modified().ok().and_then(system_time_utc_date);
            files.push(TreeFile {
                rel,
                abs: child.path(),
                size: metadata.len(),
                date,
            });
        } else {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                rel.clone(),
                format!("sound source entry '{rel}' is not a regular file or directory"),
                "Keep only regular files and directories and retry.",
            ));
        }
    }
}

// ---------------------------------------------------------------------------
// Zip extraction (zip-slip and special-entry protection, contract §10.2)
// ---------------------------------------------------------------------------

struct ZipEntryPlan {
    index: usize,
    rel: String,
    is_dir: bool,
    date: Option<String>,
}

fn extract_zip(source_path: &Path, file_name: &str) -> Result<(tempfile::TempDir, Tree), Issues> {
    let file = File::open(source_path).map_err(|error| {
        vec![issue(
            "E_LOAD_FAILED",
            "",
            format!("failed to open zip archive '{file_name}': {error}"),
            "Check that the archive exists and is readable, then retry.",
        )]
    })?;
    let mut archive = ZipArchive::new(file).map_err(|error| match error {
        ZipError::Io(error) => vec![issue(
            "E_LOAD_FAILED",
            "",
            format!("failed to read zip archive '{file_name}': {error}"),
            "Check that the archive is readable and retry.",
        )],
        _ => vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            format!("'{file_name}' is not a valid zip archive"),
            "Make sure the selected file is a standard .zip archive; damaged or incomplete archives are not supported.",
        )],
    })?;
    if archive.has_duplicate_names() {
        return Err(vec![issue(
            "E_FORMAT_UNSUPPORTED",
            "",
            "zip archive contains duplicate entry names",
            "Repack the archive with a unique name for every entry.",
        )]);
    }
    let temp_dir = tempfile::tempdir().map_err(|error| {
        vec![issue(
            "E_LOAD_FAILED",
            "",
            format!("failed to create a temporary directory: {error}"),
            "Check that the system temporary directory is writable and retry.",
        )]
    })?;

    let mut plans = Vec::new();
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    for index in 0..archive.len() {
        let entry = match archive.by_index_data(index) {
            Ok(entry) => entry,
            Err(ZipError::Io(error)) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    "",
                    format!("failed to read zip entry: {error}"),
                    "Check that the archive is readable and complete, then retry.",
                ));
                continue;
            }
            Err(_) => {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    "",
                    "zip archive has an invalid entry",
                    "Recreate the archive and retry.",
                ));
                continue;
            }
        };
        let raw_name = entry.name_raw();
        let Some(raw_str) = std::str::from_utf8(raw_name).ok() else {
            let lossy = String::from_utf8_lossy(raw_name).replace('\\', "/");
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                issue_path_from_entry(&lossy),
                "zip entry name is not valid UTF-8",
                "Repack the archive with UTF-8 file names and retry.",
            ));
            continue;
        };
        if is_ignored_relative_path(&raw_str.replace('\\', "/")) {
            continue;
        }
        let (rel, is_dir_by_name) = match normalize_zip_name(raw_str) {
            Ok(value) => value,
            Err(reason) => {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    issue_path_from_entry(raw_str),
                    format!(
                        "unsafe zip entry name '{}': {reason}",
                        issue_path_from_entry(raw_str)
                    ),
                    "Repack the archive so every entry name is a safe relative path (no absolute paths, drive letters or '..' segments).",
                ));
                continue;
            }
        };
        let issue_path = rel.clone();
        if entry.encrypted() {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                issue_path,
                "encrypted zip entries are not supported",
                "Decrypt the archive, repack it as a password-free .zip, and import it again.",
            ));
            continue;
        }
        if entry.is_symlink() {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                issue_path,
                "zip archive contains a symbolic link entry",
                "Remove symbolic links from the archive and repack it.",
            ));
            continue;
        }
        let mut is_dir = is_dir_by_name;
        if let Some(mode) = entry.unix_mode() {
            let kind = mode & 0o170_000;
            if kind != 0 && kind != 0o100_000 && kind != 0o040_000 {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    issue_path,
                    "zip archive contains a special file entry",
                    "Remove special files such as devices, FIFOs or sockets from the archive and repack it.",
                ));
                continue;
            }
            if kind == 0o040_000 {
                is_dir = true;
            }
        }
        match entry.compression() {
            CompressionMethod::Stored | CompressionMethod::Deflated => {}
            _ => {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    issue_path,
                    "zip entry uses an unsupported compression method",
                    "Repack the archive using standard deflate or stored compression and retry.",
                ));
                continue;
            }
        }
        if !seen.insert(rel.to_lowercase()) {
            issues.push(issue(
                "E_FORMAT_UNSUPPORTED",
                issue_path,
                "zip archive contains duplicate entries after path normalization",
                "Repack the archive so entry names stay unique after normalization (case-insensitive).",
            ));
            continue;
        }
        plans.push(ZipEntryPlan {
            index,
            rel,
            is_dir,
            date: entry.last_modified().and_then(zip_datetime_date),
        });
    }
    if !issues.is_empty() {
        issues.sort_by(|a, b| a.path.cmp(&b.path));
        return Err(issues);
    }

    let entry_kinds: HashMap<String, bool> = plans
        .iter()
        .map(|plan| (plan.rel.to_lowercase(), plan.is_dir))
        .collect();
    for plan in &plans {
        for ancestor in ancestors(&plan.rel) {
            if let Some(is_dir) = entry_kinds.get(&ancestor.to_lowercase()) {
                if !is_dir {
                    issues.push(issue(
                        "E_FORMAT_UNSUPPORTED",
                        plan.rel.clone(),
                        format!(
                            "zip archive contains both a file and a nested path named '{ancestor}'"
                        ),
                        "Repack the archive so no file and directory share a name.",
                    ));
                    break;
                }
            }
        }
    }
    if !issues.is_empty() {
        issues.sort_by(|a, b| a.path.cmp(&b.path));
        return Err(issues);
    }

    let mut dirs = HashSet::new();
    let mut files = Vec::new();
    for plan in plans {
        for ancestor in ancestors(&plan.rel) {
            dirs.insert(ancestor);
        }
        if plan.is_dir {
            dirs.insert(plan.rel.clone());
        }
        let dest = rel_to_path(temp_dir.path(), &plan.rel);
        if plan.is_dir {
            if let Err(error) = fs::create_dir_all(&dest) {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    plan.rel.clone(),
                    format!("failed to extract zip directory '{}': {error}", plan.rel),
                    "Check that the system temporary directory is writable and has free space, then retry.",
                ));
            }
            continue;
        }
        if let Some(parent) = dest.parent() {
            if let Err(error) = fs::create_dir_all(parent) {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    plan.rel.clone(),
                    format!(
                        "failed to create directory for zip entry '{}': {error}",
                        plan.rel
                    ),
                    "Check that the system temporary directory is writable and has free space, then retry.",
                ));
                continue;
            }
        }
        let mut output = match File::create(&dest) {
            Ok(output) => output,
            Err(error) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    plan.rel.clone(),
                    format!("failed to extract zip entry '{}': {error}", plan.rel),
                    "Check that the system temporary directory is writable and has free space, then retry.",
                ));
                continue;
            }
        };
        let mut entry = match archive.by_index(plan.index) {
            Ok(entry) => entry,
            Err(ZipError::Io(error)) => {
                issues.push(issue(
                    "E_LOAD_FAILED",
                    plan.rel.clone(),
                    format!("failed to read zip entry '{}': {error}", plan.rel),
                    "Check that the archive is readable and complete, then retry.",
                ));
                continue;
            }
            Err(_) => {
                issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    plan.rel.clone(),
                    format!("zip entry '{}' is invalid or corrupted", plan.rel),
                    "Recreate the archive and retry.",
                ));
                continue;
            }
        };
        let mut buffer = [0u8; 64 * 1024];
        let mut written: u64 = 0;
        let mut failed = None;
        loop {
            match entry.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if let Err(error) = output.write_all(&buffer[..read]) {
                        failed = Some((
                            "E_LOAD_FAILED",
                            format!("failed to extract zip entry '{}': {error}", plan.rel),
                        ));
                        break;
                    }
                    written += read as u64;
                }
                Err(error) => {
                    let corrupt = matches!(
                        error.kind(),
                        io::ErrorKind::InvalidData
                            | io::ErrorKind::InvalidInput
                            | io::ErrorKind::UnexpectedEof
                    );
                    failed = Some(if corrupt {
                        (
                            "E_FORMAT_UNSUPPORTED",
                            format!("zip entry '{}' is corrupted: {error}", plan.rel),
                        )
                    } else {
                        (
                            "E_LOAD_FAILED",
                            format!("failed to read zip entry '{}': {error}", plan.rel),
                        )
                    });
                    break;
                }
            }
        }
        if let Some((code, message)) = failed {
            issues.push(issue(
                code,
                plan.rel.clone(),
                message,
                "Check that the archive is complete and the system temporary directory is writable, then retry.",
            ));
            continue;
        }
        files.push(TreeFile {
            rel: plan.rel,
            abs: dest,
            size: written,
            date: plan.date,
        });
    }
    if !issues.is_empty() {
        issues.sort_by(|a, b| a.path.cmp(&b.path));
        return Err(issues);
    }
    let mut dirs: Vec<String> = dirs.into_iter().collect();
    dirs.sort();
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok((temp_dir, Tree { dirs, files }))
}

fn ancestors(rel: &str) -> Vec<String> {
    let segments: Vec<&str> = rel.split('/').collect();
    let mut result = Vec::new();
    for end in 1..segments.len() {
        result.push(segments[..end].join("/"));
    }
    result
}

fn normalize_zip_name(raw: &str) -> Result<(String, bool), &'static str> {
    let normalized = raw.replace('\\', "/");
    if normalized.is_empty() {
        return Err("empty name");
    }
    if normalized.starts_with('/') {
        return Err("absolute path");
    }
    if normalized.contains('\0') {
        return Err("name contains a NUL byte");
    }
    let is_dir = normalized.ends_with('/');
    let mut parts = Vec::new();
    let mut first_segment = true;
    for segment in normalized.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err("path contains a '..' segment");
        }
        // Win32 strips trailing spaces and dots, so `.. ` or `... ` could otherwise be
        // interpreted as a parent segment; reject them instead of normalizing.
        if segment.ends_with(' ') || segment.ends_with('.') {
            return Err("path segment ends with a space or dot");
        }
        if first_segment
            && segment.len() >= 2
            && segment.as_bytes()[0].is_ascii_alphabetic()
            && segment.as_bytes()[1] == b':'
        {
            return Err("path contains a drive letter");
        }
        if segment.chars().any(|character| {
            let code = character as u32;
            code < 0x20
                || code == 0x7F
                || matches!(character, '<' | '>' | ':' | '"' | '|' | '?' | '*')
        }) {
            return Err("path contains characters not allowed on Windows");
        }
        if is_windows_reserved_name(segment) {
            return Err("path contains a reserved Windows device name");
        }
        first_segment = false;
        parts.push(segment);
    }
    if parts.is_empty() {
        return Err("empty name");
    }
    Ok((parts.join("/"), is_dir))
}

pub(crate) fn is_windows_reserved_name(segment: &str) -> bool {
    let stem = segment
        .split('.')
        .next()
        .unwrap_or(segment)
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}

fn issue_path_from_entry(raw: &str) -> String {
    let mut path = raw.replace('\\', "/");
    loop {
        if let Some(rest) = path.strip_prefix("./") {
            path = rest.to_owned();
        } else if let Some(rest) = path.strip_prefix('/') {
            path = rest.to_owned();
        } else {
            break;
        }
    }
    path
}

fn rel_to_path(base: &Path, rel: &str) -> PathBuf {
    let mut path = base.to_path_buf();
    for segment in rel.split('/') {
        path.push(segment);
    }
    path
}

fn zip_datetime_date(date: zip::DateTime) -> Option<String> {
    let month = date.month();
    let day = date.day();
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some(format!("{:04}-{:02}-{:02}", date.year(), month, day))
}

// ---------------------------------------------------------------------------
// Detection (contract §10.2)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceKind {
    Sf2,
    Sfz,
    WavFolder,
}

impl SourceKind {
    fn as_str(self) -> &'static str {
        match self {
            SourceKind::Sf2 => "sf2",
            SourceKind::Sfz => "sfz",
            SourceKind::WavFolder => "wav-folder",
        }
    }
}

struct PayloadFile {
    rel: String,
    abs: PathBuf,
    size: u64,
}

struct Payload {
    dirs: Vec<String>,
    files: Vec<PayloadFile>,
}

struct RawSource {
    kind: SourceKind,
    display_raw: String,
    /// Shared group name when one input produces multiple sources (contract §10.2 v1.5).
    import_group: Option<String>,
    presets: Vec<Value>,
    payload: Payload,
    sf2_basename: Option<String>,
    sfz_single_rel: Option<String>,
    latest_date: Option<String>,
}

struct SourceInfo {
    raw: RawSource,
    display_name: String,
    folder: String,
}

struct PreparedSource {
    folder: String,
    display_name: String,
    manifest: Value,
    manifest_id: String,
    payload: Payload,
    incoming_version: String,
    incoming: SoundSourceImportStats,
    target_folder_exists: bool,
    target_manifest_exists: bool,
    existing: Option<SoundSourceImportStats>,
}

struct ContentFile<'a> {
    rel: String,
    file: &'a TreeFile,
}

fn content_entries<'a>(
    tree: &'a Tree,
    prefix: Option<&str>,
) -> (Vec<String>, Vec<ContentFile<'a>>) {
    let strip = |rel: &str| -> Option<String> {
        match prefix {
            None => Some(rel.to_owned()),
            Some(prefix) => rel
                .strip_prefix(prefix)
                .and_then(|rest| rest.strip_prefix('/'))
                .map(str::to_owned),
        }
    };
    let mut dirs: Vec<String> = tree.dirs.iter().filter_map(|d| strip(d)).collect();
    dirs.sort();
    let mut files: Vec<ContentFile<'a>> = tree
        .files
        .iter()
        .filter_map(|file| strip(&file.rel).map(|rel| ContentFile { rel, file }))
        .collect();
    files.sort_by(|a, b| a.rel.cmp(&b.rel));
    (dirs, files)
}

fn single_wrapped_dir(tree: &Tree) -> Option<String> {
    let mut top_names: HashSet<&str> = HashSet::new();
    let mut top_dirs: HashSet<&str> = HashSet::new();
    for dir in &tree.dirs {
        let Some(top) = dir.split('/').next() else {
            continue;
        };
        if top.is_empty() {
            continue;
        }
        top_names.insert(top);
        if dir == top {
            top_dirs.insert(top);
        }
    }
    for file in &tree.files {
        let Some(top) = file.rel.split('/').next() else {
            continue;
        };
        if top.is_empty() {
            continue;
        }
        top_names.insert(top);
        if file.rel.contains('/') {
            top_dirs.insert(top);
        }
    }
    if top_names.len() != 1 {
        return None;
    }
    let top = *top_names.iter().next()?;
    if !top_dirs.contains(top) {
        return None;
    }
    if tree.files.iter().any(|file| file.rel == top) {
        return None;
    }
    Some(top.to_owned())
}

fn detect_sources(
    input: &InputData,
    prefix: Option<&str>,
    unwrapped_name: Option<&str>,
) -> Result<Vec<RawSource>, Issues> {
    let (content_dirs, content_files) = content_entries(&input.tree, prefix);
    let input_default_display = |default_stem: &str| -> String {
        if let Some(name) = unwrapped_name {
            return name.to_owned();
        }
        match &input.kind {
            InputKind::Zip { stem } => stem.clone(),
            InputKind::Folder { name } => name.clone(),
            InputKind::SingleSf2 => default_stem.to_owned(),
        }
    };

    let sfz_files: Vec<&ContentFile> = content_files
        .iter()
        .filter(|entry| extension_eq(&entry.rel, "sfz"))
        .collect();
    if !sfz_files.is_empty() {
        let mut presets = Vec::new();
        let mut used_ids = HashSet::new();
        for entry in &sfz_files {
            let filename = entry.rel.rsplit('/').next().unwrap_or(&entry.rel);
            let name = sanitize_text(&file_stem(filename), "preset", 120);
            let stripped = strip_sfz_extension(&entry.rel);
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
            presets.push(json!({ "id": id, "name": name }));
        }
        let latest_date = latest_date_of(&content_files);
        let payload = payload_from_content(&content_dirs, &content_files);
        let sfz_single_rel = if sfz_files.len() == 1 {
            Some(sfz_files[0].rel.clone())
        } else {
            None
        };
        return Ok(vec![RawSource {
            kind: SourceKind::Sfz,
            display_raw: input_default_display("source"),
            import_group: None,
            presets,
            payload,
            sf2_basename: None,
            sfz_single_rel,
            latest_date,
        }]);
    }

    let sf2_files: Vec<&ContentFile> = content_files
        .iter()
        .filter(|entry| extension_eq(&entry.rel, "sf2") || extension_eq(&entry.rel, "sf3"))
        .collect();
    if !sf2_files.is_empty() {
        let mut parsed = Vec::new();
        let mut issues = Vec::new();
        for entry in &sf2_files {
            let bytes = match fs::read(&entry.file.abs) {
                Ok(bytes) => bytes,
                Err(error) => {
                    issues.push(issue(
                        "E_LOAD_FAILED",
                        entry.file.rel.clone(),
                        format!("failed to read SoundFont '{}': {error}", entry.file.rel),
                        "Check that the .sf2/.sf3 file is readable and retry.",
                    ));
                    continue;
                }
            };
            match parse_sf2_presets(&bytes) {
                Ok(presets) => parsed.push((*entry, presets)),
                Err(reason) => issues.push(issue(
                    "E_FORMAT_UNSUPPORTED",
                    entry.file.rel.clone(),
                    format!("failed to parse SoundFont '{}': {reason}", entry.file.rel),
                    "Make sure it is a standard SF2/SF3 (RIFF SoundFont 2/3); damaged or unsupported files fail to import.",
                )),
            }
        }
        if !issues.is_empty() {
            issues.sort_by(|a, b| a.path.cmp(&b.path));
            return Err(issues);
        }
        let multiple = parsed.len() > 1;
        let import_group = if multiple {
            Some(sanitize_display_name(&input_default_display("")))
        } else {
            None
        };
        let mut sources = Vec::new();
        for (entry, presets) in parsed {
            let basename = entry.rel.rsplit('/').next().unwrap_or(&entry.rel);
            let stem = file_stem(basename);
            let display_raw = if multiple {
                stem
            } else {
                input_default_display(&stem)
            };
            sources.push(RawSource {
                kind: SourceKind::Sf2,
                display_raw,
                import_group: import_group.clone(),
                presets,
                payload: Payload {
                    dirs: Vec::new(),
                    files: vec![PayloadFile {
                        rel: basename.to_owned(),
                        abs: entry.file.abs.clone(),
                        size: entry.file.size,
                    }],
                },
                sf2_basename: Some(basename.to_owned()),
                sfz_single_rel: None,
                latest_date: entry.file.date.clone(),
            });
        }
        return Ok(sources);
    }

    if content_files
        .iter()
        .any(|entry| extension_eq(&entry.rel, "wav"))
    {
        let display_raw = input_default_display("source");
        let preset_name = sanitize_text(&display_raw, "source", 120);
        let latest_date = latest_date_of(&content_files);
        let payload = payload_from_content(&content_dirs, &content_files);
        return Ok(vec![RawSource {
            kind: SourceKind::WavFolder,
            display_raw,
            import_group: None,
            presets: vec![json!({ "id": "default", "name": preset_name })],
            payload,
            sf2_basename: None,
            sfz_single_rel: None,
            latest_date,
        }]);
    }

    Err(vec![issue(
        "E_FORMAT_UNSUPPORTED",
        "",
        "no supported sound source files found (.sf2, .sf3, .sfz or .wav)",
        "Import a .zip archive or folder containing .sf2, .sf3, .sfz or .wav files.",
    )])
}

fn payload_from_content(dirs: &[String], files: &[ContentFile]) -> Payload {
    Payload {
        dirs: dirs.to_vec(),
        files: files
            .iter()
            .map(|entry| PayloadFile {
                rel: entry.rel.clone(),
                abs: entry.file.abs.clone(),
                size: entry.file.size,
            })
            .collect(),
    }
}

fn latest_date_of(files: &[ContentFile]) -> Option<String> {
    files
        .iter()
        .filter_map(|entry| entry.file.date.as_deref())
        .max()
        .map(str::to_owned)
}

fn extension_eq(rel: &str, expected: &str) -> bool {
    Path::new(rel)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case(expected))
}

fn file_stem(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(name)
        .to_owned()
}

pub(crate) fn strip_sfz_extension(rel: &str) -> &str {
    if rel.len() >= 4
        && rel
            .get(rel.len() - 4..)
            .is_some_and(|suffix| suffix.eq_ignore_ascii_case(".sfz"))
    {
        &rel[..rel.len() - 4]
    } else {
        rel
    }
}

// ---------------------------------------------------------------------------
// Minimal SF2 `phdr` / `ifil` parser (contract §10.2)
// ---------------------------------------------------------------------------

fn parse_sf2_presets(bytes: &[u8]) -> Result<Vec<Value>, String> {
    if bytes.len() < 12 {
        return Err("file is too short to be a SoundFont".to_owned());
    }
    if &bytes[0..4] == b"RIFX" {
        return Err("unsupported RIFX container".to_owned());
    }
    if &bytes[0..4] != b"RIFF" {
        return Err("not a RIFF container".to_owned());
    }
    if &bytes[8..12] != b"sfbk" {
        return Err("RIFF form is not 'sfbk'".to_owned());
    }
    let riff_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    let declared_end = 8usize
        .checked_add(riff_size)
        .ok_or_else(|| "invalid RIFF size".to_owned())?;
    if declared_end > bytes.len() {
        return Err("file is truncated".to_owned());
    }
    if declared_end < 12 {
        return Err("invalid RIFF size".to_owned());
    }
    let end = declared_end;

    let mut info_ifil: Option<&[u8]> = None;
    let mut phdr: Option<&[u8]> = None;
    let mut offset = 12usize;
    while offset < end {
        let (id, data, next) = read_chunk(bytes, offset, end)?;
        if id == *b"LIST" {
            if data.len() < 4 {
                return Err("truncated LIST chunk".to_owned());
            }
            let list_type = &data[0..4];
            let children = &data[4..];
            if list_type == b"INFO" {
                let mut child_offset = 0usize;
                while child_offset < children.len() {
                    let (child_id, child_data, next_child) =
                        read_chunk(children, child_offset, children.len())?;
                    if child_id == *b"ifil" && info_ifil.is_none() {
                        info_ifil = Some(child_data);
                    }
                    child_offset = next_child;
                }
            } else if list_type == b"pdta" {
                let mut child_offset = 0usize;
                while child_offset < children.len() {
                    let (child_id, child_data, next_child) =
                        read_chunk(children, child_offset, children.len())?;
                    if child_id == *b"phdr" && phdr.is_none() {
                        phdr = Some(child_data);
                    }
                    child_offset = next_child;
                }
            }
        }
        offset = next;
    }

    if let Some(ifil) = info_ifil {
        if ifil.len() < 2 {
            return Err("truncated ifil chunk".to_owned());
        }
        let major = u16::from_le_bytes([ifil[0], ifil[1]]);
        if major != 2 && major != 3 {
            return Err(format!("unsupported SoundFont version {major}"));
        }
    }
    let phdr = phdr.ok_or_else(|| "missing phdr chunk".to_owned())?;
    if phdr.len() % 38 != 0 {
        return Err("truncated phdr chunk".to_owned());
    }
    let record_count = phdr.len() / 38;
    if record_count < 2 {
        return Err("no valid presets found".to_owned());
    }
    // The last record is the EOP terminator; only parse the records before it.
    let mut presets = Vec::new();
    let mut used_ids = HashSet::new();
    for index in 0..record_count - 1 {
        let record = &phdr[index * 38..(index + 1) * 38];
        let raw_name = &record[0..20];
        let name_bytes: Vec<u8> = raw_name
            .iter()
            .copied()
            .take_while(|byte| *byte != 0)
            .collect();
        let name = String::from_utf8_lossy(&name_bytes)
            .replace('\0', "")
            .trim()
            .to_owned();
        if name.is_empty() {
            continue;
        }
        let name = truncate_chars(&name, 120);
        let program = u16::from_le_bytes([record[20], record[21]]);
        let bank = u16::from_le_bytes([record[22], record[23]]);
        if program > 127 || bank > 128 {
            continue;
        }
        let filtered: String = name
            .chars()
            .filter(|character| is_id_char(*character))
            .collect();
        let base = if filtered.is_empty() {
            "preset".to_owned()
        } else {
            truncate_chars(&filtered, 64)
        };
        let id = unique_name(&base, 64, &mut used_ids);
        presets.push(json!({
            "id": id,
            "name": name,
            "program": program,
            "bank": bank,
        }));
    }
    if presets.is_empty() {
        return Err("no valid presets found".to_owned());
    }
    Ok(presets)
}

fn read_chunk(bytes: &[u8], offset: usize, end: usize) -> Result<([u8; 4], &[u8], usize), String> {
    if offset + 8 > end {
        return Err("truncated chunk header".to_owned());
    }
    let id = [
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ];
    let size = u32::from_le_bytes([
        bytes[offset + 4],
        bytes[offset + 5],
        bytes[offset + 6],
        bytes[offset + 7],
    ]) as usize;
    let data_start = offset + 8;
    let data_end = data_start
        .checked_add(size)
        .ok_or_else(|| "invalid chunk size".to_owned())?;
    if data_end > end {
        return Err("truncated chunk data".to_owned());
    }
    let padded_end = data_end + (size & 1);
    let next = if padded_end > end { end } else { padded_end };
    Ok((id, &bytes[data_start..data_end], next))
}

// ---------------------------------------------------------------------------
// Name / id / version rules (contract §10.3)
// ---------------------------------------------------------------------------

pub(crate) fn is_id_char(character: char) -> bool {
    character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | '-')
}

pub(crate) fn truncate_chars(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn sanitize_text(raw: &str, fallback: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        truncate_chars(trimmed, max_chars)
    }
}

fn sanitize_display_name(raw: &str) -> String {
    sanitize_text(raw, "source", 120)
}

fn trim_spaces_and_dots(value: &str) -> &str {
    value.trim_matches(|character| character == ' ' || character == '.')
}

fn sanitize_folder_name(display_name: &str) -> String {
    let filtered: String = display_name
        .chars()
        .filter(|character| {
            let code = *character as u32;
            !matches!(
                character,
                '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*'
            ) && !(0x00..=0x1F).contains(&code)
                && code != 0x7F
        })
        .collect();
    let trimmed = trim_spaces_and_dots(&filtered);
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "source".to_owned();
    }
    let truncated = truncate_chars(trimmed, 80);
    let trimmed = trim_spaces_and_dots(&truncated);
    if trimmed.is_empty() {
        "source".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn sanitize_id(display_name: &str) -> String {
    let filtered: String = display_name
        .chars()
        .filter(|character| is_id_char(*character))
        .collect();
    let base = if filtered.is_empty() {
        "source".to_owned()
    } else {
        filtered
    };
    truncate_chars(&base, 64)
}

pub(crate) fn unique_name(base: &str, max_chars: usize, used: &mut HashSet<String>) -> String {
    if used.insert(base.to_owned()) {
        return base.to_owned();
    }
    let mut suffix_number: u64 = 2;
    loop {
        let suffix = format!("-{suffix_number}");
        let limit = max_chars.saturating_sub(suffix.len());
        let prefix: String = base.chars().take(limit).collect();
        let candidate = format!("{prefix}{suffix}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        suffix_number += 1;
    }
}

/// Same-batch folder dedupe: case-insensitive and reserves both `<folder>` and
/// `<folder>.source.json` so one source's folder never collides with another source's
/// manifest file.
fn unique_folder_name(base: &str, used: &mut HashSet<String>) -> String {
    let mut suffix_number: u64 = 0;
    loop {
        let candidate = if suffix_number == 0 {
            base.to_owned()
        } else {
            let suffix = format!("-{suffix_number}");
            let limit = 80usize.saturating_sub(suffix.len());
            let prefix: String = base.chars().take(limit).collect();
            format!("{prefix}{suffix}")
        };
        let folder_key = candidate.to_lowercase();
        let manifest_key = format!("{folder_key}.source.json");
        if !used.contains(&folder_key) && !used.contains(&manifest_key) {
            used.insert(folder_key);
            used.insert(manifest_key);
            return candidate;
        }
        suffix_number = if suffix_number == 0 {
            2
        } else {
            suffix_number + 1
        };
    }
}

/// Extract the first version token from a display name (`v?` + ≥2 dotted numeric segments).
fn version_from_display_name(display_name: &str) -> Option<String> {
    let bytes = display_name.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if index > 0 {
            let previous = bytes[index - 1];
            if previous.is_ascii_alphanumeric() || previous == b'.' {
                index += 1;
                continue;
            }
        }
        let start = index;
        let mut cursor = index;
        let strip_v = cursor < bytes.len() && (bytes[cursor] == b'v' || bytes[cursor] == b'V');
        if strip_v {
            cursor += 1;
        }
        let digits_start = cursor;
        while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
            cursor += 1;
        }
        if cursor == digits_start {
            index += 1;
            continue;
        }
        let mut segments = 1usize;
        loop {
            if cursor < bytes.len() && bytes[cursor] == b'.' {
                let mut next = cursor + 1;
                let segment_start = next;
                while next < bytes.len() && bytes[next].is_ascii_digit() {
                    next += 1;
                }
                if next == segment_start {
                    break;
                }
                segments += 1;
                cursor = next;
            } else {
                break;
            }
        }
        if segments < 2 {
            index += 1;
            continue;
        }
        if cursor < bytes.len() {
            let next = bytes[cursor];
            if next.is_ascii_alphanumeric() || next == b'.' {
                index += 1;
                continue;
            }
        }
        let token_start = if strip_v { start + 1 } else { start };
        let token = &display_name[token_start..cursor];
        return Some(truncate_chars(token, 64));
    }
    None
}

fn is_dotted_numeric(value: &str) -> bool {
    !value.is_empty()
        && value
            .split('.')
            .all(|segment| !segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit()))
}

fn compare_dotted_numeric(left: &str, right: &str) -> std::cmp::Ordering {
    let left_parts: Vec<&str> = left.split('.').collect();
    let right_parts: Vec<&str> = right.split('.').collect();
    let count = left_parts.len().max(right_parts.len());
    for part in 0..count {
        let left_segment = normalize_numeric_segment(left_parts.get(part).copied().unwrap_or("0"));
        let right_segment =
            normalize_numeric_segment(right_parts.get(part).copied().unwrap_or("0"));
        let ordering = left_segment
            .len()
            .cmp(&right_segment.len())
            .then_with(|| left_segment.cmp(right_segment));
        if ordering != std::cmp::Ordering::Equal {
            return ordering;
        }
    }
    std::cmp::Ordering::Equal
}

fn normalize_numeric_segment(segment: &str) -> &str {
    let trimmed = segment.trim_start_matches('0');
    if trimmed.is_empty() {
        "0"
    } else {
        trimmed
    }
}

fn is_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10 {
        return false;
    }
    if !(bytes[0..4].iter().all(|byte| byte.is_ascii_digit())
        && bytes[4] == b'-'
        && bytes[5..7].iter().all(|byte| byte.is_ascii_digit())
        && bytes[7] == b'-'
        && bytes[8..10].iter().all(|byte| byte.is_ascii_digit()))
    {
        return false;
    }
    let month = (bytes[5] - b'0') * 10 + (bytes[6] - b'0');
    let day = (bytes[8] - b'0') * 10 + (bytes[9] - b'0');
    (1..=12).contains(&month) && (1..=31).contains(&day)
}

/// Compare the incoming version against the existing one (contract §10.3).
fn compare_versions(existing: &str, incoming: &str) -> &'static str {
    if existing == incoming {
        return "same";
    }
    if existing.is_empty() || incoming.is_empty() {
        return "unknown";
    }
    if is_dotted_numeric(existing) && is_dotted_numeric(incoming) {
        return match compare_dotted_numeric(existing, incoming) {
            std::cmp::Ordering::Less => "newer",
            std::cmp::Ordering::Greater => "older",
            std::cmp::Ordering::Equal => "same",
        };
    }
    if is_iso_date(existing) && is_iso_date(incoming) {
        return match existing.cmp(incoming) {
            std::cmp::Ordering::Less => "newer",
            std::cmp::Ordering::Greater => "older",
            std::cmp::Ordering::Equal => "same",
        };
    }
    "unknown"
}

fn system_time_utc_date(time: SystemTime) -> Option<String> {
    let seconds = time.duration_since(UNIX_EPOCH).ok()?.as_secs();
    let days = i64::try_from(seconds / 86_400).ok()?;
    format_utc_date(days)
}

fn utc_today() -> String {
    system_time_utc_date(SystemTime::now()).unwrap_or_else(|| "1970-01-01".to_owned())
}

fn format_utc_date(days_since_epoch: i64) -> Option<String> {
    // Howard Hinnant's civil_from_days algorithm.
    let z = days_since_epoch.checked_add(719_468)?;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    };
    let year = if month <= 2 { year + 1 } else { year };
    if !(0..=9999).contains(&year) {
        return None;
    }
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

// ---------------------------------------------------------------------------
// Writing, staging and overwrite rollback (contract §10.4)
// ---------------------------------------------------------------------------

fn commit_sources(
    library_dir: &Path,
    sources: &[PreparedSource],
    overwrite: bool,
) -> SoundSourceImportOutcome {
    let library_existed = fs::symlink_metadata(library_dir).is_ok();
    if !library_existed {
        if let Err(error) = fs::create_dir_all(library_dir) {
            return import_error(vec![issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to create the sound source library directory: {error}"),
                "Check that the sound source library directory is writable (for example, do not install the app in a read-only directory), then retry the import.",
            )]);
        }
    }

    let mut imported = Vec::new();
    let mut issues = Vec::new();
    for source in sources {
        match commit_one(library_dir, source, overwrite) {
            Ok(()) => imported.push(source.manifest_id.clone()),
            Err(issue) => issues.push(issue),
        }
    }
    if !issues.is_empty() && imported.is_empty() && !library_existed {
        let _ = fs::remove_dir(library_dir);
    }
    imported.sort();
    issues.sort_by(|a, b| a.path.cmp(&b.path));
    if issues.is_empty() {
        SoundSourceImportOutcome {
            ok: true,
            imported,
            conflicts: Vec::new(),
            issues: Vec::new(),
        }
    } else {
        SoundSourceImportOutcome {
            ok: false,
            imported,
            conflicts: Vec::new(),
            issues,
        }
    }
}

fn commit_one(
    library_dir: &Path,
    source: &PreparedSource,
    overwrite: bool,
) -> Result<(), ValidationIssue> {
    let manifest_file = format!("{}.source.json", source.folder);
    let target_folder = library_dir.join(&source.folder);
    let target_manifest = library_dir.join(&manifest_file);
    let folder_meta = inspect_target(&target_folder, &source.folder)?;
    let manifest_meta = inspect_target(&target_manifest, &manifest_file)?;
    let target_exists = folder_meta.is_some() || manifest_meta.is_some();
    if target_exists {
        if !overwrite {
            return Err(issue(
                "E_LOAD_FAILED",
                source.folder.clone(),
                format!(
                    "sound source target '{}' appeared in the library during import",
                    source.folder
                ),
                "Refresh the sound source list and retry; no existing source was overwritten.",
            ));
        }
        if let Some(metadata) = &folder_meta {
            if !metadata.file_type().is_dir() {
                return Err(issue(
                    "E_FORMAT_UNSUPPORTED",
                    source.folder.clone(),
                    format!(
                        "cannot overwrite '{}': existing target is not a regular directory (or is a symbolic link)",
                        source.folder
                    ),
                    "Remove or rename this target in the sound source library and retry; symbolic links are not followed or replaced.",
                ));
            }
        }
        if let Some(metadata) = &manifest_meta {
            if !metadata.file_type().is_file() {
                return Err(issue(
                    "E_FORMAT_UNSUPPORTED",
                    manifest_file.clone(),
                    format!(
                        "cannot overwrite '{manifest_file}': existing manifest is not a regular file (or is a symbolic link)"
                    ),
                    "Remove or rename this manifest in the sound source library and retry; symbolic links are not followed or replaced.",
                ));
            }
        }
    }

    let staging = tempfile::Builder::new()
        .prefix(".import-staging-")
        .tempdir_in(library_dir)
        .map_err(|error| {
            issue(
                "E_LOAD_FAILED",
                "",
                format!("failed to create an import staging directory: {error}"),
                "Check that the sound source library directory is writable and has free space, then retry; no partial files are left behind.",
            )
        })?;
    stage_source(staging.path(), source)?;
    let staged_folder = staging.path().join(&source.folder);
    let staged_manifest = staging.path().join(&manifest_file);

    if !target_exists {
        if let Err(error) = fs::rename(&staged_folder, &target_folder) {
            return Err(issue(
                "E_LOAD_FAILED",
                source.folder.clone(),
                format!(
                    "failed to write sound source directory '{}' into the library: {error}",
                    source.folder
                ),
                "Check that the sound source library directory is writable and has free space, then retry; content created by this import will be cleaned up.",
            ));
        }
        if let Err(error) = fs::rename(&staged_manifest, &target_manifest) {
            let _ = fs::remove_dir_all(&target_folder);
            let message =
                format!("failed to write sound source manifest '{manifest_file}': {error}");
            return Err(issue(
                "E_LOAD_FAILED",
                manifest_file,
                message,
                "Check that the sound source library directory is writable and has free space, then retry; content created by this import will be cleaned up.",
            ));
        }
        return Ok(());
    }

    let backup = BackupGuard::create(library_dir)?;
    let backup_folder = backup.path().join("folder");
    let backup_manifest = backup.path().join("manifest");
    let mut moved_folder = false;
    let mut moved_manifest = false;

    if folder_meta.is_some() {
        if let Err(error) = rename_checked(&target_folder, &backup_folder, "backup_folder") {
            return Err(issue(
                "E_LOAD_FAILED",
                source.folder.clone(),
                format!(
                    "failed to back up existing sound source directory '{}': {error}",
                    source.folder
                ),
                "Check that the sound source library directory is writable and retry; the existing sound source was left unchanged.",
            ));
        }
        moved_folder = true;
    }
    if manifest_meta.is_some() {
        if let Err(error) = rename_checked(&target_manifest, &backup_manifest, "backup_manifest") {
            let message = format!("failed to back up existing manifest '{manifest_file}': {error}");
            if moved_folder {
                if let Err(restore_error) =
                    rename_checked(&backup_folder, &target_folder, "restore_folder")
                {
                    let backup_name = backup.keep();
                    return Err(commit_error_kept(
                        "E_LOAD_FAILED",
                        manifest_file,
                        format!(
                            "{message}; restoring the existing sound source directory '{}' also failed: {restore_error}",
                            source.folder
                        ),
                        &backup_name,
                    ));
                }
            }
            return Err(issue(
                "E_LOAD_FAILED",
                manifest_file,
                format!("{message}; the existing sound source was left unchanged"),
                "Check that the sound source library directory is writable and retry; the existing sound source was left unchanged.",
            ));
        }
        moved_manifest = true;
    }

    if let Err(error) = rename_checked(&staged_folder, &target_folder, "place_folder") {
        let message = format!(
            "failed to move new sound source directory '{}' into the library: {error}",
            source.folder
        );
        let restored = restore_backup(
            &target_folder,
            &target_manifest,
            &backup_folder,
            &backup_manifest,
            moved_folder,
            moved_manifest,
        );
        if restored {
            return Err(commit_error_restored(
                "E_LOAD_FAILED",
                source.folder.clone(),
                message,
            ));
        }
        let backup_name = backup.keep();
        return Err(commit_error_kept(
            "E_LOAD_FAILED",
            source.folder.clone(),
            message,
            &backup_name,
        ));
    }
    if let Err(error) = rename_checked(&staged_manifest, &target_manifest, "place_manifest") {
        let mut message =
            format!("failed to move new sound source manifest into the library: {error}");
        if let Err(remove_error) = remove_dir_all_checked(&target_folder, "remove_new_folder") {
            message.push_str(&format!(
                "; failed to remove the incomplete new sound source directory '{}': {remove_error}",
                source.folder
            ));
        }
        let restored = restore_backup(
            &target_folder,
            &target_manifest,
            &backup_folder,
            &backup_manifest,
            moved_folder,
            moved_manifest,
        );
        if restored {
            return Err(commit_error_restored(
                "E_LOAD_FAILED",
                manifest_file,
                message,
            ));
        }
        let backup_name = backup.keep();
        return Err(commit_error_kept(
            "E_LOAD_FAILED",
            manifest_file,
            message,
            &backup_name,
        ));
    }
    Ok(())
}

/// Backup directory for overwrite; auto-deletes on drop unless [`BackupGuard::keep`] is
/// called to preserve remaining old files for manual recovery.
struct BackupGuard {
    temp: Option<tempfile::TempDir>,
    path: PathBuf,
    name: String,
}

impl BackupGuard {
    fn create(library_dir: &Path) -> Result<Self, ValidationIssue> {
        let temp = tempfile::Builder::new()
            .prefix(".import-backup-")
            .tempdir_in(library_dir)
            .map_err(|error| {
                issue(
                    "E_LOAD_FAILED",
                    "",
                    format!("failed to create a backup directory for overwrite: {error}"),
                    "Check that the sound source library directory is writable and retry; the existing sound source was left unchanged.",
                )
            })?;
        let path = temp.path().to_path_buf();
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| ".import-backup".to_owned());
        Ok(Self {
            temp: Some(temp),
            path,
            name,
        })
    }

    fn path(&self) -> &Path {
        &self.path
    }

    /// Keep the backup directory on disk for manual recovery; returns its library-relative name.
    fn keep(mut self) -> String {
        if let Some(temp) = self.temp.take() {
            let _ = temp.keep();
        }
        self.name.clone()
    }
}

fn restore_backup(
    target_folder: &Path,
    target_manifest: &Path,
    backup_folder: &Path,
    backup_manifest: &Path,
    moved_folder: bool,
    moved_manifest: bool,
) -> bool {
    let mut restored = true;
    if moved_folder && rename_checked(backup_folder, target_folder, "restore_folder").is_err() {
        restored = false;
    }
    if moved_manifest
        && rename_checked(backup_manifest, target_manifest, "restore_manifest").is_err()
    {
        restored = false;
    }
    restored
}

fn commit_error_restored(code: &str, path: String, message: String) -> ValidationIssue {
    issue(
        code,
        path,
        format!("{message}; the previous sound source state was restored"),
        "Check that the sound source library directory is writable and has free space, then retry; the previous sound source was restored.",
    )
}

fn commit_error_kept(
    code: &str,
    path: String,
    message: String,
    backup_name: &str,
) -> ValidationIssue {
    issue(
        code,
        path,
        format!(
            "{message}; the previous sound source state could not be fully restored and its remaining files are kept in library backup directory '{backup_name}/'"
        ),
        format!(
            "Check that the sound source library directory is writable and has free space, then retry; the backup of the old source was kept in the library at '{backup_name}/' for manual recovery."
        ),
    )
}

#[cfg(test)]
std::thread_local! {
    static FAILPOINTS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Test-only failure injection for rename/remove operations (unit tests only).
fn injected_failure(tag: &str) -> io::Result<()> {
    #[cfg(test)]
    {
        let hit = FAILPOINTS.with(|failpoints| {
            let mut failpoints = failpoints.borrow_mut();
            if let Some(index) = failpoints.iter().position(|item| item == tag) {
                failpoints.remove(index);
                true
            } else {
                false
            }
        });
        if hit {
            return Err(io::Error::other(format!("injected failure at {tag}")));
        }
    }
    #[cfg(not(test))]
    let _ = tag;
    Ok(())
}

fn rename_checked(from: &Path, to: &Path, tag: &str) -> io::Result<()> {
    injected_failure(tag)?;
    fs::rename(from, to)
}

fn remove_dir_all_checked(path: &Path, tag: &str) -> io::Result<()> {
    injected_failure(tag)?;
    fs::remove_dir_all(path)
}

fn inspect_target(path: &Path, rel: &str) -> Result<Option<fs::Metadata>, ValidationIssue> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(issue(
            "E_LOAD_FAILED",
            rel.to_owned(),
            format!("failed to inspect sound source library target '{rel}': {error}"),
            "Check that the sound source library directory is readable and writable, then retry; no files were modified.",
        )),
    }
}

fn stage_source(staging_root: &Path, source: &PreparedSource) -> Result<(), ValidationIssue> {
    let folder_root = staging_root.join(&source.folder);
    if let Err(error) = fs::create_dir_all(&folder_root) {
        return Err(issue(
            "E_LOAD_FAILED",
            source.folder.clone(),
            format!(
                "failed to create staging directory for '{}': {error}",
                source.folder
            ),
            "Check that the sound source library directory is writable and has free space, then retry.",
        ));
    }
    for dir in &source.payload.dirs {
        let dest = rel_to_path(&folder_root, dir);
        if let Err(error) = fs::create_dir_all(&dest) {
            return Err(issue(
                "E_LOAD_FAILED",
                format!("{}/{}", source.folder, dir),
                format!("failed to create directory '{dir}' while importing: {error}"),
                "Check that the sound source library directory is writable and has free space, then retry.",
            ));
        }
    }
    for file in &source.payload.files {
        let dest = rel_to_path(&folder_root, &file.rel);
        if let Some(parent) = dest.parent() {
            if let Err(error) = fs::create_dir_all(parent) {
                return Err(issue(
                    "E_LOAD_FAILED",
                    format!("{}/{}", source.folder, file.rel),
                    format!(
                        "failed to create parent directory for '{}': {error}",
                        file.rel
                    ),
                    "Check that the sound source library directory is writable and has free space, then retry.",
                ));
            }
        }
        if let Err(error) = fs::copy(&file.abs, &dest) {
            return Err(issue(
                "E_LOAD_FAILED",
                format!("{}/{}", source.folder, file.rel),
                format!(
                    "failed to copy '{}' into the sound source library: {error}",
                    file.rel
                ),
                "Check that the sound source library directory is writable and has free space, then retry; content created by this import will be cleaned up.",
            ));
        }
    }
    let manifest_file = format!("{}.source.json", source.folder);
    let text = serde_json::to_string_pretty(&source.manifest).map_err(|error| {
        issue(
            "E_LOAD_FAILED",
            manifest_file.clone(),
            format!("failed to serialize sound source manifest '{manifest_file}': {error}"),
            "Retry the import; report the issue if it persists.",
        )
    })?;
    let manifest_path = staging_root.join(&manifest_file);
    if let Err(error) = fs::write(&manifest_path, text) {
        return Err(issue(
            "E_LOAD_FAILED",
            manifest_file.clone(),
            format!("failed to write sound source manifest '{manifest_file}': {error}"),
            "Check that the sound source library directory is writable and has free space, then retry.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_token_extraction_follows_contract_rules() {
        let cases: [(&str, Option<&str>); 17] = [
            ("Piano 1.471", Some("1.471")),
            ("Piano v3.1.0", Some("3.1.0")),
            ("Piano V3.1.0", Some("3.1.0")),
            ("1.2", Some("1.2")),
            ("Piano (1.2)", Some("1.2")),
            ("Piano-1.2", Some("1.2")),
            ("Piano v2.1", Some("2.1")),
            ("1.2.3.4", Some("1.2.3.4")),
            ("1.2-beta 3.4", Some("1.2")),
            ("foo12.3", None),
            ("foo.1.2", None),
            ("xv1.2", None),
            ("1.2a", None),
            ("1.2.", None),
            ("v1", None),
            ("1..2", None),
            ("2025-01-01", None),
        ];
        for (display, expected) in cases {
            assert_eq!(
                version_from_display_name(display).as_deref(),
                expected,
                "display: {display}"
            );
        }
    }

    #[test]
    fn version_comparison_handles_numeric_dates_and_unknowns() {
        let cases: [(&str, &str, &str); 18] = [
            ("1.9", "1.10", "newer"),
            ("1.10", "1.9", "older"),
            ("1.2", "1.2.0", "same"),
            ("1.2.0", "1.2", "same"),
            ("1.02", "1.2", "same"),
            ("01.10", "1.9", "older"),
            ("999999999999999999999.1", "2.0", "older"),
            ("1.0", "1.0", "same"),
            ("2025-01-01", "2025-01-02", "newer"),
            ("2025-01-02", "2025-01-01", "older"),
            ("2025-01-01", "2025-01-01", "same"),
            ("", "1.0", "unknown"),
            ("1.0", "", "unknown"),
            ("nightly", "1.0", "unknown"),
            ("1.0", "2025-01-01", "unknown"),
            ("1.2", "v1.2", "unknown"),
            ("2025-13-01", "2025-01-01", "unknown"),
            ("2025-01-02", "2025-01-02", "same"),
        ];
        for (existing, incoming, expected) in cases {
            assert_eq!(
                compare_versions(existing, incoming),
                expected,
                "existing: {existing}, incoming: {incoming}"
            );
        }
    }

    #[test]
    fn utc_date_conversion_is_correct() {
        assert_eq!(format_utc_date(0).as_deref(), Some("1970-01-01"));
        assert_eq!(format_utc_date(20_214).as_deref(), Some("2025-05-06"));
        assert_eq!(
            system_time_utc_date(UNIX_EPOCH + std::time::Duration::from_secs(1_746_489_600))
                .as_deref(),
            Some("2025-05-06")
        );
    }

    #[test]
    fn name_sanitizing_and_dedupe() {
        assert_eq!(sanitize_display_name("  Piano  "), "Piano");
        assert_eq!(sanitize_display_name("   "), "source");
        assert_eq!(sanitize_display_name(&"a".repeat(200)).chars().count(), 120);
        assert_eq!(sanitize_folder_name("A/B\\C:D*E?F\"G<H>I|J"), "ABCDEFGHIJ");
        assert_eq!(sanitize_folder_name(" ..piano.. "), "piano");
        assert_eq!(sanitize_folder_name("..."), "source");
        assert_eq!(sanitize_folder_name(&"b".repeat(100)).chars().count(), 80);
        assert_eq!(sanitize_id("Piano Pack 1.2!"), "PianoPack1.2");
        assert_eq!(sanitize_id("???"), "source");
        assert_eq!(sanitize_id(&"c".repeat(100)).chars().count(), 64);

        let mut used = HashSet::new();
        assert_eq!(unique_name("foo", 80, &mut used), "foo");
        assert_eq!(unique_name("foo", 80, &mut used), "foo-2");
        assert_eq!(unique_name("foo", 80, &mut used), "foo-3");
    }

    #[test]
    fn ignored_names_and_zip_path_normalization() {
        for ignored in [
            "__MACOSX",
            "__macosx",
            ".DS_Store",
            ".ds_store",
            "._foo",
            "Thumbs.db",
            "THUMBS.DB",
            "desktop.ini",
            "Desktop.INI",
        ] {
            assert!(is_ignored_entry_name(ignored), "{ignored}");
        }
        assert!(!is_ignored_entry_name("thumbs.db2"));
        assert!(is_ignored_relative_path("a/__MACOSX/._x"));
        assert!(is_ignored_relative_path("dir/.DS_Store"));

        assert_eq!(
            normalize_zip_name("a\\b/c.sfz"),
            Ok(("a/b/c.sfz".to_owned(), false))
        );
        assert_eq!(normalize_zip_name("dir/"), Ok(("dir".to_owned(), true)));
        assert_eq!(normalize_zip_name("./a"), Ok(("a".to_owned(), false)));
        assert!(normalize_zip_name("../a").is_err());
        assert!(normalize_zip_name("/a").is_err());
        assert!(normalize_zip_name("C:/a").is_err());
        assert!(normalize_zip_name("C:a").is_err());
        assert!(normalize_zip_name("a/../b").is_err());
        assert!(normalize_zip_name("").is_err());
        for bad in [
            ".. /a",
            "evil./x.sfz",
            "CON.sfz",
            "sub/con.txt",
            "sub/NUL",
            "COM1.wav",
            "LPT9",
            "dir/a:b.sfz",
            "a<b.sfz",
            "a>b.sfz",
            "a|b.sfz",
            "a?b.sfz",
            "a*b.sfz",
            "a\"b.sfz",
            "...",
        ] {
            assert!(normalize_zip_name(bad).is_err(), "{bad}");
        }
        assert_eq!(
            normalize_zip_name("COM0.sfz"),
            Ok(("COM0.sfz".to_owned(), false))
        );
        assert_eq!(
            normalize_zip_name("console/x.sfz"),
            Ok(("console/x.sfz".to_owned(), false))
        );
    }

    #[test]
    fn same_batch_folder_dedupe_is_case_insensitive_and_reserves_manifest_names() {
        let mut used = HashSet::new();
        assert_eq!(unique_folder_name("Piano", &mut used), "Piano");
        assert_eq!(unique_folder_name("piano", &mut used), "piano-2");
        assert_eq!(
            unique_folder_name("Piano.source.json", &mut used),
            "Piano.source.json-2"
        );
    }

    #[test]
    fn minimal_sf2_parser_handles_version_and_phdr_shape() {
        // Two presets plus the ignored EOP terminator.
        let mut phdr = Vec::new();
        for name in ["Piano", "Strings"] {
            let mut record = vec![0u8; 38];
            record[..name.len()].copy_from_slice(name.as_bytes());
            phdr.extend_from_slice(&record);
        }
        phdr.extend_from_slice(&phdr_record("EOP", 0, 0));
        let info = riff_list(b"INFO", &ifil_chunk(2, 1));
        let pdta = riff_list(b"pdta", &riff_chunk(b"phdr", &phdr));
        let mut children = Vec::new();
        children.extend_from_slice(&info);
        children.extend_from_slice(&pdta);
        let bytes = riff_sfbk(&children);
        let presets = parse_sf2_presets(&bytes).expect("valid sf2");
        assert_eq!(presets.len(), 2);
        assert_eq!(presets[0]["id"], "Piano");
        assert_eq!(presets[1]["id"], "Strings");
        assert!(!presets.iter().any(|preset| preset["name"] == "EOP"));

        // ifil major 3 (SF3) is accepted; majors other than 2 or 3 are rejected.
        let sf3 = build_sf2_for_test(3, &phdr);
        let sf3_presets = parse_sf2_presets(&sf3).expect("valid sf3 header");
        assert_eq!(sf3_presets.len(), 2);
        assert!(parse_sf2_presets(&build_sf2_for_test(1, &phdr)).is_err());
        assert!(parse_sf2_presets(&build_sf2_for_test(4, &phdr)).is_err());
        // Missing ifil keeps the existing behavior (parse phdr).
        let no_ifil = riff_sfbk(&riff_list(b"pdta", &riff_chunk(b"phdr", &phdr)));
        assert_eq!(parse_sf2_presets(&no_ifil).expect("missing ifil").len(), 2);

        // Missing phdr is rejected.
        let missing = riff_sfbk(&riff_list(b"INFO", &ifil_chunk(2, 1)));
        assert!(parse_sf2_presets(&missing).is_err());
    }

    fn phdr_record(name: &str, program: u16, bank: u16) -> Vec<u8> {
        let mut record = vec![0u8; 38];
        record[..name.len()].copy_from_slice(name.as_bytes());
        record[20..22].copy_from_slice(&program.to_le_bytes());
        record[22..24].copy_from_slice(&bank.to_le_bytes());
        record
    }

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

    fn build_sf2_for_test(major: u16, phdr: &[u8]) -> Vec<u8> {
        let mut children = Vec::new();
        children.extend_from_slice(&riff_list(b"INFO", &ifil_chunk(major, 0)));
        children.extend_from_slice(&riff_list(b"pdta", &riff_chunk(b"phdr", phdr)));
        riff_sfbk(&children)
    }

    struct FailpointGuard;

    impl FailpointGuard {
        fn set(tags: &[&str]) -> Self {
            FAILPOINTS.with(|failpoints| {
                *failpoints.borrow_mut() = tags.iter().map(|tag| (*tag).to_owned()).collect();
            });
            Self
        }
    }

    impl Drop for FailpointGuard {
        fn drop(&mut self) {
            FAILPOINTS.with(|failpoints| failpoints.borrow_mut().clear());
        }
    }

    fn existing_source_fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let root = tempfile::tempdir().expect("temp dir");
        let library = root.path().join("sound-sources");
        let folder = library.join("Piano");
        std::fs::create_dir_all(&folder).expect("create library folder");
        std::fs::write(folder.join("old.sfz"), b"old").expect("write old file");
        let manifest = json!({
            "manifest_version": "1.0",
            "id": "old_piano",
            "name": "Old Piano",
            "version": "1.0",
            "type": "sfz",
            "license": { "name": "Unknown" },
            "commercial_use": "unknown",
            "path": "Piano",
            "presets": [{ "id": "old", "name": "old" }],
            "default_preset": "old",
            "capabilities": { "polyphony": 64, "channels": 2 },
        });
        std::fs::write(
            library.join("Piano.source.json"),
            serde_json::to_string_pretty(&manifest).expect("serialize manifest"),
        )
        .expect("write old manifest");
        let source = root.path().join("Piano");
        std::fs::create_dir_all(&source).expect("create source");
        std::fs::write(source.join("new.sfz"), b"new").expect("write new file");
        (root, library, source)
    }

    fn backup_dirs(library: &Path) -> Vec<String> {
        std::fs::read_dir(library)
            .expect("read library")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .filter(|name| name.starts_with(".import-backup-"))
            .collect()
    }

    #[test]
    fn overwrite_failure_restores_old_source_and_cleans_backup() {
        let (_root, library, source) = existing_source_fixture();
        let _guard = FailpointGuard::set(&["place_manifest"]);
        let outcome = import_sound_source(&source, &library, true);
        assert!(!outcome.ok);
        let issue = outcome
            .issues
            .iter()
            .find(|issue| issue.code == "E_LOAD_FAILED")
            .expect("issue");
        assert!(issue.message.contains("restored"), "{}", issue.message);
        assert!(
            issue.hint.as_deref().unwrap_or("").contains("restored"),
            "{:?}",
            issue.hint
        );
        assert!(backup_dirs(&library).is_empty());
        assert_eq!(
            std::fs::read(library.join("Piano/old.sfz")).expect("old restored"),
            b"old"
        );
        assert!(!library.join("Piano/new.sfz").exists());
        let manifest: Value = serde_json::from_str(
            &std::fs::read_to_string(library.join("Piano.source.json")).expect("manifest"),
        )
        .expect("json");
        assert_eq!(manifest["id"], json!("old_piano"));
    }

    #[test]
    fn overwrite_restore_failure_keeps_backup_for_manual_recovery() {
        let (_root, library, source) = existing_source_fixture();
        let _guard = FailpointGuard::set(&["place_manifest", "restore_folder"]);
        let outcome = import_sound_source(&source, &library, true);
        assert!(!outcome.ok);
        let backups = backup_dirs(&library);
        assert_eq!(backups.len(), 1, "backups: {backups:?}");
        let backup_name = &backups[0];
        let issue = &outcome.issues[0];
        assert_eq!(issue.code, "E_LOAD_FAILED");
        assert!(issue.message.contains(backup_name), "{}", issue.message);
        let hint = issue.hint.as_deref().unwrap_or("");
        assert!(hint.contains(backup_name), "{hint}");
        let library_text = library.to_string_lossy().into_owned();
        assert!(!issue.message.contains(&library_text));
        assert!(!hint.contains(&library_text));
        assert_eq!(
            std::fs::read(library.join(backup_name).join("folder/old.sfz"))
                .expect("old file kept in backup"),
            b"old"
        );
        assert!(library.join("Piano.source.json").exists());
        assert!(!library.join("Piano").exists());
    }

    #[test]
    fn overwrite_manifest_backup_restore_failure_keeps_folder_in_backup() {
        let (_root, library, source) = existing_source_fixture();
        let _guard = FailpointGuard::set(&["backup_manifest", "restore_folder"]);
        let outcome = import_sound_source(&source, &library, true);
        assert!(!outcome.ok);
        let backups = backup_dirs(&library);
        assert_eq!(backups.len(), 1, "backups: {backups:?}");
        let backup_name = &backups[0];
        let issue = &outcome.issues[0];
        assert!(issue.message.contains(backup_name), "{}", issue.message);
        assert!(
            !issue.message.contains("left unchanged"),
            "{}",
            issue.message
        );
        let hint = issue.hint.as_deref().unwrap_or("");
        assert!(hint.contains(backup_name), "{hint}");
        assert_eq!(
            std::fs::read(library.join(backup_name).join("folder/old.sfz"))
                .expect("old folder kept in backup"),
            b"old"
        );
        assert!(library.join("Piano.source.json").exists());
        assert!(!library.join("Piano").exists());
    }

    #[test]
    fn overwrite_remove_new_folder_failure_keeps_backup() {
        let (_root, library, source) = existing_source_fixture();
        let _guard = FailpointGuard::set(&["place_manifest", "remove_new_folder"]);
        let outcome = import_sound_source(&source, &library, true);
        assert!(!outcome.ok);
        let backups = backup_dirs(&library);
        assert_eq!(backups.len(), 1, "backups: {backups:?}");
        let backup_name = &backups[0];
        let issue = &outcome.issues[0];
        assert!(
            issue
                .message
                .contains("incomplete new sound source directory"),
            "{}",
            issue.message
        );
        assert!(issue.message.contains(backup_name), "{}", issue.message);
        assert!(library.join("Piano/new.sfz").exists());
        assert_eq!(
            std::fs::read(library.join(backup_name).join("folder/old.sfz"))
                .expect("old folder kept in backup"),
            b"old"
        );
        assert!(library.join("Piano.source.json").exists());
    }
}

use std::path::{Path, PathBuf};

use music_core::{
    app_sound_sources, apply_patch, save_project_json, validate_project_with_available_sources,
    SoundSourceIndex, SoundSourceSummary, ValidationIssue, ValidationReport,
};
use serde::Serialize;
use serde_json::Value;
use tauri::Manager;

/// Directory implied by the project file path alone: `<parent>/sound-sources` when the path is
/// non-empty and has a non-empty parent directory. Relative names such as `"project.json"`
/// have no parent directory and return `None`.
fn project_sound_source_dir(project_path: Option<&str>) -> Option<PathBuf> {
    let path = project_path?.trim();
    if path.is_empty() {
        return None;
    }
    let parent = Path::new(path).parent()?;
    if parent.as_os_str().is_empty() {
        return None;
    }
    Some(parent.join("sound-sources"))
}

/// Sound sources directory: next to the current project file when known, otherwise
/// `<app_data_dir>/sound-sources`.
fn sound_source_dir(app: &tauri::AppHandle, project_path: Option<&str>) -> Result<PathBuf, String> {
    if let Some(dir) = project_sound_source_dir(project_path) {
        return Ok(dir);
    }
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("sound-sources"))
        .map_err(|error| format!("failed to resolve the app data directory: {error}"))
}

/// Sound sources available to this process: built-ins plus installed manifests, if the
/// directory resolves. A missing/unresolvable directory falls back to the built-ins.
fn sound_sources_for(app: &tauri::AppHandle, project_path: Option<&str>) -> SoundSourceIndex {
    let dir = sound_source_dir(app, project_path).ok();
    app_sound_sources(dir.as_deref()).0
}

/// Validate project JSON text. Invalid JSON becomes an `E_PARSE` report, never a panic.
#[tauri::command]
fn validate_project_json(
    json: String,
    project_path: Option<String>,
    app: tauri::AppHandle,
) -> ValidationReport {
    match serde_json::from_str(&json) {
        Ok(value) => validate_project_with_available_sources(
            &value,
            &sound_sources_for(&app, project_path.as_deref()),
            // Only the built-in synth provider is available today.
            &["synth"],
        ),
        Err(error) => ValidationReport::parse_error(format!("invalid JSON: {error}")),
    }
}

/// Read a project file from disk and return its text unchanged.
#[tauri::command]
fn load_project_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|error| format!("failed to read {path}: {error}"))
}

/// Validate before writing: an invalid document is reported and left on disk untouched.
#[tauri::command]
fn save_project_file(path: String, json: String) -> Result<ValidationReport, String> {
    save_project_json(Path::new(&path), &json).map_err(|error| error.to_string())
}

/// Result of applying one AI patch (contract §7, §8). `json` holds the new project
/// text on success; `report` is always present so the UI can show errors and warnings.
#[derive(Serialize)]
struct PatchOutcome {
    ok: bool,
    json: Option<String>,
    report: ValidationReport,
}

/// Parse and apply a `replace_range` patch atomically. Any failure leaves the caller's
/// document untouched and returns a validation-shaped report, never a panic.
#[tauri::command]
fn apply_project_patch(
    json: String,
    patch: String,
    project_path: Option<String>,
    app: tauri::AppHandle,
) -> PatchOutcome {
    let document: Value = match serde_json::from_str(&json) {
        Ok(value) => value,
        Err(error) => {
            return PatchOutcome {
                ok: false,
                json: None,
                report: ValidationReport::parse_error(format!("invalid JSON: {error}")),
            };
        }
    };
    let patch: Value = match serde_json::from_str(&patch) {
        Ok(value) => value,
        Err(error) => {
            return PatchOutcome {
                ok: false,
                json: None,
                report: ValidationReport {
                    valid: false,
                    errors: vec![ValidationIssue {
                        code: "E_SHAPE".to_owned(),
                        path: String::new(),
                        message: format!("patch: invalid JSON: {error}"),
                        hint: Some("传入 {\"op\":\"replace_range\", ...} 对象。".to_owned()),
                    }],
                    warnings: Vec::new(),
                },
            };
        }
    };
    match apply_patch(&document, &patch) {
        Ok(value) => {
            let report = validate_project_with_available_sources(
                &value,
                &sound_sources_for(&app, project_path.as_deref()),
                // Only the built-in synth provider is available today.
                &["synth"],
            );
            match serde_json::to_string_pretty(&value) {
                Ok(text) => PatchOutcome {
                    ok: true,
                    json: Some(text),
                    report,
                },
                Err(error) => PatchOutcome {
                    ok: false,
                    json: None,
                    report: ValidationReport::parse_error(format!(
                        "error converting patched project to JSON: {error}"
                    )),
                },
            }
        }
        Err(report) => PatchOutcome {
            ok: false,
            json: None,
            report,
        },
    }
}

/// Installed sound sources for the UI: the scanned directory plus the merged source list.
#[derive(Serialize)]
struct SoundSourceList {
    directory: String,
    sources: Vec<SoundSourceSummary>,
    issues: Vec<ValidationIssue>,
}

/// Built-ins + installed manifests under `<project dir>/sound-sources`, or
/// `<app_data_dir>/sound-sources` when no project file is open (never created here).
#[tauri::command]
fn list_sound_sources(project_path: Option<String>, app: tauri::AppHandle) -> SoundSourceList {
    let directory = match sound_source_dir(&app, project_path.as_deref()) {
        Ok(dir) => dir,
        Err(error) => {
            return SoundSourceList {
                directory: String::new(),
                sources: app_sound_sources(None).0.summaries(),
                issues: vec![ValidationIssue {
                    code: "E_LOAD_FAILED".to_owned(),
                    path: String::new(),
                    message: error,
                    hint: Some(
                        "无法定位工程目录或应用数据目录；内置音源仍可用，目录音源未加载。"
                            .to_owned(),
                    ),
                }],
            };
        }
    };
    let (index, issues) = app_sound_sources(Some(&directory));
    SoundSourceList {
        directory: directory.to_string_lossy().into_owned(),
        sources: index.summaries(),
        issues,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            validate_project_json,
            load_project_file,
            save_project_file,
            apply_project_patch,
            list_sound_sources
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    use super::project_sound_source_dir;
    use std::path::PathBuf;

    #[test]
    fn project_source_dir_sits_next_to_the_project_file() {
        assert_eq!(
            project_sound_source_dir(Some("/path/to/project.json")),
            Some(PathBuf::from("/path/to/sound-sources"))
        );
    }

    #[test]
    fn project_source_dir_falls_back_without_a_real_parent() {
        assert_eq!(project_sound_source_dir(None), None);
        assert_eq!(project_sound_source_dir(Some("")), None);
        assert_eq!(project_sound_source_dir(Some("   ")), None);
        assert_eq!(project_sound_source_dir(Some("project.json")), None);
    }
}

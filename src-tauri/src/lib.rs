use std::path::Path;

use music_core::{
    app_sound_sources, apply_patch, save_project_json, validate_project_with_available_sources,
    SoundSourceIndex, SoundSourceSummary, ValidationIssue, ValidationReport,
};
use serde::Serialize;
use serde_json::Value;
use tauri::Manager;

/// Sound sources available to this process: built-ins plus installed manifests, if the app
/// data directory resolves. A missing/unresolvable directory falls back to the built-ins.
fn sound_sources_for(app: &tauri::AppHandle) -> SoundSourceIndex {
    let dir = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("sound-sources"));
    app_sound_sources(dir.as_deref()).0
}

/// Validate project JSON text. Invalid JSON becomes an `E_PARSE` report, never a panic.
#[tauri::command]
fn validate_project_json(json: String, app: tauri::AppHandle) -> ValidationReport {
    match serde_json::from_str(&json) {
        Ok(value) => validate_project_with_available_sources(
            &value,
            &sound_sources_for(&app),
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
fn apply_project_patch(json: String, patch: String, app: tauri::AppHandle) -> PatchOutcome {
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
                &sound_sources_for(&app),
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

/// Built-ins + installed manifests under `<app_data_dir>/sound-sources` (never created here).
#[tauri::command]
fn list_sound_sources(app: tauri::AppHandle) -> SoundSourceList {
    let directory = match app.path().app_data_dir() {
        Ok(dir) => dir.join("sound-sources"),
        Err(error) => {
            return SoundSourceList {
                directory: String::new(),
                sources: app_sound_sources(None).0.summaries(),
                issues: vec![ValidationIssue {
                    code: "E_LOAD_FAILED".to_owned(),
                    path: String::new(),
                    message: format!("failed to resolve the app data directory: {error}"),
                    hint: Some("无法定位应用数据目录；内置音源仍可用，目录音源未加载。".to_owned()),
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

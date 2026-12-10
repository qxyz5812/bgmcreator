use std::path::Path;

use music_core::{
    apply_patch, builtin_sound_sources, save_project_json, validate_project_with_available_sources,
    ValidationIssue, ValidationReport,
};
use serde::Serialize;
use serde_json::Value;

/// Validate project JSON text. Invalid JSON becomes an `E_PARSE` report, never a panic.
#[tauri::command]
fn validate_project_json(json: String) -> ValidationReport {
    match serde_json::from_str(&json) {
        Ok(value) => validate_project_with_available_sources(
            &value,
            &builtin_sound_sources(),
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
fn apply_project_patch(json: String, patch: String) -> PatchOutcome {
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
                &builtin_sound_sources(),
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
            apply_project_patch
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

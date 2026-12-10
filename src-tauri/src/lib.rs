use std::path::Path;

use music_core::{
    builtin_sound_sources, save_project_json, validate_project_with_sources, ValidationReport,
};

/// Validate project JSON text. Invalid JSON becomes an `E_PARSE` report, never a panic.
#[tauri::command]
fn validate_project_json(json: String) -> ValidationReport {
    match serde_json::from_str(&json) {
        Ok(value) => validate_project_with_sources(&value, &builtin_sound_sources()),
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init())
        .invoke_handler(tauri::generate_handler![
            validate_project_json,
            load_project_file,
            save_project_file
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

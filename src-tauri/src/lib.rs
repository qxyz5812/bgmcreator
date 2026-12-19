use std::path::{Path, PathBuf};

use music_core::{
    app_sound_sources, apply_patch, save_project_json, validate_project_with_available_sources,
    SoundSourceIndex, SoundSourceSummary, ValidationIssue, ValidationReport,
};
use serde::Serialize;
use serde_json::Value;
#[cfg(target_os = "macos")]
use tauri::Manager;

/// Directory rule shared by Windows and Linux (`docs/contracts/sound-source.md` §10.1).
///
/// Uses `<executable dir>/sound-sources`, except a non-empty Linux `APPIMAGE` that points to
/// an existing regular file whose name ends with `.AppImage`: then the file's directory is
/// used. Inputs are parameters so the rule is unit-testable without process/env access.
#[cfg(not(target_os = "macos"))]
fn executable_sound_source_dir(
    executable: Option<&Path>,
    appimage: Option<&str>,
) -> Option<PathBuf> {
    if let Some(appimage) = appimage.filter(|value| !value.is_empty()) {
        let appimage_file = Path::new(appimage);
        let is_appimage_name = appimage_file
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.ends_with(".AppImage"));
        if is_appimage_name && appimage_file.is_file() {
            if let Some(parent) = appimage_file
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
            {
                return Some(parent.join("sound-sources"));
            }
        }
    }
    let executable = executable?;
    let parent = executable.parent()?;
    if parent.as_os_str().is_empty() {
        return None;
    }
    Some(parent.join("sound-sources"))
}

/// App-level sound source library directory (contract §10.1).
///
/// macOS uses `<app_data_dir>/sound-sources`; the macOS branch is compiled behind `cfg` and
/// was not verified on Linux. Windows/Linux use [`executable_sound_source_dir`].
#[cfg(target_os = "macos")]
fn sound_source_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("sound-sources"))
        .map_err(|error| format!("failed to resolve the app data directory: {error}"))
}

#[cfg(not(target_os = "macos"))]
fn sound_source_dir(_app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let executable = std::env::current_exe().ok();
    #[cfg(target_os = "linux")]
    let appimage = std::env::var("APPIMAGE").ok();
    #[cfg(not(target_os = "linux"))]
    let appimage: Option<String> = None;
    executable_sound_source_dir(executable.as_deref(), appimage.as_deref())
        .ok_or_else(|| "failed to resolve the executable directory for sound sources".to_owned())
}

/// Sound sources available to this process: built-ins plus installed manifests, if the
/// directory resolves. A missing/unresolvable directory falls back to the built-ins.
fn sound_sources_for(app: &tauri::AppHandle) -> SoundSourceIndex {
    let dir = sound_source_dir(app).ok();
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

/// Built-ins + installed manifests under the app-level sound source library directory
/// (never created here). An unresolvable directory yields `directory: ""`, built-ins and
/// `E_LOAD_FAILED`.
#[tauri::command]
fn list_sound_sources(app: tauri::AppHandle) -> SoundSourceList {
    let directory = match sound_source_dir(&app) {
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
                        "无法定位音源库目录（可执行文件所在目录或应用数据目录）；内置音源仍可用，目录音源未加载。"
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

/// Result of importing one sound source package (contract §10.4).
#[derive(Serialize)]
struct SoundSourceImport {
    ok: bool,
    directory: String,
    issues: Vec<ValidationIssue>,
}

/// Import a sound source package folder into the app-level library directory (contract §10.2).
/// Expected failures return `ok: false` with issues, never a panic or command error.
#[tauri::command]
fn import_sound_source(source_dir: String, app: tauri::AppHandle) -> SoundSourceImport {
    let directory = match sound_source_dir(&app) {
        Ok(dir) => dir,
        Err(error) => {
            return SoundSourceImport {
                ok: false,
                directory: String::new(),
                issues: vec![ValidationIssue {
                    code: "E_LOAD_FAILED".to_owned(),
                    path: String::new(),
                    message: error,
                    hint: Some(
                        "无法定位音源库目录（可执行文件所在目录或应用数据目录）；未导入任何文件。"
                            .to_owned(),
                    ),
                }],
            };
        }
    };
    let result = music_core::import_sound_source(Path::new(&source_dir), &directory);
    SoundSourceImport {
        ok: result.ok,
        directory: directory.to_string_lossy().into_owned(),
        issues: result.issues,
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
            list_sound_sources,
            import_sound_source
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    #[cfg(not(target_os = "macos"))]
    use super::executable_sound_source_dir;
    #[cfg(not(target_os = "macos"))]
    use std::path::{Path, PathBuf};
    #[cfg(not(target_os = "macos"))]
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(not(target_os = "macos"))]
    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("bgm-tools-{}-{label}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn executable_dir_sits_next_to_the_executable() {
        assert_eq!(
            executable_sound_source_dir(Some(Path::new("/opt/bgm/bgm-tools")), None),
            Some(PathBuf::from("/opt/bgm/sound-sources"))
        );
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn appimage_dir_sits_next_to_the_appimage_file() {
        let dir = temp_dir("appimage");
        let appimage = dir.join("BGM Tools.AppImage");
        std::fs::write(&appimage, b"appimage").expect("write appimage");
        let appimage = appimage.to_string_lossy().into_owned();

        // A valid APPIMAGE wins over the executable directory.
        assert_eq!(
            executable_sound_source_dir(
                Some(Path::new("/tmp/extracted/usr/bin/bgm-tools")),
                Some(&appimage)
            ),
            Some(dir.join("sound-sources"))
        );
        assert_eq!(
            executable_sound_source_dir(None, Some(&appimage)),
            Some(dir.join("sound-sources"))
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn invalid_appimage_falls_back_to_the_executable_dir() {
        let dir = temp_dir("not-appimage");
        let plain_file = dir.join("bgm-tools.AppImage.bin");
        std::fs::write(&plain_file, b"x").expect("write file");
        let appimage_dir = dir.join("NotAFile.AppImage");
        std::fs::create_dir(&appimage_dir).expect("create dir with .AppImage name");
        let missing = dir.join("missing.AppImage");
        let fallback = Some(PathBuf::from("/opt/bgm/sound-sources"));
        let exe = Some(Path::new("/opt/bgm/bgm-tools"));
        let plain = plain_file.to_string_lossy().into_owned();
        let not_file = appimage_dir.to_string_lossy().into_owned();
        let missing = missing.to_string_lossy().into_owned();

        for appimage in [
            Some(""),
            Some(plain.as_str()),
            Some(not_file.as_str()),
            Some(missing.as_str()),
        ] {
            assert_eq!(
                executable_sound_source_dir(exe, appimage),
                fallback,
                "appimage payload: {appimage:?}"
            );
        }
        assert_eq!(executable_sound_source_dir(exe, None), fallback);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn executable_dir_requires_a_real_parent() {
        assert_eq!(executable_sound_source_dir(None, None), None);
        assert_eq!(executable_sound_source_dir(Some(Path::new("")), None), None);
        assert_eq!(
            executable_sound_source_dir(Some(Path::new("bgm-tools")), None),
            None
        );
        assert_eq!(
            executable_sound_source_dir(Some(Path::new("/")), None),
            None
        );
    }
}

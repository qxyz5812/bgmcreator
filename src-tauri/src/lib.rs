mod credentials;

use std::path::{Path, PathBuf};

use credentials::{delete_provider_api_key, load_provider_api_key, save_provider_api_key};
use music_core::{
    app_sound_sources, apply_patch, normalize_sound_source_tags, save_project_json,
    validate_project_with_available_sources, validate_sound_source_license_request,
    ProjectRenderOutcome, SoundSourceDeleteOutcome, SoundSourceImportConflict,
    SoundSourceImportOutcome, SoundSourceIndex, SoundSourceLicenseUpdate,
    SoundSourcePresetTagsUpdate, SoundSourcePreview, SoundSourceSummary, SoundSourceTagsUpdate,
    ValidationIssue, ValidationReport, BUILTIN_SOURCE_ID,
};
use serde::Serialize;
use serde_json::Value;
#[cfg(target_os = "macos")]
use tauri::Manager;

/// Directory rule shared by Windows and Linux (`docs/contracts/sound-source.md` §10.1).
///
/// Uses `<executable dir>/sound-sources`, except a non-empty Linux `APPIMAGE` that is an
/// absolute path to an existing regular file whose name ends with `.AppImage`: then the
/// file's directory is used (contract §10.1 requires an absolute `directory`). Inputs are
/// parameters so the rule is unit-testable without process/env access.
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
        if is_appimage_name && appimage_file.is_absolute() && appimage_file.is_file() {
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
                        hint: Some("Pass a {\"op\":\"replace_range\", ...} object.".to_owned()),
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
                        "Could not locate the sound source library directory (the executable directory or the app data directory); built-in sources remain available, but library sources were not loaded."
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

/// Result of importing one sound source input (contract §10.7).
#[derive(Serialize)]
struct SoundSourceImport {
    ok: bool,
    directory: String,
    imported: Vec<String>,
    conflicts: Vec<SoundSourceImportConflict>,
    issues: Vec<ValidationIssue>,
}

/// Result of deleting one managed sound source (contract §10.7).
#[derive(Serialize)]
struct SoundSourceDelete {
    ok: bool,
    directory: String,
    issues: Vec<ValidationIssue>,
}

fn load_failure_issue(message: String, hint: &str) -> ValidationIssue {
    ValidationIssue {
        code: "E_LOAD_FAILED".to_owned(),
        path: String::new(),
        message,
        hint: Some(hint.to_owned()),
    }
}

fn import_failure(directory: &str, message: String) -> SoundSourceImport {
    SoundSourceImport {
        ok: false,
        directory: directory.to_owned(),
        imported: Vec::new(),
        conflicts: Vec::new(),
        issues: vec![load_failure_issue(
            message,
            "Could not locate the sound source library directory (the executable directory or the app data directory); no files were imported.",
        )],
    }
}

fn delete_failure(directory: &str, message: String) -> SoundSourceDelete {
    SoundSourceDelete {
        ok: false,
        directory: directory.to_owned(),
        issues: vec![load_failure_issue(
            message,
            "Could not locate the sound source library directory (the executable directory or the app data directory); no files were deleted.",
        )],
    }
}

fn to_import_outcome(directory: &Path, outcome: SoundSourceImportOutcome) -> SoundSourceImport {
    SoundSourceImport {
        ok: outcome.ok,
        directory: directory.to_string_lossy().into_owned(),
        imported: outcome.imported,
        conflicts: outcome.conflicts,
        issues: outcome.issues,
    }
}

fn to_delete_outcome(directory: &Path, outcome: SoundSourceDeleteOutcome) -> SoundSourceDelete {
    SoundSourceDelete {
        ok: outcome.ok,
        directory: directory.to_string_lossy().into_owned(),
        issues: outcome.issues,
    }
}

/// Import a folder, `.zip` or single `.sf2` into the app-level library directory
/// (contract §10.2–§10.4). Expected failures return `ok: false` with issues, never a panic.
#[tauri::command]
fn import_sound_source(
    source_path: String,
    overwrite: bool,
    app: tauri::AppHandle,
) -> SoundSourceImport {
    let directory = match sound_source_dir(&app) {
        Ok(dir) => dir,
        Err(error) => return import_failure("", error),
    };
    let result = music_core::import_sound_source(Path::new(&source_path), &directory, overwrite);
    to_import_outcome(&directory, result)
}

/// Delete one managed sound source from the app-level library directory (contract §10.5).
/// The built-in `synth_8bit` is rejected before library resolution; expected failures
/// return `ok: false` with issues, never a panic.
#[tauri::command]
fn delete_sound_source(source_id: String, app: tauri::AppHandle) -> SoundSourceDelete {
    if source_id == BUILTIN_SOURCE_ID {
        let directory = sound_source_dir(&app).ok();
        let result = music_core::delete_sound_source(
            &source_id,
            directory.as_deref().unwrap_or_else(|| Path::new("")),
        );
        return SoundSourceDelete {
            ok: result.ok,
            directory: directory
                .map(|dir| dir.to_string_lossy().into_owned())
                .unwrap_or_default(),
            issues: result.issues,
        };
    }
    let directory = match sound_source_dir(&app) {
        Ok(dir) => dir,
        Err(error) => return delete_failure("", error),
    };
    let result = music_core::delete_sound_source(&source_id, &directory);
    to_delete_outcome(&directory, result)
}

fn tags_update_failure(issues: Vec<ValidationIssue>) -> SoundSourceTagsUpdate {
    SoundSourceTagsUpdate {
        ok: false,
        tags: Vec::new(),
        issues,
    }
}

/// In-memory ordering check for `update_sound_source_tags` (contract §10.7): the built-in
/// source is rejected first, then raw tags are normalized before any directory access.
fn validate_tags_request(source_id: &str, tags: &[String]) -> Result<(), ValidationIssue> {
    if source_id == BUILTIN_SOURCE_ID {
        return Err(ValidationIssue {
            code: "E_FORMAT_UNSUPPORTED".to_owned(),
            path: String::new(),
            message: format!("built-in sound source '{BUILTIN_SOURCE_ID}' tags cannot be modified"),
            hint: Some(
                "The built-in sound source is read-only; its tags cannot be edited.".to_owned(),
            ),
        });
    }
    normalize_sound_source_tags(tags).map(|_| ())
}

/// Update the top-level `tags` of one managed library source (contract §10.7 v1.3).
#[tauri::command]
fn update_sound_source_tags(
    source_id: String,
    tags: Vec<String>,
    app: tauri::AppHandle,
) -> SoundSourceTagsUpdate {
    if let Err(issue) = validate_tags_request(&source_id, &tags) {
        return tags_update_failure(vec![issue]);
    }
    let directory = match sound_source_dir(&app) {
        Ok(dir) => dir,
        Err(error) => {
            return tags_update_failure(vec![load_failure_issue(
                error,
                "Could not resolve the sound source library directory; no tags were changed.",
            )])
        }
    };
    music_core::update_sound_source_tags(&source_id, &tags, &directory)
}

fn preset_tags_update_failure(
    preset_id: &str,
    issues: Vec<ValidationIssue>,
) -> SoundSourcePresetTagsUpdate {
    SoundSourcePresetTagsUpdate {
        ok: false,
        preset_id: preset_id.to_owned(),
        tags: Vec::new(),
        issues,
    }
}

/// In-memory ordering check for `update_sound_source_preset_tags` (contract §10.7 v1.6):
/// the built-in source is rejected first, then raw tags are normalized before any
/// directory access.
fn validate_preset_tags_request(source_id: &str, tags: &[String]) -> Result<(), ValidationIssue> {
    if source_id == BUILTIN_SOURCE_ID {
        return Err(ValidationIssue {
            code: "E_FORMAT_UNSUPPORTED".to_owned(),
            path: String::new(),
            message: format!(
                "built-in sound source '{BUILTIN_SOURCE_ID}' preset tags cannot be modified"
            ),
            hint: Some(
                "The built-in sound source is read-only; its preset tags cannot be edited."
                    .to_owned(),
            ),
        });
    }
    normalize_sound_source_tags(tags).map(|_| ())
}

/// Update the `tags` of one preset of one managed library source (contract §10.7 v1.6).
#[tauri::command]
fn update_sound_source_preset_tags(
    source_id: String,
    preset_id: String,
    tags: Vec<String>,
    app: tauri::AppHandle,
) -> SoundSourcePresetTagsUpdate {
    if let Err(issue) = validate_preset_tags_request(&source_id, &tags) {
        return preset_tags_update_failure(&preset_id, vec![issue]);
    }
    let directory = match sound_source_dir(&app) {
        Ok(dir) => dir,
        Err(error) => {
            return preset_tags_update_failure(
                &preset_id,
                vec![load_failure_issue(
                    error,
                    "Could not resolve the sound source library directory; no preset tags were changed.",
                )],
            )
        }
    };
    music_core::update_sound_source_preset_tags(&source_id, &preset_id, &tags, &directory)
}

fn license_update_failure(issues: Vec<ValidationIssue>) -> SoundSourceLicenseUpdate {
    SoundSourceLicenseUpdate {
        ok: false,
        license_name: String::new(),
        license_url: String::new(),
        license_attribution: String::new(),
        commercial_use: String::new(),
        issues,
    }
}

/// In-memory validation for `update_sound_source_license` (contract §10.7 v1.4): the
/// built-in source is rejected first, then the license inputs are checked before any
/// directory access.
fn validate_license_request(
    source_id: &str,
    license_name: &str,
    license_url: &str,
    license_attribution: &str,
    commercial_use: &str,
) -> Result<(), ValidationIssue> {
    validate_sound_source_license_request(
        source_id,
        license_name,
        license_url,
        license_attribution,
        commercial_use,
    )
    .map(|_| ())
}

/// Update the `license` and `commercial_use` of one managed library source
/// (contract §10.7 v1.4).
#[tauri::command]
fn update_sound_source_license(
    source_id: String,
    license_name: String,
    license_url: String,
    license_attribution: String,
    commercial_use: String,
    app: tauri::AppHandle,
) -> SoundSourceLicenseUpdate {
    if let Err(issue) = validate_license_request(
        &source_id,
        &license_name,
        &license_url,
        &license_attribution,
        &commercial_use,
    ) {
        return license_update_failure(vec![issue]);
    }
    let directory = match sound_source_dir(&app) {
        Ok(dir) => dir,
        Err(error) => {
            return license_update_failure(vec![load_failure_issue(
                error,
                "Could not resolve the sound source library directory; no license was changed.",
            )])
        }
    };
    music_core::update_sound_source_license(
        &source_id,
        &license_name,
        &license_url,
        &license_attribution,
        &commercial_use,
        &directory,
    )
}

fn preview_task_failure(message: String) -> SoundSourcePreview {
    SoundSourcePreview {
        ok: false,
        mime: String::new(),
        audio_base64: String::new(),
        issues: vec![ValidationIssue {
            code: "E_LOAD_FAILED".to_owned(),
            path: String::new(),
            message,
            hint: Some(
                "The preview render failed on the background thread; retry the preview.".to_owned(),
            ),
        }],
    }
}

/// Render a fixed-melody preview on a background thread (contract §11). Built-in
/// `synth_8bit` does not require a resolvable library directory; other sources receive the
/// resolved directory or `None` so the core reports `E_LOAD_FAILED`.
#[tauri::command]
async fn preview_sound_source(
    source_id: String,
    preset: String,
    app: tauri::AppHandle,
) -> SoundSourcePreview {
    let directory = sound_source_dir(&app).ok();
    match tauri::async_runtime::spawn_blocking(move || {
        music_core::preview_sound_source(&source_id, &preset, directory.as_deref())
    })
    .await
    {
        Ok(preview) => preview,
        Err(error) => preview_task_failure(format!("preview task failed: {error}")),
    }
}

fn render_task_failure(message: String) -> Vec<u8> {
    let outcome = ProjectRenderOutcome {
        ok: false,
        sample_rate: 44_100,
        channels: 1,
        encoding: "i16le".to_owned(),
        frames: 0,
        tracks: Vec::new(),
        issues: vec![ValidationIssue {
            code: "E_RENDER_FAILED".to_owned(),
            path: String::new(),
            message,
            hint: Some(
                "Project rendering failed on the background thread; retry the render.".to_owned(),
            ),
        }],
    };
    music_core::encode_render_container(&outcome)
}

/// Render external project tracks to `BTPR` v1 bytes on a background thread
/// (contract `project-render.md` §4.1). An unresolvable sound source directory is passed
/// to the core as `None` (per-track `E_LOAD_FAILED`), never as a command error.
#[tauri::command]
async fn render_project_tracks(json: String, app: tauri::AppHandle) -> tauri::ipc::Response {
    let directory = sound_source_dir(&app).ok();
    match tauri::async_runtime::spawn_blocking(move || {
        music_core::render_project_tracks(&json, directory.as_deref())
    })
    .await
    {
        Ok(outcome) => tauri::ipc::Response::new(music_core::encode_render_container(&outcome)),
        Err(error) => tauri::ipc::Response::new(render_task_failure(format!(
            "project render task failed: {error}"
        ))),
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
            import_sound_source,
            delete_sound_source,
            update_sound_source_tags,
            update_sound_source_preset_tags,
            update_sound_source_license,
            preview_sound_source,
            render_project_tracks,
            load_provider_api_key,
            save_provider_api_key,
            delete_provider_api_key
        ])
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
    #[cfg(not(target_os = "macos"))]
    use super::executable_sound_source_dir;
    use super::{
        delete_failure, import_failure, license_update_failure, load_failure_issue,
        preset_tags_update_failure, preview_task_failure, render_task_failure, tags_update_failure,
        to_delete_outcome, to_import_outcome, validate_license_request,
        validate_preset_tags_request, validate_tags_request, SoundSourceDelete, SoundSourceImport,
    };
    use music_core::{
        SoundSourceDeleteOutcome, SoundSourceImportConflict, SoundSourceImportOutcome,
        SoundSourceImportStats, BUILTIN_SOURCE_ID,
    };
    use std::path::Path;
    #[cfg(not(target_os = "macos"))]
    use std::path::PathBuf;
    #[cfg(not(target_os = "macos"))]
    use std::time::{SystemTime, UNIX_EPOCH};

    #[cfg(not(target_os = "macos"))]
    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("okameinko-{}-{label}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn executable_dir_sits_next_to_the_executable() {
        assert_eq!(
            executable_sound_source_dir(Some(Path::new("/opt/okameinko/okameinko")), None),
            Some(PathBuf::from("/opt/okameinko/sound-sources"))
        );
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn appimage_dir_sits_next_to_the_appimage_file() {
        let dir = temp_dir("appimage");
        let appimage = dir.join("Okameinko.AppImage");
        std::fs::write(&appimage, b"appimage").expect("write appimage");
        let appimage = appimage.to_string_lossy().into_owned();

        // A valid APPIMAGE wins over the executable directory.
        assert_eq!(
            executable_sound_source_dir(
                Some(Path::new("/tmp/extracted/usr/bin/okameinko")),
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
        let plain_file = dir.join("okameinko.AppImage.bin");
        std::fs::write(&plain_file, b"x").expect("write file");
        let appimage_dir = dir.join("NotAFile.AppImage");
        std::fs::create_dir(&appimage_dir).expect("create dir with .AppImage name");
        let missing = dir.join("missing.AppImage");
        let fallback = Some(PathBuf::from("/opt/okameinko/sound-sources"));
        let exe = Some(Path::new("/opt/okameinko/okameinko"));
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
    fn relative_appimage_falls_back_to_the_executable_dir() {
        let dir = temp_dir("relative-appimage");
        let appimage = dir.join("Okameinko.AppImage");
        std::fs::write(&appimage, b"appimage").expect("write appimage");
        // Build a relative path to the real file so the old `is_file()`-only check would
        // have accepted it; `APPIMAGE` must be absolute for `directory` to be absolute.
        let fallback = Some(PathBuf::from("/opt/okameinko/sound-sources"));
        let exe = Some(Path::new("/opt/okameinko/okameinko"));
        // `None` only when cwd and temp dir are on different Windows drives; the literal
        // cases below still cover the relative-path branch there.
        if let Some(relative) = relative_path(&appimage) {
            assert!(!relative.is_absolute());
            let relative = relative.to_string_lossy().into_owned();
            assert_eq!(
                executable_sound_source_dir(exe, Some(&relative)),
                fallback,
                "relative appimage path: {relative}"
            );
        }
        for literal in ["./Okameinko.AppImage", "dir/x.AppImage"] {
            assert_eq!(
                executable_sound_source_dir(exe, Some(literal)),
                fallback,
                "literal appimage path: {literal}"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Relative path from the current directory to `target`, or `None` when they do not
    /// share a Windows drive/prefix (so no relative path exists).
    #[cfg(not(target_os = "macos"))]
    fn relative_path(target: &Path) -> Option<PathBuf> {
        use std::path::Component;
        let base = std::env::current_dir().ok()?;
        let mut base_components = base.components().peekable();
        let mut target_components = target.components().peekable();
        while base_components.peek().is_some() && base_components.peek() == target_components.peek()
        {
            base_components.next();
            target_components.next();
        }
        let base_rest: Vec<_> = base_components.collect();
        let target_rest: Vec<_> = target_components.collect();
        if base_rest
            .iter()
            .chain(target_rest.iter())
            .any(|component| matches!(component, Component::Prefix(_) | Component::RootDir))
        {
            return None;
        }
        let mut relative = PathBuf::new();
        for _ in base_rest {
            relative.push("..");
        }
        for component in target_rest {
            relative.push(component.as_os_str());
        }
        Some(relative)
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn executable_dir_requires_a_real_parent() {
        assert_eq!(executable_sound_source_dir(None, None), None);
        assert_eq!(executable_sound_source_dir(Some(Path::new("")), None), None);
        assert_eq!(
            executable_sound_source_dir(Some(Path::new("okameinko")), None),
            None
        );
        assert_eq!(
            executable_sound_source_dir(Some(Path::new("/")), None),
            None
        );
    }

    #[test]
    fn import_failure_response_is_empty_and_reports_load_failure() {
        let response: SoundSourceImport = import_failure("", "cannot resolve".to_owned());
        assert!(!response.ok);
        assert_eq!(response.directory, "");
        assert!(response.imported.is_empty());
        assert!(response.conflicts.is_empty());
        assert_eq!(response.issues.len(), 1);
        assert_eq!(response.issues[0].code, "E_LOAD_FAILED");
        assert_eq!(response.issues[0].path, "");
        assert_eq!(response.issues[0].message, "cannot resolve");
    }

    #[test]
    fn delete_failure_response_keeps_directory_and_reports_load_failure() {
        let response: SoundSourceDelete =
            delete_failure("/opt/okameinko/sound-sources", "cannot resolve".to_owned());
        assert!(!response.ok);
        assert_eq!(response.directory, "/opt/okameinko/sound-sources");
        assert_eq!(response.issues.len(), 1);
        assert_eq!(response.issues[0].code, "E_LOAD_FAILED");
    }

    #[test]
    fn import_outcome_maps_directory_imported_conflicts_and_issues() {
        let outcome = SoundSourceImportOutcome {
            ok: false,
            imported: vec!["Piano".to_owned()],
            conflicts: vec![SoundSourceImportConflict {
                name: "Piano".to_owned(),
                folder: "Piano".to_owned(),
                existing: SoundSourceImportStats {
                    version: "1.9".to_owned(),
                    file_count: 2,
                    total_bytes: 100,
                },
                incoming: SoundSourceImportStats {
                    version: "1.10".to_owned(),
                    file_count: 1,
                    total_bytes: 50,
                },
                comparison: "newer".to_owned(),
            }],
            issues: Vec::new(),
        };
        let response = to_import_outcome(Path::new("/opt/okameinko/sound-sources"), outcome);
        assert!(!response.ok);
        assert_eq!(response.directory, "/opt/okameinko/sound-sources");
        assert_eq!(response.imported, ["Piano"]);
        assert_eq!(response.conflicts.len(), 1);
        assert_eq!(response.conflicts[0].folder, "Piano");
        assert_eq!(response.conflicts[0].comparison, "newer");
        assert!(response.issues.is_empty());
    }

    #[test]
    fn delete_outcome_maps_directory_and_issues() {
        let outcome = SoundSourceDeleteOutcome {
            ok: false,
            issues: vec![music_core::ValidationIssue {
                code: "E_FORMAT_UNSUPPORTED".to_owned(),
                path: "Piano".to_owned(),
                message: "not managed".to_owned(),
                hint: None,
            }],
        };
        let response = to_delete_outcome(Path::new("/opt/okameinko/sound-sources"), outcome);
        assert!(!response.ok);
        assert_eq!(response.directory, "/opt/okameinko/sound-sources");
        assert_eq!(response.issues.len(), 1);
        assert_eq!(response.issues[0].code, "E_FORMAT_UNSUPPORTED");
    }

    #[test]
    fn builtin_delete_is_rejected_without_a_library_directory() {
        let outcome = music_core::delete_sound_source(
            BUILTIN_SOURCE_ID,
            std::path::Path::new("/definitely/not/a/sound-sources"),
        );
        assert!(!outcome.ok);
        assert!(outcome
            .issues
            .iter()
            .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    }

    #[test]
    fn tags_request_rejects_builtin_before_reading_tags() {
        let issue = validate_tags_request(BUILTIN_SOURCE_ID, &["warm".to_owned()]).unwrap_err();
        assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(issue.path, "");
        assert!(issue.message.contains("built-in"));
        assert!(issue.hint.is_some());
    }

    #[test]
    fn builtin_tags_request_rejects_invalid_tags_before_input_validation() {
        let too_many: Vec<String> = (0..11).map(|index| format!("tag{index}")).collect();
        for tags in [
            too_many,
            vec!["  ".to_owned()],
            vec!["x".repeat(41)],
            vec!["warm".to_owned(), " WARM ".to_owned()],
        ] {
            let issue = validate_tags_request(BUILTIN_SOURCE_ID, &tags).unwrap_err();
            assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
            assert_eq!(issue.path, "");
            assert!(issue.message.contains("built-in"));
        }
    }

    #[test]
    fn tags_request_rejects_too_many_blank_and_long_tags() {
        let too_many: Vec<String> = (0..11).map(|index| format!("tag{index}")).collect();
        let issue = validate_tags_request("piano", &too_many).unwrap_err();
        assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(issue.path, "");

        assert_eq!(
            validate_tags_request("piano", &["  ".to_owned()])
                .unwrap_err()
                .code,
            "E_FORMAT_UNSUPPORTED"
        );
        assert_eq!(
            validate_tags_request("piano", &["x".repeat(41)])
                .unwrap_err()
                .code,
            "E_FORMAT_UNSUPPORTED"
        );
        assert!(validate_tags_request("piano", &["warm".to_owned(), "WARM".to_owned()]).is_ok());
    }

    #[test]
    fn tags_update_failure_is_an_empty_failed_shape() {
        let response = tags_update_failure(vec![load_failure_issue(
            "cannot resolve".to_owned(),
            "Retry.",
        )]);
        assert!(!response.ok);
        assert!(response.tags.is_empty());
        assert_eq!(response.issues.len(), 1);
        assert_eq!(response.issues[0].code, "E_LOAD_FAILED");
    }

    #[test]
    fn builtin_tags_update_is_rejected_without_a_library_directory() {
        let outcome = music_core::update_sound_source_tags(
            BUILTIN_SOURCE_ID,
            &["warm".to_owned()],
            std::path::Path::new("/definitely/not/a/sound-sources"),
        );
        assert!(!outcome.ok);
        assert!(outcome.tags.is_empty());
        assert!(outcome
            .issues
            .iter()
            .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    }

    #[test]
    fn preset_tags_request_rejects_builtin_and_validates_tags_in_memory() {
        let issue =
            validate_preset_tags_request(BUILTIN_SOURCE_ID, &["  ".to_owned()]).unwrap_err();
        assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
        assert_eq!(issue.path, "");
        assert!(issue.message.contains("built-in"));
        assert!(issue.hint.is_some());

        let too_many: Vec<String> = (0..11).map(|index| format!("tag{index}")).collect();
        for tags in [too_many, vec!["  ".to_owned()], vec!["x".repeat(41)]] {
            let issue = validate_preset_tags_request("piano", &tags).unwrap_err();
            assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
            assert_eq!(issue.path, "");
        }
        assert!(
            validate_preset_tags_request("piano", &[" Lead ".to_owned(), "lead".to_owned()])
                .is_ok()
        );
    }

    #[test]
    fn preset_tags_update_failure_echoes_preset_id_and_empty_tags() {
        let response = preset_tags_update_failure(
            "square_lead",
            vec![load_failure_issue("cannot resolve".to_owned(), "Retry.")],
        );
        assert!(!response.ok);
        assert_eq!(response.preset_id, "square_lead");
        assert!(response.tags.is_empty());
        assert_eq!(response.issues.len(), 1);
        assert_eq!(response.issues[0].code, "E_LOAD_FAILED");
    }

    #[test]
    fn builtin_preset_tags_update_is_rejected_without_a_library_directory() {
        let outcome = music_core::update_sound_source_preset_tags(
            BUILTIN_SOURCE_ID,
            "square_lead",
            &["warm".to_owned()],
            std::path::Path::new("/definitely/not/a/sound-sources"),
        );
        assert!(!outcome.ok);
        assert_eq!(outcome.preset_id, "square_lead");
        assert!(outcome.tags.is_empty());
        assert!(outcome
            .issues
            .iter()
            .any(|issue| issue.code == "E_FORMAT_UNSUPPORTED"));
    }

    #[test]
    fn preview_task_failure_is_a_failed_preview_shape() {
        let preview = preview_task_failure("task failed".to_owned());
        assert!(!preview.ok);
        assert_eq!(preview.mime, "");
        assert_eq!(preview.audio_base64, "");
        assert_eq!(preview.issues.len(), 1);
        assert_eq!(preview.issues[0].code, "E_LOAD_FAILED");
        assert_eq!(preview.issues[0].message, "task failed");
    }

    #[test]
    fn builtin_preview_works_without_a_library_directory() {
        let preview = music_core::preview_sound_source(BUILTIN_SOURCE_ID, "square_lead", None);
        assert!(preview.ok, "issues: {:?}", preview.issues);
        assert_eq!(preview.mime, "audio/wav");
        assert!(!preview.audio_base64.is_empty());
        assert!(preview.issues.is_empty());
    }

    #[test]
    fn license_request_rejects_builtin_before_input_validation() {
        for (name, url, attribution, commercial_use) in [
            ("MIT", "https://example.com/license", "", "allowed"),
            ("", "not a url", "", "bogus"),
        ] {
            let issue =
                validate_license_request(BUILTIN_SOURCE_ID, name, url, attribution, commercial_use)
                    .unwrap_err();
            assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
            assert_eq!(issue.path, "");
            assert!(issue.message.contains("built-in"));
            assert!(issue.hint.is_some());
        }
    }

    #[test]
    fn license_request_validates_inputs_in_memory() {
        for (name, url, commercial_use) in [
            ("", "https://example.com/license", "allowed"),
            ("MIT", "not a url", "allowed"),
            ("MIT", "https://example.com/license", "maybe"),
            ("MIT", "https://example.com/license", ""),
        ] {
            let issue =
                validate_license_request("piano", name, url, "", commercial_use).unwrap_err();
            assert_eq!(issue.code, "E_FORMAT_UNSUPPORTED");
            assert_eq!(issue.path, "");
        }
        assert!(validate_license_request(
            "piano",
            "MIT",
            "https://example.com/license",
            "Alice",
            "allowed"
        )
        .is_ok());
        assert!(validate_license_request("piano", "MIT", "", "", "unknown").is_ok());
    }

    #[test]
    fn license_update_failure_is_an_empty_failed_shape() {
        let response = license_update_failure(vec![load_failure_issue(
            "cannot resolve".to_owned(),
            "Retry.",
        )]);
        assert!(!response.ok);
        assert_eq!(response.license_name, "");
        assert_eq!(response.license_url, "");
        assert_eq!(response.license_attribution, "");
        assert_eq!(response.commercial_use, "");
        assert_eq!(response.issues.len(), 1);
        assert_eq!(response.issues[0].code, "E_LOAD_FAILED");
    }

    #[test]
    fn render_task_failure_is_a_top_level_failed_container() {
        let bytes = render_task_failure("task failed".to_owned());
        assert_eq!(&bytes[..4], b"BTPR");
        let header_length = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
        assert_eq!(bytes.len(), 8 + header_length);
        let header: serde_json::Value =
            serde_json::from_slice(&bytes[8..8 + header_length]).expect("header JSON");
        assert_eq!(header["version"], serde_json::json!(1));
        assert_eq!(header["ok"], serde_json::json!(false));
        assert_eq!(header["sample_rate"], serde_json::json!(44100));
        assert_eq!(header["channels"], serde_json::json!(1));
        assert_eq!(header["encoding"], serde_json::json!("i16le"));
        assert_eq!(header["frames"], serde_json::json!(0));
        assert_eq!(header["tracks"], serde_json::json!([]));
        assert_eq!(
            header["issues"][0]["code"],
            serde_json::json!("E_RENDER_FAILED")
        );
        assert_eq!(header["issues"][0]["path"], serde_json::json!(""));
        assert_eq!(
            header["issues"][0]["message"],
            serde_json::json!("task failed")
        );
        assert!(header["issues"][0]["hint"]
            .as_str()
            .is_some_and(|hint| !hint.is_empty()));
    }
}

//! Validate-then-save for project JSON, with an atomic file replacement.

use std::io::Write;
use std::path::Path;

use thiserror::Error;

use crate::validation::{validate_document, ValidationReport};

/// Error saved projects surface to the Tauri layer (and then the UI).
#[derive(Debug, Error)]
pub enum SaveError {
    #[error("failed to write {path}: {source}")]
    Io {
        path: String,
        source: std::io::Error,
    },
}

/// Write `contents` to `path` atomically.
///
/// The bytes go to a temp file in the target directory, are synced, and only then
/// replace the destination, so a crash or a full disk never leaves a half-written
/// project. An existing file at `path` is replaced; on failure it is left untouched.
pub fn write_atomically(path: &Path, contents: &str) -> std::io::Result<()> {
    let directory = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut file = tempfile::NamedTempFile::new_in(directory)?;
    file.write_all(contents.as_bytes())?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

/// Validate `json` and, only when it is valid, atomically save it to `path`.
///
/// Invalid JSON and invalid projects come back as a report with nothing written,
/// matching the all-or-nothing load rule in the contract.
pub fn save_project_json(path: &Path, json: &str) -> Result<ValidationReport, SaveError> {
    let value = match serde_json::from_str(json) {
        Ok(value) => value,
        Err(error) => {
            return Ok(ValidationReport::parse_error(format!(
                "invalid JSON: {error}"
            )));
        }
    };
    let report = validate_document(&value);
    if !report.valid {
        return Ok(report);
    }
    write_atomically(path, json).map_err(|source| SaveError::Io {
        path: path.display().to_string(),
        source,
    })?;
    Ok(report)
}

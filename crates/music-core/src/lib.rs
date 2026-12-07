//! Pure Rust domain layer for Music Project Schema v1.
//!
//! No Tauri / GUI dependencies: schema types, document wrapper and validation are
//! usable and testable without a desktop environment (ADR-007).

mod document;
mod project;
mod save;
mod validation;

pub use document::{ProjectDocument, ProjectError};
pub use project::{
    Harmony, InstrumentRef, Key, Loop, Metadata, MetadataSource, Mixer, Note, PitchRange,
    Progression, Project, Section, Slide, TimeSignature, Track,
};
pub use save::{save_project_json, write_atomically, SaveError};
pub use validation::{validate_document, ValidationIssue, ValidationReport, SCHEMA_JSON};

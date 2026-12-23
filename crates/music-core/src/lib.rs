//! Pure Rust domain layer for Music Project Schema v1.
//!
//! No Tauri / GUI dependencies: schema types, document wrapper and validation are
//! usable and testable without a desktop environment (ADR-007).

mod document;
mod patch;
mod preview;
mod project;
mod project_render;
mod provider;
mod save;
mod sound_source;
mod sound_source_import;
mod synth;
mod validation;

pub use document::{ProjectDocument, ProjectError};
pub use patch::apply_patch;
pub use preview::{preview_sound_source, SoundSourcePreview};
pub use project::{
    Harmony, InstrumentRef, Key, Loop, Metadata, MetadataSource, Mixer, Note, PitchRange,
    Progression, Project, Section, Slide, TimeSignature, Track,
};
pub use project_render::{
    encode_render_container, render_project_tracks, ProjectRenderOutcome, ProjectRenderTrack,
};
pub use provider::{Handle, PresetInfo, ProviderError, SoundSourceProvider};
pub use save::{save_project_json, write_atomically, SaveError};
pub use sound_source::{
    app_sound_sources, builtin_sound_sources, unresolved_instrument_warnings,
    unresolved_instrument_warnings_with_providers, validate_project_with_available_sources,
    validate_project_with_sources, validate_sound_source, ResolvedInstrument, SoundSourceIndex,
    SoundSourcePresetSummary, SoundSourceSummary, BUILTIN_SOURCE_ID, BUILTIN_SYNTH_MANIFEST,
};
pub use sound_source_import::{
    delete_sound_source, import_sound_source, normalize_sound_source_tags,
    update_sound_source_license, update_sound_source_preset_tags, update_sound_source_tags,
    validate_sound_source_license_request, SoundSourceDeleteOutcome, SoundSourceImportConflict,
    SoundSourceImportOutcome, SoundSourceImportStats, SoundSourceLicenseInput,
    SoundSourceLicenseUpdate, SoundSourcePresetTagsUpdate, SoundSourceTagsUpdate,
};
pub use synth::BuiltinSynth;
pub use validation::{validate_document, ValidationIssue, ValidationReport, SCHEMA_JSON};

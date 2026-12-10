//! SoundSource provider interface (`docs/contracts/sound-source.md` §4).
//!
//! Only the seven contract operations live here. There is no registry or factory:
//! one built-in implementation exists (`synth::BuiltinSynth`), so a second one
//! would be the time to introduce lookup, not before.

use serde_json::Value;

/// Opaque runtime handle returned by [`SoundSourceProvider::load`].
///
/// Only the provider that handed it out knows what it names. Handles start at 1,
/// so [`Handle::default`] (0) never names a loaded source and works as an
/// "unknown handle" for callers and tests.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Handle(u64);

impl Handle {
    pub(crate) fn from_raw(id: u64) -> Self {
        Self(id)
    }
}

/// One provider failure: a contract §6 `E_*` code plus a human-readable message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderError {
    pub code: String,
    pub message: String,
}

impl ProviderError {
    pub(crate) fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_owned(),
            message: message.into(),
        }
    }
}

/// One preset as reported by the provider (contract §4 `list_presets`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PresetInfo {
    pub id: String,
    pub name: String,
    pub program: Option<u8>,
    pub bank: Option<u8>,
}

/// The contract §4 provider operations. Implementations must return instead of
/// panicking on bad input (unknown handle, invalid manifest, odd block sizes).
pub trait SoundSourceProvider {
    /// Validate `manifest` and return a handle. Errors use contract §6 codes.
    fn load(&mut self, manifest: &Value) -> Result<Handle, ProviderError>;

    /// Drop the source behind `handle`; unknown handles are ignored.
    fn unload(&mut self, handle: Handle);

    /// Presets of a loaded source; empty for an unknown handle.
    fn list_presets(&self, handle: Handle) -> Vec<PresetInfo>;

    /// Start a voice. Unknown handle or preset is silently ignored.
    fn note_on(&mut self, handle: Handle, preset: &str, pitch: u8, velocity: u8, channel: u8);

    /// Release the matching voice. Unknown handle, preset or note is ignored.
    fn note_off(&mut self, handle: Handle, preset: &str, pitch: u8, channel: u8);

    /// Set a per-channel mix parameter; unsupported names are ignored (contract §4).
    fn set_param(&mut self, handle: Handle, channel: u8, param: &str, value: f32);

    /// Render `frames` interleaved audio frames; unknown handle is `E_LOAD_FAILED`.
    fn render_block(
        &mut self,
        handle: Handle,
        frames: usize,
        sample_rate: u32,
    ) -> Result<Vec<f32>, ProviderError>;
}

/// `set_param` values are clamped to the contract §4 ranges.
pub(crate) const GAIN_DB_RANGE: (f32, f32) = (-60.0, 12.0);
pub(crate) const PAN_RANGE: (f32, f32) = (-1.0, 1.0);

/// Clamp into `range`; non-finite input is dropped so it never reaches the audio path.
pub(crate) fn clamp_param(value: f32, (min, max): (f32, f32)) -> Option<f32> {
    value.is_finite().then(|| value.clamp(min, max))
}

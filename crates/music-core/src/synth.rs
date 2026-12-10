//! Built-in 8-bit synth provider (contract §4 and §8.2).
//!
//! Audible numbers follow the front-end reference player (`src/audio/player.ts`):
//! voice peak `(velocity / 127) * 0.22`, master gain `0.9`, 10 ms attack, 80 ms
//! release, 50 ms minimum note length. Envelope timing is not sample-identical:
//! the reference starts its 80 ms release just before the scheduled note end,
//! while this provider starts it at `note_off` (after the 50 ms minimum).

use std::collections::HashMap;

use serde_json::Value;

use crate::provider::{
    clamp_param, Handle, PresetInfo, ProviderError, SoundSourceProvider, GAIN_DB_RANGE, PAN_RANGE,
};
use crate::sound_source::validate_sound_source;

/// `player.ts` `VOICE_GAIN`.
const VOICE_GAIN: f32 = 0.22;
/// `player.ts` `MASTER_GAIN`.
const MASTER_GAIN: f32 = 0.9;
/// `player.ts` `ATTACK_SECONDS`: linear ramp from silence to the note peak.
const ATTACK_SECONDS: f32 = 0.01;
/// `player.ts` `RELEASE_SECONDS`: linear ramp to silence after `note_off`.
const RELEASE_SECONDS: f32 = 0.08;
/// `player.ts` `noteEnd = max(end, t0 + 0.05)`: no note is shorter than 50 ms.
const MIN_NOTE_SECONDS: f32 = 0.05;

/// The timbre is decided by the preset id alone, so a manifest needs no extra field:
/// id containing `square` → square, `triangle` → triangle, `noise`/`perc` →
/// deterministic noise, anything else → sine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Waveform {
    Sine,
    Square,
    Triangle,
    Noise,
}

impl Waveform {
    fn from_preset_id(id: &str) -> Self {
        let id = id.to_ascii_lowercase();
        if id.contains("square") {
            Self::Square
        } else if id.contains("triangle") {
            Self::Triangle
        } else if id.contains("noise") || id.contains("perc") {
            Self::Noise
        } else {
            Self::Sine
        }
    }

    /// One sample at `phase` in `0..1`. Noise advances its own xorshift state, so
    /// two renders of the same voice sequence are sample-for-sample identical.
    fn sample(self, phase: f32, noise: &mut u32) -> f32 {
        match self {
            Self::Sine => (phase * std::f32::consts::TAU).sin(),
            Self::Square => {
                if phase < 0.5 {
                    1.0
                } else {
                    -1.0
                }
            }
            Self::Triangle => 1.0 - 4.0 * (phase - 0.5).abs(),
            Self::Noise => {
                let mut state = *noise;
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                *noise = state;
                (state as f32 / u32::MAX as f32) * 2.0 - 1.0
            }
        }
    }
}

/// xorshift seed from preset id (FNV-1a) and pitch; forced non-zero.
fn noise_seed(preset: &str, pitch: u8) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in preset.bytes() {
        hash ^= byte as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    (hash ^ (pitch as u32).wrapping_mul(0x9e37_79b9)) | 1
}

/// Linear gain from dB.
fn db_to_gain(db: f32) -> f32 {
    10.0f32.powf(db / 20.0)
}

/// Equal-power pan: total loudness stays constant, centre is −3 dB per side.
fn pan_gains(pan: f32) -> (f32, f32) {
    let angle = (pan + 1.0) * std::f32::consts::FRAC_PI_4;
    (angle.cos(), angle.sin())
}

/// Note release state. Unlike `player.ts`, whose release starts 80 ms before the
/// scheduled note end, this ramp starts at `note_off` (after the 50 ms hold).
#[derive(Debug)]
struct Release {
    /// Envelope level when `note_off` arrived.
    from: f32,
    /// Hold before releasing, so a short note still sounds for 50 ms.
    delay: f32,
    elapsed: f32,
}

#[derive(Debug)]
struct Voice {
    serial: u64,
    preset: usize,
    pitch: u8,
    channel: u8,
    waveform: Waveform,
    peak: f32,
    phase: f32,
    frequency: f32,
    age: f32,
    release: Option<Release>,
    noise: u32,
    done: bool,
}

impl Voice {
    fn level(&self) -> f32 {
        match &self.release {
            Some(release) => {
                let t = (release.elapsed - release.delay).max(0.0);
                (release.from * (1.0 - t / RELEASE_SECONDS)).max(0.0)
            }
            None => (self.age / ATTACK_SECONDS).min(1.0),
        }
    }

    /// Advance one sample and return its mono contribution (before channel gain/pan).
    fn next_sample(&mut self, sample_rate: f32) -> f32 {
        let dt = 1.0 / sample_rate;
        match &mut self.release {
            Some(release) => {
                release.elapsed += dt;
                self.done = release.elapsed >= release.delay + RELEASE_SECONDS;
            }
            None => self.age += dt,
        }
        let sample = self.waveform.sample(self.phase, &mut self.noise) * self.level() * self.peak;
        self.phase = (self.phase + self.frequency * dt).fract();
        sample
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct ChannelParams {
    gain_db: f32,
    pan: f32,
}

#[derive(Debug)]
struct Preset {
    id: String,
    name: String,
    program: Option<u8>,
    bank: Option<u8>,
    waveform: Waveform,
}

#[derive(Debug)]
struct Instance {
    channels: usize,
    polyphony: usize,
    presets: Vec<Preset>,
    preset_index: HashMap<String, usize>,
    params: HashMap<u8, ChannelParams>,
    voices: Vec<Voice>,
    serial: u64,
}

impl Instance {
    /// Read a manifest `validate_sound_source` already accepted.
    fn from_manifest(manifest: &Value) -> Option<Self> {
        let capabilities = manifest.get("capabilities")?;
        let channels = capabilities.get("channels")?.as_u64()? as usize;
        let polyphony = capabilities.get("polyphony")?.as_u64()? as usize;
        let presets: Vec<Preset> = manifest
            .get("presets")?
            .as_array()?
            .iter()
            .filter_map(|preset| {
                let id = preset.get("id")?.as_str()?;
                let name = preset.get("name")?.as_str()?;
                Some(Preset {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    program: byte_field(preset, "program"),
                    bank: byte_field(preset, "bank"),
                    waveform: Waveform::from_preset_id(id),
                })
            })
            .collect();
        let preset_index = presets
            .iter()
            .enumerate()
            .map(|(i, preset)| (preset.id.clone(), i))
            .collect();
        Some(Self {
            channels,
            polyphony: polyphony.max(1),
            presets,
            preset_index,
            params: HashMap::new(),
            voices: Vec::new(),
            serial: 0,
        })
    }
}

/// Read an integral 0–255 field; JSON Schema `integer` also accepts `73.0`.
fn byte_field(value: &Value, key: &str) -> Option<u8> {
    let number = value.get(key)?.as_f64()?;
    (number.is_finite() && number.fract() == 0.0 && (0.0..=255.0).contains(&number))
        .then_some(number as u8)
}

/// Built-in 8-bit synth: square / triangle / noise / sine voices, no samples, no
/// audio device. State is per handle; notes and params are per channel.
#[derive(Debug, Default)]
pub struct BuiltinSynth {
    next_handle: u64,
    instances: HashMap<Handle, Instance>,
}

impl SoundSourceProvider for BuiltinSynth {
    fn load(&mut self, manifest: &Value) -> Result<Handle, ProviderError> {
        let report = validate_sound_source(manifest);
        // Contract §5/§6: the validator's code is already the right one
        // (`E_LICENSE_MISSING` for a missing license, `E_FORMAT_UNSUPPORTED` otherwise).
        if let Some(error) = report.errors.first() {
            return Err(ProviderError::new(
                &error.code,
                format!("{} (at {})", error.message, error.path),
            ));
        }
        if manifest.get("type").and_then(Value::as_str) != Some("synth") {
            return Err(ProviderError::new(
                "E_FORMAT_UNSUPPORTED",
                "the built-in synth only loads type \"synth\" manifests",
            ));
        }
        let Some(instance) = Instance::from_manifest(manifest) else {
            return Err(ProviderError::new(
                "E_FORMAT_UNSUPPORTED",
                "manifest is missing the synth capability fields",
            ));
        };
        self.next_handle += 1;
        let handle = Handle::from_raw(self.next_handle);
        self.instances.insert(handle, instance);
        Ok(handle)
    }

    fn unload(&mut self, handle: Handle) {
        self.instances.remove(&handle);
    }

    fn list_presets(&self, handle: Handle) -> Vec<PresetInfo> {
        let Some(instance) = self.instances.get(&handle) else {
            return Vec::new();
        };
        instance
            .presets
            .iter()
            .map(|preset| PresetInfo {
                id: preset.id.clone(),
                name: preset.name.clone(),
                program: preset.program,
                bank: preset.bank,
            })
            .collect()
    }

    fn note_on(&mut self, handle: Handle, preset: &str, pitch: u8, velocity: u8, channel: u8) {
        if velocity == 0 {
            // MIDI convention: a zero-velocity note-on is a note-off and must not
            // occupy a polyphony slot with a silent voice.
            self.note_off(handle, preset, pitch, channel);
            return;
        }
        let Some(instance) = self.instances.get_mut(&handle) else {
            return;
        };
        let Some(&preset_index) = instance.preset_index.get(preset) else {
            return;
        };
        // Re-triggering the same note replaces the old voice instead of doubling it.
        instance.voices.retain(|voice| {
            !(voice.preset == preset_index && voice.pitch == pitch && voice.channel == channel)
        });
        instance.serial += 1;
        let serial = instance.serial;
        if instance.voices.len() >= instance.polyphony {
            // Steal the oldest voice (contract §3 `polyphony`).
            if let Some((oldest, _)) = instance
                .voices
                .iter()
                .enumerate()
                .min_by_key(|(_, voice)| voice.serial)
            {
                instance.voices.swap_remove(oldest);
            }
        }
        let waveform = instance.presets[preset_index].waveform;
        instance.voices.push(Voice {
            serial,
            preset: preset_index,
            pitch,
            channel,
            waveform,
            peak: (velocity as f32 / 127.0) * VOICE_GAIN,
            phase: 0.0,
            frequency: 440.0 * 2.0f32.powf((pitch as f32 - 69.0) / 12.0),
            age: 0.0,
            release: None,
            noise: noise_seed(preset, pitch),
            done: false,
        });
    }

    fn note_off(&mut self, handle: Handle, preset: &str, pitch: u8, channel: u8) {
        let Some(instance) = self.instances.get_mut(&handle) else {
            return;
        };
        let Some(&preset_index) = instance.preset_index.get(preset) else {
            return;
        };
        for voice in &mut instance.voices {
            if voice.preset == preset_index
                && voice.pitch == pitch
                && voice.channel == channel
                && voice.release.is_none()
            {
                voice.release = Some(Release {
                    from: voice.level(),
                    delay: (MIN_NOTE_SECONDS - voice.age).max(0.0),
                    elapsed: 0.0,
                });
            }
        }
    }

    fn set_param(&mut self, handle: Handle, channel: u8, param: &str, value: f32) {
        let Some(instance) = self.instances.get_mut(&handle) else {
            return;
        };
        let params = instance.params.entry(channel).or_default();
        match param {
            "gain_db" => {
                if let Some(value) = clamp_param(value, GAIN_DB_RANGE) {
                    params.gain_db = value;
                }
            }
            "pan" => {
                if let Some(value) = clamp_param(value, PAN_RANGE) {
                    params.pan = value;
                }
            }
            // `pitch_bend`, `modulation` and unknown names: accepted and ignored (contract §4).
            _ => {}
        }
    }

    fn render_block(
        &mut self,
        handle: Handle,
        frames: usize,
        sample_rate: u32,
    ) -> Result<Vec<f32>, ProviderError> {
        let Some(instance) = self.instances.get_mut(&handle) else {
            return Err(ProviderError::new(
                "E_LOAD_FAILED",
                "sound source handle is not loaded",
            ));
        };
        if sample_rate == 0 {
            return Err(ProviderError::new(
                "E_RENDER_FAILED",
                "sample_rate must be greater than 0",
            ));
        }
        let Instance {
            channels,
            params,
            voices,
            ..
        } = instance;
        let channels = *channels;
        let rate = sample_rate as f32;
        let mut out = vec![0.0f32; frames * channels];
        for frame in 0..frames {
            let base = frame * channels;
            for voice in voices.iter_mut() {
                let channel = params.get(&voice.channel).copied().unwrap_or_default();
                let value = voice.next_sample(rate) * MASTER_GAIN * db_to_gain(channel.gain_db);
                if channels == 1 {
                    // A single channel has no stereo pair, so pan is ignored (contract §3).
                    out[base] += value;
                } else {
                    let (left, right) = pan_gains(channel.pan);
                    out[base] += value * left;
                    out[base + 1] += value * right;
                    // shortcut: pan drives the front L/R pair only; output channels 3+
                    // stay silent until a surround layout is specified.
                }
            }
        }
        voices.retain(|voice| !voice.done);
        Ok(out)
    }
}

//! Typed view of the Music Project Schema v1 fields this version understands.
//!
//! Deserialization ignores unknown fields on purpose: the document wrapper keeps them
//! so a load/save round trip does not lose data from newer minor versions.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Project {
    pub schema_version: String,
    pub id: String,
    pub title: String,
    pub ppq: u32,
    pub tempo: f64,
    pub time_signature: TimeSignature,
    pub key: Key,
    pub length_ticks: u64,
    #[serde(rename = "loop", default)]
    pub loop_region: Option<Loop>,
    pub metadata: Metadata,
    #[serde(default)]
    pub sections: Vec<Section>,
    #[serde(default)]
    pub harmony: Option<Harmony>,
    pub tracks: Vec<Track>,
    pub created_at: String,
    pub updated_at: String,
    // shortcut: adaptive stays raw until its semantics land in phase 4 (T-04); keeping the
    // value untouched avoids modelling a format that is still only a placeholder.
    #[serde(default)]
    pub adaptive: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeSignature {
    pub numerator: u32,
    pub denominator: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Key {
    pub tonic: String,
    pub mode: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Loop {
    pub start_tick: u64,
    pub end_tick: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Metadata {
    pub version: String,
    pub source: MetadataSource,
    #[serde(default)]
    pub style: Option<String>,
    #[serde(default)]
    pub mood: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MetadataSource {
    pub kind: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Section {
    pub id: String,
    pub name: String,
    #[serde(rename = "type", default)]
    pub kind: Option<String>,
    pub start_tick: u64,
    pub end_tick: u64,
    #[serde(default)]
    pub intensity: Option<Intensity>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Intensity {
    pub points: Vec<IntensityPoint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct IntensityPoint {
    pub tick: u64,
    pub value: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Harmony {
    #[serde(default)]
    pub chords: Vec<Chord>,
    #[serde(default)]
    pub progressions: Vec<Progression>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Chord {
    pub id: String,
    pub symbol: String,
    pub start_tick: u64,
    pub duration_ticks: u64,
    #[serde(default)]
    pub section_id: Option<String>,
    #[serde(default)]
    pub voicing: Option<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Progression {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    pub chord_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub name: String,
    pub instrument_ref: InstrumentRef,
    pub role: String,
    #[serde(default)]
    pub role_label: Option<String>,
    #[serde(default)]
    pub range: Option<PitchRange>,
    #[serde(default)]
    pub mixer: Option<Mixer>,
    #[serde(default)]
    pub stem_id: Option<String>,
    #[serde(default)]
    pub layer_id: Option<String>,
    #[serde(default)]
    pub notes: Vec<Note>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstrumentRef {
    pub source_id: String,
    pub preset: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PitchRange {
    pub min_pitch: u8,
    pub max_pitch: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Mixer {
    #[serde(default)]
    pub gain_db: Option<f64>,
    #[serde(default)]
    pub pan: Option<f64>,
    #[serde(default)]
    pub mute: Option<bool>,
    #[serde(default)]
    pub solo: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Note {
    #[serde(default)]
    pub id: Option<String>,
    pub pitch: u8,
    pub start_tick: u64,
    pub duration_ticks: u64,
    pub velocity: u8,
    #[serde(default)]
    pub articulation: Option<String>,
    #[serde(default)]
    pub slide: Option<Slide>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Slide {
    pub to_pitch: u8,
    pub duration_ticks: u64,
}

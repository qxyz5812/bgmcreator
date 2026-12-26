import type { SoundSourceSummary } from "../tauri";
import {
  EMPTY_AI_CREATE_PREFERENCES,
  normalizeAiCreatePreferences,
} from "./preferences";
import { buildSourceCatalog, type SourceCatalogOptions } from "./sourceCatalog";
import { buildStyleGuidance } from "./styleGuides";

export type { AiCreatePreferences } from "./preferences";

export type AiCreatePromptOptions = SourceCatalogOptions;

/** Prompt length above this (UTF-16 code units) triggers the large-prompt warning. */
export const LARGE_PROMPT_CHAR_THRESHOLD = 12000;

export function isLargePrompt(prompt: string): boolean {
  return prompt.length > LARGE_PROMPT_CHAR_THRESHOLD;
}

export type AiBrief = {
  scene: string;
  style: string;
  mood: string;
  bars: number;
  loop: boolean;
  tempo: number;
  instruments: string;
  description: string;
  /** v1.4: free-text timbre preference; prompt-only (Brief line), never used for auto source matching. */
  timbres: string;
};

export const DEFAULT_BRIEF: AiBrief = {
  scene: "",
  style: "",
  mood: "",
  bars: 8,
  loop: true,
  tempo: 96,
  instruments: "",
  description: "",
  timbres: "",
};

const PPQ = 480;
const BAR_TICKS = PPQ * 4; // 4/4

/** Whole-song duration input is capped at 99:59. */
export const MAX_DURATION_SECONDS = 99 * 60 + 59;
export type DurationPart = "minutes" | "seconds";

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/** Normalizes a tempo to the same 20..400 range (96 fallback) the prompt uses. */
export function normalizeTempo(tempo: number): number {
  return clamp(tempo, 20, 400, DEFAULT_BRIEF.tempo);
}

/** Seconds-per-bar at 4/4: 240 / tempo; inverse converts a duration back to bars. */
export function barsFromDuration(seconds: number, tempo: number): number {
  const normalizedTempo = normalizeTempo(tempo);
  return Math.round(clamp((seconds * normalizedTempo) / 240, 1, 64, DEFAULT_BRIEF.bars));
}

// Known precision edge: rounding to whole seconds and round() bars can shift a round-trip by ±1 bar above ~242 BPM.
export function durationSecondsFromBars(bars: number, tempo: number): number {
  const normalizedBars = Math.round(clamp(bars, 1, 64, DEFAULT_BRIEF.bars));
  return Math.round((normalizedBars * 240) / normalizeTempo(tempo));
}

function durationPartValue(value: number | string): number {
  const numeric =
    typeof value === "string" ? Number(value.trim() === "" ? 0 : value) : value;
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return Math.floor(numeric);
}

/**
 * Applies one minutes/seconds input to a total-seconds value.
 * Minutes keep the current second remainder and cap at 99;
 * seconds add to the current minute and carry, capped at 99:59.
 */
export function durationSecondsFromPart(
  currentSeconds: number,
  part: DurationPart,
  value: number | string,
): number {
  const current =
    Number.isFinite(currentSeconds) && currentSeconds > 0
      ? Math.min(Math.floor(currentSeconds), MAX_DURATION_SECONDS)
      : 0;
  const amount = durationPartValue(value);
  if (part === "minutes") {
    return Math.min(amount, 99) * 60 + (current % 60);
  }
  return Math.min(Math.floor(current / 60) * 60 + amount, MAX_DURATION_SECONDS);
}

function textOr(value: string, fallback: string): string {
  return value.trim() || fallback;
}

/** Schema-aware English prompt for asking any LLM for a Music Project JSON. */
export function buildPrompt(
  brief: AiBrief,
  selectedSources: readonly SoundSourceSummary[] = [],
  options: AiCreatePromptOptions = {},
): string {
  const bars = Math.round(clamp(brief.bars, 1, 64, DEFAULT_BRIEF.bars));
  const tempo = clamp(brief.tempo, 20, 400, DEFAULT_BRIEF.tempo);
  const lengthTicks = bars * BAR_TICKS;
  const loopEnd = lengthTicks;
  const loopLine = brief.loop
    ? `loop: use { "start_tick": 0, "end_tick": ${lengthTicks} } (full-song loop)`
    : "loop: omit the loop field (linear playback)";
  const exampleLoop = brief.loop ? `  "loop": { "start_tick": 0, "end_tick": 3840 },\n` : "";
  const preferences = normalizeAiCreatePreferences(
    options.preferences ?? EMPTY_AI_CREATE_PREFERENCES,
  );
  const catalog = buildSourceCatalog(brief, selectedSources, {
    preferences,
    availableSources: options.availableSources,
    allSources: options.allSources,
  });
  const timbres = typeof brief.timbres === "string" ? brief.timbres : "";
  const preferenceLines = (["instruments", "styles", "moods", "timbres"] as const)
    .map((group) => {
      const label = {
        instruments: "Instruments",
        styles: "Styles",
        moods: "Moods",
        timbres: "Timbres",
      }[group];
      const values = preferences[group].join(", ") || "(not specified)";
      return `- ${label}: ${values}`;
    })
    .join("\n");
  const styleGuidance = buildStyleGuidance(preferences.styles);
  const styleSection = styleGuidance === "" ? "" : `\n\n${styleGuidance}`;
  const fallbackExplanation = {
    "no-instrument-preference": "no instrument preference was provided",
    "no-local-sources": "no local source summaries are available",
    "no-usable-presets": "no local source has usable preset summaries",
    "no-keyword-match": "no source or preset keyword concept matched the instrument preferences",
  }[catalog.fallbackReason ?? "no-keyword-match"];
  const preferredNote =
    catalog.selectionMode === "manual"
      ? "- The listed sources other than synth_8bit are the user's manually selected preferred sources: consider and prefer them when they fit, but you do not have to use all of them, or any of them. No other local source is included."
      : catalog.selectionMode === "automatic"
        ? "- The listed non-built-in sources are deterministic matches of the instrument preferences against source/preset ids, names and tags, selected as up to 3 candidates. If a listed non-built-in preset fits, prefer it over synth_8bit; you do not have to use all candidates or force an unsuitable preset. No other local source is included."
        : `- No non-built-in candidate is available for this request because ${fallbackExplanation}; use only the listed built-in synth_8bit presets.`;
  const catalogSection =
    catalog.selectionMode === "all"
      ? [
          "## Sound source catalog (all installed local sources and presets)",
          "This catalog is the complete list of every installed non-built-in sound source and all of its presets for the current request. No source count limit, preset count limit, or keyword filtering is applied.",
          "- You may freely choose any listed (source_id, preset) pair for instrument_ref; never invent or reference a source_id or preset that is not listed.",
          "- The listed non-built-in sources are not filtered or ranked by manual selection or music preferences; music preferences are soft creative guidance only.",
          "- synth_8bit is always listed last and remains the fallback when no listed non-built-in preset fits.",
          ...catalog.lines,
        ].join("\n")
      : [
          "## Sound source catalog (filtered shortlist)",
          "This catalog is a filtered shortlist for the current request, not the full list of installed sound sources or presets.",
          "- Use only the listed (source_id, preset) pairs for instrument_ref; never invent a source_id or preset that is not listed.",
          preferredNote,
          "- synth_8bit is always available as a fallback: when no other entry fits, use a preset from the synth_8bit catalog line.",
          ...catalog.lines,
        ].join("\n");

  return `You are a game BGM composer/arranger and also a strict JSON generator.

Task: Using the creative brief below, generate a Music Project JSON that can be imported directly into Okameinko.

## Output requirements
- Output exactly one JSON object; no markdown code fences, no explanations, no comments.
- The JSON must be directly parseable by JSON.parse.
- Do not output unknown fields; do not output adaptive.
- All times use integer ticks; do not use seconds, floating-point beats, or bar numbers.
- Timestamps use RFC3339 UTC, e.g. 2026-12-08T09:00:00Z.

## Hard constraints (must follow)
- The example below is fixed at 2 bars / 3840 ticks and only shows the field shapes; do not copy 3840.
- Your generated length_ticks must be ${lengthTicks} (${bars} bars × ${BAR_TICKS}); loop.end_tick must be ${loopEnd} (only when loop is output; if loop is unchecked, omit the loop field).
- Generate fresh ids unique across the whole project, and derive title/style/mood from the brief; use the current RFC3339 UTC time for created_at/updated_at, and do not copy the id/title/timestamps from the example.

## Schema rules (v1.0)
- schema_version must be "1.0"; ppq is fixed at 480.
- bar_ticks = ppq * time_signature.numerator * 4 / time_signature.denominator; for 4/4, bar_ticks = 1920.
- length_ticks = bars * bar_ticks and must be bar-aligned.
- Project required fields: schema_version, id, title, ppq, tempo, time_signature, key, length_ticks, metadata, tracks, created_at, updated_at.
- loop is optional: {start_tick, end_tick} is a half-open interval satisfying 0 ≤ start_tick < end_tick ≤ length_ticks; omitting loop means linear playback.
- ids are globally unique within the project, pattern [A-Za-z0-9_.-]{1,64}; track, section, chord, etc. ids must not repeat.
- key = {tonic, mode}: tonic must be one of C / C# / Db / D / D# / Eb / E / F / F# / Gb / G / G# / Ab / A / A# / Bb / B; mode must be one of major / minor / dorian / phrygian / lydian / mixolydian / locrian.
- Track required fields: id, name, instrument_ref {source_id, preset}, role, notes.
  - instrument_ref.source_id and instrument_ref.preset must be listed in the Sound source catalog section below; never invent source_id or preset values.
  - role must be one of melody / harmony / bass / rhythm / pad / percussion / other.
  - notes may be empty; each note must have integer pitch 0–127, integer start_tick ≥ 0, integer duration_ticks ≥ 1, integer velocity 1–127; optional articulation (normal/staccato/legato/accent/marcato/tenuto).
  - A note's start_tick + duration_ticks must not exceed length_ticks.
- metadata: version (e.g. "1"), source {kind, detail}; style/mood/description are free text; tags is string[] (≤20 items, each 1–40).
- metadata.source.kind must be "ai", detail must be "external LLM".
- sections are optional; minimal shape {id, name, start_tick, end_tick}; boundaries must be bar-aligned, sorted by start_tick ascending, non-overlapping, and within [0, length_ticks]; type is optional.
- sections[].intensity, if output, must be { "points": [{ "tick": 0, "value": 0.35 }, { "tick": 1920, "value": 0.55 }] }: at least 2 points, ticks ascending, points inside the section, values 0–1; omit this field if unsure, and never encode intensity as a number (e.g. 0.35).
- harmony is optional, shape {chords: [{id, symbol, start_tick, duration_ticks}], progressions?: [{id, name, chord_ids}]}; chords must not exceed length_ticks, and all ids must be unique.

## Composition guidance
- Plan sections first: intro / theme / loop / transition / outro, and note the bar range of each section.
- Choose key and chord progression; develop melodies from motifs instead of piling up notes beat by beat.
- Assign roles: melody, harmony/pad, bass, rhythm; avoid frequency and register clashes.
- For looping projects, design the seam: the ending harmony and rhythm should return smoothly to the beginning.
- Leave breathing room and dynamic variation; avoid every track playing at full density all the time.

## Language note
- The brief values may be written in any language; treat them as creative content and still follow the required JSON field names, enum values, shapes and rules exactly.

## Brief
- Scene/purpose: ${textOr(brief.scene, "(not specified)")}
- Style: ${textOr(brief.style, "(not specified)")}
- Mood: ${textOr(brief.mood, "(not specified)")}
- Bars: ${bars} (bar_ticks = ${BAR_TICKS}, length_ticks = ${lengthTicks})
- Tempo: ${tempo} BPM
- ${loopLine}
- Preferred instruments: ${textOr(brief.instruments, "(not specified)")}
- Timbres (free text): ${textOr(timbres, "(not specified)")}
- Additional description: ${textOr(brief.description, "(not specified)")}

## Music preferences
Treat these as soft creative guidance only; do not add preference fields to the project JSON.
${preferenceLines}${styleSection}

${catalogSection}

## Example (2 bars, 2 tracks, 4/4, C major; structure illustration only, generate for the brief)
{
  "schema_version": "1.0",
  "id": "prj_ai_example",
  "title": "AI Example",
  "ppq": 480,
  "tempo": ${tempo},
  "time_signature": { "numerator": 4, "denominator": 4 },
  "key": { "tonic": "C", "mode": "major" },
  "length_ticks": 3840,
${exampleLoop}  "metadata": {
    "version": "1",
    "source": { "kind": "ai", "detail": "external LLM" },
    "style": "jrpg",
    "mood": "gentle",
    "description": "2-bar loop example."
  },
  "created_at": "2026-12-08T09:00:00Z",
  "updated_at": "2026-12-08T09:00:00Z",
  "sections": [
    {
      "id": "sec_a",
      "name": "Theme",
      "start_tick": 0,
      "end_tick": 3840,
      "type": "theme",
      "intensity": {
        "points": [
          { "tick": 0, "value": 0.35 },
          { "tick": 1920, "value": 0.55 }
        ]
      }
    }
  ],
  "tracks": [
    {
      "id": "t_lead",
      "name": "Lead",
      "instrument_ref": { "source_id": "synth_8bit", "preset": "square_lead" },
      "role": "melody",
      "notes": [
        { "pitch": 72, "start_tick": 0, "duration_ticks": 720, "velocity": 96 },
        { "pitch": 74, "start_tick": 960, "duration_ticks": 480, "velocity": 88 },
        { "pitch": 76, "start_tick": 1440, "duration_ticks": 480, "velocity": 92 },
        { "pitch": 72, "start_tick": 1920, "duration_ticks": 960, "velocity": 96 },
        { "pitch": 69, "start_tick": 2880, "duration_ticks": 960, "velocity": 84 }
      ]
    },
    {
      "id": "t_bass",
      "name": "Bass",
      "instrument_ref": { "source_id": "synth_8bit", "preset": "triangle_bass" },
      "role": "bass",
      "notes": [
        { "pitch": 36, "start_tick": 0, "duration_ticks": 1920, "velocity": 100 },
        { "pitch": 33, "start_tick": 1920, "duration_ticks": 1920, "velocity": 96 }
      ]
    }
  ]
}`;
}

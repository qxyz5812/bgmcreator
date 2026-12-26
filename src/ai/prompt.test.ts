import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import schema from "../../schemas/music-project.schema.json";
import type { SoundSourceSummary } from "../tauri";
import { extractJsonObject } from "./parse";
import {
  DEFAULT_BRIEF,
  LARGE_PROMPT_CHAR_THRESHOLD,
  MAX_DURATION_SECONDS,
  barsFromDuration,
  buildPrompt,
  durationSecondsFromBars,
  durationSecondsFromPart,
  isLargePrompt,
  normalizeTempo,
  type AiBrief,
} from "./prompt";
import { STYLE_GUIDANCE } from "./styleGuides";

const brief: AiBrief = {
  scene: "village",
  style: "jrpg",
  mood: "gentle",
  bars: 8,
  loop: true,
  tempo: 96,
  instruments: "flute, strings",
  description: "night market",
  timbres: "",
};

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);

function exampleFrom(prompt: string): unknown {
  const json = extractJsonObject(prompt.slice(prompt.indexOf("## Example")));
  expect(json).not.toBeNull();
  return JSON.parse(json as string);
}

function expectSchemaValid(value: unknown) {
  const valid = validate(value);
  if (!valid) throw new Error(`Schema errors:\n${JSON.stringify(validate.errors, null, 2)}`);
  expect(valid).toBe(true);
}

function sourceSummary(
  id: string,
  presets: SoundSourceSummary["presets"],
  overrides: Partial<SoundSourceSummary> = {},
): SoundSourceSummary {
  return {
    id,
    name: id,
    version: "1.0.0",
    builtin: false,
    type: "sf2",
    license_name: "Unknown",
    license_url: "",
    license_attribution: "",
    commercial_use: "unknown",
    tags: [],
    default_preset: "",
    import_group: "",
    presets,
    ...overrides,
  };
}

describe("duration <-> bars conversion", () => {
  it("converts 8 bars at 96 BPM to 20 seconds and back", () => {
    expect(durationSecondsFromBars(8, 96)).toBe(20);
    expect(barsFromDuration(20, 96)).toBe(8);
    expect(durationSecondsFromBars(8, 120)).toBe(16);
    expect(barsFromDuration(16, 120)).toBe(8);
  });

  it("rounds to the nearest integer bar/second", () => {
    expect(barsFromDuration(17, 96)).toBe(7);
    expect(barsFromDuration(18, 96)).toBe(7);
    expect(barsFromDuration(19, 96)).toBe(8);
    expect(durationSecondsFromBars(5, 96)).toBe(13);
    expect(durationSecondsFromBars(3, 100)).toBe(7);
  });

  it("clamps bars to 1..64 and tempo to 20..400 with the prompt fallbacks", () => {
    expect(barsFromDuration(0, 96)).toBe(1);
    expect(barsFromDuration(-5, 96)).toBe(1);
    expect(barsFromDuration(1000, 96)).toBe(64);
    expect(durationSecondsFromBars(0, 96)).toBe(3);
    expect(durationSecondsFromBars(999, 96)).toBe(160);
    expect(normalizeTempo(Number.NaN)).toBe(96);
    expect(normalizeTempo(1)).toBe(20);
    expect(normalizeTempo(999)).toBe(400);
    expect(barsFromDuration(20, 999)).toBe(33);
    expect(barsFromDuration(20, 1)).toBe(2);
    expect(durationSecondsFromBars(8, Number.NaN)).toBe(20);
  });

  it("falls back to the default bars for NaN or non-finite seconds", () => {
    expect(barsFromDuration(Number.NaN, 96)).toBe(DEFAULT_BRIEF.bars);
    expect(barsFromDuration(Number.POSITIVE_INFINITY, 96)).toBe(DEFAULT_BRIEF.bars);
  });

  it("keeps the prompt in sync with the converted bars and ticks", () => {
    const seconds = durationSecondsFromBars(8, 96);
    const bars = barsFromDuration(seconds, 96);
    const text = buildPrompt({ ...brief, bars, tempo: 96 });
    expect(text).toContain("Bars: 8");
    expect(text).toContain("length_ticks = 15360");

    const bars120 = barsFromDuration(30, 120);
    expect(bars120).toBe(15);
    const text120 = buildPrompt({ ...brief, bars: bars120, tempo: 120 });
    expect(text120).toContain("Bars: 15");
    expect(text120).toContain("length_ticks = 28800");
  });

  it("carries seconds past 59 into minutes", () => {
    expect(durationSecondsFromPart(0, "seconds", "75")).toBe(75);
    expect(Math.floor(75 / 60)).toBe(1);
    expect(75 % 60).toBe(15);
    expect(durationSecondsFromPart(92, "seconds", "75")).toBe(135);
    expect(Math.floor(135 / 60)).toBe(2);
    expect(135 % 60).toBe(15);
  });

  it("keeps the second remainder when editing minutes", () => {
    expect(durationSecondsFromPart(92, "minutes", "2")).toBe(152);
    expect(durationSecondsFromPart(92, "minutes", "0")).toBe(32);
    expect(durationSecondsFromPart(92, "minutes", "99")).toBe(99 * 60 + 32);
    expect(durationSecondsFromPart(0, "minutes", "150")).toBe(99 * 60);
  });

  it("combines minutes and seconds edits", () => {
    let total = 0;
    total = durationSecondsFromPart(total, "minutes", "1");
    expect(total).toBe(60);
    total = durationSecondsFromPart(total, "seconds", "75");
    expect(total).toBe(135);
    total = durationSecondsFromPart(total, "minutes", "3");
    expect(total).toBe(195);
    expect(`${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`).toBe("3:15");
  });

  it("caps the total duration at 99:59", () => {
    expect(MAX_DURATION_SECONDS).toBe(99 * 60 + 59);
    expect(durationSecondsFromPart(99 * 60, "seconds", "200")).toBe(MAX_DURATION_SECONDS);
    expect(durationSecondsFromPart(MAX_DURATION_SECONDS, "seconds", "1")).toBe(99 * 60 + 1);
    expect(durationSecondsFromPart(99 * 60 + 30, "seconds", "75")).toBe(MAX_DURATION_SECONDS);
    expect(durationSecondsFromPart(99 * 60 + 30, "minutes", "200")).toBe(
      99 * 60 + 30,
    );
  });

  it("treats negative, empty, NaN and fractional inputs as floored non-negative numbers", () => {
    expect(durationSecondsFromPart(92, "minutes", "")).toBe(32);
    expect(durationSecondsFromPart(92, "seconds", "")).toBe(60);
    expect(durationSecondsFromPart(92, "seconds", "-5")).toBe(60);
    expect(durationSecondsFromPart(92, "minutes", "-5")).toBe(32);
    expect(durationSecondsFromPart(0, "minutes", Number.NaN)).toBe(0);
    expect(durationSecondsFromPart(0, "seconds", "abc")).toBe(0);
    expect(durationSecondsFromPart(0, "minutes", "2.9")).toBe(120);
    expect(durationSecondsFromPart(0, "seconds", "5.9")).toBe(5);
    expect(durationSecondsFromPart(Number.NaN, "minutes", "1")).toBe(60);
    expect(durationSecondsFromPart(-30, "seconds", "5")).toBe(5);
  });

  it("pins the known ±1 bar round-trip rounding edge above ~242 BPM", () => {
    expect(durationSecondsFromBars(1, 400)).toBe(1);
    expect(barsFromDuration(1, 400)).toBe(2);
    expect(durationSecondsFromBars(6, 400)).toBe(4);
    expect(barsFromDuration(4, 400)).toBe(7);
  });

  it("recomputes bars from the same duration when tempo changes", () => {
    expect(barsFromDuration(20, 120)).toBe(10);
    expect(barsFromDuration(20, 60)).toBe(5);
  });
});

describe("buildPrompt", () => {
  const prompt = buildPrompt(brief);

  it("includes every brief value", () => {
    expect(prompt).toContain("village");
    expect(prompt).toContain("jrpg");
    expect(prompt).toContain("gentle");
    expect(prompt).toContain("flute, strings");
    expect(prompt).toContain("night market");
    expect(prompt).toContain("Bars: 8");
    expect(prompt).toContain("96 BPM");
  });

  it("states the schema rules the model must follow", () => {
    expect(prompt).toContain("schema_version");
    expect(prompt).toContain('"1.0"');
    expect(prompt).toContain("ppq");
    expect(prompt).toContain("length_ticks");
    expect(prompt).toContain("pitch 0–127");
    expect(prompt).toContain("velocity 1–127");
    expect(prompt).toContain("duration_ticks ≥ 1");
    expect(prompt).toContain("metadata.source.kind");
    expect(prompt).toContain("Output exactly one JSON object");
  });

  it("points instrument_ref at the built-in synth presets", () => {
    expect(prompt).toContain("synth_8bit");
    for (const preset of ["square_lead", "triangle_bass", "noise_perc"]) {
      expect(prompt).toContain(preset);
    }
    const example = exampleFrom(prompt) as {
      tracks: { instrument_ref: { source_id: string; preset: string } }[];
    };
    expect(example.tracks.map((track) => track.instrument_ref)).toEqual([
      { source_id: "synth_8bit", preset: "square_lead" },
      { source_id: "synth_8bit", preset: "triangle_bass" },
    ]);
  });

  it("states the key enum, section and harmony shapes", () => {
    expect(prompt).toContain("key = {tonic, mode}");
    expect(prompt).toContain("C / C# / Db");
    expect(prompt).toContain("Bb / B");
    expect(prompt).toContain("mixolydian");
    expect(prompt).toContain("sections are optional");
    expect(prompt).toContain("{id, name, start_tick, end_tick}");
    expect(prompt).toContain("sorted by start_tick ascending");
    expect(prompt).toContain("non-overlapping");
    expect(prompt).toContain('{ "points": [{ "tick": 0, "value": 0.35 }, { "tick": 1920, "value": 0.55 }] }');
    expect(prompt).toContain("at least 2 points");
    expect(prompt).toContain("never encode intensity as a number");
    expect(prompt).toContain("harmony is optional");
    expect(prompt).toContain("chords: [{id, symbol, start_tick, duration_ticks}]");
    expect(prompt).toContain("progressions?");
    expect(prompt).toContain("tags is string[] (≤20 items, each 1–40)");
  });

  it("states the hard constraints for real output values", () => {
    expect(prompt).toContain("Hard constraints");
    expect(prompt).toContain("fixed at 2 bars / 3840 ticks");
    expect(prompt).toContain("do not copy 3840");
    expect(prompt).toContain("length_ticks must be 15360");
    expect(prompt).toContain("loop.end_tick must be 15360");
    expect(prompt).toContain("fresh ids unique across the whole project");
    expect(prompt).toContain("created_at/updated_at");
  });

  it("clamps bars and tempo", () => {
    const high = buildPrompt({ ...brief, bars: 999, tempo: 999 });
    expect(high).toContain("Bars: 64");
    expect(high).toContain("length_ticks = 122880");
    expect(high).toContain("400 BPM");

    const low = buildPrompt({ ...brief, bars: 0, tempo: 1 });
    expect(low).toContain("Bars: 1");
    expect(low).toContain("length_ticks = 1920");
    expect(low).toContain("20 BPM");
  });

  it("falls back to default bars/tempo for empty or NaN input", () => {
    const text = buildPrompt({ ...brief, bars: Number.NaN, tempo: Number.NaN });
    expect(text).toContain("Bars: 8");
    expect(text).toContain("96 BPM");
  });

  it("changes the loop example when loop is off", () => {
    const on = buildPrompt({ ...brief, loop: true });
    const off = buildPrompt({ ...brief, loop: false });
    expect(on).not.toEqual(off);
    expect(on).toContain('"end_tick": 15360');
    expect(on).toContain('"loop"');
    expect(off).toContain("omit the loop field");
    expect(off).not.toContain('"loop":');
  });

  it("uses the default brief when no fields are set", () => {
    const text = buildPrompt(DEFAULT_BRIEF);
    expect(text).toContain("Bars: 8");
    expect(text).toContain("96 BPM");
    expect(text).toContain("(not specified)");
  });

  it("has no CJK text for an English brief", () => {
    expect(prompt).not.toMatch(/[\u4e00-\u9fff]/);
    expect(prompt).not.toMatch(/[\u3000-\u303f\uff00-\uffef]/);
  });

  it("embeds a Chinese brief verbatim inside the English template", () => {
    const chineseBrief = buildPrompt({
      ...brief,
      scene: "村庄",
      style: "8-bit",
      mood: "紧张",
      instruments: "长笛、弦乐",
      description: "夜晚市场，战斗切换",
    });
    for (const value of ["村庄", "8-bit", "紧张", "长笛、弦乐", "夜晚市场，战斗切换"]) {
      expect(chineseBrief).toContain(value);
    }
    expect(chineseBrief).toContain("any language");
    expect(chineseBrief).toContain("Output exactly one JSON object");
    expect(chineseBrief).toContain("schema_version");
    expect(chineseBrief).not.toContain("只输出一个 JSON 对象");
    expect(chineseBrief).toContain("Scene/purpose: 村庄");
  });

  it("ends with a valid example project", () => {
    const text = buildPrompt({ ...brief, bars: 8, loop: true });
    const example = exampleFrom(text) as {
      schema_version: string;
      ppq: number;
      tempo: number;
      length_ticks: number;
      loop?: { start_tick: number; end_tick: number };
      tracks: { role: string; notes: { pitch: number; start_tick: number; duration_ticks: number; velocity: number }[] }[];
    };
    expect(example.schema_version).toBe("1.0");
    expect(example.ppq).toBe(480);
    expect(example.tempo).toBe(96);
    expect(example.length_ticks).toBe(3840);
    expect(example.loop).toEqual({ start_tick: 0, end_tick: 3840 });
    expect(example.tracks.length).toBe(2);
    for (const track of example.tracks) {
      expect(["melody", "harmony", "bass", "rhythm", "pad", "percussion", "other"]).toContain(
        track.role,
      );
      for (const note of track.notes) {
        expect(note.pitch).toBeGreaterThanOrEqual(0);
        expect(note.pitch).toBeLessThanOrEqual(127);
        expect(note.velocity).toBeGreaterThanOrEqual(1);
        expect(note.velocity).toBeLessThanOrEqual(127);
        expect(note.start_tick + note.duration_ticks).toBeLessThanOrEqual(example.length_ticks);
      }
    }
  });

  it("passes the formal JSON Schema for loop on/off and the demo fixture", () => {
    for (const loop of [true, false]) {
      const text = buildPrompt({ ...brief, bars: 8, tempo: 120, loop });
      expectSchemaValid(exampleFrom(text));
    }
    expectSchemaValid(demo);
  });

  it("rejects a single-point intensity (the schema needs at least 2)", () => {
    const example = exampleFrom(buildPrompt(brief)) as {
      sections: { intensity: { points: { tick: number; value: number }[] } }[];
    };
    example.sections[0].intensity.points = [{ tick: 0, value: 0.5 }];
    expect(validate(example)).toBe(false);
  });

  it("lists only the built-in source and shortlist rules when nothing is selected", () => {
    const lines = prompt.split("\n");
    const catalogHeader = lines.indexOf("## Sound source catalog (filtered shortlist)");
    expect(catalogHeader).toBeGreaterThan(-1);
    const exampleHeader = lines.findIndex((line) => line.startsWith("## Example"));
    const catalogSection = lines.slice(catalogHeader, exampleHeader).join("\n");
    expect(catalogSection).toContain(
      "filtered shortlist for the current request, not the full list of installed sound sources or presets",
    );
    expect(catalogSection).toContain("only the listed (source_id, preset) pairs");
    expect(catalogSection).toContain("never invent a source_id or preset");
    expect(catalogSection).toContain("No non-built-in candidate is available");
    expect(catalogSection).toContain("fallback");
    expect(catalogSection).toContain(
      "- id=synth_8bit | name=Built-in 8-bit Synth | type=synth | tags=8-bit,chiptune,synth,retro,electronic | default=square_lead | presets=square_lead=Square Lead [tags: lead]; triangle_bass=Triangle Bass [tags: bass]; noise_perc=Noise Percussion [tags: percussion]",
    );
    expect(lines.filter((line) => line.startsWith("- id="))).toHaveLength(1);
  });

  it("lists selected sources as a filtered shortlist before the built-in fallback", () => {
    const selected = {
      id: "sf2_gm_basic",
      name: "Example GM SoundFont",
      version: "1.0.0",
      builtin: false,
      type: "sf2",
      license_name: "Unknown",
      license_url: "",
      license_attribution: "",
      commercial_use: "unknown",
      tags: ["orchestral", "warm"],
      default_preset: "flute",
      import_group: "",
      presets: [
        { id: "flute", name: "Flute", tags: ["melody"] },
        { id: "piano", name: "Piano", tags: ["keys"] },
        { id: "brass", name: "Brass", tags: ["brass"] },
      ],
    };
    const text = buildPrompt({ ...brief, instruments: "flute, piano" }, [selected]);
    const catalogLines = text.split("\n").filter((line) => line.startsWith("- id="));
    expect(catalogLines).toEqual([
      "- id=sf2_gm_basic | name=Example GM SoundFont | type=sf2 | tags=orchestral,warm | default=flute | presets=flute=Flute [tags: melody]; piano=Piano [tags: keys]",
      "- id=synth_8bit | name=Built-in 8-bit Synth | type=synth | tags=8-bit,chiptune,synth,retro,electronic | default=square_lead | presets=square_lead=Square Lead [tags: lead]; triangle_bass=Triangle Bass [tags: bass]; noise_perc=Noise Percussion [tags: percussion]",
    ]);
    expect(text).not.toContain("brass=Brass");
    expect(text).not.toContain("other_source");
    expect(text).not.toContain("guitar=Guitar");
    expect(text).toContain("user's manually selected preferred sources");
    expect(text).toContain("do not have to use all of them, or any of them");
    expect(text).toContain("always available as a fallback");
    const example = exampleFrom(text) as {
      tracks: { instrument_ref: { source_id: string; preset: string } }[];
    };
    expect(example.tracks.map((track) => track.instrument_ref)).toEqual([
      { source_id: "synth_8bit", preset: "square_lead" },
      { source_id: "synth_8bit", preset: "triangle_bass" },
    ]);
  });

  it("places stable-ID music preferences after the brief and before the catalog", () => {
    const text = buildPrompt(
      { ...brief, instruments: "" },
      [],
      {
        preferences: {
          instruments: ["flute", "unknown", "flute", "piano"],
          styles: ["jrpg", "chiptune", "jrpg"],
          moods: ["not-a-mood"],
          timbres: ["warm"],
        },
      },
    );
    const briefIndex = text.indexOf("## Brief");
    const preferencesIndex = text.indexOf("## Music preferences");
    const catalogIndex = text.indexOf("## Sound source catalog (filtered shortlist)");
    expect(briefIndex).toBeGreaterThan(-1);
    expect(briefIndex).toBeLessThan(preferencesIndex);
    expect(preferencesIndex).toBeLessThan(catalogIndex);
    expect(text.slice(preferencesIndex, catalogIndex).trim()).toBe(
      [
        "## Music preferences",
        "Treat these as soft creative guidance only; do not add preference fields to the project JSON.",
        "- Instruments: piano, flute",
        "- Styles: chiptune, jrpg",
        "- Moods: (not specified)",
        "- Timbres: warm",
        "",
        "## Style guidance",
        "These style suggestions are soft arrangement guidance, not hard rules; do not add extra JSON fields.",
        `- chiptune: ${STYLE_GUIDANCE.chiptune}`,
        `- jrpg: ${STYLE_GUIDANCE.jrpg}`,
      ].join("\n"),
    );
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it("uses available sources only for local auto matching and only lists selected metadata", () => {
    const text = buildPrompt(
      { ...brief, instruments: "" },
      [],
      {
        preferences: { instruments: ["piano"], styles: [], moods: [], timbres: [] },
        availableSources: [
          {
            id: "local_piano",
            name: "Local Piano",
            version: "1.0.0",
            builtin: false,
            type: "sf2",
            license_name: "Unknown",
            license_url: "",
            license_attribution: "",
            commercial_use: "unknown",
            tags: [],
            default_preset: "piano",
            import_group: "",
            presets: [{ id: "piano", name: "Piano", tags: [] }],
          },
          {
            id: "private_unselected",
            name: "Private Unselected Source",
            version: "1.0.0",
            builtin: false,
            type: "sf2",
            license_name: "Unknown",
            license_url: "",
            license_attribution: "",
            commercial_use: "unknown",
            tags: ["private-tag"],
            default_preset: "secret",
            import_group: "",
            presets: [{ id: "secret", name: "Secret Flute", tags: [] }],
          },
        ],
      },
    );
    expect(text).toContain("deterministic matches of the instrument preferences against source/preset ids, names and tags");
    expect(text).toContain("id=local_piano");
    expect(text).not.toContain("private_unselected");
    expect(text).not.toContain("Private Unselected Source");
    expect(text).not.toContain("private-tag");
    expect(text).not.toContain("secret=Secret Flute");
  });

  it("never includes provider settings or secrets", () => {
    for (const text of [prompt, buildPrompt(brief, [])]) {
      expect(text).not.toContain("apiKey");
      expect(text).not.toContain("api_key");
      expect(text).not.toContain("Authorization");
      expect(text).not.toContain("Bearer");
      expect(text).not.toContain("baseUrl");
    }
  });

  it("lists all installed sources and every preset in allSources mode", () => {
    const manyPresets = Array.from({ length: 320 }, (_, index) => ({
      id: `p${String(index).padStart(3, "0")}`,
      name: `Preset ${index}`,
      tags: index % 2 === 0 ? ["lead", "warm"] : [],
      program: 900 + index,
      bank: 77,
    }));
    const many = {
      ...sourceSummary("many", manyPresets, {
        name: "Many Library",
        default_preset: "p100",
        tags: ["orchestral", "warm"],
        license_name: "SECRET_LICENSE_NAME",
        license_url: "https://license.example/secret",
        license_attribution: "SECRET_ATTRIBUTION",
        commercial_use: "not_allowed",
      }),
      path: "SECRET_PATH.sf2",
      description: "SECRET_DESCRIPTION",
      program: 999,
      bank: 55,
    } as unknown as SoundSourceSummary;
    const alpha = sourceSummary(
      "alpha",
      [
        { id: "z_preset", name: "Z Preset", tags: ["ambient"] },
        { id: "a_preset", name: "A Preset", tags: [] },
      ],
      { name: "Alpha Library", default_preset: "missing", tags: ["strings", "warm"] },
    );
    const beta = sourceSummary("beta", [{ id: "b", name: "B", tags: ["bass"] }], {
      default_preset: "b",
    });
    const gamma = sourceSummary("gamma", [{ id: "g", name: "G", tags: ["lead"] }], {
      default_preset: "g",
    });
    const delta = sourceSummary("delta", [{ id: "d", name: "D", tags: [] }], {
      default_preset: "d",
    });
    const manualOnly = sourceSummary("manual_only", [{ id: "m", name: "M", tags: [] }], {
      default_preset: "m",
    });
    const text = buildPrompt(
      { ...brief, instruments: "" },
      [manualOnly],
      {
        allSources: true,
        availableSources: [gamma, many, delta, alpha, beta],
        preferences: { instruments: ["piano"], styles: ["jazz"], moods: [], timbres: ["dark"] },
      },
    );

    expect(text).toContain("## Sound source catalog (all installed local sources and presets)");
    expect(text).not.toContain("filtered shortlist");
    expect(text).not.toContain("up to 3");
    expect(text).not.toContain("up to 16");
    expect(text).toContain(
      "This catalog is the complete list of every installed non-built-in sound source and all of its presets for the current request. No source count limit, preset count limit, or keyword filtering is applied.",
    );
    expect(text).toContain("You may freely choose any listed (source_id, preset) pair for instrument_ref");
    expect(text).toContain("never invent or reference a source_id or preset that is not listed");
    expect(text).toContain("not filtered or ranked by manual selection or music preferences");
    expect(text).toContain("synth_8bit is always listed last and remains the fallback");
    expect(text).toContain(
      [
        "## Music preferences",
        "Treat these as soft creative guidance only; do not add preference fields to the project JSON.",
        "- Instruments: piano",
        "- Styles: jazz",
        "- Moods: (not specified)",
        "- Timbres: dark",
      ].join("\n"),
    );

    const catalogLines = text.split("\n").filter((line) => line.startsWith("- id="));
    expect(catalogLines.map((line) => line.match(/^- id=([^ ]+)/)?.[1])).toEqual([
      "alpha",
      "beta",
      "delta",
      "gamma",
      "many",
      "synth_8bit",
    ]);
    expect(catalogLines.filter((line) => line.includes("id=synth_8bit"))).toHaveLength(1);
    expect(catalogLines[0]).toBe(
      "- id=alpha | name=Alpha Library | type=sf2 | tags=strings,warm | default=- | presets=z_preset=Z Preset [tags: ambient]; a_preset=A Preset",
    );
    expect(text).toContain("z_preset=Z Preset [tags: ambient]");
    expect(text).toContain("a_preset=A Preset");
    expect(text).not.toContain("a_preset=A Preset [tags");
    expect(text).toContain("b=B [tags: bass]");
    expect(catalogLines[catalogLines.length - 1]).toContain(
      "square_lead=Square Lead [tags: lead]; triangle_bass=Triangle Bass [tags: bass]; noise_perc=Noise Percussion [tags: percussion]",
    );

    const manyLine = catalogLines[4];
    expect(manyLine).toContain("default=p100 | presets=p000=Preset 0 [tags: lead,warm]; p001=Preset 1;");
    expect(manyLine).toContain("p319=Preset 319");
    expect(manyLine.split("presets=")[1].split("; ")).toHaveLength(320);

    expect(text).not.toContain("manual_only");
    expect(text).not.toContain("SECRET_LICENSE_NAME");
    expect(text).not.toContain("license.example");
    expect(text).not.toContain("SECRET_ATTRIBUTION");
    expect(text).not.toContain("SECRET_PATH");
    expect(text).not.toContain("SECRET_DESCRIPTION");
    expect(text).not.toContain("not_allowed");
    expect(text).not.toContain("program");
    expect(text).not.toContain("bank");
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    expect(text).not.toContain("apiKey");
    expect(text).not.toContain("Authorization");
    expect(text).not.toContain("Bearer");
    expect(text).not.toContain("baseUrl");
    expectSchemaValid(exampleFrom(text));
  });

  it("falls back to shortlist/builtin-only copy when allSources has no usable sources", () => {
    const builtin = sourceSummary(
      "synth_8bit",
      [{ id: "square_lead", name: "Square Lead", tags: ["lead"] }],
      { name: "Built-in 8-bit Synth", builtin: true, default_preset: "square_lead" },
    );
    const noPresets = sourceSummary("empty", []);
    const manual = sourceSummary("manual_only", [{ id: "m", name: "M", tags: [] }], {
      default_preset: "m",
    });
    const cases = [
      {
        availableSources: [],
        reason: "no local source summaries are available",
      },
      {
        availableSources: [builtin],
        reason: "no local source summaries are available",
      },
      {
        availableSources: [builtin, noPresets],
        reason: "no local source has usable preset summaries",
      },
    ];
    for (const { availableSources, reason } of cases) {
      const text = buildPrompt({ ...brief, instruments: "piano" }, [manual], {
        allSources: true,
        availableSources,
        preferences: { instruments: ["piano"], styles: [], moods: [], timbres: [] },
      });
      expect(text).toContain("## Sound source catalog (filtered shortlist)");
      expect(text).not.toContain("## Sound source catalog (all installed local sources and presets)");
      expect(text).toContain(
        "This catalog is a filtered shortlist for the current request, not the full list of installed sound sources or presets.",
      );
      expect(text).not.toContain("complete list of every installed non-built-in sound source");
      expect(text).not.toContain(
        "No source count limit, preset count limit, or keyword filtering is applied.",
      );
      expect(text).not.toContain(
        "You may freely choose any listed (source_id, preset) pair for instrument_ref",
      );
      expect(text).not.toContain(
        "The listed non-built-in sources are not filtered or ranked by manual selection or music preferences",
      );
      expect(text).not.toContain("synth_8bit is always listed last and remains the fallback");
      expect(text).toContain(
        `No non-built-in candidate is available for this request because ${reason}`,
      );
      expect(text).not.toContain("manual_only");
      const catalogLines = text.split("\n").filter((line) => line.startsWith("- id="));
      expect(catalogLines).toHaveLength(1);
      expect(catalogLines[0]).toContain("id=synth_8bit");
    }
  });

  it("keeps the filtered shortlist and preset tags when allSources is false", () => {
    const src = sourceSummary(
      "short",
      [
        { id: "flute", name: "Flute", tags: ["lead", "warm"] },
        { id: "brass", name: "Brass", tags: [] },
      ],
      { default_preset: "flute" },
    );
    const text = buildPrompt(
      { ...brief, instruments: "flute" },
      [],
      {
        allSources: false,
        preferences: { instruments: ["flute"], styles: [], moods: [], timbres: [] },
        availableSources: [src],
      },
    );
    expect(text).toContain("## Sound source catalog (filtered shortlist)");
    expect(text).not.toContain("## Sound source catalog (all installed local sources and presets)");
    expect(text).toContain(
      "filtered shortlist for the current request, not the full list of installed sound sources or presets",
    );
    expect(text).toContain("up to 3 candidates");
    expect(text).toContain("flute=Flute [tags: lead,warm]");
    expect(text).toContain("square_lead=Square Lead [tags: lead]");
  });

  it("adds the Timbres (free text) Brief line before Additional description and tolerates legacy briefs", () => {
    expect(DEFAULT_BRIEF.timbres).toBe("");
    const text = buildPrompt({ ...brief, instruments: "flute", timbres: "warm, airy" });
    const briefStart = text.indexOf("## Brief");
    const preferencesStart = text.indexOf("## Music preferences");
    expect(briefStart).toBeGreaterThan(-1);
    expect(text.slice(briefStart, preferencesStart)).toContain(
      "- Preferred instruments: flute\n- Timbres (free text): warm, airy\n- Additional description: night market",
    );
    expect(buildPrompt({ ...brief, timbres: "" })).toContain("- Timbres (free text): (not specified)");

    const legacy = { ...brief } as Partial<AiBrief>;
    delete legacy.timbres;
    expect(buildPrompt(legacy as AiBrief)).toContain("- Timbres (free text): (not specified)");
    expect(buildPrompt({ ...brief, timbres: 42 as unknown as string })).toContain(
      "- Timbres (free text): (not specified)",
    );
  });

  it("omits Style guidance without selected Styles IDs, even with free-text style", () => {
    const text = buildPrompt({ ...brief, style: "chiptune jazz orchestral" });
    expect(text).not.toContain("## Style guidance");
    expect(text).not.toContain("These style suggestions are soft arrangement guidance");
    expect(text).toContain("- Style: chiptune jazz orchestral");
  });

  it("emits Style guidance in option-table order between Music preferences and the catalog", () => {
    const text = buildPrompt(
      { ...brief, style: "chiptune" },
      [],
      {
        preferences: {
          instruments: [],
          styles: ["jazz", "unknown", "chiptune", "jazz"],
          moods: [],
          timbres: [],
        },
      },
    );
    const preferencesIndex = text.indexOf("## Music preferences");
    const guidanceIndex = text.indexOf("## Style guidance");
    const catalogIndex = text.indexOf("## Sound source catalog (filtered shortlist)");
    expect(preferencesIndex).toBeGreaterThan(-1);
    expect(guidanceIndex).toBeGreaterThan(preferencesIndex);
    expect(guidanceIndex).toBeLessThan(catalogIndex);
    expect(text.slice(guidanceIndex, catalogIndex).trim()).toBe(
      [
        "## Style guidance",
        "These style suggestions are soft arrangement guidance, not hard rules; do not add extra JSON fields.",
        `- chiptune: ${STYLE_GUIDANCE.chiptune}`,
        `- jazz: ${STYLE_GUIDANCE.jazz}`,
      ].join("\n"),
    );
    expect(text).not.toContain("preferences\":");
    expect(text).not.toContain("style_hints");
  });

  it("uses the same Style guidance in allSources and builtin-only prompts", () => {
    const src = sourceSummary("alpha", [{ id: "a", name: "A", tags: [] }], {
      default_preset: "a",
    });
    const base = { ...brief, instruments: "" };
    const preferences = {
      instruments: [],
      styles: ["electronic"],
      moods: [],
      timbres: [],
    };
    const guidance = [
      "## Style guidance",
      "These style suggestions are soft arrangement guidance, not hard rules; do not add extra JSON fields.",
      `- electronic: ${STYLE_GUIDANCE.electronic}`,
    ].join("\n");

    const all = buildPrompt(base, [], {
      allSources: true,
      availableSources: [src],
      preferences,
    });
    expect(all).toContain(guidance);
    expect(all.indexOf(guidance)).toBeLessThan(
      all.indexOf("## Sound source catalog (all installed local sources and presets)"),
    );

    const builtinOnly = buildPrompt(base, [], { preferences });
    expect(builtinOnly).toContain(guidance);
    expect(builtinOnly.indexOf(guidance)).toBeLessThan(
      builtinOnly.indexOf("## Sound source catalog (filtered shortlist)"),
    );
  });

  it("counts Style guidance text toward the 12000-character large prompt threshold", () => {
    const base = { ...brief, description: "y" };
    const baseText = buildPrompt(base);
    const padLength = 12000 - baseText.length + 1;
    expect(padLength).toBeGreaterThan(0);
    const padded = { ...base, description: "x".repeat(padLength) };
    const withoutGuidance = buildPrompt(padded);
    expect(withoutGuidance.length).toBe(12000);
    expect(isLargePrompt(withoutGuidance)).toBe(false);

    const withGuidance = buildPrompt(padded, [], {
      preferences: { instruments: [], styles: ["chiptune"], moods: [], timbres: [] },
    });
    expect(withGuidance).toContain("## Style guidance");
    expect(withGuidance.length).toBeGreaterThan(12000);
    expect(isLargePrompt(withGuidance)).toBe(true);
  });

  it("exports the 12000-character threshold and isLargePrompt boundaries", () => {
    expect(LARGE_PROMPT_CHAR_THRESHOLD).toBe(12000);
    expect(isLargePrompt("")).toBe(false);
    expect(isLargePrompt("x".repeat(12000))).toBe(false);
    expect(isLargePrompt("x".repeat(12001))).toBe(true);
    expect(isLargePrompt("😀".repeat(6000))).toBe(false);
    expect(isLargePrompt("😀".repeat(6000) + "x")).toBe(true);
  });

  it("flags a 300+ preset full catalog prompt as large but not small or built-in prompts", () => {
    const presets = Array.from({ length: 320 }, (_, index) => ({
      id: `p${String(index).padStart(3, "0")}`,
      name: `Preset ${index}`,
      tags: index % 2 === 0 ? ["lead", "warm"] : [],
    }));
    const many = sourceSummary("many", presets, { default_preset: "p000" });
    const fullText = buildPrompt(brief, [], { allSources: true, availableSources: [many] });
    expect(fullText.length).toBeGreaterThan(LARGE_PROMPT_CHAR_THRESHOLD);
    expect(isLargePrompt(fullText)).toBe(true);

    const small = sourceSummary("small", [{ id: "a", name: "A", tags: ["lead"] }], {
      default_preset: "a",
    });
    const smallText = buildPrompt(brief, [], { allSources: true, availableSources: [small] });
    expect(isLargePrompt(smallText)).toBe(false);
    expect(isLargePrompt(buildPrompt(brief))).toBe(false);

    const longShortlist = buildPrompt({ ...brief, description: "x".repeat(13000) }, [small]);
    expect(isLargePrompt(longShortlist)).toBe(true);
  });
});

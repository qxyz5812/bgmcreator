import { describe, expect, it } from "vitest";

import demo from "../crates/music-core/tests/fixtures/demo.json";
import { parseProject, applyProjectToJson, FALLBACK_SOURCE_ID, fallbackPresetForRole, KEY_TONICS, tonicDelta, type ProjectPatch } from "./project";

describe("parseProject", () => {
  it("parses the demo project", () => {
    const { project, error } = parseProject(JSON.stringify(demo));
    expect(error).toBeNull();
    expect(project?.id).toBe("prj_demo_001");
  });

  it("explains an adaptive manifest and names the project file", () => {
    const text = JSON.stringify({ format: "okameinko-adaptive", project_id: "prj_demo_001" });
    expect(parseProject(text).error).toBe(
      "This is an adaptive package manifest, not a project. Open the project JSON that contains schema_version, not prj_demo_001.adaptive.json.",
    );
  });

  it("explains a WAV manifest and names the project file", () => {
    const text = JSON.stringify({ format: "okameinko-wav", project_id: "prj_demo_001" });
    expect(parseProject(text).error).toBe(
      "This is a WAV export manifest, not a project. Open the project JSON that contains schema_version, not prj_demo_001.manifest.json.",
    );
  });

  it("still reports a missing schema_version", () => {
    expect(parseProject('{"id":"x"}').error).toBe("Missing schema_version.");
  });

  it("parses the demo sections as name/start_tick pairs", () => {
    const { project } = parseProject(JSON.stringify(demo));
    expect(project?.sections).toEqual([
      { name: "主题 A", start_tick: 0 },
      { name: "主题 A'", start_tick: 3840 },
    ]);
  });

  it("skips bad sections without failing or dropping other fields", () => {
    const text = JSON.stringify({
      ...demo,
      sections: [
        { id: "sec_a", name: "A", start_tick: 0 },
        { name: 1, start_tick: 5 },
        { name: "B" },
        { name: "C", start_tick: "9" },
        null,
        "x",
      ],
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.sections).toEqual([{ name: "A", start_tick: 0 }]);
    expect(project?.tracks).toHaveLength(3);
  });

  it("leaves sections undefined when the field is missing or not an array", () => {
    expect(parseProject(JSON.stringify({ ...demo, sections: undefined })).project?.sections).toBeUndefined();
    expect(parseProject(JSON.stringify({ ...demo, sections: "nope" })).project?.sections).toBeUndefined();
  });

  it("parses track.stem_id and adaptive.stems id/name pairs", () => {
    const text = JSON.stringify({
      ...demo,
      adaptive: { stems: [{ id: "stem_low", name: "Low layer" }] },
      tracks: demo.tracks.map((track, index) =>
        index === 0 ? { ...track, stem_id: "stem_low" } : track,
      ),
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.tracks[0].stem_id).toBe("stem_low");
    expect(project?.tracks[1].stem_id).toBeUndefined();
    expect(project?.adaptive).toEqual({ stems: [{ id: "stem_low", name: "Low layer" }] });
  });

  it("skips bad stem entries and non-string stem_ids without failing", () => {
    const text = JSON.stringify({
      ...demo,
      adaptive: {
        stems: [{ id: "stem_a", name: "A" }, { id: 1, name: "B" }, { id: "stem_c" }, null, "x"],
      },
      tracks: demo.tracks.map((track, index) =>
        index === 0 ? { ...track, stem_id: 42 } : track,
      ),
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.tracks[0].stem_id).toBeUndefined();
    expect(project?.adaptive).toEqual({ stems: [{ id: "stem_a", name: "A" }] });
  });

  it("leaves adaptive undefined when the block is missing, not an object, or has no stems array", () => {
    expect(parseProject(JSON.stringify({ ...demo, adaptive: undefined })).project?.adaptive).toBeUndefined();
    expect(parseProject(JSON.stringify({ ...demo, adaptive: "nope" })).project?.adaptive).toBeUndefined();
    expect(parseProject(JSON.stringify({ ...demo, adaptive: { stems: "nope" } })).project?.adaptive).toBeUndefined();
  });

  it("parses v1.2 segments/parameters/transitions and preserves section_id only when present", () => {
    const { project, error } = parseProject(
      JSON.stringify({
        ...demo,
        adaptive: {
          segments: [
            { id: "seg_a", name: "Theme A", start_tick: 0, end_tick: 3840, section_id: "sec_a" },
            { id: "seg_b", name: "Theme A'", start_tick: 3840, end_tick: 7680 },
          ],
          parameters: [{ id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 }],
          transitions: [
            {
              id: "tr_a_b",
              from_segment_id: "seg_a",
              to_segment_id: "seg_b",
              kind: "crossfade",
              duration_ticks: 960,
            },
          ],
        },
      }),
    );
    expect(error).toBeNull();
    expect(project?.adaptive).toEqual({
      segments: [
        { id: "seg_a", name: "Theme A", start_tick: 0, end_tick: 3840, section_id: "sec_a" },
        { id: "seg_b", name: "Theme A'", start_tick: 3840, end_tick: 7680 },
      ],
      parameters: [{ id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 }],
      transitions: [
        {
          id: "tr_a_b",
          from_segment_id: "seg_a",
          to_segment_id: "seg_b",
          kind: "crossfade",
          duration_ticks: 960,
        },
      ],
    });
  });

  it("records empty v1.2 arrays so the exporter can treat them as absent", () => {
    const { project } = parseProject(
      JSON.stringify({ ...demo, adaptive: { segments: [], parameters: [], transitions: [] } }),
    );
    expect(project?.adaptive).toEqual({ segments: [], parameters: [], transitions: [] });
    expect(project?.adaptive?.invalid).toBeUndefined();
  });

  it.each([
    ["a non-array block", { segments: "nope" }, /adaptive\.segments must be an array/],
    ["a non-object entry", { segments: [null] }, /adaptive\.segments\[0\] must be an object/],
    [
      "a missing required field",
      { parameters: [{ id: "p", name: "value", min: 0, max: 1 }] },
      /adaptive\.parameters\[0\] \(id "p"\): "default" must be a finite number/,
    ],
    [
      "a non-integer segment tick",
      { segments: [{ id: "seg", name: "S", start_tick: 0.5, end_tick: 10 }] },
      /adaptive\.segments\[0\] \(id "seg"\): "start_tick" must be an integer/,
    ],
    [
      "a non-string section_id",
      { segments: [{ id: "seg", name: "S", start_tick: 0, end_tick: 10, section_id: 7 }] },
      /adaptive\.segments\[0\] \(id "seg"\): "section_id" must be a string/,
    ],
    [
      "a non-integer transition duration",
      {
        transitions: [
          {
            id: "tr",
            from_segment_id: "seg",
            to_segment_id: "seg",
            kind: "cut",
            duration_ticks: 1.5,
          },
        ],
      },
      /adaptive\.transitions\[0\] \(id "tr"\): "duration_ticks" must be an integer/,
    ],
  ])("marks adaptive invalid for %s without crashing", (_label, adaptive, pattern) => {
    const { project, error } = parseProject(JSON.stringify({ ...demo, adaptive }));
    expect(error).toBeNull();
    expect(project?.adaptive?.invalid).toMatch(pattern);
  });
});

describe("parseProject v1.3 layers and layer_id", () => {
  it("parses adaptive.layers and track.layer_id", () => {
    const text = JSON.stringify({
      ...demo,
      adaptive: { layers: [{ id: "layer_base", name: "base" }] },
      tracks: demo.tracks.map((track, index) =>
        index === 0 ? { ...track, layer_id: "layer_base" } : track,
      ),
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.adaptive).toEqual({ layers: [{ id: "layer_base", name: "base" }] });
    expect(project?.tracks[0].layer_id).toBe("layer_base");
    expect(project?.tracks[1].layer_id).toBeUndefined();
  });

  it("keeps an empty adaptive.layers array", () => {
    const { project } = parseProject(JSON.stringify({ ...demo, adaptive: { layers: [] } }));
    expect(project?.adaptive).toEqual({ layers: [] });
    expect(project?.adaptive?.invalid).toBeUndefined();
  });

  it("leaves layer id/name length and pattern checks to the exporter", () => {
    const { project } = parseProject(
      JSON.stringify({ ...demo, adaptive: { layers: [{ id: "bad/id", name: "" }] } }),
    );
    expect(project?.adaptive).toEqual({ layers: [{ id: "bad/id", name: "" }] });
    expect(project?.adaptive?.invalid).toBeUndefined();
  });

  it("leaves adaptive without layers unchanged", () => {
    const { project } = parseProject(
      JSON.stringify({ ...demo, adaptive: { stems: [{ id: "stem_a", name: "A" }] } }),
    );
    expect(project?.adaptive).toEqual({ stems: [{ id: "stem_a", name: "A" }] });
    expect(project?.adaptive?.invalid).toBeUndefined();
  });

  it.each([
    ["a non-array block", { layers: "nope" }, /adaptive\.layers must be an array/],
    ["a non-object entry", { layers: [null] }, /adaptive\.layers\[0\] must be an object/],
    ["a missing id", { layers: [{ name: "base" }] }, /adaptive\.layers\[0\]: "id" must be a string/],
    ["a non-string id", { layers: [{ id: 1, name: "base" }] }, /adaptive\.layers\[0\]: "id" must be a string/],
    [
      "a missing name",
      { layers: [{ id: "layer_base" }] },
      /adaptive\.layers\[0\] \(id "layer_base"\): "name" must be a string/,
    ],
    [
      "a non-string name",
      { layers: [{ id: "layer_base", name: 7 }] },
      /adaptive\.layers\[0\] \(id "layer_base"\): "name" must be a string/,
    ],
  ])("marks adaptive invalid for %s without crashing", (_label, adaptive, pattern) => {
    const { project, error } = parseProject(JSON.stringify({ ...demo, adaptive }));
    expect(error).toBeNull();
    expect(project?.adaptive?.invalid).toMatch(pattern);
  });

  it("records a non-string track.layer_id as invalid without dropping the track", () => {
    const text = JSON.stringify({
      ...demo,
      adaptive: { layers: [{ id: "layer_base", name: "base" }] },
      tracks: demo.tracks.map((track, index) =>
        index === 0 ? { ...track, layer_id: 42 } : track,
      ),
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.tracks).toHaveLength(3);
    expect(project?.tracks[0].layer_id).toBeUndefined();
    expect(project?.adaptive?.invalid).toBe('tracks[0] (id "t_lead"): "layer_id" must be a string.');
  });

  it("records a non-string layer_id even when adaptive is missing or not an object", () => {
    for (const adaptive of [undefined, "nope", {}]) {
      const text = JSON.stringify({
        ...demo,
        adaptive,
        tracks: demo.tracks.map((track, index) =>
          index === 1 ? { ...track, layer_id: 42 } : track,
        ),
      });
      const { project, error } = parseProject(text);
      expect(error).toBeNull();
      expect(project?.adaptive?.invalid).toBe('tracks[1] (id "t_pad"): "layer_id" must be a string.');
    }
  });
});

describe("fallback source patch", () => {
  it("maps roles to built-in synth presets", () => {
    expect(FALLBACK_SOURCE_ID).toBe("synth_8bit");
    expect(fallbackPresetForRole("bass")).toBe("triangle_bass");
    expect(fallbackPresetForRole("percussion")).toBe("noise_perc");
    expect(fallbackPresetForRole("melody")).toBe("square_lead");
    expect(fallbackPresetForRole("harmony")).toBe("square_lead");
    expect(fallbackPresetForRole("rhythm")).toBe("square_lead");
    expect(fallbackPresetForRole("pad")).toBe("square_lead");
    expect(fallbackPresetForRole("other")).toBe("square_lead");
    expect(fallbackPresetForRole("")).toBe("square_lead");
    expect(fallbackPresetForRole("unknown-role")).toBe("square_lead");
  });

  function fallbackProject(): unknown {
    return {
      schema_version: "1.0",
      id: "prj_fallback",
      title: "Fallback",
      ppq: 480,
      tempo: 120,
      time_signature: { numerator: 4, denominator: 4 },
      key: { tonic: "C", mode: "major" },
      length_ticks: 1920,
      metadata: { version: "1", source: { kind: "human" } },
      custom_top: { keep: true },
      tracks: [
        {
          id: "t_lead",
          name: "Lead",
          role: "melody",
          instrument_ref: { source_id: "sf2_x", preset: "flute" },
          mixer: { gain_db: -2 },
          notes: [{ pitch: 60, start_tick: 0, duration_ticks: 480, velocity: 90 }],
          custom_track: 7,
        },
        {
          id: "t_bass",
          name: "Bass",
          role: "bass",
          instrument_ref: { source_id: "sf2_x", preset: "low" },
          notes: [],
        },
        {
          id: "t_perc",
          name: "Perc",
          role: "percussion",
          instrument_ref: { source_id: "sf2_x", preset: "kick" },
          notes: [],
        },
        {
          id: "t_missing_role",
          name: "No role",
          instrument_ref: { source_id: "sf2_x", preset: "ghost" },
          notes: [],
        },
        {
          id: "t_other",
          name: "Other",
          role: "pad",
          instrument_ref: { source_id: "sf2_other", preset: "strings", keep_ref: 1 },
          notes: [],
        },
      ],
    };
  }

  it("replaces every matching track and keeps other tracks and fields", () => {
    const text = JSON.stringify(fallbackProject(), null, 2);
    const patch: ProjectPatch = { kind: "fallback_source", sourceId: "sf2_x" };
    const applied = applyProjectToJson(text, patch);
    expect(applied).not.toBeNull();
    const value = JSON.parse(applied!) as {
      custom_top: { keep: boolean };
      tracks: Array<Record<string, unknown>>;
    };
    expect(value.custom_top).toEqual({ keep: true });
    const byId = Object.fromEntries(value.tracks.map((track) => [track["id"], track]));
    expect(byId["t_lead"]["instrument_ref"]).toEqual({
      source_id: "synth_8bit",
      preset: "square_lead",
    });
    expect(byId["t_bass"]["instrument_ref"]).toEqual({
      source_id: "synth_8bit",
      preset: "triangle_bass",
    });
    expect(byId["t_perc"]["instrument_ref"]).toEqual({
      source_id: "synth_8bit",
      preset: "noise_perc",
    });
    expect(byId["t_missing_role"]["instrument_ref"]).toEqual({
      source_id: "synth_8bit",
      preset: "square_lead",
    });
    // Unmatched source and its fields are untouched, including unknown fields.
    expect(byId["t_other"]["instrument_ref"]).toEqual({
      source_id: "sf2_other",
      preset: "strings",
      keep_ref: 1,
    });
    expect(byId["t_lead"]["mixer"]).toEqual({ gain_db: -2 });
    expect(byId["t_lead"]["custom_track"]).toBe(7);
    expect(byId["t_lead"]["notes"]).toHaveLength(1);
  });

  it("is a no-op when no track references the deleted source", () => {
    const text = JSON.stringify(fallbackProject(), null, 2);
    expect(applyProjectToJson(text, { kind: "fallback_source", sourceId: "ghost" })).toBe(text);
  });

  it("rejects an empty or non-string sourceId and malformed track structures", () => {
    const text = JSON.stringify(fallbackProject());
    expect(applyProjectToJson(text, { kind: "fallback_source", sourceId: "" })).toBeNull();
    expect(
      applyProjectToJson(text, { kind: "fallback_source", sourceId: 3 as unknown as string }),
    ).toBeNull();

    const nonObjectTrack = JSON.stringify({ ...(fallbackProject() as object), tracks: [null] });
    expect(
      applyProjectToJson(nonObjectTrack, { kind: "fallback_source", sourceId: "sf2_x" }),
    ).toBeNull();

    const missingInstrument = JSON.stringify({
      tracks: [{ id: "t", name: "T", role: "melody", notes: [] }],
    });
    expect(
      applyProjectToJson(missingInstrument, { kind: "fallback_source", sourceId: "sf2_x" }),
    ).toBeNull();

    expect(
      applyProjectToJson(JSON.stringify({ tracks: "nope" }), {
        kind: "fallback_source",
        sourceId: "sf2_x",
      }),
    ).toBeNull();
  });
});

describe("set_key transposition", () => {
  function keyProject(): Record<string, any> {
    return {
      schema_version: "1.0",
      id: "prj_key",
      title: "Key",
      ppq: 480,
      tempo: 120,
      time_signature: { numerator: 4, denominator: 4 },
      key: { tonic: "C", mode: "major" },
      length_ticks: 1920,
      metadata: { version: "1", source: { kind: "human" } },
      custom_top: { keep: true },
      tracks: [
        {
          id: "t_lead",
          name: "Lead",
          role: "melody",
          instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
          range: { min_pitch: 60, max_pitch: 84, x_range: "keep" },
          mixer: { gain_db: -2 },
          custom_track: 7,
          notes: [
            {
              id: "n_1",
              pitch: 60,
              start_tick: 0,
              duration_ticks: 480,
              velocity: 90,
              slide: { to_pitch: 64, duration_ticks: 120, x_slide: true },
              custom_note: "keep",
            },
            { pitch: 72, start_tick: 480, duration_ticks: 480, velocity: 80 },
          ],
        },
        {
          id: "t_perc",
          name: "Perc",
          role: "percussion",
          instrument_ref: { source_id: "synth_8bit", preset: "noise_perc" },
          range: { min_pitch: 0, max_pitch: 127 },
          notes: [
            { pitch: 127, start_tick: 0, duration_ticks: 120, velocity: 100 },
            { pitch: 0, start_tick: 120, duration_ticks: 120, velocity: 100 },
          ],
        },
      ],
    };
  }

  function setKey(text: string, tonic: string, mode = "major"): string | null {
    return applyProjectToJson(text, { kind: "set_key", key: { tonic, mode } });
  }

  it("transposes pitched tracks, slides and ranges but leaves percussion alone", () => {
    const text = JSON.stringify(keyProject(), null, 2);
    const output = setKey(text, "G"); // C -> G is -5
    expect(output).not.toBeNull();
    const after = JSON.parse(output!);
    expect(after.key).toEqual({ tonic: "G", mode: "major" });
    expect(after.tracks[0].range).toEqual({ min_pitch: 55, max_pitch: 79, x_range: "keep" });
    expect(after.tracks[0].notes[0]).toEqual({
      id: "n_1",
      pitch: 55,
      start_tick: 0,
      duration_ticks: 480,
      velocity: 90,
      slide: { to_pitch: 59, duration_ticks: 120, x_slide: true },
      custom_note: "keep",
    });
    expect(after.tracks[0].notes[1].pitch).toBe(67);
    expect(after.tracks[0].mixer).toEqual({ gain_db: -2 });
    expect(after.tracks[0].custom_track).toBe(7);
    expect(after.tracks[1]).toEqual(keyProject().tracks[1]);
    expect(after.custom_top).toEqual({ keep: true });
  });

  it("uses the nearest interval in -5..+6", () => {
    const text = JSON.stringify(keyProject(), null, 2);
    const pitchFor = (tonic: string) =>
      JSON.parse(setKey(text, tonic)!).tracks[0].notes[1].pitch as number;
    expect(pitchFor("G")).toBe(67); // -5
    expect(pitchFor("F")).toBe(77); // +5
    expect(pitchFor("B")).toBe(71); // -1
    expect(pitchFor("F#")).toBe(78); // +6
  });

  it("only changes the key label for mode-only, enharmonic and same-key patches", () => {
    const text = JSON.stringify(keyProject(), null, 2);
    const modeOnly = JSON.parse(setKey(text, "C", "minor")!);
    expect(modeOnly.key).toEqual({ tonic: "C", mode: "minor" });
    expect(modeOnly.tracks).toEqual(keyProject().tracks);

    const sharp = keyProject();
    sharp.key = { tonic: "C#", mode: "major" };
    const flat = JSON.parse(setKey(JSON.stringify(sharp, null, 2), "Db")!);
    expect(flat.key).toEqual({ tonic: "Db", mode: "major" });
    expect(flat.tracks).toEqual(sharp.tracks);

    expect(setKey(text, "C")).toBe(text);
  });

  it("rejects a transpose that would push pitches, slides or ranges out of 0..127", () => {
    const mutated = (change: (raw: Record<string, any>) => void) => {
      const raw = keyProject();
      change(raw);
      return JSON.stringify(raw, null, 2);
    };
    // C -> G is -5; C -> F# is +6.
    const lowPitch = mutated((raw) => {
      raw.tracks[0].notes[1].pitch = 4;
    });
    expect(setKey(lowPitch, "G")).toBeNull();
    expect(setKey(lowPitch, "G", "minor")).toBeNull();
    expect(JSON.parse(lowPitch).key).toEqual({ tonic: "C", mode: "major" });

    const highPitch = mutated((raw) => {
      raw.tracks[0].notes[1].pitch = 122;
    });
    expect(setKey(highPitch, "F#")).toBeNull();

    const lowSlide = mutated((raw) => {
      raw.tracks[0].notes[0].slide.to_pitch = 3;
    });
    expect(setKey(lowSlide, "G")).toBeNull();

    const highRange = mutated((raw) => {
      raw.tracks[0].range.max_pitch = 123;
    });
    expect(setKey(highRange, "F#")).toBeNull();

    const lowRange = mutated((raw) => {
      raw.tracks[0].range.min_pitch = 4;
    });
    expect(setKey(lowRange, "G")).toBeNull();

    const fractional = mutated((raw) => {
      raw.tracks[0].notes[1].pitch = 60.5;
    });
    expect(setKey(fractional, "G")).toBeNull();

    const malformedNotes = mutated((raw) => {
      raw.tracks[0].notes = "bad";
    });
    expect(setKey(malformedNotes, "G")).toBeNull();

    // Original values outside 0..127 are rejected even when the shift brings them back.
    const rawHighPitch = mutated((raw) => {
      raw.tracks[0].notes[1].pitch = 128;
    });
    expect(setKey(rawHighPitch, "B")).toBeNull(); // C -> B is -1
    const rawLowPitch = mutated((raw) => {
      raw.tracks[0].notes[1].pitch = -2;
    });
    expect(setKey(rawLowPitch, "F#")).toBeNull(); // +6 would bring it to 4
    const rawHighSlide = mutated((raw) => {
      raw.tracks[0].notes[0].slide.to_pitch = 128;
    });
    expect(setKey(rawHighSlide, "B")).toBeNull();
    const rawHighRange = mutated((raw) => {
      raw.tracks[0].range.max_pitch = 128;
    });
    expect(setKey(rawHighRange, "B")).toBeNull();
    const rawLowRange = mutated((raw) => {
      raw.tracks[0].range.min_pitch = -1;
    });
    expect(setKey(rawLowRange, "F#")).toBeNull();
    expect(JSON.parse(rawHighPitch).key).toEqual({ tonic: "C", mode: "major" });

    // Percussion is neither checked nor transposed, even at the MIDI bounds.
    const output = setKey(JSON.stringify(keyProject(), null, 2), "F#");
    expect(JSON.parse(output!).tracks[1]).toEqual(keyProject().tracks[1]);
  });

  it("maps all 17 KEY_TONICS spellings and their enharmonic equivalents", () => {
    const fromC: Record<string, number> = {
      C: 0,
      "C#": 1,
      Db: 1,
      D: 2,
      "D#": 3,
      Eb: 3,
      E: 4,
      F: 5,
      "F#": 6,
      Gb: 6,
      G: -5,
      "G#": -4,
      Ab: -4,
      A: -3,
      "A#": -2,
      Bb: -2,
      B: -1,
    };
    expect([...KEY_TONICS].sort()).toEqual(Object.keys(fromC).sort());
    for (const tonic of KEY_TONICS) {
      expect(tonicDelta("C", tonic), tonic).toBe(fromC[tonic]);
      expect(tonicDelta(tonic, tonic), tonic).toBe(0);
    }
    for (const [sharp, flat] of [
      ["C#", "Db"],
      ["D#", "Eb"],
      ["F#", "Gb"],
      ["G#", "Ab"],
      ["A#", "Bb"],
    ] as const) {
      expect(tonicDelta(sharp, flat), sharp).toBe(0);
      expect(tonicDelta(flat, sharp), flat).toBe(0);
    }
    expect(tonicDelta("H", "C")).toBeNull();
    expect(tonicDelta("C", "H")).toBeNull();
  });

  it("only updates the key label when the old tonic is invalid or missing", () => {
    const raw = keyProject();
    raw.key = { tonic: "H", mode: "major" };
    const invalidOld = JSON.stringify(raw, null, 2);
    const after = JSON.parse(setKey(invalidOld, "G")!);
    expect(after.key).toEqual({ tonic: "G", mode: "major" });
    expect(after.tracks).toEqual(raw.tracks);

    const missing = keyProject();
    missing.key = { mode: "major" };
    const missingAfter = JSON.parse(setKey(JSON.stringify(missing, null, 2), "G")!);
    expect(missingAfter.key).toEqual({ tonic: "G", mode: "major" });
    expect(missingAfter.tracks).toEqual(missing.tracks);
  });
});

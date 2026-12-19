import { describe, expect, it } from "vitest";

import {
  decodeInstrumentValue,
  encodeInstrumentValue,
  flattenInstrumentOptions,
} from "./instruments";

describe("flattenInstrumentOptions", () => {
  it("flattens sources and presets into selectable options", () => {
    const options = flattenInstrumentOptions([
      {
        id: "synth_8bit",
        name: "Built-in 8-bit Synth",
        presets: [
          { id: "square_lead", name: "Square Lead" },
          { id: "triangle_bass", name: "Triangle Bass" },
          { id: "noise_perc", name: "Noise Percussion" },
        ],
      },
    ]);
    expect(options).toHaveLength(3);
    expect(options[0]).toEqual({
      sourceId: "synth_8bit",
      sourceName: "Built-in 8-bit Synth",
      presetId: "square_lead",
      presetName: "Square Lead",
    });
  });

  it("skips malformed sources and presets without throwing", () => {
    const options = flattenInstrumentOptions([
      null,
      "nope",
      { id: "no_name", presets: [{ id: "p", name: "P" }] },
      { id: "bad_presets", name: "Bad", presets: "nope" },
      {
        id: "good",
        name: "Good",
        presets: [
          null,
          { id: "missing_name" },
          { name: "Missing Id" },
          { id: "ok", name: "OK" },
        ],
      },
    ]);
    expect(options).toEqual([
      { sourceId: "good", sourceName: "Good", presetId: "ok", presetName: "OK" },
    ]);
    expect(flattenInstrumentOptions(null)).toEqual([]);
    expect(flattenInstrumentOptions({ sources: [] })).toEqual([]);
  });
});

describe("instrument select value encoding", () => {
  it("round-trips values containing delimiters or JSON characters", () => {
    for (const [sourceId, preset] of [
      ["synth_8bit", "square_lead"],
      ["a/b", "c,d"],
      ['quote"and\\slash', "p]reset"],
    ]) {
      const value = encodeInstrumentValue(sourceId, preset);
      expect(decodeInstrumentValue(value)).toEqual({ source_id: sourceId, preset });
    }
  });

  it("rejects malformed values", () => {
    expect(decodeInstrumentValue("")).toBeNull();
    expect(decodeInstrumentValue("not json")).toBeNull();
    expect(decodeInstrumentValue('["only"]')).toBeNull();
    expect(decodeInstrumentValue('["a","b","c"]')).toBeNull();
    expect(decodeInstrumentValue('["","b"]')).toBeNull();
    expect(decodeInstrumentValue("[1,2]")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject } from "../project";
import { pitchRange } from "./view";

const project = parseProject(JSON.stringify(demo)).project;
if (!project) throw new Error("demo fixture must parse");

describe("pitchRange", () => {
  it("adds two semitones above and below the demo notes", () => {
    expect(pitchRange(project.tracks)).toEqual({ min: 27, max: 78 });
  });

  it("falls back to 48–72 when there are no notes", () => {
    expect(pitchRange([{ ...project.tracks[0], notes: [] }])).toEqual({ min: 48, max: 72 });
  });

  it("clamps to the MIDI range", () => {
    const notes = [
      { pitch: 1, start_tick: 0, duration_ticks: 1, velocity: 1 },
      { pitch: 127, start_tick: 2, duration_ticks: 1, velocity: 1 },
    ];
    expect(pitchRange([{ ...project.tracks[0], notes }])).toEqual({ min: 0, max: 127 });
  });
});

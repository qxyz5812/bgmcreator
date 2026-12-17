import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { summarizeProjectChange } from "./changeSummary";

type MutableTrack = {
  id: string;
  name: string;
  notes: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

type MutableDemo = {
  tempo: number;
  length_ticks: number;
  tracks: MutableTrack[];
  [key: string]: unknown;
};

function cloneDemo(): MutableDemo {
  return JSON.parse(JSON.stringify(demo)) as MutableDemo;
}

describe("summarizeProjectChange", () => {
  it("counts added and removed notes per track", () => {
    const before = cloneDemo();
    const after = cloneDemo();
    const notes = after.tracks[0].notes;
    notes.splice(1, 1);
    notes.push({ pitch: 67, start_tick: 2400, duration_ticks: 240, velocity: 90 });
    expect(summarizeProjectChange(JSON.stringify(before), JSON.stringify(after))).toBe(
      'Track "长笛": +1 / -1 notes',
    );
  });

  it("ignores note order and note ids", () => {
    const before = cloneDemo();
    const after = cloneDemo();
    const notes = after.tracks[1].notes;
    notes.reverse();
    notes[0]["id"] = "n_renamed";
    expect(summarizeProjectChange(JSON.stringify(before), JSON.stringify(after))).toBe(
      "No note changes detected.",
    );
  });

  it("reports added and removed tracks", () => {
    const before = cloneDemo();
    const after = cloneDemo();
    const [lead, pad] = before.tracks;
    after.tracks = [lead, pad, { ...cloneDemo().tracks[0], id: "t_new", name: "Harp" }];
    expect(summarizeProjectChange(JSON.stringify(before), JSON.stringify(after))).toBe(
      'Added track "Harp"; Removed track "低音"',
    );
  });

  it("reports tempo and length changes joined with semicolons", () => {
    const before = cloneDemo();
    const after = { ...cloneDemo(), tempo: 120, length_ticks: 3840 };
    expect(summarizeProjectChange(JSON.stringify(before), JSON.stringify(after))).toBe(
      "Tempo 96 → 120 BPM; Length 7680 → 3840 ticks",
    );
  });

  it("falls back when either input cannot be parsed", () => {
    expect(summarizeProjectChange("{bad", JSON.stringify(demo))).toBe("Project updated.");
    expect(summarizeProjectChange(JSON.stringify(demo), "not json")).toBe("Project updated.");
  });
});

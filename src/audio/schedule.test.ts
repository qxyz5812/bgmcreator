import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject, type ProjectView } from "../project";
import {
  audibleTrackIds,
  buildSchedule,
  loopWindow,
  midiToFrequency,
  ticksToSeconds,
  trackMix,
  waveformForInstrument,
  waveformForRole,
} from "./schedule";

const demoProject = parseProject(JSON.stringify(demo)).project;
if (!demoProject) throw new Error("demo fixture must parse");

function withoutLoop(project: ProjectView): ProjectView {
  return { ...project, loop: undefined };
}

describe("ticksToSeconds", () => {
  it("uses tick / ppq * 60 / tempo", () => {
    expect(ticksToSeconds(720, 480, 96)).toBeCloseTo(0.9375, 6);
    expect(ticksToSeconds(7680, 480, 96)).toBeCloseTo(10, 6);
  });
});

describe("midiToFrequency", () => {
  it("maps A4 to 440 Hz", () => {
    expect(midiToFrequency(69)).toBeCloseTo(440, 6);
  });

  it("maps C4 to about 261.63 Hz", () => {
    expect(midiToFrequency(60)).toBeCloseTo(261.63, 2);
  });
});

describe("loopWindow", () => {
  it("returns the project loop window when it is valid", () => {
    const looped: ProjectView = { ...demoProject, loop: { start_tick: 1920, end_tick: 3840 } };
    expect(loopWindow(looped, true)).toEqual({ startTick: 1920, endTick: 3840 });
  });

  it("falls back to the whole song without a loop", () => {
    expect(loopWindow(withoutLoop(demoProject), true)).toEqual({ startTick: 0, endTick: 7680 });
  });

  it("ignores an invalid loop window", () => {
    const broken: ProjectView = { ...demoProject, loop: { start_tick: 7680, end_tick: 0 } };
    expect(loopWindow(broken, true)).toEqual({ startTick: 0, endTick: 7680 });
  });
});

describe("buildSchedule", () => {
  it("schedules all 14 demo notes on the first pass", () => {
    const schedule = buildSchedule(demoProject, { loop: false });
    expect(schedule.first.notes).toHaveLength(14);
    expect(schedule.first.start).toBe(0);
    expect(schedule.first.end).toBeCloseTo(10, 6);
    expect(schedule.looping).toBe(false);
  });

  it("converts the first note start and end to seconds", () => {
    const first = buildSchedule(demoProject, { loop: false }).first.notes[0];
    expect(first.trackId).toBe("t_lead");
    expect(first.pitch).toBe(72);
    expect(first.start).toBe(0);
    expect(first.end).toBeCloseTo(0.9375, 6);
    expect(first.frequency).toBeCloseTo(midiToFrequency(72), 6);
    expect(first.velocity).toBe(96);
  });

  it("uses the project loop window for repeat passes", () => {
    const schedule = buildSchedule(demoProject, { loop: true });
    expect(schedule.looping).toBe(true);
    expect(schedule.first.start).toBe(0);
    expect(schedule.first.duration).toBeCloseTo(10, 6);
    expect(schedule.repeat.start).toBe(0);
    expect(schedule.repeat.duration).toBeCloseTo(10, 6);
    expect(schedule.repeat.notes).toHaveLength(14);
  });

  it("keeps the intro on the first pass of a late loop window", () => {
    const looped: ProjectView = { ...demoProject, loop: { start_tick: 3840, end_tick: 7680 } };
    const schedule = buildSchedule(looped, { loop: true });
    expect(schedule.first.start).toBe(0);
    expect(schedule.first.end).toBeCloseTo(10, 6);
    expect(schedule.first.notes).toHaveLength(14);
    expect(schedule.first.notes[0].start).toBe(0);
    expect(schedule.repeat.start).toBeCloseTo(5, 6);
    expect(schedule.repeat.end).toBeCloseTo(10, 6);
    expect(schedule.repeat.duration).toBeCloseTo(5, 6);
    expect(schedule.repeat.notes).toHaveLength(6);
    expect(schedule.repeat.notes[0].start).toBe(0);
  });

  it("loops the whole song when the project has no loop", () => {
    const schedule = buildSchedule(withoutLoop(demoProject), { loop: true });
    expect(schedule.looping).toBe(true);
    expect(schedule.first.duration).toBeCloseTo(10, 6);
    expect(schedule.repeat.start).toBe(0);
    expect(schedule.repeat.duration).toBeCloseTo(10, 6);
    expect(schedule.first.notes).toHaveLength(14);
  });

  it("drops muted and non-soloed tracks from every pass", () => {
    const schedule = buildSchedule(demoProject, {
      loop: false,
      trackSettings: {
        t_lead: { volume: 1, mute: false, solo: false },
        t_pad: { volume: 1, mute: false, solo: true },
        t_bass: { volume: 1, mute: true, solo: false },
      },
    });
    expect(new Set(schedule.first.notes.map((note) => note.trackId))).toEqual(new Set(["t_pad"]));
    expect(schedule.first.notes).toHaveLength(4);
  });

  it("copies each track's instrument source and preset into its notes", () => {
    const project: ProjectView = {
      ...demoProject,
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_lead"
          ? { ...track, instrument_ref: { source_id: "synth_8bit", preset: "square_lead" } }
          : track,
      ),
    };
    const notes = buildSchedule(project, { loop: false }).first.notes;
    const lead = notes.find((note) => note.trackId === "t_lead");
    expect(lead?.sourceId).toBe("synth_8bit");
    expect(lead?.preset).toBe("square_lead");
    const padTrack = demoProject.tracks.find((track) => track.id === "t_pad")!;
    const pad = notes.find((note) => note.trackId === "t_pad");
    expect(pad?.sourceId).toBe(padTrack.instrument_ref.source_id);
    expect(pad?.preset).toBe(padTrack.instrument_ref.preset);
  });
});

describe("waveformForInstrument", () => {
  it.each([
    ["square_lead", "square"],
    ["triangle_bass", "triangle"],
    ["noise_perc", "sawtooth"],
  ] as const)("maps synth_8bit %s to %s", (preset, expected) => {
    expect(waveformForInstrument("synth_8bit", preset, "melody")).toBe(expected);
  });

  it("falls back to the role waveform for sf2, unknown presets and missing sources", () => {
    expect(waveformForInstrument("sf2_general", "square_lead", "melody")).toBe(
      waveformForRole("melody"),
    );
    expect(waveformForInstrument("synth_8bit", "no_such_preset", "bass")).toBe(
      waveformForRole("bass"),
    );
    expect(waveformForInstrument("", "square_lead", "pad")).toBe("sine");
  });

  it.each([
    ["constructor", "name"],
    ["synth_8bit", "constructor"],
    ["synth_8bit", "__proto__"],
    ["synth_8bit", "toString"],
  ])("ignores Object.prototype keys for %s/%s", (sourceId, preset) => {
    expect(waveformForInstrument(sourceId, preset, "melody")).toBe(waveformForRole("melody"));
  });
});

describe("audibleTrackIds", () => {
  it("ignores mute while any track is soloed", () => {
    const audible = audibleTrackIds([
      { id: "lead", mute: true, solo: false },
      { id: "pad", mute: false, solo: true },
    ]);
    expect([...audible]).toEqual(["pad"]);
  });

  it("keeps every soloed track audible, even muted ones", () => {
    const audible = audibleTrackIds([
      { id: "lead", mute: true, solo: true },
      { id: "pad", mute: false, solo: true },
      { id: "bass", mute: false, solo: false },
    ]);
    expect([...audible].sort()).toEqual(["lead", "pad"]);
  });

  it("drops muted tracks when nothing is soloed", () => {
    const audible = audibleTrackIds([
      { id: "lead", mute: false, solo: false },
      { id: "pad", mute: true, solo: false },
    ]);
    expect([...audible]).toEqual(["lead"]);
  });
});

describe("trackMix", () => {
  it("passes audible volumes through and silences muted tracks", () => {
    const mix = trackMix(demoProject, {
      t_lead: { volume: 0.5, mute: false, solo: false },
      t_pad: { volume: 0.8, mute: true, solo: false },
      t_bass: { volume: 1, mute: false, solo: false },
    });
    expect(mix.t_lead).toBeCloseTo(0.5, 6);
    expect(mix.t_pad).toBe(0);
    expect(mix.t_bass).toBe(1);
  });

  it("silences non-soloed tracks when a solo exists", () => {
    const mix = trackMix(demoProject, {
      t_lead: { volume: 0.5, mute: false, solo: false },
      t_pad: { volume: 0.8, mute: false, solo: true },
      t_bass: { volume: 1, mute: true, solo: true },
    });
    expect(mix.t_lead).toBe(0);
    expect(mix.t_pad).toBeCloseTo(0.8, 6);
    expect(mix.t_bass).toBe(1);
  });
});

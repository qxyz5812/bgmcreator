import { describe, expect, it } from "vitest";

import type { Note, ProjectView } from "../project";
import { buildSelectedNotesContext } from "./selectionContext";

function note(pitch: number, start_tick: number, duration_ticks: number, velocity = 80): Note {
  return { pitch, start_tick, duration_ticks, velocity };
}

function projectWith(notes: Note[], overrides: Partial<ProjectView> = {}): ProjectView {
  return {
    schema_version: "1.0",
    id: "prj_test",
    title: "Test",
    ppq: 480,
    tempo: 96,
    time_signature: { numerator: 4, denominator: 4 },
    key: { tonic: "C", mode: "major" },
    length_ticks: 7680,
    metadata: { version: "1", source: { kind: "human" } },
    tracks: [
      {
        id: "t_lead",
        name: "Lead",
        role: "melody",
        instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
        notes,
      },
      {
        id: "t_pad",
        name: "Pad",
        role: "pad",
        instrument_ref: { source_id: "synth_8bit", preset: "triangle_bass" },
        notes: [note(60, 0, 1920)],
      },
    ],
    ...overrides,
  };
}

// 4/4 at ppq 480: bar_ticks = 1920, 4 bars total (7680 ticks).
const notes = [
  note(60, 0, 480), // 0: bar 1
  note(62, 1920, 480), // 1: bar 2
  note(64, 2400, 2000), // 2: starts bar 2, ends in bar 3
  note(65, 5760, 1920), // 3: last bar (bar 4), ends exactly at 7680
  note(67, 3840, 960), // 4: bar 3
  note(69, 960, 960), // 5: bar 1, ends exactly at tick 1920 boundary
];

describe("buildSelectedNotesContext", () => {
  it("returns null when nothing usable is selected", () => {
    const project = projectWith(notes);
    expect(buildSelectedNotesContext(project, "t_lead", [])).toBeNull();
    expect(buildSelectedNotesContext(project, null, [{ trackId: "t_lead", index: 0 }])).toBeNull();
    expect(buildSelectedNotesContext(project, "t_missing", [{ trackId: "t_missing", index: 0 }])).toBeNull();
    expect(
      buildSelectedNotesContext(project, "t_lead", [
        { trackId: "t_pad", index: 0 },
        { trackId: "t_lead", index: -1 },
        { trackId: "t_lead", index: 1.5 },
        { trackId: "t_lead", index: notes.length },
      ]),
    ).toBeNull();
  });

  it("returns null when bar timing or the project view is unusable", () => {
    const entries = [{ trackId: "t_lead", index: 0 }];
    expect(
      buildSelectedNotesContext(projectWith(notes, { ppq: 0 }), "t_lead", entries),
    ).toBeNull();
    expect(
      buildSelectedNotesContext(
        projectWith(notes, { time_signature: { numerator: 4, denominator: 7 } }),
        "t_lead",
        entries,
      ),
    ).toBeNull();
    expect(
      buildSelectedNotesContext(null as unknown as ProjectView, "t_lead", entries),
    ).toBeNull();
  });

  it("maps a single selected note to its index, position, bar range", () => {
    const context = buildSelectedNotesContext(projectWith(notes), "t_lead", [
      { trackId: "t_lead", index: 0 },
    ]);
    expect(context).toEqual({
      track_id: "t_lead",
      track_name: "Lead",
      role: "melody",
      notes: [
        {
          index: 0,
          pitch: 60,
          start_tick: 0,
          duration_ticks: 480,
          velocity: 80,
          bar: 1,
          end_bar: 1,
        },
      ],
      from_bar: 1,
      to_bar: 2,
    });
  });

  it("sorts multiple selections by index and covers crossing notes", () => {
    const context = buildSelectedNotesContext(projectWith(notes), "t_lead", [
      { trackId: "t_lead", index: 2 },
      { trackId: "t_pad", index: 0 },
      { trackId: "t_lead", index: 1 },
      { trackId: "t_lead", index: 2 },
    ]);
    expect(context?.notes.map((item) => item.index)).toEqual([1, 2]);
    expect(context?.notes[1]).toMatchObject({ index: 2, bar: 2, end_bar: 3 });
    expect(context?.from_bar).toBe(2);
    expect(context?.to_bar).toBe(4);
  });

  it("treats a note ending exactly on a bar boundary as ending in the earlier bar", () => {
    const context = buildSelectedNotesContext(projectWith(notes), "t_lead", [
      { trackId: "t_lead", index: 5 },
    ]);
    expect(context?.notes[0]).toMatchObject({ bar: 1, end_bar: 1 });
    expect(context?.to_bar).toBe(2);
  });

  it("allows the last bar with to_bar = bar count + 1", () => {
    const context = buildSelectedNotesContext(projectWith(notes), "t_lead", [
      { trackId: "t_lead", index: 3 },
    ]);
    expect(context?.notes[0]).toMatchObject({
      start_tick: 5760,
      duration_ticks: 1920,
      bar: 4,
      end_bar: 4,
    });
    expect(context?.from_bar).toBe(4);
    expect(context?.to_bar).toBe(5);
  });

  it("filters selections to the active track and does not mutate inputs", () => {
    const project = projectWith(notes);
    const selections = [
      { trackId: "t_pad", index: 0 },
      { trackId: "t_lead", index: 4 },
      { trackId: "t_lead", index: 99 },
    ];
    const snapshot = selections.map((item) => ({ ...item }));
    const beforeNotes = JSON.stringify(project);

    const context = buildSelectedNotesContext(project, "t_lead", selections);
    expect(context?.track_id).toBe("t_lead");
    expect(context?.notes.map((item) => item.index)).toEqual([4]);
    expect(selections).toEqual(snapshot);
    expect(JSON.stringify(project)).toBe(beforeNotes);
  });

  it("uses the selected track's name and role", () => {
    const context = buildSelectedNotesContext(projectWith(notes), "t_pad", [
      { trackId: "t_lead", index: 0 },
      { trackId: "t_pad", index: 0 },
    ]);
    expect(context).toMatchObject({ track_id: "t_pad", track_name: "Pad", role: "pad" });
    expect(context?.notes).toHaveLength(1);
  });
});

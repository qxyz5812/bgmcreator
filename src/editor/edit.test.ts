import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import {
  applyProjectToJson,
  findUnparsedNoteTracks,
  parseProject,
  type NotePatch,
} from "../project";
import {
  addNote,
  addNotePatch,
  barBeatTick,
  deleteNote,
  moveNote,
  newNoteId,
  previewPitch,
  resizeNote,
  setNoteVelocity,
  snapTick,
  updateNote,
  updateNotePatch,
} from "./edit";

const project = parseProject(JSON.stringify(demo)).project;
if (!project) throw new Error("demo fixture must parse");

const LEAD = "t_lead";
const PPQ = project.ppq; // 480
const SNAP = PPQ / 4; // 120 = 1/16
const LENGTH = project.length_ticks; // 7680
const leadNotes = () => project.tracks.find((track) => track.id === LEAD)!.notes;

describe("snapTick", () => {
  it("floors and rounds onto the grid", () => {
    expect(snapTick(250, 120, "floor")).toBe(240);
    expect(snapTick(250, 120, "nearest")).toBe(240);
    expect(snapTick(310, 120, "floor")).toBe(240);
    expect(snapTick(310, 120, "nearest")).toBe(360);
  });

  it("falls back to whole ticks for an unusable snap", () => {
    expect(snapTick(250.4, 0)).toBe(250);
  });
});

describe("addNote", () => {
  it("appends a snapped note and shrinks the duration to fit length", () => {
    const next = addNote(project, LEAD, 60, LENGTH - SNAP, PPQ, 100, SNAP);
    expect(next).not.toBeNull();
    const notes = next!.tracks.find((track) => track.id === LEAD)!.notes;
    expect(notes).toHaveLength(leadNotes().length + 1);
    expect(notes[notes.length - 1]).toEqual({
      pitch: 60,
      start_tick: LENGTH - SNAP,
      duration_ticks: SNAP,
      velocity: 100,
    });
    expect(leadNotes()).toHaveLength(5);
  });

  it("refuses a note that starts outside the project", () => {
    expect(addNote(project, LEAD, 60, LENGTH, PPQ, 100, SNAP)).toBeNull();
    expect(addNote(project, LEAD, 60, LENGTH + 500, PPQ, 100, SNAP)).toBeNull();
  });

  it("clamps pitch, velocity and a negative start", () => {
    const next = addNote(project, LEAD, 200, -500, 100, 0, SNAP);
    const notes = next!.tracks.find((track) => track.id === LEAD)!.notes;
    const note = notes[notes.length - 1];
    expect(note).toMatchObject({ pitch: 127, start_tick: 0, velocity: 1, duration_ticks: 100 });
  });
});

describe("moveNote", () => {
  it("clamps a note dragged to a negative tick", () => {
    const next = moveNote(project, LEAD, 1, -5000, 0, SNAP);
    const note = next.tracks.find((track) => track.id === LEAD)!.notes[1];
    expect(note).toMatchObject({ start_tick: 0, pitch: 74 });
    expect(leadNotes()[1].start_tick).toBe(960);
  });

  it("clamps pitch to 0 and 127", () => {
    const low = moveNote(project, LEAD, 0, 0, -200, SNAP);
    expect(low.tracks.find((track) => track.id === LEAD)!.notes[0].pitch).toBe(0);
    const high = moveNote(project, LEAD, 0, 0, 200, SNAP);
    expect(high.tracks.find((track) => track.id === LEAD)!.notes[0].pitch).toBe(127);
    expect(leadNotes()[0].pitch).toBe(72);
  });

  it("keeps the note inside length_ticks", () => {
    const next = moveNote(project, LEAD, 4, 100000, 0, SNAP);
    const note = next.tracks.find((track) => track.id === LEAD)!.notes[4];
    expect(note.start_tick + note.duration_ticks).toBe(LENGTH);
  });
});

describe("resizeNote", () => {
  it("never shrinks below one snap", () => {
    const next = resizeNote(project, LEAD, 1, 961, SNAP);
    expect(next.tracks.find((track) => track.id === LEAD)!.notes[1].duration_ticks).toBe(SNAP);
  });

  it("caps duration at length_ticks - start", () => {
    const next = resizeNote(project, LEAD, 1, 999999, SNAP);
    expect(next.tracks.find((track) => track.id === LEAD)!.notes[1].duration_ticks).toBe(
      LENGTH - 960,
    );
    expect(leadNotes()[1].duration_ticks).toBe(480);
  });
});

describe("deleteNote", () => {
  it("removes only the selected note", () => {
    const next = deleteNote(project, LEAD, 0);
    const notes = next.tracks.find((track) => track.id === LEAD)!.notes;
    expect(notes).toHaveLength(4);
    expect(notes[0].pitch).toBe(74);
    expect(leadNotes()).toHaveLength(5);
  });
});

describe("setNoteVelocity / updateNote", () => {
  it("clamps velocity to 1–127", () => {
    expect(
      setNoteVelocity(project, LEAD, 0, 0).tracks.find((track) => track.id === LEAD)!.notes[0]
        .velocity,
    ).toBe(1);
    expect(
      setNoteVelocity(project, LEAD, 0, 500).tracks.find((track) => track.id === LEAD)!.notes[0]
        .velocity,
    ).toBe(127);
    expect(
      setNoteVelocity(project, LEAD, 0, 80).tracks.find((track) => track.id === LEAD)!.notes[0]
        .velocity,
    ).toBe(80);
    expect(leadNotes()[0].velocity).toBe(96);
  });

  it("clamps duration to 1..length-start", () => {
    const notes = (next: typeof project) =>
      next.tracks.find((track) => track.id === LEAD)!.notes[0].duration_ticks;
    expect(notes(updateNote(project, LEAD, 0, { duration_ticks: 0 }))).toBe(1);
    expect(notes(updateNote(project, LEAD, 0, { duration_ticks: 999999 }))).toBe(LENGTH);
  });
});

describe("barBeatTick", () => {
  const fourFour = project.time_signature;
  it("formats bar:beat:tick", () => {
    expect(barBeatTick(0, PPQ, fourFour)).toBe("1:1:0");
    expect(barBeatTick(1920, PPQ, fourFour)).toBe("2:1:0");
    expect(barBeatTick(2400, PPQ, fourFour)).toBe("2:2:0");
    expect(barBeatTick(600, PPQ, fourFour)).toBe("1:2:120");
  });

  it("uses the time signature for bar length", () => {
    expect(barBeatTick(1440, PPQ, { numerator: 6, denominator: 8 })).toBe("2:1:0");
  });
});

describe("applyProjectToJson patches", () => {
  const rawText = JSON.stringify(demo, null, 2);
  const rawNote = (text: string) => JSON.parse(text).tracks[0].notes;

  it("add appends only to the target track and keeps other fields", () => {
    const patch = addNotePatch(project, LEAD, 60, 120, PPQ, 100, SNAP, "n_new")!;
    const output = applyProjectToJson(rawText, patch);
    expect(output).not.toBeNull();
    const raw = JSON.parse(output!);
    expect(raw.tracks[0].notes).toHaveLength(6);
    expect(raw.tracks[0].notes[5]).toEqual({
      id: "n_new",
      pitch: 60,
      start_tick: 120,
      duration_ticks: PPQ,
      velocity: 100,
    });
    expect(raw.tracks[1].notes).toHaveLength(4);
    expect(raw.harmony.chords).toHaveLength(4);
    expect(raw.updated_at).toBe(demo.updated_at);
  });

  it("update merges carried fields and keeps id/articulation/slide/unknown keys", () => {
    const raw = JSON.parse(rawText);
    raw.tracks[0].notes[0].slide = { to_pitch: 74, duration_ticks: 240 };
    raw.tracks[0].notes[0].x_note_extra = "keep";
    raw.x_top = { keep: true };
    const text = JSON.stringify(raw, null, 2);
    const patch = updateNotePatch(project, LEAD, 0, { velocity: 101 })!;
    const output = applyProjectToJson(text, patch)!;
    const after = JSON.parse(output);
    const note = after.tracks[0].notes[0];
    expect(note.velocity).toBe(101);
    expect(note.id).toBe("n_1");
    expect(note.articulation).toBe("legato");
    expect(note.slide).toEqual({ to_pitch: 74, duration_ticks: 240 });
    expect(note.x_note_extra).toBe("keep");
    expect(after.x_top).toEqual({ keep: true });
    expect(after.tracks[0].notes[1].x_note_extra).toBeUndefined();
  });

  it("delete removes only the target note", () => {
    const patch: NotePatch = { kind: "delete", trackId: LEAD, noteIndex: 1 };
    const output = applyProjectToJson(rawText, patch)!;
    const notes = rawNote(output);
    expect(notes).toHaveLength(4);
    expect(notes[1].id).toBe("n_3");
    expect(JSON.parse(output).tracks[1].notes).toHaveLength(4);
  });

  it("is byte-stable for a no-op patch", () => {
    const patch: NotePatch = {
      kind: "update",
      trackId: LEAD,
      noteIndex: 0,
      note: project.tracks[0].notes[0],
    };
    expect(applyProjectToJson(rawText, patch)).toBe(rawText);
  });

  it("rejects unknown tracks and out-of-range note indices", () => {
    const note = project.tracks[0].notes[0];
    expect(applyProjectToJson(rawText, { kind: "add", trackId: "nope", note })).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "update", trackId: LEAD, noteIndex: 99, note }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "delete", trackId: LEAD, noteIndex: 99 }),
    ).toBeNull();
  });
});

describe("invalid note guard", () => {
  it("flags tracks whose raw notes did not parse and leaves them untouched", () => {
    const raw = JSON.parse(JSON.stringify(demo));
    raw.tracks[0].notes[0].velocity = "loud";
    const text = JSON.stringify(raw, null, 2);
    const parsed = parseProject(text).project!;
    expect(findUnparsedNoteTracks(text, parsed)).toEqual([LEAD]);

    // Guard: the UI drops the patch while any track is invalid.
    const invalid = findUnparsedNoteTracks(text, parsed);
    const output =
      invalid.length === 0
        ? (applyProjectToJson(text, { kind: "delete", trackId: LEAD, noteIndex: 0 }) ?? text)
        : text;
    expect(output).toBe(text);
    expect(JSON.parse(output).tracks[0].notes[0].velocity).toBe("loud");
  });

  it("raw-index edits preserve unparsed notes", () => {
    const raw = JSON.parse(JSON.stringify(demo));
    raw.tracks[0].notes[0].velocity = "loud";
    const text = JSON.stringify(raw, null, 2);
    const patch: NotePatch = {
      kind: "update",
      trackId: LEAD,
      noteIndex: 1,
      note: { pitch: 74, start_tick: 960, duration_ticks: 480, velocity: 50 },
    };
    const after = JSON.parse(applyProjectToJson(text, patch)!);
    expect(after.tracks[0].notes).toHaveLength(5);
    expect(after.tracks[0].notes[0].velocity).toBe("loud");
    expect(after.tracks[0].notes[1].velocity).toBe(50);
  });
});

describe("note ids and no-change edits", () => {
  it("generates schema-valid note ids", () => {
    expect(newNoteId()).toMatch(/^n_[A-Za-z0-9_.-]+$/);
  });

  it("keeps the supplied id on add and existing ids on update", () => {
    const add = addNotePatch(project, LEAD, 60, 120, PPQ, 100, SNAP, "n_fixed")!;
    expect(add).toMatchObject({ kind: "add", note: { id: "n_fixed" } });
    const update = updateNotePatch(project, LEAD, 0, { pitch: 73 })!;
    expect(update).toMatchObject({ kind: "update", note: { id: "n_1" } });
  });

  it("clamps drag pitch to the frozen range so rows do not follow the note", () => {
    const range = { min: 27, max: 78 };
    expect(previewPitch(78, -5, range)).toBe(78);
    expect(previewPitch(27, 5, range)).toBe(27);
    expect(previewPitch(72, 2, range)).toBe(70);
  });

  it("returns the same project / no patch when nothing changes", () => {
    expect(moveNote(project, LEAD, 0, 0, 0, SNAP)).toBe(project);
    expect(resizeNote(project, LEAD, 0, 720, SNAP)).toBe(project);
    expect(updateNotePatch(project, LEAD, 0, { velocity: 96 })).toBeNull();
  });
});

import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import schema from "../../schemas/music-project.schema.json";
import {
  applyProjectToJson,
  findUnparsedNoteTracks,
  KEY_MODES,
  KEY_TONICS,
  parseProject,
  type NotePatch,
  type ProjectPatch,
} from "../project";
import {
  addBarPatch,
  addNote,
  addNotePatch,
  addTrackPatch,
  barBeatTick,
  deleteNote,
  moveNote,
  newNoteId,
  newTrackId,
  previewPitch,
  removeBarPatch,
  resizeNote,
  setInstrumentPatch,
  setKeyPatch,
  setNoteVelocity,
  snapTick,
  TRACK_ROLES,
  updateNote,
  updateNotePatch,
} from "./edit";

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

function expectSchemaValid(value: unknown) {
  const valid = validateSchema(value);
  if (!valid) throw new Error(`Schema errors:\n${JSON.stringify(validateSchema.errors, null, 2)}`);
  expect(valid).toBe(true);
}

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

  it("snaps onto the 160-tick triplet grid", () => {
    expect(snapTick(170, 160, "nearest")).toBe(160);
    expect(snapTick(170, 160, "floor")).toBe(160);
    expect(snapTick(250, 160, "nearest")).toBe(320);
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

describe("manual edit patch builders", () => {
  it("generates schema-valid track ids without duplicates", () => {
    const ids = new Set<string>();
    for (let index = 0; index < 50; index++) {
      const id = newTrackId(ids);
      expect(id).toMatch(/^t_[A-Za-z0-9_.-]+$/);
      expect(id.length).toBeLessThanOrEqual(64);
      expect(ids.has(id)).toBe(false);
      ids.add(id);
    }
    expect(ids.size).toBe(50);
  });

  it("validates and trims new track input", () => {
    const result = addTrackPatch(
      project,
      { name: " Lead 2 ", role: "melody", sourceId: " synth_8bit ", preset: " square_lead " },
      "t_new",
    );
    expect(result).not.toBeNull();
    expect(result!.trackId).toBe("t_new");
    expect(result!.patch).toEqual({
      kind: "add_track",
      track: {
        id: "t_new",
        name: "Lead 2",
        role: "melody",
        instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
        notes: [],
      },
    });
    expect(TRACK_ROLES).toEqual([
      "melody",
      "harmony",
      "bass",
      "rhythm",
      "pad",
      "percussion",
      "other",
    ]);
  });

  it("rejects invalid new track fields", () => {
    const ok = { name: "Lead", role: "melody", sourceId: "synth_8bit", preset: "square_lead" };
    expect(addTrackPatch(project, { ...ok, name: "   " })).toBeNull();
    expect(addTrackPatch(project, { ...ok, name: "a".repeat(121) })).toBeNull();
    expect(addTrackPatch(project, { ...ok, role: "drums" })).toBeNull();
    expect(addTrackPatch(project, { ...ok, sourceId: " " })).toBeNull();
    expect(addTrackPatch(project, { ...ok, preset: "" })).toBeNull();
    expect(addTrackPatch(project, { ...ok, sourceId: "s".repeat(65) })).toBeNull();
    expect(addTrackPatch(project, { ...ok, preset: "p".repeat(65) })).toBeNull();
    expect(addTrackPatch(project, ok, "bad id")).toBeNull();
  });

  it("builds instrument changes only when valid and different", () => {
    expect(
      setInstrumentPatch(project, "nope", { sourceId: "synth_8bit", preset: "square_lead" }),
    ).toBeNull();
    expect(setInstrumentPatch(project, LEAD, { sourceId: " ", preset: "square_lead" })).toBeNull();
    expect(setInstrumentPatch(project, LEAD, { sourceId: "synth_8bit", preset: "" })).toBeNull();
    expect(
      setInstrumentPatch(project, LEAD, { sourceId: "s".repeat(65), preset: "x" }),
    ).toBeNull();
    expect(
      setInstrumentPatch(project, LEAD, { sourceId: "synth_8bit", preset: "square_lead" }),
    ).toBeNull();
    expect(
      setInstrumentPatch(project, LEAD, { sourceId: " synth_8bit ", preset: " square_lead " }),
    ).toBeNull();
    expect(
      setInstrumentPatch(project, LEAD, { sourceId: "sf2_gm_basic", preset: "flute" }),
    ).toEqual({
      kind: "set_instrument",
      trackId: LEAD,
      instrument_ref: { source_id: "sf2_gm_basic", preset: "flute" },
    });
    expect(
      setInstrumentPatch(project, LEAD, { sourceId: " synth_8bit ", preset: " triangle_bass " }),
    ).toEqual({
      kind: "set_instrument",
      trackId: LEAD,
      instrument_ref: { source_id: "synth_8bit", preset: "triangle_bass" },
    });
  });

  it("builds a one-bar append and rejects unusable timing", () => {
    expect(addBarPatch(project)).toEqual({ kind: "add_bar", length_ticks: LENGTH + 1920 });
    expect(
      addBarPatch({ ...project, time_signature: { numerator: 1, denominator: 7 } }),
    ).toBeNull();
    expect(
      addBarPatch({ ...project, length_ticks: Number.MAX_SAFE_INTEGER - 10 }),
    ).toBeNull();
  });

  it("builds a last-bar removal only when two aligned bars remain", () => {
    expect(removeBarPatch(project)).toEqual({ kind: "remove_bar", length_ticks: LENGTH - 1920 });
    expect(removeBarPatch({ ...project, length_ticks: 3840 })).toEqual({
      kind: "remove_bar",
      length_ticks: 1920,
    });
    expect(removeBarPatch({ ...project, length_ticks: 1920 })).toBeNull();
    expect(removeBarPatch({ ...project, length_ticks: 2000 })).toBeNull();
    expect(removeBarPatch({ ...project, length_ticks: 0 })).toBeNull();
    expect(removeBarPatch({ ...project, length_ticks: Number.NaN })).toBeNull();
    expect(removeBarPatch({ ...project, length_ticks: Number.MAX_SAFE_INTEGER })).toBeNull();
    expect(
      removeBarPatch({ ...project, time_signature: { numerator: 1, denominator: 7 } }),
    ).toBeNull();
    expect(removeBarPatch({ ...project, ppq: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it("builds key changes only for valid schema values that differ", () => {
    expect(KEY_TONICS).toEqual([
      "C",
      "C#",
      "Db",
      "D",
      "D#",
      "Eb",
      "E",
      "F",
      "F#",
      "Gb",
      "G",
      "G#",
      "Ab",
      "A",
      "A#",
      "Bb",
      "B",
    ]);
    expect(KEY_MODES).toEqual([
      "major",
      "minor",
      "dorian",
      "phrygian",
      "lydian",
      "mixolydian",
      "locrian",
    ]);
    expect(setKeyPatch(project, { tonic: "C", mode: "major" })).toBeNull();
    expect(setKeyPatch(project, { tonic: "Bb", mode: "dorian" })).toEqual({
      kind: "set_key",
      key: { tonic: "Bb", mode: "dorian" },
    });
    expect(setKeyPatch(project, { tonic: "Db", mode: "major" })).toEqual({
      kind: "set_key",
      key: { tonic: "Db", mode: "major" },
    });
    expect(setKeyPatch(project, { tonic: "H", mode: "major" })).toBeNull();
    expect(setKeyPatch(project, { tonic: "C", mode: "blues" })).toBeNull();
    expect(setKeyPatch(project, { tonic: 1 as never, mode: "major" })).toBeNull();
    expect(setKeyPatch(project, null as never)).toBeNull();
  });
});

describe("applyProjectToJson track/instrument/bar patches", () => {
  const rawText = JSON.stringify(demo, null, 2);

  it("appends a minimal empty track and preserves the rest", () => {
    const raw = JSON.parse(rawText);
    raw.x_top = { keep: true };
    const text = JSON.stringify(raw, null, 2);
    const result = addTrackPatch(
      project,
      { name: "  Lead 2 ", role: "melody", sourceId: "synth_8bit", preset: "square_lead" },
      "t_new",
    )!;
    const output = applyProjectToJson(text, result.patch)!;
    const after = JSON.parse(output);
    expect(after.tracks).toHaveLength(4);
    expect(after.tracks[3]).toEqual({
      id: "t_new",
      name: "Lead 2",
      role: "melody",
      instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
      notes: [],
    });
    expect(after.x_top).toEqual({ keep: true });
    expect(after.harmony.chords).toHaveLength(4);
    expect(after.tracks[0]).toEqual(raw.tracks[0]);
    expect(output).toBe(JSON.stringify(after, null, 2));
    expectSchemaValid(JSON.parse(applyProjectToJson(rawText, result.patch)!));
  });

  it("rejects duplicate ids across tracks, notes, sections and harmony", () => {
    const invalidId = (id: string) =>
      applyProjectToJson(rawText, {
        kind: "add_track",
        track: {
          id,
          name: "Dup",
          role: "other",
          instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
          notes: [],
        },
      });
    expect(invalidId("t_lead")).toBeNull();
    expect(invalidId("n_1")).toBeNull();
    expect(invalidId("sec_a")).toBeNull();
    expect(invalidId("ch_1")).toBeNull();
  });

  it("rejects malformed add_track payloads", () => {
    const base = {
      id: "t_ok",
      name: "OK",
      role: "melody",
      instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
      notes: [],
    };
    expect(
      applyProjectToJson(rawText, { kind: "add_track", track: { ...base, id: "bad id" } }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "add_track", track: { ...base, name: "  " } }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "add_track", track: { ...base, role: "drums" } }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "add_track",
        track: { ...base, instrument_ref: { source_id: "", preset: "x" } },
      }),
    ).toBeNull();
  });

  it("changes only the target track instrument_ref and keeps unknown fields", () => {
    const raw = JSON.parse(rawText);
    raw.tracks[1].x_track = "keep";
    const text = JSON.stringify(raw, null, 2);
    const patch = setInstrumentPatch(project, "t_pad", {
      sourceId: "synth_8bit",
      preset: "square_lead",
    })!;
    const output = applyProjectToJson(text, patch)!;
    const after = JSON.parse(output);
    expect(after.tracks[1].instrument_ref).toEqual({
      source_id: "synth_8bit",
      preset: "square_lead",
    });
    expect(after.tracks[1].x_track).toBe("keep");
    expect(after.tracks[1].notes).toEqual(raw.tracks[1].notes);
    expect(after.tracks[0]).toEqual(raw.tracks[0]);
    expect(after.tracks[2]).toEqual(raw.tracks[2]);
    expect(after.length_ticks).toBe(raw.length_ticks);
    expectSchemaValid(JSON.parse(applyProjectToJson(rawText, patch)!));
  });

  it("treats a same-value set_instrument as a byte-stable no-op", () => {
    const patch: ProjectPatch = {
      kind: "set_instrument",
      trackId: LEAD,
      instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
    };
    expect(applyProjectToJson(rawText, patch)).toBe(rawText);
    expect(
      applyProjectToJson(rawText, {
        kind: "set_instrument",
        trackId: "nope",
        instrument_ref: { source_id: "synth_8bit", preset: "square_lead" },
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "set_instrument",
        trackId: LEAD,
        instrument_ref: { source_id: " ", preset: "flute" },
      }),
    ).toBeNull();
  });

  it("adds a bar and extends a full-range loop to the new end", () => {
    const patch = addBarPatch(project)!;
    const output = applyProjectToJson(rawText, patch)!;
    const after = JSON.parse(output);
    expect(after.length_ticks).toBe(LENGTH + 1920);
    expect(after.loop).toEqual({ start_tick: 0, end_tick: LENGTH + 1920 });
    expect(after.sections).toEqual(demo.sections);
    expect(after.harmony).toEqual(demo.harmony);
    expect(after.tracks).toEqual(demo.tracks);
    expect(output).toBe(JSON.stringify(after, null, 2));
    expectSchemaValid(after);
  });

  it("leaves a partial loop untouched and does not create a loop when missing", () => {
    const partial = JSON.parse(rawText);
    partial.loop.end_tick = 3840;
    partial.x_top = "keep";
    const partialAfter = JSON.parse(
      applyProjectToJson(JSON.stringify(partial, null, 2), {
        kind: "add_bar",
        length_ticks: LENGTH + 1920,
      })!,
    );
    expect(partialAfter.length_ticks).toBe(LENGTH + 1920);
    expect(partialAfter.loop).toEqual({ start_tick: 0, end_tick: 3840 });
    expect(partialAfter.x_top).toBe("keep");

    const linear = JSON.parse(rawText);
    delete linear.loop;
    const linearAfter = JSON.parse(
      applyProjectToJson(JSON.stringify(linear, null, 2), {
        kind: "add_bar",
        length_ticks: LENGTH + 1920,
      })!,
    );
    expect(linearAfter.length_ticks).toBe(LENGTH + 1920);
    expect("loop" in linearAfter).toBe(false);
    expectSchemaValid(linearAfter);
  });

  it("rejects invalid add_bar lengths", () => {
    expect(applyProjectToJson(rawText, { kind: "add_bar", length_ticks: LENGTH })).toBeNull();
    expect(applyProjectToJson(rawText, { kind: "add_bar", length_ticks: LENGTH - 1 })).toBeNull();
    expect(applyProjectToJson(rawText, { kind: "add_bar", length_ticks: LENGTH + 1.5 })).toBeNull();
    const raw = JSON.parse(rawText);
    raw.length_ticks = "bad";
    expect(
      applyProjectToJson(JSON.stringify(raw), {
        kind: "add_bar",
        length_ticks: LENGTH + 1920,
      }),
    ).toBeNull();
  });
});

describe("applyProjectToJson set_key", () => {
  const rawText = JSON.stringify(demo, null, 2);
  const pitches = (track: { notes: Array<{ pitch: number }> }) =>
    track.notes.map((note) => note.pitch);

  it("transposes pitched tracks (C -> Bb = -2) and keeps schema-valid shape", () => {
    const patch = setKeyPatch(project, { tonic: "Bb", mode: "dorian" })!;
    const output = applyProjectToJson(rawText, patch);
    expect(output).not.toBeNull();
    const after = JSON.parse(output!);
    expect(after.key).toEqual({ tonic: "Bb", mode: "dorian" });
    expect(after.tracks[0].range).toEqual({ min_pitch: 58, max_pitch: 82 });
    expect(pitches(after.tracks[0])).toEqual([70, 72, 74, 70, 67]);
    expect(after.tracks[0].notes[0]).toEqual({ ...demo.tracks[0].notes[0], pitch: 70 });
    expect(pitches(after.tracks[1])).toEqual([58, 55, 51, 53]);
    expect(after.tracks[2].range).toEqual({ min_pitch: 26, max_pitch: 46 });
    expect(pitches(after.tracks[2])).toEqual([34, 34, 31, 27, 29]);
    expect(after.metadata).toEqual(demo.metadata);
    expect(after.length_ticks).toBe(LENGTH);
    expect(output).toBe(JSON.stringify(after, null, 2));
    expectSchemaValid(after);
  });

  it("merges into the raw key object, transposes (C -> F# = +6) and keeps unknown fields", () => {
    const raw = JSON.parse(rawText);
    raw.key = { tonic: "C", mode: "major", x_key: "keep" };
    raw.x_top = { keep: true };
    const text = JSON.stringify(raw, null, 2);
    const output = applyProjectToJson(
      text,
      setKeyPatch(project, { tonic: "F#", mode: "lydian" })!,
    )!;
    const after = JSON.parse(output);
    expect(after.key).toEqual({ tonic: "F#", mode: "lydian", x_key: "keep" });
    expect(after.x_top).toEqual({ keep: true });
    expect(after.tracks[0].range).toEqual({ min_pitch: 66, max_pitch: 90 });
    expect(pitches(after.tracks[0])).toEqual([78, 80, 82, 78, 75]);
    expect(pitches(after.tracks[1])).toEqual([66, 63, 59, 61]);
    expect(after.tracks[2].range).toEqual({ min_pitch: 34, max_pitch: 54 });
    expect(pitches(after.tracks[2])).toEqual([42, 42, 39, 35, 37]);
  });

  it("changes only the mode label without moving notes", () => {
    const patch = setKeyPatch(project, { tonic: "C", mode: "minor" })!;
    const after = JSON.parse(applyProjectToJson(rawText, patch)!);
    expect(after.key).toEqual({ tonic: "C", mode: "minor" });
    expect(after.tracks).toEqual(demo.tracks);
  });

  it("is byte-stable for the same key", () => {
    const patch: ProjectPatch = { kind: "set_key", key: { tonic: "C", mode: "major" } };
    expect(applyProjectToJson(rawText, patch)).toBe(rawText);
    const raw = JSON.parse(rawText);
    raw.key = { tonic: "C", mode: "major", x_key: "keep" };
    const text = JSON.stringify(raw, null, 2);
    expect(applyProjectToJson(text, patch)).toBe(text);
  });

  it("rejects invalid keys and missing or malformed raw key", () => {
    const invalidPatch = (key: unknown) =>
      applyProjectToJson(rawText, { kind: "set_key", key } as ProjectPatch);
    expect(invalidPatch({ tonic: "H", mode: "major" })).toBeNull();
    expect(invalidPatch({ tonic: "C", mode: "blues" })).toBeNull();
    expect(invalidPatch({ tonic: 1, mode: "major" })).toBeNull();
    expect(invalidPatch({ tonic: "C" })).toBeNull();
    expect(invalidPatch(null)).toBeNull();

    const missing = JSON.parse(rawText);
    delete missing.key;
    expect(
      applyProjectToJson(
        JSON.stringify(missing),
        { kind: "set_key", key: { tonic: "D", mode: "major" } },
      ),
    ).toBeNull();
    const nonObject = JSON.parse(rawText);
    nonObject.key = "C major";
    expect(
      applyProjectToJson(
        JSON.stringify(nonObject),
        { kind: "set_key", key: { tonic: "D", mode: "major" } },
      ),
    ).toBeNull();
  });
});

describe("applyProjectToJson remove_bar", () => {
  const rawText = JSON.stringify(demo, null, 2);
  const pathPatch = removeBarPatch(project)!;

  function removeBarFromRaw(
    mutate: (raw: Record<string, any>) => void,
    lengthTicks: number = LENGTH - 1920,
  ): string | null {
    const raw = JSON.parse(rawText);
    mutate(raw);
    return applyProjectToJson(JSON.stringify(raw, null, 2), {
      kind: "remove_bar",
      length_ticks: lengthTicks,
    });
  }

  it("removes the last bar from the demo and stays schema-valid", () => {
    const output = applyProjectToJson(rawText, pathPatch)!;
    const after = JSON.parse(output);
    expect(after.length_ticks).toBe(5760);
    expect(after.loop).toEqual({ start_tick: 0, end_tick: 5760 });
    expect(after.sections).toEqual([
      demo.sections[0],
      { ...demo.sections[1], end_tick: 5760 },
    ]);
    expect(after.harmony.chords.map((chord: { id: string }) => chord.id)).toEqual([
      "ch_1",
      "ch_2",
      "ch_3",
    ]);
    expect(after.harmony.progressions[0].chord_ids).toEqual(["ch_1", "ch_2", "ch_3"]);
    expect(after.tracks[0].notes.map((note: { id: string }) => note.id)).toEqual([
      "n_1",
      "n_2",
      "n_3",
      "n_4",
    ]);
    expect(after.tracks[1].notes).toHaveLength(3);
    expect(after.tracks[2].notes).toHaveLength(4);
    expect(output).toBe(JSON.stringify(after, null, 2));
    expectSchemaValid(after);
  });

  it("cleans notes and slides that cross or start past the new end", () => {
    const output = removeBarFromRaw((raw) => {
      raw.tracks[0].notes = [
        { id: "n_keep", pitch: 60, start_tick: 0, duration_ticks: 960, velocity: 90 },
        {
          id: "n_cross",
          pitch: 62,
          start_tick: 5520,
          duration_ticks: 480,
          velocity: 90,
          slide: { to_pitch: 65, duration_ticks: 480 },
        },
        { id: "n_edge", pitch: 64, start_tick: 5700, duration_ticks: 60, velocity: 90 },
        { id: "n_gone", pitch: 65, start_tick: 5760, duration_ticks: 480, velocity: 90 },
        {
          id: "n_far",
          pitch: 67,
          start_tick: 6000,
          duration_ticks: 480,
          velocity: 90,
          slide: { to_pitch: 70, duration_ticks: 480 },
        },
      ];
    })!;
    const after = JSON.parse(output);
    expect(after.tracks[0].notes).toEqual([
      { id: "n_keep", pitch: 60, start_tick: 0, duration_ticks: 960, velocity: 90 },
      {
        id: "n_cross",
        pitch: 62,
        start_tick: 5520,
        duration_ticks: 240,
        velocity: 90,
        slide: { to_pitch: 65, duration_ticks: 240 },
      },
      { id: "n_edge", pitch: 64, start_tick: 5700, duration_ticks: 60, velocity: 90 },
    ]);
    expectSchemaValid(after);
  });

  it("trims sections, intensity, chords and progressions and clears deleted section ids", () => {
    const output = removeBarFromRaw((raw) => {
      raw.sections = [
        {
          id: "sec_a",
          name: "A",
          start_tick: 0,
          end_tick: 3840,
          intensity: {
            points: [
              { tick: 0, value: 0 },
              { tick: 3840, value: 0.5 },
              { tick: 3900, value: 1 },
            ],
          },
        },
        {
          id: "sec_b",
          name: "B",
          start_tick: 3840,
          end_tick: 7680,
          intensity: {
            points: [
              { tick: 3840, value: 0.1 },
              { tick: 4800, value: 0.5 },
              { tick: 5760, value: 1 },
              { tick: 6000, value: 0.9 },
            ],
          },
        },
        { id: "sec_drop", name: "Drop", start_tick: 5760, end_tick: 7680 },
        {
          id: "sec_thin",
          name: "Thin",
          start_tick: 3840,
          end_tick: 7680,
          intensity: {
            points: [
              { tick: 0, value: 0.1 },
              { tick: 6000, value: 0.5 },
              { tick: 7000, value: 1 },
            ],
          },
        },
      ];
      raw.harmony.chords = [
        { id: "ch_1", symbol: "C", start_tick: 0, duration_ticks: 1920, section_id: "sec_a" },
        {
          id: "ch_cross",
          symbol: "G",
          start_tick: 5520,
          duration_ticks: 480,
          section_id: "sec_b",
          voicing: [55, 59, 62],
        },
        { id: "ch_drop", symbol: "D", start_tick: 5760, duration_ticks: 960, section_id: "sec_drop" },
        {
          id: "ch_dropsec",
          symbol: "E",
          start_tick: 5280,
          duration_ticks: 480,
          section_id: "sec_drop",
        },
      ];
      raw.harmony.progressions = [
        { id: "prog_main", name: "Main", chord_ids: ["ch_1", "ch_cross", "ch_drop", "ch_dropsec"] },
        { id: "prog_drop", name: "Drop", chord_ids: ["ch_drop"] },
        { id: "prog_same", chord_ids: ["ch_1"] },
      ];
    })!;
    const after = JSON.parse(output);

    expect(after.sections).toEqual([
      {
        id: "sec_a",
        name: "A",
        start_tick: 0,
        end_tick: 3840,
        intensity: {
          points: [
            { tick: 0, value: 0 },
            { tick: 3840, value: 0.5 },
          ],
        },
      },
      {
        id: "sec_b",
        name: "B",
        start_tick: 3840,
        end_tick: 5760,
        intensity: {
          points: [
            { tick: 3840, value: 0.1 },
            { tick: 4800, value: 0.5 },
            { tick: 5760, value: 1 },
          ],
        },
      },
      { id: "sec_thin", name: "Thin", start_tick: 3840, end_tick: 5760 },
    ]);
    expect(after.harmony.chords).toEqual([
      { id: "ch_1", symbol: "C", start_tick: 0, duration_ticks: 1920, section_id: "sec_a" },
      {
        id: "ch_cross",
        symbol: "G",
        start_tick: 5520,
        duration_ticks: 240,
        section_id: "sec_b",
        voicing: [55, 59, 62],
      },
      { id: "ch_dropsec", symbol: "E", start_tick: 5280, duration_ticks: 480 },
    ]);
    expect(after.harmony.progressions).toEqual([
      { id: "prog_main", name: "Main", chord_ids: ["ch_1", "ch_cross", "ch_dropsec"] },
      { id: "prog_same", chord_ids: ["ch_1"] },
    ]);
    expectSchemaValid(after);
  });

  it("adjusts only loops that cross or start inside the removed bar", () => {
    const local = JSON.parse(
      removeBarFromRaw((raw) => {
        raw.loop = { start_tick: 0, end_tick: 3840 };
      })!,
    );
    expect(local.loop).toEqual({ start_tick: 0, end_tick: 3840 });

    const startInLastBar = JSON.parse(
      removeBarFromRaw((raw) => {
        raw.loop = { start_tick: 5760, end_tick: 7680 };
      })!,
    );
    expect(startInLastBar.loop).toEqual({ start_tick: 0, end_tick: 5760 });
    expectSchemaValid(startInLastBar);

    const crosses = JSON.parse(
      removeBarFromRaw((raw) => {
        raw.loop = { start_tick: 4800, end_tick: 7680 };
      })!,
    );
    expect(crosses.loop).toEqual({ start_tick: 4800, end_tick: 5760 });

    const linear = JSON.parse(
      removeBarFromRaw((raw) => {
        delete raw.loop;
      })!,
    );
    expect("loop" in linear).toBe(false);
    expectSchemaValid(linear);
  });

  it("cleans adaptive segments/transitions and preserves other adaptive blocks", () => {
    const output = removeBarFromRaw((raw) => {
      raw.sections.push({ id: "sec_drop", name: "Drop", start_tick: 5760, end_tick: 7680 });
      raw.adaptive = {
        stems: [{ id: "stem_full", name: "Full" }],
        layers: [{ id: "layer_base", name: "base" }],
        parameters: [{ id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 }],
        segments: [
          { id: "seg_a", name: "A", start_tick: 0, end_tick: 7680, section_id: "sec_a" },
          { id: "seg_b", name: "B", start_tick: 3840, end_tick: 6000, section_id: "sec_b" },
          { id: "seg_drop", name: "Drop", start_tick: 5760, end_tick: 7680, section_id: "sec_drop" },
          { id: "seg_dropsec", name: "DropSec", start_tick: 4800, end_tick: 5760, section_id: "sec_drop" },
        ],
        transitions: [
          {
            id: "tr_keep",
            from_segment_id: "seg_a",
            to_segment_id: "seg_b",
            kind: "crossfade",
            duration_ticks: 960,
          },
          {
            id: "tr_drop_from",
            from_segment_id: "seg_drop",
            to_segment_id: "seg_a",
            kind: "cut",
            duration_ticks: 0,
          },
          {
            id: "tr_drop_to",
            from_segment_id: "seg_a",
            to_segment_id: "seg_drop",
            kind: "cut",
            duration_ticks: 0,
          },
        ],
      };
    })!;
    const after = JSON.parse(output);
    expect(after.adaptive.stems).toEqual([{ id: "stem_full", name: "Full" }]);
    expect(after.adaptive.layers).toEqual([{ id: "layer_base", name: "base" }]);
    expect(after.adaptive.parameters).toEqual([
      { id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 },
    ]);
    expect(after.adaptive.segments).toEqual([
      { id: "seg_a", name: "A", start_tick: 0, end_tick: 5760, section_id: "sec_a" },
      { id: "seg_b", name: "B", start_tick: 3840, end_tick: 5760, section_id: "sec_b" },
      { id: "seg_dropsec", name: "DropSec", start_tick: 4800, end_tick: 5760 },
    ]);
    expect(after.adaptive.transitions).toEqual([
      {
        id: "tr_keep",
        from_segment_id: "seg_a",
        to_segment_id: "seg_b",
        kind: "crossfade",
        duration_ticks: 960,
      },
    ]);
    expectSchemaValid(after);
  });

  it("preserves unknown fields on every kept object", () => {
    const output = removeBarFromRaw((raw) => {
      raw.x_top = "keep";
      raw.tracks[0].x_track = "keep";
      raw.tracks[0].notes[0].x_note = "keep";
      raw.tracks[0].notes[0].slide = {
        to_pitch: 74,
        duration_ticks: 240,
        x_slide: "keep",
      };
      raw.sections[0].x_section = "keep";
      raw.sections[0].intensity = {
        points: [
          { tick: 0, value: 0 },
          { tick: 3840, value: 0.5 },
        ],
        x_intensity: "keep",
      };
      raw.harmony.chords[0].x_chord = "keep";
      raw.harmony.progressions[0].x_prog = "keep";
      raw.loop.x_loop = "keep";
      raw.adaptive = {
        stems: [{ id: "stem_a", name: "A", x_stem: "keep" }],
        layers: [{ id: "layer_a", name: "A", x_layer: "keep" }],
        parameters: [{ id: "p_a", name: "p", min: 0, max: 1, default: 0, x_param: "keep" }],
        segments: [{ id: "seg_a", name: "A", start_tick: 0, end_tick: 7680, x_seg: "keep" }],
        transitions: [
          {
            id: "tr_a",
            from_segment_id: "seg_a",
            to_segment_id: "seg_a",
            kind: "cut",
            duration_ticks: 0,
            x_tr: "keep",
          },
        ],
        x_adaptive: "keep",
      };
    })!;
    const after = JSON.parse(output);
    expect(after.x_top).toBe("keep");
    expect(after.tracks[0].x_track).toBe("keep");
    expect(after.tracks[0].notes[0]).toMatchObject({
      id: "n_1",
      x_note: "keep",
      slide: { to_pitch: 74, duration_ticks: 240, x_slide: "keep" },
    });
    expect(after.sections[0]).toMatchObject({
      id: "sec_a",
      x_section: "keep",
      intensity: { x_intensity: "keep" },
    });
    expect(after.harmony.chords[0].x_chord).toBe("keep");
    expect(after.harmony.progressions[0].x_prog).toBe("keep");
    expect(after.loop).toEqual({ start_tick: 0, end_tick: 5760, x_loop: "keep" });
    expect(after.adaptive.x_adaptive).toBe("keep");
    expect(after.adaptive.stems[0].x_stem).toBe("keep");
    expect(after.adaptive.layers[0].x_layer).toBe("keep");
    expect(after.adaptive.parameters[0].x_param).toBe("keep");
    expect(after.adaptive.segments[0]).toMatchObject({ x_seg: "keep", end_tick: 5760 });
    expect(after.adaptive.transitions[0].x_tr).toBe("keep");
  });

  it("rejects invalid lengths, timing and malformed structures", () => {
    const badPatch = (length_ticks: unknown) =>
      ({ kind: "remove_bar", length_ticks }) as ProjectPatch;
    expect(applyProjectToJson(rawText, badPatch("5760"))).toBeNull();
    expect(applyProjectToJson(rawText, badPatch(5760.5))).toBeNull();
    expect(applyProjectToJson(rawText, badPatch(5759))).toBeNull();
    expect(applyProjectToJson(rawText, badPatch(1920))).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, length_ticks: 1920 }), badPatch(0)),
    ).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, ppq: "480" }), badPatch(5760)),
    ).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, ppq: 1e308 }), badPatch(5760)),
    ).toBeNull();
    expect(
      applyProjectToJson(
        JSON.stringify({ ...demo, time_signature: { numerator: 1, denominator: 7 } }),
        badPatch(5760),
      ),
    ).toBeNull();
    expect(
      applyProjectToJson(
        JSON.stringify({ ...demo, time_signature: { numerator: 4, denominator: 0 } }),
        badPatch(5760),
      ),
    ).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, time_signature: null }), badPatch(5760)),
    ).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, length_ticks: "7680" }), badPatch(5760)),
    ).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, length_ticks: 7680.5 }), badPatch(5760)),
    ).toBeNull();
    expect(
      applyProjectToJson(JSON.stringify({ ...demo, tracks: {} }), badPatch(5760)),
    ).toBeNull();

    expect(removeBarFromRaw((raw) => { raw.tracks = [null]; })).toBeNull();
    expect(removeBarFromRaw((raw) => { delete raw.tracks[0].notes; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.tracks[0].notes[0] = null; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.tracks[0].notes[0] = "bad"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.tracks[0].notes[0].start_tick = "0"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.tracks[0].notes[0].start_tick = 0.5; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.tracks[0].notes[0].duration_ticks = 1.5; })).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.tracks[0].notes[0].slide = { to_pitch: 60, duration_ticks: 1.5 };
      }),
    ).toBeNull();

    expect(removeBarFromRaw((raw) => { raw.sections = "bad"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.sections = [null]; })).toBeNull();
    expect(removeBarFromRaw((raw) => { delete raw.sections[0].id; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.sections[0].start_tick = 0.5; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.sections[0].end_tick = "3840"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.sections[0].intensity = "bad"; })).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.sections[0].intensity = { points: "bad" }; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.sections[0].intensity = { points: [null] }; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.sections[0].intensity = { points: [{ tick: 0.5, value: 0 }] };
      }),
    ).toBeNull();

    expect(removeBarFromRaw((raw) => { raw.harmony = "bad"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.harmony.chords = "bad"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.harmony.chords = [null]; })).toBeNull();
    expect(removeBarFromRaw((raw) => { delete raw.harmony.chords[0].id; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.harmony.chords[0].start_tick = 0.5; })).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.harmony.chords[0].duration_ticks = "1920"; }),
    ).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.harmony.progressions = "bad"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.harmony.progressions = [null]; })).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.harmony.progressions[0].chord_ids = "bad"; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.harmony.progressions[0].chord_ids = [1]; }),
    ).toBeNull();

    expect(removeBarFromRaw((raw) => { raw.loop = "bad"; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.loop.start_tick = 0.5; })).toBeNull();
    expect(removeBarFromRaw((raw) => { raw.loop.end_tick = "7680"; })).toBeNull();

    expect(removeBarFromRaw((raw) => { raw.adaptive = "bad"; })).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.adaptive = { segments: "bad" }; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.adaptive = { segments: [null] }; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.adaptive = { segments: [{ name: "S", start_tick: 0, end_tick: 1920 }] };
      }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.adaptive = { segments: [{ id: "s", name: "S", start_tick: 0.5, end_tick: 1920 }] };
      }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.adaptive = {
          segments: [{ id: "s", name: "S", start_tick: 0, end_tick: 1920, section_id: 7 }],
        };
      }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.adaptive = { transitions: "bad" }; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => { raw.adaptive = { transitions: [null] }; }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.adaptive = {
          transitions: [{ to_segment_id: "s", kind: "cut", duration_ticks: 0 }],
        };
      }),
    ).toBeNull();
    expect(
      removeBarFromRaw((raw) => {
        raw.adaptive = {
          transitions: [{ from_segment_id: "s", kind: "cut", duration_ticks: 0 }],
        };
      }),
    ).toBeNull();
  });
});

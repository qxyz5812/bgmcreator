import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import schema from "../../schemas/music-project.schema.json";
import {
  applyProjectToJson,
  parseProject,
  type ProjectPatch,
  type ProjectView,
} from "../project";
import { deleteNotesPatch, moveNotes } from "./edit";
import { editorShortcut, SNAP_OPTIONS, snapTicks, withCurrentOption } from "./Editor";
import { resolveNoteCursor } from "./PianoRoll";

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

function expectSchemaValid(value: unknown) {
  const valid = validateSchema(value);
  if (!valid) throw new Error(`Schema errors:\n${JSON.stringify(validateSchema.errors, null, 2)}`);
  expect(valid).toBe(true);
}

const parsed = parseProject(JSON.stringify(demo)).project;
if (!parsed) throw new Error("demo fixture must parse");
const project: ProjectView = parsed;

const LEAD = "t_lead";
const SNAP = project.ppq / 4; // 120 = 1/16
const LENGTH = project.length_ticks; // 7680
const rawText = JSON.stringify(demo, null, 2);

function withLeadNotes(notes: ProjectView["tracks"][number]["notes"]): ProjectView {
  return {
    ...project,
    tracks: project.tracks.map((track) => (track.id === LEAD ? { ...track, notes } : track)),
  };
}

describe("applyProjectToJson batch_notes", () => {
  it("updates several notes atomically and preserves untouched fields", () => {
    const raw = JSON.parse(rawText);
    raw.tracks[0].notes[0].slide = { to_pitch: 74, duration_ticks: 240 };
    raw.tracks[0].notes[0].x_note_extra = "keep";
    raw.x_top = { keep: true };
    const text = JSON.stringify(raw, null, 2);
    const patch: ProjectPatch = {
      kind: "batch_notes",
      trackId: LEAD,
      updates: [
        {
          index: 0,
          note: { ...project.tracks[0].notes[0], pitch: 73, start_tick: 120 },
        },
        {
          index: 4,
          note: { ...project.tracks[0].notes[4], pitch: 70, velocity: 80 },
        },
      ],
    };
    const output = applyProjectToJson(text, patch);
    expect(output).not.toBeNull();
    const after = JSON.parse(output!);
    const notes = after.tracks[0].notes;
    expect(notes).toHaveLength(5);
    expect(notes[0]).toMatchObject({
      id: "n_1",
      pitch: 73,
      start_tick: 120,
      articulation: "legato",
      x_note_extra: "keep",
      slide: { to_pitch: 74, duration_ticks: 240 },
    });
    expect(notes[4]).toMatchObject({ id: "n_5", pitch: 70, velocity: 80, articulation: "tenuto" });
    expect(notes[1]).toEqual(raw.tracks[0].notes[1]);
    expect(after.tracks[1]).toEqual(raw.tracks[1]);
    expect(after.x_top).toEqual({ keep: true });
  });

  it("applies updates and deletes using original indices, deleting in reverse order", () => {
    const patch: ProjectPatch = {
      kind: "batch_notes",
      trackId: LEAD,
      updates: [{ index: 4, note: { ...project.tracks[0].notes[4], pitch: 65 } }],
      deletes: [0, 2],
    };
    const output = applyProjectToJson(rawText, patch);
    expect(output).not.toBeNull();
    const after = JSON.parse(output!);
    const notes = after.tracks[0].notes;
    expect(notes.map((note: { id: string }) => note.id)).toEqual(["n_2", "n_4", "n_5"]);
    expect(notes[2].pitch).toBe(65);
    expect(after.tracks[1].notes).toEqual(demo.tracks[1].notes);
    expectSchemaValid(after);
  });

  it("returns the original text for an empty batch", () => {
    const minified = JSON.stringify(demo);
    expect(applyProjectToJson(minified, { kind: "batch_notes", trackId: LEAD })).toBe(minified);
    expect(
      applyProjectToJson(minified, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [],
        deletes: [],
      }),
    ).toBe(minified);
  });

  it("rejects invalid batch payloads and unknown tracks without writing", () => {
    const note = project.tracks[0].notes[0];
    expect(applyProjectToJson(rawText, { kind: "batch_notes", trackId: "nope", deletes: [0] }))
      .toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [
          { index: 0, note },
          { index: 0, note },
        ],
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "batch_notes", trackId: LEAD, deletes: [1, 1] }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [{ index: 0, note }],
        deletes: [0],
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [{ index: 5, note }],
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [{ index: -1, note }],
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [{ index: 1.5, note }],
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "batch_notes", trackId: LEAD, deletes: [5] }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "batch_notes", trackId: LEAD, deletes: [-1] }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, { kind: "batch_notes", trackId: LEAD, deletes: [0.5] }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [{ index: 0, note: null as never }],
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        updates: "bad" as never,
      }),
    ).toBeNull();
    expect(
      applyProjectToJson(rawText, {
        kind: "batch_notes",
        trackId: LEAD,
        deletes: "bad" as never,
      }),
    ).toBeNull();

    const raw = JSON.parse(rawText);
    raw.tracks[0].notes[0] = "bad";
    expect(
      applyProjectToJson(JSON.stringify(raw, null, 2), {
        kind: "batch_notes",
        trackId: LEAD,
        updates: [{ index: 0, note }],
      }),
    ).toBeNull();

    const noNotes = JSON.parse(rawText);
    noNotes.tracks[0].notes = {};
    expect(
      applyProjectToJson(JSON.stringify(noNotes, null, 2), {
        kind: "batch_notes",
        trackId: LEAD,
        deletes: [0],
      }),
    ).toBeNull();
  });
});

describe("deleteNotesPatch", () => {
  it("deduplicates and sorts valid indices, then applies as one batch", () => {
    const patch = deleteNotesPatch(project, LEAD, [4, 1, 4]);
    expect(patch).toEqual({ kind: "batch_notes", trackId: LEAD, deletes: [1, 4] });
    const after = JSON.parse(applyProjectToJson(rawText, patch!)!);
    expect(after.tracks[0].notes.map((note: { id: string }) => note.id)).toEqual([
      "n_1",
      "n_3",
      "n_4",
    ]);
    expectSchemaValid(after);
  });

  it("rejects empty, unknown-track and invalid indices", () => {
    expect(deleteNotesPatch(project, LEAD, [])).toBeNull();
    expect(deleteNotesPatch(project, "nope", [0])).toBeNull();
    expect(deleteNotesPatch(project, LEAD, [5])).toBeNull();
    expect(deleteNotesPatch(project, LEAD, [-1])).toBeNull();
    expect(deleteNotesPatch(project, LEAD, [1.5])).toBeNull();
    expect(deleteNotesPatch(project, LEAD, [0, 99])).toBeNull();
    expect(deleteNotesPatch(project, LEAD, [Number.NaN])).toBeNull();
  });
});

describe("moveNotes", () => {
  it("snaps a single note via its anchor and keeps its other fields", () => {
    const updates = moveNotes(project, LEAD, [0], 0, 120, -1, SNAP, { min: 27, max: 78 });
    expect(updates).toEqual([
      {
        index: 0,
        note: {
          id: "n_1",
          pitch: 73,
          start_tick: 120,
          duration_ticks: 720,
          velocity: 96,
          articulation: "legato",
        },
      },
    ]);
    expect(project.tracks[0].notes[0]).toMatchObject({ start_tick: 0, pitch: 72 });
  });

  it("snaps the anchor and moves the whole selection by one shared offset", () => {
    const custom = withLeadNotes([
      { id: "a", pitch: 60, start_tick: 100, duration_ticks: 200, velocity: 100 },
      { id: "b", pitch: 62, start_tick: 550, duration_ticks: 200, velocity: 100 },
    ]);
    const updates = moveNotes(custom, LEAD, [0, 1], 0, 100, -3, 120, { min: 0, max: 127 });
    expect(updates).toEqual([
      { index: 0, note: { id: "a", pitch: 63, start_tick: 240, duration_ticks: 200, velocity: 100 } },
      {
        index: 1,
        note: { id: "b", pitch: 65, start_tick: 690, duration_ticks: 200, velocity: 100 },
      },
    ]);
  });

  it("clamps the whole group at tick 0 and at length_ticks without changing spacing", () => {
    const startGroup = withLeadNotes([
      { id: "a", pitch: 60, start_tick: 100, duration_ticks: 50, velocity: 100 },
      { id: "b", pitch: 62, start_tick: 200, duration_ticks: 50, velocity: 100 },
    ]);
    const atZero = moveNotes(startGroup, LEAD, [0, 1], 0, -1000, 0, SNAP, { min: 0, max: 127 });
    expect(atZero?.map((item) => item.note.start_tick)).toEqual([0, 100]);

    // Demo LEAD notes 3 and 4: starts 3840/5760, both 960 long, project ends 7680.
    const atEnd = moveNotes(project, LEAD, [3, 4], 3, 100000, 0, SNAP, { min: 27, max: 78 });
    expect(atEnd?.map((item) => item.note.start_tick)).toEqual([
      LENGTH - 2880,
      LENGTH - 960,
    ]);
    for (const update of atEnd!) {
      expect(update.note.start_tick).toBeGreaterThanOrEqual(0);
      expect(update.note.start_tick + update.note.duration_ticks).toBeLessThanOrEqual(LENGTH);
    }
  });

  it("clamps the shared pitch offset to the frozen bounds and MIDI 0..127", () => {
    const custom = withLeadNotes([
      { id: "a", pitch: 60, start_tick: 0, duration_ticks: 120, velocity: 100 },
      { id: "b", pitch: 65, start_tick: 120, duration_ticks: 120, velocity: 100 },
    ]);
    const bounded = moveNotes(custom, LEAD, [0, 1], 0, 0, -100, SNAP, { min: 55, max: 70 });
    expect(bounded?.map((item) => item.note.pitch)).toEqual([65, 70]);
    const boundedDown = moveNotes(custom, LEAD, [0, 1], 0, 0, 100, SNAP, { min: 55, max: 70 });
    expect(boundedDown?.map((item) => item.note.pitch)).toEqual([55, 60]);

    const low = withLeadNotes([
      { id: "a", pitch: 1, start_tick: 0, duration_ticks: 120, velocity: 100 },
      { id: "b", pitch: 3, start_tick: 120, duration_ticks: 120, velocity: 100 },
    ]);
    const midiClamped = moveNotes(low, LEAD, [0, 1], 0, 0, 100, SNAP, { min: -20, max: 200 });
    expect(midiClamped?.map((item) => item.note.pitch)).toEqual([0, 2]);
  });

  it("returns null for invalid tracks, indices, anchors, numbers or bounds", () => {
    const bounds = { min: 0, max: 127 };
    expect(moveNotes(project, "nope", [0], 0, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [], 0, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [0, 0], 0, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [5], 5, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [-1], 0, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [1.5], 0, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [0, 1], 2, 0, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [0], 0, Number.NaN, 0, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [0], 0, 0, Number.POSITIVE_INFINITY, SNAP, bounds)).toBeNull();
    expect(moveNotes(project, LEAD, [0], 0, 0, 0, SNAP, { min: Number.NaN, max: 10 })).toBeNull();

    const span = withLeadNotes([
      { id: "a", pitch: 60, start_tick: 0, duration_ticks: 120, velocity: 100 },
      { id: "b", pitch: 65, start_tick: 120, duration_ticks: 120, velocity: 100 },
    ]);
    expect(moveNotes(span, LEAD, [0, 1], 0, 0, 0, SNAP, { min: 62, max: 63 })).toBeNull();
  });

  it("produces a single schema-valid batch patch for a multi-note drag", () => {
    const updates = moveNotes(project, LEAD, [1, 2], 1, 100, -1, SNAP, { min: 27, max: 78 });
    expect(updates).not.toBeNull();
    const patch: ProjectPatch = { kind: "batch_notes", trackId: LEAD, updates: updates! };
    const after = JSON.parse(applyProjectToJson(rawText, patch)!);
    expect(after.tracks[0].notes[1]).toMatchObject({ id: "n_2", start_tick: 1080, pitch: 75 });
    expect(after.tracks[0].notes[2]).toMatchObject({ id: "n_3", start_tick: 1560, pitch: 77 });
    expectSchemaValid(after);
  });
});

describe("snap options", () => {
  it("offers the 1/12 triplet snap that maps to 160 ticks", () => {
    expect(SNAP_OPTIONS).toEqual([4, 8, 12, 16]);
    expect(snapTicks(480, 4)).toBe(480);
    expect(snapTicks(480, 8)).toBe(240);
    expect(snapTicks(480, 12)).toBe(160);
    expect(snapTicks(480, 16)).toBe(120);
  });

  it("snaps drag moves onto the 160-tick triplet grid", () => {
    const updates = moveNotes(project, LEAD, [0], 0, 170, 0, 160, { min: 27, max: 78 });
    expect(updates?.[0].note.start_tick).toBe(160);
    expect(updates?.[0].note.duration_ticks).toBe(720);
  });

  it("keeps an out-of-enum key value as an extra select option", () => {
    expect(withCurrentOption(["C", "D"], "C")).toEqual(["C", "D"]);
    expect(withCurrentOption(["C", "D"], "H")).toEqual(["H", "C", "D"]);
  });
});

describe("resolveNoteCursor", () => {
  it("keeps non-editable notes default and lets drag win over edge hover", () => {
    expect(resolveNoteCursor({ editableTrack: false, dragMode: null, hoverEdge: false }))
      .toBe("default");
    expect(resolveNoteCursor({ editableTrack: false, dragMode: "grabbing", hoverEdge: true }))
      .toBe("default");
    expect(resolveNoteCursor({ editableTrack: true, dragMode: null, hoverEdge: false }))
      .toBe("grab");
    expect(resolveNoteCursor({ editableTrack: true, dragMode: null, hoverEdge: true }))
      .toBe("ew-resize");
    expect(resolveNoteCursor({ editableTrack: true, dragMode: "grabbing", hoverEdge: true }))
      .toBe("grabbing");
    expect(resolveNoteCursor({ editableTrack: true, dragMode: "ew-resize", hoverEdge: false }))
      .toBe("ew-resize");
  });
});

describe("editorShortcut", () => {
  it("maps select-all, Escape and delete outside form fields", () => {
    expect(editorShortcut({ key: "a", ctrlKey: true, metaKey: false }, { tagName: "BODY" }))
      .toBe("select-all");
    expect(editorShortcut({ key: "A", ctrlKey: false, metaKey: true }, null)).toBe("select-all");
    expect(editorShortcut({ key: "Escape", ctrlKey: false, metaKey: false }, { tagName: "DIV" }))
      .toBe("clear-selection");
    expect(editorShortcut({ key: "Delete", ctrlKey: false, metaKey: false }, null))
      .toBe("delete-notes");
    expect(editorShortcut({ key: "Backspace", ctrlKey: false, metaKey: false }, { tagName: "BUTTON" }))
      .toBe("delete-notes");
    expect(editorShortcut({ key: "a", ctrlKey: true, metaKey: false }, { tagName: "DIV" }))
      .toBe("select-all");
  });

  it("ignores inputs, textareas, selects, contentEditable and unrelated keys", () => {
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      expect(editorShortcut({ key: "a", ctrlKey: true, metaKey: false }, target)).toBeNull();
      expect(editorShortcut({ key: "Escape", ctrlKey: false, metaKey: false }, target)).toBeNull();
      expect(editorShortcut({ key: "Delete", ctrlKey: false, metaKey: false }, target)).toBeNull();
    }
    expect(editorShortcut({ key: "ArrowLeft", ctrlKey: false, metaKey: false }, null)).toBeNull();
    expect(editorShortcut({ key: "a", ctrlKey: false, metaKey: false }, null)).toBeNull();
  });

  it("ignores keys while an IME is composing", () => {
    const composing = { isComposing: true };
    expect(
      editorShortcut({ key: "a", ctrlKey: true, metaKey: false, ...composing }, null),
    ).toBeNull();
    expect(
      editorShortcut({ key: "Escape", ctrlKey: false, metaKey: false, ...composing }, null),
    ).toBeNull();
    expect(
      editorShortcut({ key: "Delete", ctrlKey: false, metaKey: false, ...composing }, null),
    ).toBeNull();
  });
});

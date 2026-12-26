import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject } from "../project";
import { pitchRange } from "./view";
import {
  boxesIntersect,
  HEADER_HEIGHT,
  LABEL_WIDTH,
  noteBox,
  noteRect,
  notesInBox,
  normalizeBox,
  PX_PER_SECOND,
  rollHeight,
  rollWidth,
  ROW_HEIGHT,
  seekTickAtX,
  tickToX,
} from "./rollGeometry";

const parsed = parseProject(JSON.stringify(demo)).project;
if (!parsed) throw new Error("demo fixture must parse");
const project = parsed;
const LEAD = "t_lead";
const PPQ = 480;
const TEMPO = 96;
const range = pitchRange(project.tracks);
const leadNotes = project.tracks.find((track) => track.id === LEAD)!.notes;

describe("roll geometry metrics", () => {
  it("matches the shared SVG dimensions and tick positions", () => {
    expect(HEADER_HEIGHT).toBe(18);
    expect(LABEL_WIDTH).toBe(44);
    expect(ROW_HEIGHT).toBe(10);
    expect(PX_PER_SECOND).toBe(96);
    expect(tickToX(0, PPQ, TEMPO)).toBe(44);
    expect(tickToX(480, PPQ, TEMPO)).toBe(104);
    expect(tickToX(960, PPQ, TEMPO)).toBe(164);
    expect(range).toEqual({ min: 27, max: 78 });
    expect(rollHeight(range)).toBe(538);
    expect(rollWidth(project.length_ticks, PPQ, TEMPO)).toBe(1004);
  });

  it("builds note boxes from pitch, start and duration", () => {
    expect(noteBox(leadNotes[0], range, PPQ, TEMPO)).toEqual({
      x: 44,
      y: 79,
      width: 89,
      height: 8,
    });
    expect(noteBox(leadNotes[1], range, PPQ, TEMPO)).toEqual({
      x: 164,
      y: 59,
      width: 59,
      height: 8,
    });
    const longNote = { pitch: 80, start_tick: 480, duration_ticks: 1440 };
    expect(noteBox(longNote, { min: 40, max: 80 }, PPQ, TEMPO)).toEqual({
      x: 104,
      y: 19,
      width: 179,
      height: 8,
    });
    const tiny = { pitch: 60, start_tick: 0, duration_ticks: 1 };
    expect(noteBox(tiny, range, PPQ, TEMPO)).toEqual({
      x: 44,
      y: 199,
      width: 2,
      height: 8,
    });
    expect(noteRect(leadNotes[0], range, PPQ, TEMPO)).toEqual({
      left: 44,
      top: 79,
      right: 133,
      bottom: 87,
    });
  });
});

describe("seekTickAtX", () => {
  it("clamps to the ruler boundaries and project length", () => {
    expect(seekTickAtX(0, PPQ, TEMPO, 120, project.length_ticks)).toBe(0);
    expect(seekTickAtX(LABEL_WIDTH - 10, PPQ, TEMPO, 120, project.length_ticks)).toBe(0);
    expect(seekTickAtX(LABEL_WIDTH, PPQ, TEMPO, 120, project.length_ticks)).toBe(0);
    const endX = tickToX(project.length_ticks, PPQ, TEMPO);
    expect(seekTickAtX(endX + 200, PPQ, TEMPO, 120, project.length_ticks)).toBe(
      project.length_ticks,
    );
  });

  it("snaps to the current grid including triplet steps", () => {
    expect(seekTickAtX(tickToX(480, PPQ, TEMPO), PPQ, TEMPO, 120, project.length_ticks)).toBe(480);
    expect(seekTickAtX(tickToX(250, PPQ, TEMPO), PPQ, TEMPO, 120, project.length_ticks)).toBe(240);
    expect(seekTickAtX(tickToX(320, PPQ, TEMPO), PPQ, TEMPO, 120, project.length_ticks)).toBe(360);
    // 1/12 snap = 160 ticks at ppq 480.
    expect(seekTickAtX(tickToX(250, PPQ, TEMPO), PPQ, TEMPO, 160, project.length_ticks)).toBe(320);
    expect(seekTickAtX(tickToX(70, PPQ, TEMPO), PPQ, TEMPO, 160, project.length_ticks)).toBe(0);
  });

  it("returns a finite tick for invalid inputs", () => {
    expect(seekTickAtX(Number.NaN, PPQ, TEMPO, 120, project.length_ticks)).toBe(0);
    expect(seekTickAtX(Number.POSITIVE_INFINITY, PPQ, TEMPO, 120, project.length_ticks)).toBe(0);
    expect(seekTickAtX(200, PPQ, TEMPO, Number.NaN, project.length_ticks)).not.toBeNaN();
    expect(seekTickAtX(200, 0, TEMPO, 120, project.length_ticks)).toBe(0);
    expect(seekTickAtX(200, PPQ, 0, 120, project.length_ticks)).toBe(0);
    expect(seekTickAtX(200, PPQ, TEMPO, 120, Number.NaN)).toBe(0);
    expect(Number.isFinite(seekTickAtX(200, PPQ, TEMPO, 0, project.length_ticks))).toBe(true);
  });
});

describe("box normalization and intersection", () => {
  const box = { left: 50, top: 50, right: 230, bottom: 100 };

  it("normalizes forward, reverse and cross-axis drags to the same rectangle", () => {
    expect(normalizeBox(50, 50, 230, 100)).toEqual(box);
    expect(normalizeBox(230, 100, 50, 50)).toEqual(box);
    expect(normalizeBox(230, 50, 50, 100)).toEqual(box);
  });

  it("treats overlapping, touching-edge and touching-corner boxes as intersecting", () => {
    expect(boxesIntersect(box, { left: 0, top: 0, right: 50, bottom: 50 })).toBe(true);
    expect(boxesIntersect(box, { left: 0, top: 0, right: 49, bottom: 49 })).toBe(false);
    expect(boxesIntersect(box, { left: 229, top: 99, right: 300, bottom: 200 })).toBe(true);
    expect(boxesIntersect(box, { left: 230, top: 100, right: 300, bottom: 200 })).toBe(true);
    expect(boxesIntersect(box, { left: 230.1, top: 100, right: 300, bottom: 200 })).toBe(false);
    expect(boxesIntersect(box, { left: 60, top: 100, right: 200, bottom: 150 })).toBe(true);
    expect(boxesIntersect(box, { left: 60, top: 100.1, right: 200, bottom: 150 })).toBe(false);
    expect(boxesIntersect(box, { left: 300, top: 0, right: 400, bottom: 200 })).toBe(false);
  });
});

describe("notesInBox", () => {
  it("selects intersected note indices for forward and reverse boxes", () => {
    expect(notesInBox(leadNotes, normalizeBox(50, 50, 230, 100), range, PPQ, TEMPO)).toEqual([
      0, 1,
    ]);
    expect(notesInBox(leadNotes, normalizeBox(230, 100, 50, 50), range, PPQ, TEMPO)).toEqual([
      0, 1,
    ]);
    expect(notesInBox(leadNotes, normalizeBox(600, 200, 700, 300), range, PPQ, TEMPO)).toEqual(
      [],
    );
    expect(notesInBox([], normalizeBox(0, 0, 1000, 600), range, PPQ, TEMPO)).toEqual([]);
  });

  it("uses inclusive rendered edges for hits", () => {
    // LEAD note 0 renders at x=44..133, y=79..87.
    expect(
      notesInBox(
        leadNotes,
        { left: 133, top: 79, right: 150, bottom: 87 },
        range,
        PPQ,
        TEMPO,
      ),
    ).toEqual([0]);
    expect(
      notesInBox(
        leadNotes,
        { left: 133.01, top: 79, right: 150, bottom: 87 },
        range,
        PPQ,
        TEMPO,
      ),
    ).toEqual([]);
    expect(
      notesInBox(
        leadNotes,
        { left: 100, top: 87, right: 150, bottom: 95 },
        range,
        PPQ,
        TEMPO,
      ),
    ).toEqual([0]);
    expect(
      notesInBox(
        leadNotes,
        { left: 100, top: 87.01, right: 150, bottom: 95 },
        range,
        PPQ,
        TEMPO,
      ),
    ).toEqual([]);
  });

  it("hits different pitch and duration boxes by the same noteBox geometry", () => {
    const notes = [
      { pitch: 80, start_tick: 480, duration_ticks: 1440 },
      { pitch: 60, start_tick: 0, duration_ticks: 1 },
    ];
    const customRange = { min: 40, max: 80 };
    const first = noteBox(notes[0], customRange, PPQ, TEMPO);
    const second = noteBox(notes[1], customRange, PPQ, TEMPO);
    expect(
      notesInBox(
        notes,
        { left: first.x + first.width, top: first.y, right: first.x + first.width + 1, bottom: first.y + first.height },
        customRange,
        PPQ,
        TEMPO,
      ),
    ).toEqual([0]);
    expect(
      notesInBox(
        notes,
        { left: second.x, top: second.y, right: second.x + second.width, bottom: second.y + second.height },
        customRange,
        PPQ,
        TEMPO,
      ),
    ).toEqual([1]);
    expect(second.width).toBe(2);
  });
});

import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from "react";
import { useEffect, useRef, useState } from "react";

import { secondsToTicks, ticksToSeconds } from "../audio/schedule";
import { useI18n } from "../i18n";
import { barTicks, type Note, type ProjectPatch, type ProjectView, type Track } from "../project";
import {
  addNotePatch,
  moveNotes,
  newNoteId,
  resizeNote,
  type NoteSelection,
  type NoteUpdate,
} from "./edit";
import { pitchRange, trackColor } from "./view";

const ROW_HEIGHT = 10;
const LABEL_WIDTH = 44;
const HEADER_HEIGHT = 18;
const PX_PER_SECOND = 96;
/** Right-edge hot zone for resizing, in SVG pixels. */
const EDGE_PX = 6;
/** Pointer travel (SVG pixels) before a background press becomes a box selection. */
const BOX_THRESHOLD = 4;

type PitchRange = { min: number; max: number };

type Props = {
  project: ProjectView;
  selectedTrackId: string | null;
  selectedNotes: NoteSelection[];
  /** Snap grid in ticks. */
  snap: number;
  /** False when the raw JSON has notes the view could not parse. */
  editable: boolean;
  onSelectTrack: (trackId: string) => void;
  onSelectNotes: (selections: NoteSelection[]) => void;
  onEdit: (patch: ProjectPatch) => void;
  /** Absolute project time in seconds. */
  playheadSeconds: number;
};

type NoteDrag = {
  mode: "move" | "resize";
  trackId: string;
  anchorIndex: number;
  /** Selected notes moved together; resize always targets only the anchor. */
  indices: number[];
  startX: number;
  startY: number;
  baseStart: number;
  basePitch: number;
  baseDuration: number;
  /** Frozen pitch window so rows do not shift under the cursor mid-drag. */
  range: PitchRange;
};

type BoxDrag = {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  additive: boolean;
  pointerId: number;
  moved: boolean;
};

type BoxRect = { left: number; top: number; right: number; bottom: number };

function sameGeometry(a: Note, b: Note): boolean {
  return (
    a.pitch === b.pitch &&
    a.start_tick === b.start_tick &&
    a.duration_ticks === b.duration_ticks
  );
}

function boxRect(box: BoxDrag): BoxRect {
  return {
    left: Math.min(box.startX, box.currentX),
    top: Math.min(box.startY, box.currentY),
    right: Math.max(box.startX, box.currentX),
    bottom: Math.max(box.startY, box.currentY),
  };
}

export function PianoRoll({
  project,
  selectedTrackId,
  selectedNotes,
  snap,
  editable,
  onSelectTrack,
  onSelectNotes,
  onEdit,
  playheadSeconds,
}: Props) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<NoteDrag | null>(null);
  const boxRef = useRef<BoxDrag | null>(null);
  const previewRef = useRef<{ trackId: string; updates: NoteUpdate[] } | null>(null);
  const [preview, setPreview] = useState<{ trackId: string; updates: NoteUpdate[] } | null>(null);
  const [frozenRange, setFrozenRange] = useState<PitchRange | null>(null);
  const [selectionBox, setSelectionBox] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const liveRange = pitchRange(project.tracks);
  const range = frozenRange ?? liveRange;
  const top = HEADER_HEIGHT;
  const height = top + (range.max - range.min + 1) * ROW_HEIGHT;
  const secondsOf = (ticks: number) => ticksToSeconds(ticks, project.ppq, project.tempo);
  const xOfTick = (tick: number) => LABEL_WIDTH + secondsOf(tick) * PX_PER_SECOND;
  const width = Math.max(560, Math.ceil(xOfTick(project.length_ticks)));
  const barLength = barTicks(project) ?? project.ppq * 4;
  const barCount = Math.max(1, Math.ceil(project.length_ticks / barLength));

  // Client coordinates -> SVG user units, robust to the element being scaled.
  function toSvg(event: { clientX: number; clientY: number }): { x: number; y: number } | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return {
      x: (event.clientX - rect.left) * (width / rect.width),
      y: (event.clientY - rect.top) * (height / rect.height),
    };
  }

  function clampToGrid(x: number, y: number): { x: number; y: number } {
    return {
      x: Math.min(width, Math.max(LABEL_WIDTH, x)),
      y: Math.min(height, Math.max(top, y)),
    };
  }

  function clearDrag() {
    dragRef.current = null;
    previewRef.current = null;
    setPreview(null);
    setFrozenRange(null);
  }

  function updateBoxPoint(event: { clientX: number; clientY: number }, box: BoxDrag): void {
    const point = toSvg(event);
    if (!point) return;
    const clamped = clampToGrid(point.x, point.y);
    box.currentX = clamped.x;
    box.currentY = clamped.y;
    if (
      !box.moved &&
      (Math.abs(box.currentX - box.startX) >= BOX_THRESHOLD ||
        Math.abs(box.currentY - box.startY) >= BOX_THRESHOLD)
    ) {
      box.moved = true;
    }
  }

  function showSelectionBox(box: BoxDrag) {
    if (!box.moved) return;
    const rect = boxRect(box);
    setSelectionBox({
      x: rect.left,
      y: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    });
  }

  function handleBackgroundDown(event: ReactPointerEvent<SVGRectElement>) {
    if (!editable || event.button !== 0 || !selectedTrackId) return;
    const point = toSvg(event);
    if (!point || point.x < LABEL_WIDTH || point.y < top) return;
    event.preventDefault();
    if (event.altKey) {
      const pitch = range.max - Math.floor((point.y - top) / ROW_HEIGHT);
      if (pitch < range.min || pitch > 127) return;
      const tick = secondsToTicks(
        (point.x - LABEL_WIDTH) / PX_PER_SECOND,
        project.ppq,
        project.tempo,
      );
      const patch = addNotePatch(
        project,
        selectedTrackId,
        pitch,
        tick,
        project.ppq,
        100,
        snap,
        newNoteId(),
      );
      if (!patch) {
        onSelectNotes([]);
        return;
      }
      const track = project.tracks.find((item) => item.id === selectedTrackId);
      onEdit(patch);
      onSelectNotes(track ? [{ trackId: selectedTrackId, index: track.notes.length }] : []);
      return;
    }
    const clamped = clampToGrid(point.x, point.y);
    boxRef.current = {
      startX: clamped.x,
      startY: clamped.y,
      currentX: clamped.x,
      currentY: clamped.y,
      additive: event.shiftKey || event.ctrlKey || event.metaKey,
      pointerId: event.pointerId,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleBackgroundMove(event: ReactPointerEvent<SVGRectElement>) {
    const box = boxRef.current;
    if (!box || box.pointerId !== event.pointerId) return;
    updateBoxPoint(event, box);
    showSelectionBox(box);
  }

  function finishBox(event: ReactPointerEvent<SVGRectElement>, canceled: boolean) {
    const box = boxRef.current;
    if (!box || box.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!canceled) updateBoxPoint(event, box);
    boxRef.current = null;
    setSelectionBox(null);
    if (canceled) return;
    if (!box.moved) {
      if (selectedNotes.length > 0) onSelectNotes([]);
      return;
    }
    const rect = boxRect(box);
    const track = selectedTrackId
      ? project.tracks.find((item) => item.id === selectedTrackId)
      : undefined;
    const hits: NoteSelection[] = [];
    if (track) {
      track.notes.forEach((note, index) => {
        const x = xOfTick(note.start_tick);
        const y = top + (range.max - note.pitch) * ROW_HEIGHT + 1;
        const noteWidth = Math.max(2, secondsOf(note.duration_ticks) * PX_PER_SECOND - 1);
        const noteHeight = ROW_HEIGHT - 2;
        if (
          rect.left <= x + noteWidth &&
          rect.right >= x &&
          rect.top <= y + noteHeight &&
          rect.bottom >= y
        ) {
          hits.push({ trackId: track.id, index });
        }
      });
    }
    if (!box.additive) {
      onSelectNotes(hits);
      return;
    }
    const next = [...selectedNotes];
    const seen = new Set(next.map((item) => `${item.trackId}:${item.index}`));
    for (const hit of hits) {
      const key = `${hit.trackId}:${hit.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(hit);
    }
    onSelectNotes(next);
  }

  function handleNoteDown(event: ReactPointerEvent<SVGRectElement>, track: Track, index: number) {
    if (!editable || event.button !== 0) return;
    event.stopPropagation();
    const switchingTrack = track.id !== selectedTrackId;
    if (switchingTrack) {
      onSelectTrack(track.id);
      onSelectNotes([{ trackId: track.id, index }]);
      return;
    }
    const selected = selectedNotes.some(
      (item) => item.trackId === track.id && item.index === index,
    );
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      const next = selected
        ? selectedNotes.filter((item) => !(item.trackId === track.id && item.index === index))
        : [...selectedNotes, { trackId: track.id, index }];
      onSelectNotes(next);
      return;
    }
    const nextSelection = selected ? selectedNotes : [{ trackId: track.id, index }];
    if (!selected) onSelectNotes(nextSelection);
    const point = toSvg(event);
    const note = track.notes[index];
    if (!point || !note) return;
    const right = xOfTick(note.start_tick + note.duration_ticks);
    const mode = right - point.x <= EDGE_PX ? "resize" : "move";
    const indices =
      mode === "move"
        ? Array.from(
            new Set(
              nextSelection
                .filter((item) => item.trackId === track.id)
                .map((item) => item.index),
            ),
          )
        : [index];
    if (mode === "move" && !indices.includes(index)) indices.push(index);
    dragRef.current = {
      mode,
      trackId: track.id,
      anchorIndex: index,
      indices,
      startX: point.x,
      startY: point.y,
      baseStart: note.start_tick,
      basePitch: note.pitch,
      baseDuration: note.duration_ticks,
      range,
    };
    setFrozenRange(range);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  // Preview only; the JSON is written once on pointerup.
  function handleNoteMove(event: ReactPointerEvent<SVGRectElement>) {
    const drag = dragRef.current;
    const point = toSvg(event);
    if (!drag || !point) return;
    const deltaTick = secondsToTicks(
      (point.x - drag.startX) / PX_PER_SECOND,
      project.ppq,
      project.tempo,
    );
    const rows = Math.round((point.y - drag.startY) / ROW_HEIGHT);
    let updates: NoteUpdate[] | null;
    if (drag.mode === "move") {
      updates = moveNotes(
        project,
        drag.trackId,
        drag.indices,
        drag.anchorIndex,
        deltaTick,
        rows,
        snap,
        drag.range,
      );
      if (!updates) return;
    } else {
      const next = resizeNote(
        project,
        drag.trackId,
        drag.anchorIndex,
        drag.baseStart + drag.baseDuration + deltaTick,
        snap,
      );
      const note = next.tracks.find((item) => item.id === drag.trackId)?.notes[drag.anchorIndex];
      if (!note) return;
      updates = [{ index: drag.anchorIndex, note }];
    }
    const value = { trackId: drag.trackId, updates };
    previewRef.current = value;
    setPreview(value);
  }

  function handleNoteUp(event: ReactPointerEvent<SVGRectElement>) {
    const drag = dragRef.current;
    const pending = previewRef.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    clearDrag();
    if (!drag || !pending || pending.trackId !== drag.trackId) return;
    const track = project.tracks.find((item) => item.id === drag.trackId);
    if (!track) return;
    if (drag.mode === "resize") {
      const update = pending.updates.find((item) => item.index === drag.anchorIndex);
      const base = track.notes[drag.anchorIndex];
      if (!update || !base || sameGeometry(base, update.note)) return;
      onEdit({
        kind: "update",
        trackId: drag.trackId,
        noteIndex: drag.anchorIndex,
        note: update.note,
      });
      return;
    }
    const updates = pending.updates.filter((update) => {
      const base = track.notes[update.index];
      return base !== undefined && !sameGeometry(base, update.note);
    });
    if (updates.length === 0) return;
    onEdit({ kind: "batch_notes", trackId: drag.trackId, updates });
  }

  function handleNoteCancel(event: ReactPointerEvent<SVGRectElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    clearDrag();
  }

  function handleContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if (selectedNotes.length > 0) onSelectNotes([]);
  }

  function previewNote(trackId: string, index: number): Note | undefined {
    if (!preview || preview.trackId !== trackId) return undefined;
    return preview.updates.find((item) => item.index === index)?.note;
  }

  const rows: ReactElement[] = [];
  const labels: ReactElement[] = [];
  for (let pitch = range.max; pitch >= range.min; pitch -= 1) {
    const y = top + (range.max - pitch) * ROW_HEIGHT;
    rows.push(
      <line
        key={`row-${pitch}`}
        x1={LABEL_WIDTH}
        y1={y}
        x2={width}
        y2={y}
        stroke={pitch % 12 === 0 ? "#2b3747" : "#1a222d"}
        pointerEvents="none"
      />,
    );
    if (pitch % 12 === 0) {
      labels.push(
        <text
          key={`label-${pitch}`}
          x={6}
          y={y + ROW_HEIGHT - 2}
          fill="#7f8ea3"
          fontSize={9}
          pointerEvents="none"
        >
          C{pitch / 12 - 1}
        </text>,
      );
    }
  }

  const beats: ReactElement[] = [];
  for (let tick = project.ppq; tick < project.length_ticks; tick += project.ppq) {
    if (tick % barLength === 0) continue;
    const x = xOfTick(tick);
    beats.push(
      <line
        key={`beat-${tick}`}
        x1={x}
        y1={top}
        x2={x}
        y2={height}
        stroke="#212c3a"
        pointerEvents="none"
      />,
    );
  }

  const bars: ReactElement[] = [];
  for (let bar = 0; bar < barCount; bar += 1) {
    const x = xOfTick(bar * barLength);
    bars.push(
      <line
        key={`bar-${bar}`}
        x1={x}
        y1={top}
        x2={x}
        y2={height}
        stroke="#465a72"
        pointerEvents="none"
      />,
      <text
        key={`bar-num-${bar}`}
        x={x + 4}
        y={12}
        fill="#8b98a9"
        fontSize={10}
        pointerEvents="none"
      >
        {bar + 1}
      </text>,
    );
  }

  const notes: ReactElement[] = [];
  const ordered = [...project.tracks].sort(
    (a, b) => Number(a.id === selectedTrackId) - Number(b.id === selectedTrackId),
  );
  for (const track of ordered) {
    const color = trackColor(project.tracks.indexOf(track));
    const editableTrack = editable && track.id === selectedTrackId;
    track.notes.forEach((stored, index) => {
      const shown = previewNote(track.id, index) ?? stored;
      const selected = selectedNotes.some(
        (item) => item.trackId === track.id && item.index === index,
      );
      notes.push(
        <rect
          key={`${track.id}-${index}`}
          x={xOfTick(shown.start_tick)}
          y={top + (range.max - shown.pitch) * ROW_HEIGHT + 1}
          width={Math.max(2, secondsOf(shown.duration_ticks) * PX_PER_SECOND - 1)}
          height={ROW_HEIGHT - 2}
          rx={2}
          fill={color}
          opacity={editableTrack ? 0.95 : 0.25}
          stroke={selected ? "#ffffff" : "none"}
          strokeWidth={selected ? 1 : 0}
          style={{ cursor: editableTrack ? "pointer" : "default" }}
          tabIndex={editableTrack ? 0 : -1}
          aria-label={t("noteAriaLabel", {
            name: track.name,
            pitch: shown.pitch,
            tick: shown.start_tick,
          })}
          onPointerDown={(event) => handleNoteDown(event, track, index)}
          onPointerMove={handleNoteMove}
          onPointerUp={handleNoteUp}
          onPointerCancel={handleNoteCancel}
        >
          <title>{t("noteTitle", { name: track.name, pitch: shown.pitch })}</title>
        </rect>,
      );
    });
  }

  const playheadX = Math.min(
    width,
    Math.max(LABEL_WIDTH, xOfTick(secondsToTicks(playheadSeconds, project.ppq, project.tempo))),
  );

  // Follow the playhead when it leaves the visible part of a long roll.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const margin = 80;
    const visibleStart = element.scrollLeft + LABEL_WIDTH;
    const visibleEnd = element.scrollLeft + element.clientWidth;
    if (playheadX < visibleStart + margin) {
      element.scrollLeft = Math.max(0, playheadX - LABEL_WIDTH - margin);
    } else if (playheadX > visibleEnd - margin) {
      element.scrollLeft = playheadX - element.clientWidth + margin;
    }
  }, [playheadX]);

  return (
    <div className="roll-scroll" ref={scrollRef} onContextMenu={handleContextMenu}>
      <svg ref={svgRef} width={width} height={height} role="img" aria-label="Piano roll">
        <rect
          x={LABEL_WIDTH}
          y={top}
          width={width - LABEL_WIDTH}
          height={height - top}
          fill="#0f151e"
          style={{ cursor: editable && selectedTrackId ? "crosshair" : "default" }}
          onPointerDown={handleBackgroundDown}
          onPointerMove={handleBackgroundMove}
          onPointerUp={(event) => finishBox(event, false)}
          onPointerCancel={(event) => finishBox(event, true)}
        />
        {rows}
        {beats}
        {bars}
        {notes}
        <line
          className="playhead"
          x1={playheadX}
          y1={top}
          x2={playheadX}
          y2={height}
          pointerEvents="none"
        />
        {selectionBox && (
          <rect
            className="selection-box"
            x={selectionBox.x}
            y={selectionBox.y}
            width={selectionBox.width}
            height={selectionBox.height}
            fill="#4d8bff"
            fillOpacity={0.15}
            stroke="#4d8bff"
            strokeWidth={1}
            pointerEvents="none"
          />
        )}
        {labels}
      </svg>
    </div>
  );
}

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
import {
  EDGE_PX,
  HEADER_HEIGHT,
  LABEL_WIDTH,
  normalizeBox,
  noteBox,
  notesInBox,
  PX_PER_SECOND,
  rollHeight,
  rollWidth,
  ROW_HEIGHT,
  seekTickAtX,
  tickToX,
  type PitchRange,
} from "./rollGeometry";
import { pitchRange, trackColor } from "./view";

/** Pointer travel (SVG pixels) before a background press becomes a box selection. */
const BOX_THRESHOLD = 4;

export type NoteCursor = "default" | "grab" | "grabbing" | "ew-resize";

/** Hover/drag cursor for one note: drag state wins over the right-edge hot zone. */
export function resolveNoteCursor(options: {
  editableTrack: boolean;
  dragMode: "grabbing" | "ew-resize" | null;
  hoverEdge: boolean;
}): NoteCursor {
  if (!options.editableTrack) return "default";
  if (options.dragMode === "grabbing") return "grabbing";
  if (options.dragMode === "ew-resize") return "ew-resize";
  return options.hoverEdge ? "ew-resize" : "grab";
}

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
  /** Called when the top ruler is clicked; value is snapped project seconds. */
  onSeekSeconds: (seconds: number) => void;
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
  pointerId: number;
  captureTarget: SVGRectElement;
  /** Selection before pointerdown, restored when Esc cancels a selection-changing drag. */
  previousSelection: NoteSelection[];
  project: ProjectView;
};

type BoxDrag = {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  additive: boolean;
  pointerId: number;
  captureTarget: SVGRectElement;
  project: ProjectView;
  moved: boolean;
};

function sameGeometry(a: Note, b: Note): boolean {
  return (
    a.pitch === b.pitch &&
    a.start_tick === b.start_tick &&
    a.duration_ticks === b.duration_ticks
  );
}

function releaseCapture(target: SVGRectElement | null, pointerId: number): void {
  if (target && target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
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
  onSeekSeconds,
}: Props) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<NoteDrag | null>(null);
  const boxRef = useRef<BoxDrag | null>(null);
  const previewRef = useRef<{ trackId: string; updates: NoteUpdate[] } | null>(null);
  const [preview, setPreview] = useState<{ trackId: string; updates: NoteUpdate[] } | null>(null);
  const [frozenRange, setFrozenRange] = useState<PitchRange | null>(null);
  const [altPressed, setAltPressed] = useState(false);
  const [edgeHover, setEdgeHover] = useState<{ trackId: string; index: number } | null>(null);
  const [dragCursor, setDragCursor] = useState<"grabbing" | "ew-resize" | null>(null);
  const [selectionBox, setSelectionBox] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);

  const liveRange = pitchRange(project.tracks);
  const range = frozenRange ?? liveRange;
  const top = HEADER_HEIGHT;
  const height = rollHeight(range);
  const xOfTick = (tick: number) => tickToX(tick, project.ppq, project.tempo);
  const width = rollWidth(project.length_ticks, project.ppq, project.tempo);
  const barLength = barTicks(project) ?? project.ppq * 4;
  const barCount = Math.max(1, Math.ceil(project.length_ticks / barLength));

  // Alt/Option feedback for the add-note cursor; window keys catch presses outside the roll.
  useEffect(() => {
    const syncAlt = (event: KeyboardEvent) => setAltPressed(event.altKey);
    const releaseAlt = (event: KeyboardEvent) => {
      setAltPressed(event.key === "Alt" ? false : event.altKey);
    };
    const resetAlt = () => setAltPressed(false);
    window.addEventListener("keydown", syncAlt);
    window.addEventListener("keyup", releaseAlt);
    window.addEventListener("blur", resetAlt);
    return () => {
      window.removeEventListener("keydown", syncAlt);
      window.removeEventListener("keyup", releaseAlt);
      window.removeEventListener("blur", resetAlt);
    };
  }, []);

  // Project/track changes invalidate hover and any gesture whose captured element or notes vanished.
  useEffect(() => {
    setEdgeHover(null);
    if (dragRef.current) cancelNoteDrag(false);
    if (boxRef.current) cancelBoxDrag();
  }, [project, selectedTrackId, editable]);

  // Esc cancels an active gesture before Editor's Escape-to-clear handler sees it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!editable || event.isComposing || event.key !== "Escape") return;
      const drag = dragRef.current;
      const box = boxRef.current;
      if (!drag && !box) return;
      event.preventDefault();
      event.stopPropagation();
      if (drag) cancelNoteDrag(true);
      else cancelBoxDrag();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editable, onSelectNotes]);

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
    setDragCursor(null);
    setEdgeHover(null);
  }

  function cancelNoteDrag(restoreSelection: boolean) {
    const drag = dragRef.current;
    if (!drag) return;
    clearDrag();
    releaseCapture(drag.captureTarget, drag.pointerId);
    if (restoreSelection) onSelectNotes(drag.previousSelection);
  }

  function cancelBoxDrag() {
    const box = boxRef.current;
    if (!box) return;
    boxRef.current = null;
    setSelectionBox(null);
    releaseCapture(box.captureTarget, box.pointerId);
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
    const rect = normalizeBox(box.startX, box.startY, box.currentX, box.currentY);
    setSelectionBox({
      x: rect.left,
      y: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    });
  }

  function handleRulerDown(event: ReactPointerEvent<SVGRectElement>) {
    if (event.button !== 0) return;
    const point = toSvg(event);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    const tick = seekTickAtX(
      point.x,
      project.ppq,
      project.tempo,
      snap,
      project.length_ticks,
    );
    onSeekSeconds(ticksToSeconds(tick, project.ppq, project.tempo));
  }

  function handleBackgroundDown(event: ReactPointerEvent<SVGRectElement>) {
    if (!editable || event.button !== 0 || !selectedTrackId) return;
    const point = toSvg(event);
    if (!point || point.x < LABEL_WIDTH || point.y < top) return;
    setAltPressed(event.altKey);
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
      captureTarget: event.currentTarget,
      project,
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

  function handleBackgroundCaptureLost(event: ReactPointerEvent<SVGRectElement>) {
    const box = boxRef.current;
    if (
      !box ||
      box.pointerId !== event.pointerId ||
      box.captureTarget !== event.currentTarget
    ) {
      return;
    }
    cancelBoxDrag();
  }

  function finishBox(event: ReactPointerEvent<SVGRectElement>, canceled: boolean) {
    const box = boxRef.current;
    if (!box || box.pointerId !== event.pointerId) return;
    if (!canceled) updateBoxPoint(event, box);
    boxRef.current = null;
    setSelectionBox(null);
    releaseCapture(event.currentTarget, event.pointerId);
    if (canceled || box.project !== project) return;
    if (!box.moved) {
      if (selectedNotes.length > 0) onSelectNotes([]);
      return;
    }
    const rect = normalizeBox(box.startX, box.startY, box.currentX, box.currentY);
    const track = selectedTrackId
      ? project.tracks.find((item) => item.id === selectedTrackId)
      : undefined;
    const hits: NoteSelection[] = [];
    if (track) {
      for (const index of notesInBox(track.notes, rect, range, project.ppq, project.tempo)) {
        hits.push({ trackId: track.id, index });
      }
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
      setEdgeHover(null);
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
    const box = noteBox(note, range, project.ppq, project.tempo);
    const mode = box.x + box.width - point.x <= EDGE_PX ? "resize" : "move";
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
      pointerId: event.pointerId,
      captureTarget: event.currentTarget,
      previousSelection: selectedNotes,
      project,
    };
    setFrozenRange(range);
    setEdgeHover(null);
    setDragCursor(mode === "move" ? "grabbing" : "ew-resize");
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleNoteLeave(trackId: string, index: number) {
    setEdgeHover((previous) =>
      previous && previous.trackId === trackId && previous.index === index ? null : previous,
    );
  }

  // Preview only; the JSON is written once on pointerup.
  function handleNoteMove(
    event: ReactPointerEvent<SVGRectElement>,
    track: Track,
    index: number,
  ) {
    const drag = dragRef.current;
    const point = toSvg(event);
    if (!drag) {
      if (!editable || track.id !== selectedTrackId || !point) return;
      const note = track.notes[index];
      if (!note) return;
      const box = noteBox(note, range, project.ppq, project.tempo);
      const nearEdge = box.x + box.width - point.x <= EDGE_PX;
      setEdgeHover((previous) => {
        if (!nearEdge) return previous === null ? previous : null;
        if (previous && previous.trackId === track.id && previous.index === index) return previous;
        return { trackId: track.id, index };
      });
      return;
    }
    if (!point) return;
    if (drag.project !== project) {
      cancelNoteDrag(false);
      return;
    }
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

  function handleNoteCaptureLost(
    event: ReactPointerEvent<SVGRectElement>,
    trackId: string,
    index: number,
  ) {
    const drag = dragRef.current;
    if (
      !drag ||
      drag.pointerId !== event.pointerId ||
      drag.trackId !== trackId ||
      drag.anchorIndex !== index ||
      drag.captureTarget !== event.currentTarget
    ) {
      return;
    }
    cancelNoteDrag(true);
  }

  function handleNoteUp(event: ReactPointerEvent<SVGRectElement>) {
    const drag = dragRef.current;
    const pending = previewRef.current;
    clearDrag();
    releaseCapture(event.currentTarget, event.pointerId);
    if (!drag || !pending || pending.trackId !== drag.trackId) return;
    if (drag.project !== project) return;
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
    if (dragRef.current) {
      cancelNoteDrag(true);
      return;
    }
    clearDrag();
    releaseCapture(event.currentTarget, event.pointerId);
  }

  function handleContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if (selectedNotes.length > 0) onSelectNotes([]);
  }

  function previewNote(trackId: string, index: number): Note | undefined {
    if (!preview || preview.trackId !== trackId) return undefined;
    if (dragRef.current && dragRef.current.project !== project) return undefined;
    return preview.updates.find((item) => item.index === index)?.note;
  }

  const rows: ReactElement[] = [];
  const labels: ReactElement[] = [];
  for (let pitch = range.max; pitch >= range.min; pitch -= 1) {
    const y = top + (range.max - pitch) * ROW_HEIGHT;
    rows.push(
      <line
        key={`row-${pitch}`}
        className={pitch % 12 === 0 ? "roll-row roll-row-major" : "roll-row"}
        x1={LABEL_WIDTH}
        y1={y}
        x2={width}
        y2={y}
        pointerEvents="none"
      />,
    );
    if (pitch % 12 === 0) {
      labels.push(
        <text
          key={`label-${pitch}`}
          className="roll-label"
          x={6}
          y={y + ROW_HEIGHT - 2}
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
        className="roll-beat"
        x1={x}
        y1={top}
        x2={x}
        y2={height}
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
        className="roll-bar"
        x1={x}
        y1={top}
        x2={x}
        y2={height}
        pointerEvents="none"
      />,
      <text
        key={`bar-num-${bar}`}
        className="roll-bar-label"
        x={x + 4}
        y={12}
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
      const cursor = resolveNoteCursor({
        editableTrack,
        dragMode: dragCursor,
        hoverEdge: edgeHover?.trackId === track.id && edgeHover.index === index,
      });
      const box = noteBox(shown, range, project.ppq, project.tempo);
      notes.push(
        <rect
          key={`${track.id}-${index}`}
          className={
            editableTrack
              ? selected
                ? "roll-note roll-note-editable roll-note-selected"
                : "roll-note roll-note-editable"
              : selected
                ? "roll-note roll-note-selected"
                : "roll-note"
          }
          x={box.x}
          y={box.y}
          width={box.width}
          height={box.height}
          rx={2}
          strokeWidth={selected ? 1.5 : 0}
          style={{ fill: color, cursor }}
          tabIndex={editableTrack ? 0 : -1}
          aria-label={t("noteAriaLabel", {
            name: track.name,
            pitch: shown.pitch,
            tick: shown.start_tick,
          })}
          onPointerDown={(event) => handleNoteDown(event, track, index)}
          onPointerMove={(event) => handleNoteMove(event, track, index)}
          onPointerLeave={() => handleNoteLeave(track.id, index)}
          onPointerUp={handleNoteUp}
          onPointerCancel={handleNoteCancel}
          onLostPointerCapture={(event) => handleNoteCaptureLost(event, track.id, index)}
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
    <div
      className="roll-scroll"
      ref={scrollRef}
      onContextMenu={handleContextMenu}
      onPointerMove={(event) => setAltPressed(event.altKey)}
    >
      <svg ref={svgRef} width={width} height={height} role="img" aria-label="Piano roll">
        <rect
          className="roll-bg"
          x={LABEL_WIDTH}
          y={top}
          width={width - LABEL_WIDTH}
          height={height - top}
          style={{ cursor: editable && selectedTrackId && altPressed ? "crosshair" : "default" }}
          onPointerDown={handleBackgroundDown}
          onPointerMove={handleBackgroundMove}
          onPointerUp={(event) => finishBox(event, false)}
          onPointerCancel={(event) => finishBox(event, true)}
          onLostPointerCapture={handleBackgroundCaptureLost}
        />
        <rect
          className="roll-ruler"
          x={LABEL_WIDTH}
          y={0}
          width={Math.max(0, width - LABEL_WIDTH)}
          height={HEADER_HEIGHT}
          pointerEvents="all"
          onPointerDown={handleRulerDown}
        >
          <title>{t("seekRulerTitle")}</title>
        </rect>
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
            strokeWidth={1.2}
            strokeDasharray="4 3"
            pointerEvents="none"
          />
        )}
        {labels}
      </svg>
    </div>
  );
}

import type { PointerEvent as ReactPointerEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";

import { secondsToTicks, ticksToSeconds } from "../audio/schedule";
import { useI18n } from "../i18n";
import { barTicks, type Note, type NotePatch, type ProjectView, type Track } from "../project";
import { addNotePatch, moveNote, newNoteId, previewPitch, resizeNote } from "./edit";
import { pitchRange, trackColor } from "./view";

const ROW_HEIGHT = 10;
const LABEL_WIDTH = 44;
const HEADER_HEIGHT = 18;
const PX_PER_SECOND = 96;
/** Right-edge hot zone for resizing, in SVG pixels. */
const EDGE_PX = 6;

type Selection = { trackId: string; index: number };
type PitchRange = { min: number; max: number };

type Props = {
  project: ProjectView;
  selectedTrackId: string | null;
  selectedNote: Selection | null;
  /** Snap grid in ticks. */
  snap: number;
  /** False when the raw JSON has notes the view could not parse. */
  editable: boolean;
  onSelectTrack: (trackId: string) => void;
  onSelectNote: (selection: Selection | null) => void;
  onEdit: (patch: NotePatch) => void;
  /** Absolute project time in seconds. */
  playheadSeconds: number;
};

type Drag = {
  mode: "move" | "resize";
  trackId: string;
  index: number;
  startX: number;
  startY: number;
  baseStart: number;
  basePitch: number;
  baseDuration: number;
  /** Frozen pitch window so rows do not shift under the cursor mid-drag. */
  range: PitchRange;
};

function sameGeometry(a: Note, b: Note): boolean {
  return (
    a.pitch === b.pitch &&
    a.start_tick === b.start_tick &&
    a.duration_ticks === b.duration_ticks
  );
}

export function PianoRoll({
  project,
  selectedTrackId,
  selectedNote,
  snap,
  editable,
  onSelectTrack,
  onSelectNote,
  onEdit,
  playheadSeconds,
}: Props) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const previewRef = useRef<{ trackId: string; index: number; note: Note } | null>(null);
  const [preview, setPreview] = useState<{ trackId: string; index: number; note: Note } | null>(
    null,
  );
  const [frozenRange, setFrozenRange] = useState<PitchRange | null>(null);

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

  function clearDrag() {
    dragRef.current = null;
    previewRef.current = null;
    setPreview(null);
    setFrozenRange(null);
  }

  function handleBackgroundDown(event: ReactPointerEvent<SVGRectElement>) {
    if (!editable || event.button !== 0 || !selectedTrackId) return;
    const point = toSvg(event);
    if (!point || point.x < LABEL_WIDTH || point.y < top) return;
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
      onSelectNote(null);
      return;
    }
    const track = project.tracks.find((item) => item.id === selectedTrackId);
    onEdit(patch);
    onSelectNote(track ? { trackId: selectedTrackId, index: track.notes.length } : null);
  }

  function handleNoteDown(event: ReactPointerEvent<SVGRectElement>, track: Track, index: number) {
    if (!editable || event.button !== 0) return;
    event.stopPropagation();
    const switchingTrack = track.id !== selectedTrackId;
    if (switchingTrack) onSelectTrack(track.id);
    onSelectNote({ trackId: track.id, index });
    if (switchingTrack) return;
    const point = toSvg(event);
    const note = track.notes[index];
    if (!point) return;
    const right = xOfTick(note.start_tick + note.duration_ticks);
    dragRef.current = {
      mode: right - point.x <= EDGE_PX ? "resize" : "move",
      trackId: track.id,
      index,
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
    const track = drag ? project.tracks.find((item) => item.id === drag.trackId) : null;
    const current = drag && track ? track.notes[drag.index] : undefined;
    const point = toSvg(event);
    if (!drag || !current || !point) return;
    const deltaTick = secondsToTicks(
      (point.x - drag.startX) / PX_PER_SECOND,
      project.ppq,
      project.tempo,
    );
    let next: ProjectView;
    if (drag.mode === "move") {
      const rows = Math.round((point.y - drag.startY) / ROW_HEIGHT);
      const pitch = previewPitch(drag.basePitch, rows, drag.range);
      next = moveNote(
        project,
        drag.trackId,
        drag.index,
        drag.baseStart + deltaTick - current.start_tick,
        pitch - current.pitch,
        snap,
      );
    } else {
      next = resizeNote(
        project,
        drag.trackId,
        drag.index,
        drag.baseStart + drag.baseDuration + deltaTick,
        snap,
      );
    }
    const note = next.tracks.find((item) => item.id === drag.trackId)?.notes[drag.index];
    if (!note) return;
    const value = { trackId: drag.trackId, index: drag.index, note };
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
    if (!drag || !pending) return;
    const base = project.tracks.find((item) => item.id === drag.trackId)?.notes[drag.index];
    if (!base || sameGeometry(base, pending.note)) return;
    onEdit({
      kind: "update",
      trackId: drag.trackId,
      noteIndex: drag.index,
      note: pending.note,
    });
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
      const shown =
        preview !== null && preview.trackId === track.id && preview.index === index
          ? preview.note
          : stored;
      const selected =
        selectedNote !== null && selectedNote.trackId === track.id && selectedNote.index === index;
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
          onPointerCancel={clearDrag}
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
    <div className="roll-scroll" ref={scrollRef}>
      <svg ref={svgRef} width={width} height={height} role="img" aria-label="Piano roll">
        <rect
          x={LABEL_WIDTH}
          y={top}
          width={width - LABEL_WIDTH}
          height={height - top}
          fill="#0f151e"
          style={{ cursor: editable && selectedTrackId ? "crosshair" : "default" }}
          onPointerDown={handleBackgroundDown}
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
        {labels}
      </svg>
    </div>
  );
}

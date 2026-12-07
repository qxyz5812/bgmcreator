import type { ReactElement } from "react";
import { useEffect, useRef } from "react";

import { secondsToTicks, ticksToSeconds } from "../audio/schedule";
import { barTicks, type ProjectView } from "../project";
import { pitchRange, trackColor } from "./view";

const ROW_HEIGHT = 10;
const LABEL_WIDTH = 44;
const HEADER_HEIGHT = 18;
const PX_PER_SECOND = 96;

type Props = {
  project: ProjectView;
  selectedTrackId: string | null;
  onSelectTrack: (trackId: string) => void;
  /** Absolute project time in seconds. */
  playheadSeconds: number;
};

export function PianoRoll({ project, selectedTrackId, onSelectTrack, playheadSeconds }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const range = pitchRange(project.tracks);
  const top = HEADER_HEIGHT;
  const height = top + (range.max - range.min + 1) * ROW_HEIGHT;
  const secondsOf = (ticks: number) => ticksToSeconds(ticks, project.ppq, project.tempo);
  const xOfTick = (tick: number) => LABEL_WIDTH + secondsOf(tick) * PX_PER_SECOND;
  const width = Math.max(560, Math.ceil(xOfTick(project.length_ticks)));
  const barLength = barTicks(project) ?? project.ppq * 4;
  const barCount = Math.max(1, Math.ceil(project.length_ticks / barLength));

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
      />,
    );
    if (pitch % 12 === 0) {
      labels.push(
        <text key={`label-${pitch}`} x={6} y={y + ROW_HEIGHT - 2} fill="#7f8ea3" fontSize={9}>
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
      <line key={`beat-${tick}`} x1={x} y1={top} x2={x} y2={height} stroke="#212c3a" />,
    );
  }

  const bars: ReactElement[] = [];
  for (let bar = 0; bar < barCount; bar += 1) {
    const x = xOfTick(bar * barLength);
    bars.push(
      <line key={`bar-${bar}`} x1={x} y1={top} x2={x} y2={height} stroke="#465a72" />,
      <text key={`bar-num-${bar}`} x={x + 4} y={12} fill="#8b98a9" fontSize={10}>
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
    const selected = selectedTrackId === null || track.id === selectedTrackId;
    track.notes.forEach((note, index) => {
      notes.push(
        <rect
          key={`${track.id}-${index}`}
          x={xOfTick(note.start_tick)}
          y={top + (range.max - note.pitch) * ROW_HEIGHT + 1}
          width={Math.max(2, secondsOf(note.duration_ticks) * PX_PER_SECOND - 1)}
          height={ROW_HEIGHT - 2}
          rx={2}
          fill={color}
          opacity={selected ? 0.95 : 0.28}
          tabIndex={0}
          aria-label={`${track.name} pitch ${note.pitch} at tick ${note.start_tick}`}
          onClick={() => onSelectTrack(track.id)}
        >
          <title>{`${track.name} · pitch ${note.pitch}`}</title>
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
      <svg width={width} height={height} role="img" aria-label="Piano roll">
        <rect
          x={LABEL_WIDTH}
          y={top}
          width={width - LABEL_WIDTH}
          height={height - top}
          fill="#0f151e"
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
        />
        {labels}
      </svg>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";

import { AudioPlayer } from "../audio/player";
import {
  buildSchedule,
  defaultTrackSetting,
  defaultTrackSettings,
  secondsToTicks,
  ticksToSeconds,
  trackMix,
  type TrackSetting,
} from "../audio/schedule";
import { barTicks, type ProjectView } from "../project";
import { PianoRoll } from "./PianoRoll";
import { TrackPanel } from "./TrackPanel";
import { barBeat } from "./view";

export function Editor({ project }: { project: ProjectView }) {
  const [settings, setSettings] = useState<Record<string, TrackSetting>>(() =>
    defaultTrackSettings(project),
  );
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(
    project.tracks[0]?.id ?? null,
  );
  const [loopOn, setLoopOn] = useState(project.loop !== undefined);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [audioError, setAudioError] = useState(false);
  const playerRef = useRef<AudioPlayer | null>(null);

  function getPlayer(): AudioPlayer {
    if (!playerRef.current) playerRef.current = new AudioPlayer();
    return playerRef.current;
  }

  // Unmount: drop oscillators, timer, RAF and the AudioContext.
  useEffect(() => () => playerRef.current?.dispose(), []);

  // New project (even with the same id): reset playback, mixer and selection.
  useEffect(() => {
    playerRef.current?.stop();
    setPlaying(false);
    setPlayhead(0);
    setSettings(defaultTrackSettings(project));
    setSelectedTrackId(project.tracks[0]?.id ?? null);
    setLoopOn(project.loop !== undefined);
  }, [project]);

  // Mute/solo/volume/loop changes reach a running player immediately.
  useEffect(() => {
    const player = playerRef.current;
    if (!player?.playing) return;
    player.update(
      buildSchedule(project, { loop: loopOn, trackSettings: settings }),
      trackMix(project, settings),
    );
  }, [project, loopOn, settings]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const player = playerRef.current;
      if (!player?.playing) {
        setPlaying(false);
        setPlayhead(0);
        return;
      }
      setPlayhead(player.position());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  function play() {
    const player = getPlayer();
    player.onError = () => {
      player.stop();
      setPlaying(false);
      setPlayhead(0);
      setAudioError(true);
    };
    const started = player.start(
      buildSchedule(project, { loop: loopOn, trackSettings: settings }),
      trackMix(project, settings),
    );
    if (!started) {
      setAudioError(true);
      return;
    }
    setAudioError(false);
    setPlaying(true);
  }

  function stop() {
    playerRef.current?.stop();
    setPlaying(false);
    setPlayhead(0);
  }

  function updateTrack(trackId: string, patch: Partial<TrackSetting>) {
    setSettings((previous) => {
      const track = project.tracks.find((item) => item.id === trackId);
      if (!track) return previous;
      const current = previous[trackId] ?? defaultTrackSetting(track);
      return { ...previous, [trackId]: { ...current, ...patch } };
    });
  }

  const beat = barBeat(
    Math.max(0, secondsToTicks(playhead, project.ppq, project.tempo)),
    barTicks(project),
    project.ppq,
  );
  const totalSeconds = ticksToSeconds(project.length_ticks, project.ppq, project.tempo);

  return (
    <section className="panel editor">
      <h2>Playback</h2>
      <div className="transport">
        <button onClick={play} disabled={playing}>
          Play
        </button>
        <button onClick={stop} disabled={!playing}>
          Stop
        </button>
        <label className="toggle">
          <input
            type="checkbox"
            checked={loopOn}
            onChange={(event) => setLoopOn(event.target.checked)}
          />
          Loop
        </label>
        <span>{project.tempo} BPM</span>
        <span>
          Bar {beat.bar} · Beat {beat.beat}
        </span>
        <span>
          {playhead.toFixed(2)}s / {totalSeconds.toFixed(2)}s
        </span>
        {audioError && <span className="error">Audio unavailable</span>}
      </div>
      <div className="editor-grid">
        <TrackPanel
          project={project}
          settings={settings}
          selectedTrackId={selectedTrackId}
          onSelect={setSelectedTrackId}
          onChange={updateTrack}
        />
        <section className="roll">
          <h2>Piano roll</h2>
          <PianoRoll
            project={project}
            selectedTrackId={selectedTrackId}
            onSelectTrack={setSelectedTrackId}
            playheadSeconds={playhead}
          />
        </section>
      </div>
    </section>
  );
}

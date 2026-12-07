import { defaultTrackSetting, type TrackSetting } from "../audio/schedule";
import type { ProjectView } from "../project";
import { trackColor } from "./view";

type Props = {
  project: ProjectView;
  settings: Record<string, TrackSetting>;
  selectedTrackId: string | null;
  onSelect: (trackId: string) => void;
  onChange: (trackId: string, patch: Partial<TrackSetting>) => void;
};

export function TrackPanel({ project, settings, selectedTrackId, onSelect, onChange }: Props) {
  return (
    <section className="tracks">
      <h2>Tracks</h2>
      <ul className="track-list">
        {project.tracks.map((track, index) => {
          const setting = settings[track.id] ?? defaultTrackSetting(track);
          return (
            <li
              key={track.id}
              className={track.id === selectedTrackId ? "track selected" : "track"}
            >
              <button type="button" className="track-select" onClick={() => onSelect(track.id)}>
                <span className="swatch" style={{ background: trackColor(index) }} />
                <span className="track-name">{track.name}</span>
              </button>
              <div className="track-meta">
                <span>{track.role}</span>
                <span>
                  {track.instrument_ref.source_id} / {track.instrument_ref.preset}
                </span>
                <span>{track.notes.length} notes</span>
              </div>
              <div className="track-mix">
                <label>
                  <input
                    type="checkbox"
                    aria-label={`${track.name} mute`}
                    checked={setting.mute}
                    onChange={(event) => onChange(track.id, { mute: event.target.checked })}
                  />
                  mute
                </label>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`${track.name} solo`}
                    checked={setting.solo}
                    onChange={(event) => onChange(track.id, { solo: event.target.checked })}
                  />
                  solo
                </label>
                <label className="volume">
                  vol
                  <input
                    type="range"
                    aria-label={`${track.name} volume`}
                    min={0}
                    max={100}
                    value={Math.round(setting.volume * 100)}
                    onChange={(event) =>
                      onChange(track.id, { volume: Number(event.target.value) / 100 })
                    }
                  />
                  {Math.round(setting.volume * 100)}%
                </label>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

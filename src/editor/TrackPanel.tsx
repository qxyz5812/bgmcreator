import { useEffect, useRef, useState, type FormEvent } from "react";

import { defaultTrackSetting, type TrackSetting } from "../audio/schedule";
import { useI18n } from "../i18n";
import type { InstrumentRef, ProjectView } from "../project";
import { TRACK_ROLES, type NewTrackInput } from "./edit";
import {
  decodeInstrumentValue,
  encodeInstrumentValue,
  type InstrumentOption,
} from "./instruments";
import { trackColor } from "./view";

type Props = {
  project: ProjectView;
  settings: Record<string, TrackSetting>;
  selectedTrackId: string | null;
  editable: boolean;
  /** Incremented on Load demo / Open JSON; reset the list scroll to the selected card. */
  resetKey: number;
  instrumentOptions: InstrumentOption[];
  onSelect: (trackId: string) => void;
  onChange: (trackId: string, patch: Partial<TrackSetting>) => void;
  onAddTrack: (input: NewTrackInput) => boolean;
  onChangeInstrument: (trackId: string, instrument: InstrumentRef) => boolean;
};

export function TrackPanel({
  project,
  settings,
  selectedTrackId,
  editable,
  resetKey,
  instrumentOptions,
  onSelect,
  onChange,
  onAddTrack,
  onChangeInstrument,
}: Props) {
  const { t } = useI18n();
  const listRef = useRef<HTMLUListElement>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("melody");
  const [newInstrumentValue, setNewInstrumentValue] = useState("");
  const [newSourceId, setNewSourceId] = useState("");
  const [newPreset, setNewPreset] = useState("");
  const [instrumentEdit, setInstrumentEdit] = useState<{
    trackId: string;
    sourceId: string;
    preset: string;
  } | null>(null);

  // Keep the selected card visible inside the scrollable track list only.
  useEffect(() => {
    const list = listRef.current;
    if (!list || !selectedTrackId) return;
    const item = Array.from(list.children).find(
      (child) => (child as HTMLElement).dataset.trackId === selectedTrackId,
    ) as HTMLElement | undefined;
    if (!item) return;
    const itemRect = item.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (itemRect.top < listRect.top) list.scrollTop -= listRect.top - itemRect.top;
    else if (itemRect.bottom > listRect.bottom) {
      list.scrollTop += itemRect.bottom - listRect.bottom;
    }
  }, [selectedTrackId, project.tracks.length, resetKey]);

  const hasInstrumentOptions = instrumentOptions.length > 0;
  const optionValues = instrumentOptions.map((option) => ({
    option,
    value: encodeInstrumentValue(option.sourceId, option.presetId),
  }));
  const defaultInstrumentValue = optionValues[0]?.value ?? "";
  const selectedInstrumentValue = optionValues.some(
    ({ value }) => value === newInstrumentValue,
  )
    ? newInstrumentValue
    : defaultInstrumentValue;
  const selectedInstrument = decodeInstrumentValue(selectedInstrumentValue);
  const trimmedName = newName.trim();
  const trimmedSource = newSourceId.trim();
  const trimmedPreset = newPreset.trim();
  const canCreate =
    editable &&
    trimmedName.length > 0 &&
    trimmedName.length <= 120 &&
    (TRACK_ROLES as readonly string[]).includes(newRole) &&
    (hasInstrumentOptions
      ? selectedInstrument !== null &&
        selectedInstrument.source_id.length <= 64 &&
        selectedInstrument.preset.length <= 64
      : trimmedSource.length > 0 &&
        trimmedSource.length <= 64 &&
        trimmedPreset.length > 0 &&
        trimmedPreset.length <= 64);

  function resetAddForm() {
    setNewName("");
    setNewRole("melody");
    setNewInstrumentValue("");
    setNewSourceId("");
    setNewPreset("");
  }

  function toggleAddForm() {
    if (addOpen) resetAddForm();
    setAddOpen(!addOpen);
  }

  function submitAddTrack(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canCreate) return;
    const instrument = hasInstrumentOptions
      ? selectedInstrument
      : { source_id: trimmedSource, preset: trimmedPreset };
    if (!instrument) return;
    const ok = onAddTrack({
      name: trimmedName,
      role: newRole,
      sourceId: instrument.source_id,
      preset: instrument.preset,
    });
    if (!ok) return;
    resetAddForm();
    setAddOpen(false);
  }

  return (
    <section className="tracks">
      <div className="tracks-head">
        <h2>{t("tracksHeading")}</h2>
        <button type="button" onClick={toggleAddForm} disabled={!editable}>
          {t("addTrack")}
        </button>
      </div>
      {addOpen && (
        <form className="track-add-form" onSubmit={submitAddTrack}>
          <label>
            {t("trackNameLabel")}
            <input
              aria-label={t("trackNameLabel")}
              maxLength={120}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
            />
          </label>
          <label>
            {t("roleLabel")}
            <select
              aria-label={t("roleLabel")}
              value={newRole}
              onChange={(event) => setNewRole(event.target.value)}
            >
              {TRACK_ROLES.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </label>
          {hasInstrumentOptions ? (
            <label>
              {t("instrumentLabel")}
              <select
                aria-label={t("instrumentLabel")}
                value={selectedInstrumentValue}
                onChange={(event) => setNewInstrumentValue(event.target.value)}
              >
                {optionValues.map(({ option, value }) => (
                  <option key={value} value={value}>
                    {`${option.sourceName} / ${option.presetName}`}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label>
                {t("sourceIdLabel")}
                <input
                  aria-label={t("sourceIdLabel")}
                  maxLength={64}
                  value={newSourceId}
                  onChange={(event) => setNewSourceId(event.target.value)}
                />
              </label>
              <label>
                {t("presetLabel")}
                <input
                  aria-label={t("presetLabel")}
                  maxLength={64}
                  value={newPreset}
                  onChange={(event) => setNewPreset(event.target.value)}
                />
              </label>
            </>
          )}
          <div className="track-add-actions">
            <button type="submit" disabled={!canCreate}>
              {t("create")}
            </button>
            <button type="button" onClick={toggleAddForm}>
              {t("cancel")}
            </button>
          </div>
        </form>
      )}
      <ul className="track-list" ref={listRef}>
        {project.tracks.map((track, index) => {
          const setting = settings[track.id] ?? defaultTrackSetting(track);
          const currentInstrument = track.instrument_ref;
          const currentSource = currentInstrument.source_id.trim();
          const currentPreset = currentInstrument.preset.trim();
          const currentValue = encodeInstrumentValue(
            currentInstrument.source_id,
            currentInstrument.preset,
          );
          const currentInOptions = optionValues.some(({ value }) => value === currentValue);
          const draft = instrumentEdit?.trackId === track.id ? instrumentEdit : null;
          const draftSource = draft?.sourceId.trim() ?? "";
          const draftPreset = draft?.preset.trim() ?? "";
          const canApply =
            editable &&
            draft !== null &&
            draftSource.length > 0 &&
            draftSource.length <= 64 &&
            draftPreset.length > 0 &&
            draftPreset.length <= 64 &&
            (draftSource !== currentSource || draftPreset !== currentPreset);
          return (
            <li
              key={track.id}
              data-track-id={track.id}
              className={track.id === selectedTrackId ? "track selected" : "track"}
            >
              <button type="button" className="track-select" onClick={() => onSelect(track.id)}>
                <span className="swatch" style={{ background: trackColor(index) }} />
                <span className="track-name">{track.name}</span>
              </button>
              <div className="track-meta">
                <span>{track.role}</span>
                <span>{t("notesCount", { count: track.notes.length })}</span>
              </div>
              {hasInstrumentOptions ? (
                <div className="track-instrument">
                  <select
                    aria-label={t("trackInstrumentLabel", { name: track.name })}
                    value={currentValue}
                    disabled={!editable}
                    onChange={(event) => {
                      const next = decodeInstrumentValue(event.target.value);
                      if (next) onChangeInstrument(track.id, next);
                    }}
                  >
                    {!currentInOptions && (
                      <option value={currentValue}>
                        {`${currentInstrument.source_id} / ${currentInstrument.preset} ${t(
                          "instrumentUnavailable",
                        )}`}
                      </option>
                    )}
                    {optionValues.map(({ option, value }) => (
                      <option key={value} value={value}>
                        {`${option.sourceName} / ${option.presetName}`}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="track-instrument">
                  <div className="track-instrument-line">
                    <span title={`${currentInstrument.source_id} / ${currentInstrument.preset}`}>
                      {currentInstrument.source_id} / {currentInstrument.preset}
                    </span>
                    <button
                      type="button"
                      className="track-instrument-change"
                      disabled={!editable}
                      aria-label={t("changeInstrument")}
                      title={t("changeInstrument")}
                      onClick={() =>
                        setInstrumentEdit({
                          trackId: track.id,
                          sourceId: currentInstrument.source_id,
                          preset: currentInstrument.preset,
                        })
                      }
                    >
                      {t("changeInstrumentShort")}
                    </button>
                  </div>
                  {draft && (
                    <form
                      className="track-instrument-edit"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!canApply) return;
                        const ok = onChangeInstrument(track.id, {
                          source_id: draftSource,
                          preset: draftPreset,
                        });
                        if (ok) setInstrumentEdit(null);
                      }}
                    >
                      <label>
                        {t("sourceIdLabel")}
                        <input
                          aria-label={t("sourceIdLabel")}
                          maxLength={64}
                          value={draft.sourceId}
                          onChange={(event) =>
                            setInstrumentEdit({ ...draft, sourceId: event.target.value })
                          }
                        />
                      </label>
                      <label>
                        {t("presetLabel")}
                        <input
                          aria-label={t("presetLabel")}
                          maxLength={64}
                          value={draft.preset}
                          onChange={(event) =>
                            setInstrumentEdit({ ...draft, preset: event.target.value })
                          }
                        />
                      </label>
                      <div className="track-add-actions">
                        <button type="submit" disabled={!canApply}>
                          {t("apply")}
                        </button>
                        <button type="button" onClick={() => setInstrumentEdit(null)}>
                          {t("cancel")}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
              <div className="track-mix">
                <label>
                  <input
                    type="checkbox"
                    aria-label={t("trackMuteLabel", { name: track.name })}
                    checked={setting.mute}
                    onChange={(event) => onChange(track.id, { mute: event.target.checked })}
                  />
                  mute
                </label>
                <label>
                  <input
                    type="checkbox"
                    aria-label={t("trackSoloLabel", { name: track.name })}
                    checked={setting.solo}
                    onChange={(event) => onChange(track.id, { solo: event.target.checked })}
                  />
                  solo
                </label>
                <label className="volume">
                  vol
                  <input
                    type="range"
                    aria-label={t("trackVolumeLabel", { name: track.name })}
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

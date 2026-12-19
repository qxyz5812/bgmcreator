import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { useI18n } from "../i18n";
import { TRACK_ROLES, type NewTrackInput } from "./edit";
import {
  decodeInstrumentValue,
  encodeInstrumentValue,
  type InstrumentOption,
} from "./instruments";

type Props = {
  editable: boolean;
  instrumentOptions: InstrumentOption[];
  onAddTrack: (input: NewTrackInput) => boolean;
  onClose: () => void;
};

/** Manual empty-track form, shared by the piano roll header button. */
export function AddTrackForm({ editable, instrumentOptions, onAddTrack, onClose }: Props) {
  const { t } = useI18n();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("melody");
  const [newInstrumentValue, setNewInstrumentValue] = useState("");
  const [newSourceId, setNewSourceId] = useState("");
  const [newPreset, setNewPreset] = useState("");

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  const hasInstrumentOptions = instrumentOptions.length > 0;
  const optionValues = instrumentOptions.map((option) => ({
    option,
    value: encodeInstrumentValue(option.sourceId, option.presetId),
  }));
  const defaultInstrumentValue = optionValues[0]?.value ?? "";
  const selectedInstrumentValue = optionValues.some(({ value }) => value === newInstrumentValue)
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

  function cancelAddTrack() {
    resetAddForm();
    onClose();
  }

  function handleFormKeyDown(event: ReactKeyboardEvent<HTMLFormElement>) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    cancelAddTrack();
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
    onClose();
  }

  return (
    <form
      id="add-track-form"
      className="track-add-form roll-add-form"
      aria-label={t("addTrackFormHeading")}
      onSubmit={submitAddTrack}
      onKeyDown={handleFormKeyDown}
    >
      <h3 className="roll-add-title">{t("addTrackFormHeading")}</h3>
      <label>
        {t("trackNameLabel")}
        <input
          ref={nameInputRef}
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
        <button type="button" onClick={cancelAddTrack}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

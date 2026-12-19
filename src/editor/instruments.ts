import type { InstrumentRef } from "../project";

export type InstrumentOption = {
  sourceId: string;
  sourceName: string;
  presetId: string;
  presetName: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** Flatten sound-source summaries into selectable instruments; bad entries are skipped. */
export function flattenInstrumentOptions(sources: unknown): InstrumentOption[] {
  if (!Array.isArray(sources)) return [];
  const options: InstrumentOption[] = [];
  for (const source of sources) {
    if (!isRecord(source)) continue;
    const sourceId = nonEmptyString(source["id"]);
    const sourceName = nonEmptyString(source["name"]);
    const presets = source["presets"];
    if (!sourceId || !sourceName || !Array.isArray(presets)) continue;
    for (const preset of presets) {
      if (!isRecord(preset)) continue;
      const presetId = nonEmptyString(preset["id"]);
      const presetName = nonEmptyString(preset["name"]);
      if (!presetId || !presetName) continue;
      options.push({ sourceId, sourceName, presetId, presetName });
    }
  }
  return options;
}

/** Encode a source/preset pair for a `<select>` value without delimiter collisions. */
export function encodeInstrumentValue(sourceId: string, preset: string): string {
  return JSON.stringify([sourceId, preset]);
}

/** Decode a `<select>` value back to instrument_ref; null for anything malformed. */
export function decodeInstrumentValue(value: string): InstrumentRef | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return null;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    typeof parsed[0] !== "string" ||
    typeof parsed[1] !== "string" ||
    parsed[0] === "" ||
    parsed[1] === ""
  ) {
    return null;
  }
  return { source_id: parsed[0], preset: parsed[1] };
}

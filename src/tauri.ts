import { invoke } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  exists,
  lstat,
  open as openFile,
  remove,
  writeFile,
} from "@tauri-apps/plugin-fs";

export type ValidationIssue = {
  code: string;
  path: string;
  message: string;
  hint?: string;
};

export type ValidationReport = {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
};

export type SoundSourcePresetSummary = { id: string; name: string; tags: string[] };

/** One installed source, limited to the fields the panel shows. */
export type SoundSourceSummary = {
  id: string;
  name: string;
  version: string;
  builtin: boolean;
  type: string;
  license_name: string;
  license_url: string;
  license_attribution: string;
  commercial_use: string;
  tags: string[];
  default_preset: string;
  import_group: string;
  presets: SoundSourcePresetSummary[];
};

export type SoundSourceList = {
  directory: string;
  sources: SoundSourceSummary[];
  issues: ValidationIssue[];
};

export type SoundSourceImportStats = {
  version: string;
  file_count: number;
  total_bytes: number;
};

export type SoundSourceImportComparison = "newer" | "older" | "same" | "unknown";

export type SoundSourceImportConflict = {
  name: string;
  folder: string;
  existing: SoundSourceImportStats;
  incoming: SoundSourceImportStats;
  comparison: SoundSourceImportComparison;
};

export type SoundSourceImport = {
  ok: boolean;
  directory: string;
  imported: string[];
  conflicts: SoundSourceImportConflict[];
  issues: ValidationIssue[];
};

export type SoundSourceDelete = {
  ok: boolean;
  directory: string;
  issues: ValidationIssue[];
};

export type SoundSourceTagsUpdate = {
  ok: boolean;
  tags: string[];
  issues: ValidationIssue[];
};

export type SoundSourcePresetTagsUpdate = {
  ok: boolean;
  preset_id: string;
  tags: string[];
  issues: ValidationIssue[];
};

export type SoundSourceLicenseUpdate = {
  ok: boolean;
  license_name: string;
  license_url: string;
  license_attribution: string;
  commercial_use: string;
  issues: ValidationIssue[];
};

export type SoundSourceLicenseInput = {
  name: string;
  url: string;
  attribution: string;
  commercial_use: string;
};

export type ProjectRenderTrack = {
  track_id: string;
  ok: boolean;
  pcm: Int16Array | null;
  issues: ValidationIssue[];
};

export type ProjectRenderResult = {
  ok: boolean;
  sample_rate: number;
  channels: number;
  encoding: "i16le";
  frames: number;
  tracks: ProjectRenderTrack[];
  issues: ValidationIssue[];
};

export type SoundSourcePreview = {
  ok: boolean;
  mime: string;
  audio_base64: string;
  issues: ValidationIssue[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeTags(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string")
    : [];
}

function normalizeSourceSummary(value: unknown): SoundSourceSummary | null {
  if (!isRecord(value)) return null;
  const presets: SoundSourcePresetSummary[] = Array.isArray(value["presets"])
    ? value["presets"].filter(isRecord).map((preset) => ({
        id: typeof preset["id"] === "string" ? preset["id"] : "",
        name: typeof preset["name"] === "string" ? preset["name"] : "",
        tags: normalizeTags(preset["tags"]),
      }))
    : [];
  return {
    id: typeof value["id"] === "string" ? value["id"] : "",
    name: typeof value["name"] === "string" ? value["name"] : "",
    version: typeof value["version"] === "string" ? value["version"] : "",
    builtin: typeof value["builtin"] === "boolean" ? value["builtin"] : false,
    type: typeof value["type"] === "string" ? value["type"] : "",
    license_name: typeof value["license_name"] === "string" ? value["license_name"] : "",
    license_url: typeof value["license_url"] === "string" ? value["license_url"] : "",
    license_attribution:
      typeof value["license_attribution"] === "string" ? value["license_attribution"] : "",
    commercial_use:
      typeof value["commercial_use"] === "string" ? value["commercial_use"] : "",
    tags: normalizeTags(value["tags"]),
    default_preset: typeof value["default_preset"] === "string" ? value["default_preset"] : "",
    import_group: typeof value["import_group"] === "string" ? value["import_group"] : "",
    presets,
  };
}

function normalizeImportStats(value: unknown): SoundSourceImportStats {
  const stats = isRecord(value) ? value : {};
  const count = (raw: unknown): number =>
    typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  return {
    version: typeof stats["version"] === "string" ? stats["version"] : "",
    file_count: count(stats["file_count"]),
    total_bytes: count(stats["total_bytes"]),
  };
}

const COMPARISONS: readonly string[] = ["newer", "older", "same", "unknown"];

function normalizeImportConflict(value: unknown): SoundSourceImportConflict | null {
  if (!isRecord(value)) return null;
  const comparison =
    typeof value["comparison"] === "string" && COMPARISONS.includes(value["comparison"])
      ? (value["comparison"] as SoundSourceImportComparison)
      : "unknown";
  return {
    name: typeof value["name"] === "string" ? value["name"] : "",
    folder: typeof value["folder"] === "string" ? value["folder"] : "",
    existing: normalizeImportStats(value["existing"]),
    incoming: normalizeImportStats(value["incoming"]),
    comparison,
  };
}

/** True inside the Tauri webview, false in a plain browser. */
export function isTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export type ProviderApiKeyLoad = {
  ok: boolean;
  api_key: string;
  error: string;
};

export type ProviderApiKeyResult = {
  ok: boolean;
  error: string;
};

const CREDENTIAL_ERROR_CODES = new Set<string>([
  "E_CREDENTIAL_UNAVAILABLE",
  "E_CREDENTIAL_INVALID",
  "E_CREDENTIAL_FAILED",
]);

function credentialError(value: unknown): string {
  return typeof value === "string" && CREDENTIAL_ERROR_CODES.has(value)
    ? value
    : "E_CREDENTIAL_FAILED";
}

function normalizeCredentialResult(value: unknown): ProviderApiKeyResult {
  if (
    !isRecord(value) ||
    typeof value["ok"] !== "boolean" ||
    typeof value["error"] !== "string"
  ) {
    return { ok: false, error: "E_CREDENTIAL_FAILED" };
  }
  if (value["ok"]) {
    return value["error"] === ""
      ? { ok: true, error: "" }
      : { ok: false, error: credentialError(value["error"]) };
  }
  return { ok: false, error: credentialError(value["error"]) };
}

/** Read the provider API key from the OS credential store; failures become error codes. */
export async function loadProviderApiKey(): Promise<ProviderApiKeyLoad> {
  try {
    const result: unknown = await invoke<unknown>("load_provider_api_key");
    if (
      !isRecord(result) ||
      typeof result["ok"] !== "boolean" ||
      typeof result["api_key"] !== "string" ||
      typeof result["error"] !== "string"
    ) {
      return { ok: false, api_key: "", error: "E_CREDENTIAL_FAILED" };
    }
    if (result["ok"]) {
      return result["error"] === ""
        ? { ok: true, api_key: result["api_key"], error: "" }
        : { ok: false, api_key: "", error: credentialError(result["error"]) };
    }
    return { ok: false, api_key: "", error: credentialError(result["error"]) };
  } catch {
    return { ok: false, api_key: "", error: "E_CREDENTIAL_FAILED" };
  }
}

/** Save the provider API key in the OS credential store. */
export async function saveProviderApiKey(apiKey: string): Promise<ProviderApiKeyResult> {
  try {
    const result: unknown = await invoke<unknown>("save_provider_api_key", { apiKey });
    return normalizeCredentialResult(result);
  } catch {
    return { ok: false, error: "E_CREDENTIAL_FAILED" };
  }
}

/** Delete the provider API key from the OS credential store. */
export async function deleteProviderApiKey(): Promise<ProviderApiKeyResult> {
  try {
    const result: unknown = await invoke<unknown>("delete_provider_api_key");
    return normalizeCredentialResult(result);
  } catch {
    return { ok: false, error: "E_CREDENTIAL_FAILED" };
  }
}

export function validateJson(json: string): Promise<ValidationReport> {
  return invoke<ValidationReport>("validate_project_json", { json });
}

/** Installed sound sources and load issues; missing fields degrade to empty values. */
export async function listSoundSources(): Promise<SoundSourceList> {
  const list = await invoke<Partial<SoundSourceList> | null>("list_sound_sources");
  const sources = Array.isArray(list?.sources)
    ? list.sources
        .map(normalizeSourceSummary)
        .filter((source): source is SoundSourceSummary => source !== null)
    : [];
  return {
    directory: typeof list?.directory === "string" ? list.directory : "",
    sources,
    issues: Array.isArray(list?.issues) ? list.issues : [],
  };
}

/** Import one folder, `.zip` or `.sf2` file; missing fields degrade to a failed result. */
export async function importSoundSource(
  sourcePath: string,
  overwrite = false,
): Promise<SoundSourceImport> {
  const result = await invoke<Partial<SoundSourceImport> | null>("import_sound_source", {
    sourcePath,
    overwrite,
  });
  return {
    ok: result?.ok === true,
    directory: typeof result?.directory === "string" ? result.directory : "",
    imported: Array.isArray(result?.imported)
      ? result.imported.filter((id): id is string => typeof id === "string")
      : [],
    conflicts: Array.isArray(result?.conflicts)
      ? result.conflicts
          .map(normalizeImportConflict)
          .filter((conflict): conflict is SoundSourceImportConflict => conflict !== null)
      : [],
    issues: Array.isArray(result?.issues) ? result.issues : [],
  };
}

/** Delete one managed sound source; missing fields degrade to a failed result. */
export async function deleteSoundSource(sourceId: string): Promise<SoundSourceDelete> {
  const result = await invoke<Partial<SoundSourceDelete> | null>("delete_sound_source", {
    sourceId,
  });
  return {
    ok: result?.ok === true,
    directory: typeof result?.directory === "string" ? result.directory : "",
    issues: Array.isArray(result?.issues) ? result.issues : [],
  };
}

/** Update top-level tags of one managed source; missing fields degrade to a failed result. */
export async function updateSoundSourceTags(
  sourceId: string,
  tags: string[],
): Promise<SoundSourceTagsUpdate> {
  const result = await invoke<Partial<SoundSourceTagsUpdate> | null>(
    "update_sound_source_tags",
    { sourceId, tags },
  );
  return {
    ok: result?.ok === true,
    tags: normalizeTags(result?.tags),
    issues: Array.isArray(result?.issues) ? result.issues : [],
  };
}

/** Update one preset's tags inside a managed source; missing fields degrade to a failed result. */
export async function updateSoundSourcePresetTags(
  sourceId: string,
  presetId: string,
  tags: string[],
): Promise<SoundSourcePresetTagsUpdate> {
  const result = await invoke<Partial<SoundSourcePresetTagsUpdate> | null>(
    "update_sound_source_preset_tags",
    { sourceId, presetId, tags },
  );
  const ok = result?.ok === true;
  return {
    ok,
    preset_id: ok && typeof result?.preset_id === "string" ? result.preset_id : presetId,
    tags: normalizeTags(result?.tags),
    issues: Array.isArray(result?.issues) ? result.issues : [],
  };
}

/** Update license metadata and commercial use of one managed source. */
export async function updateSoundSourceLicense(
  sourceId: string,
  license: SoundSourceLicenseInput,
): Promise<SoundSourceLicenseUpdate> {
  const result = await invoke<Partial<SoundSourceLicenseUpdate> | null>(
    "update_sound_source_license",
    {
      sourceId,
      licenseName: license.name,
      licenseUrl: license.url,
      licenseAttribution: license.attribution,
      commercialUse: license.commercial_use,
    },
  );
  return {
    ok: result?.ok === true,
    license_name: typeof result?.license_name === "string" ? result.license_name : "",
    license_url: typeof result?.license_url === "string" ? result.license_url : "",
    license_attribution:
      typeof result?.license_attribution === "string" ? result.license_attribution : "",
    commercial_use: typeof result?.commercial_use === "string" ? result.commercial_use : "",
    issues: Array.isArray(result?.issues) ? result.issues : [],
  };
}

const RENDER_MAGIC = [0x42, 0x54, 0x50, 0x52] as const; // "BTPR"

function renderFailure(message: string): ProjectRenderResult {
  return {
    ok: false,
    sample_rate: 44100,
    channels: 1,
    encoding: "i16le",
    frames: 0,
    tracks: [],
    issues: [
      {
        code: "E_RENDER_FAILED",
        path: "",
        message,
        hint: "Re-run the render; if it keeps failing, check the sound source library.",
      },
    ],
  };
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) {
    if (!value.every((byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      return null;
    }
    return Uint8Array.from(value as number[]);
  }
  return null;
}

function normalizeRenderIssues(value: unknown): ValidationIssue[] | null {
  if (!Array.isArray(value)) return null;
  const issues: ValidationIssue[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) return null;
    if (typeof raw["code"] !== "string" || typeof raw["path"] !== "string" || typeof raw["message"] !== "string") {
      return null;
    }
    const issue: ValidationIssue = {
      code: raw["code"],
      path: raw["path"],
      message: raw["message"],
    };
    if (raw["hint"] !== undefined) {
      if (typeof raw["hint"] !== "string") return null;
      issue.hint = raw["hint"];
    }
    issues.push(issue);
  }
  return issues;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Parse the BTPR v1 binary container; malformed bytes degrade to a failed result. */
export function parseRenderContainer(
  bytes: ArrayBuffer | Uint8Array | number[],
): ProjectRenderResult {
  let data: Uint8Array | null;
  try {
    data = toBytes(bytes as unknown);
  } catch {
    data = null;
  }
  if (!data) return renderFailure("render response is not a byte container");
  if (data.length < 8) return renderFailure("render container is truncated");
  for (let index = 0; index < RENDER_MAGIC.length; index += 1) {
    if (data[index] !== RENDER_MAGIC[index]) return renderFailure("render container magic is invalid");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const headerLength = view.getUint32(4, true);
  if (headerLength > data.length - 8) return renderFailure("render container header length is out of bounds");
  let headerText: string;
  try {
    headerText = new TextDecoder("utf-8", { fatal: true }).decode(
      data.subarray(8, 8 + headerLength),
    );
  } catch {
    return renderFailure("render container header is not valid UTF-8");
  }
  let header: unknown;
  try {
    header = JSON.parse(headerText) as unknown;
  } catch {
    return renderFailure("render container header is not valid JSON");
  }
  if (!isRecord(header)) return renderFailure("render container header must be an object");
  if (header["version"] !== 1) return renderFailure("render container version is not supported");
  if (typeof header["ok"] !== "boolean") return renderFailure("render container ok field is invalid");
  if (header["sample_rate"] !== 44100) return renderFailure("render container sample_rate is invalid");
  if (header["channels"] !== 1) return renderFailure("render container channels is invalid");
  if (header["encoding"] !== "i16le") return renderFailure("render container encoding is invalid");
  if (!isNonNegativeInteger(header["frames"])) return renderFailure("render container frames is invalid");
  const ok = header["ok"];
  const frames = header["frames"];
  if (ok && frames < 1) return renderFailure("render container success has no frames");
  const issues = normalizeRenderIssues(header["issues"]);
  if (!issues) return renderFailure("render container issues are invalid");
  if (!Array.isArray(header["tracks"])) return renderFailure("render container tracks are invalid");
  if (ok) {
    if (issues.length > 0) return renderFailure("render container has issues despite ok=true");
  } else {
    if (issues.length === 0) return renderFailure("render container is missing failure issues");
    if (header["tracks"].length > 0 || frames !== 0) {
      return renderFailure("render container failed result has frames or tracks");
    }
  }

  const rawTracks = header["tracks"];
  type ParsedTrack = {
    track_id: string;
    ok: boolean;
    byte_length: number;
    offset: number;
    issues: ValidationIssue[];
  };
  const parsedTracks: ParsedTrack[] = [];
  let offset = 8 + headerLength;
  const payloadEnd = data.length;
  for (const raw of rawTracks) {
    if (!isRecord(raw)) return renderFailure("render container track entry is invalid");
    if (typeof raw["track_id"] !== "string") return renderFailure("render track track_id is invalid");
    if (typeof raw["ok"] !== "boolean") return renderFailure("render track ok field is invalid");
    if (!isNonNegativeInteger(raw["byte_length"])) return renderFailure("render track byte_length is invalid");
    const trackIssues = normalizeRenderIssues(raw["issues"]);
    if (!trackIssues) return renderFailure("render track issues are invalid");
    const byteLength = raw["byte_length"];
    const trackOk = raw["ok"];
    if (ok) {
      if (trackOk) {
        if (byteLength !== frames * 2) return renderFailure("render track byte_length does not match frames");
        if (trackIssues.length > 0) return renderFailure("render track has issues despite ok=true");
      } else {
        if (byteLength !== 0) return renderFailure("failed render track has byte_length");
        if (trackIssues.length === 0) return renderFailure("failed render track is missing issues");
      }
    }
    if (offset + byteLength > payloadEnd) return renderFailure("render container payload is truncated");
    parsedTracks.push({
      track_id: raw["track_id"],
      ok: trackOk,
      byte_length: byteLength,
      offset,
      issues: trackIssues,
    });
    offset += byteLength;
  }
  if (offset !== payloadEnd) return renderFailure("render container payload length does not match tracks");

  const tracks: ProjectRenderTrack[] = parsedTracks.map((track) => {
    if (!track.ok) {
      return { track_id: track.track_id, ok: false, pcm: null, issues: track.issues };
    }
    const sampleCount = track.byte_length / 2;
    const pcm = new Int16Array(sampleCount);
    const pcmView = new DataView(data!.buffer, data!.byteOffset + track.offset, track.byte_length);
    for (let index = 0; index < sampleCount; index += 1) {
      pcm[index] = pcmView.getInt16(index * 2, true);
    }
    return { track_id: track.track_id, ok: true, pcm, issues: [] };
  });

  return {
    ok,
    sample_rate: 44100,
    channels: 1,
    encoding: "i16le",
    frames,
    tracks,
    issues,
  };
}

/** Render every non-synth track in Rust and decode the BTPR container. */
export async function renderProjectTracks(json: string): Promise<ProjectRenderResult> {
  const response = await invoke<unknown>("render_project_tracks", { json });
  return parseRenderContainer(response as ArrayBuffer | Uint8Array | number[]);
}

/** Render the fixed-melody WAV preview; missing fields degrade to a failed result. */
export async function previewSoundSource(
  sourceId: string,
  preset: string,
): Promise<SoundSourcePreview> {
  const result = await invoke<Partial<SoundSourcePreview> | null>("preview_sound_source", {
    sourceId,
    preset,
  });
  return {
    ok: result?.ok === true,
    mime: typeof result?.mime === "string" ? result.mime : "",
    audio_base64: typeof result?.audio_base64 === "string" ? result.audio_base64 : "",
    issues: Array.isArray(result?.issues) ? result.issues : [],
  };
}

/** Result of applying one AI patch; `json` is the new project text on success. */
export type PatchOutcome = {
  ok: boolean;
  json: string | null;
  report: ValidationReport;
};

export function applyProjectPatch(json: string, patch: string): Promise<PatchOutcome> {
  return invoke<PatchOutcome>("apply_project_patch", { json, patch });
}

const PROJECT_FILTER = { name: "Project", extensions: ["json"] };

export type OpenedProject = { path: string; name: string; text: string };

/** Native Open dialog plus the existing Rust read command; null when canceled. */
export async function openProjectFile(): Promise<OpenedProject | null> {
  const path = await open({ multiple: false, directory: false, filters: [PROJECT_FILTER] });
  if (path === null) return null;
  const text = await invoke<string>("load_project_file", { path });
  return { path, name: fileName(path), text };
}

export type SavedProject = { path: string; report: ValidationReport };

/** Native Save dialog writes through the validating Rust command; null when canceled. */
export async function saveProjectFile(
  json: string,
  defaultName: string,
): Promise<SavedProject | null> {
  const picked = await save({ defaultPath: defaultName, filters: [PROJECT_FILTER] });
  if (picked === null) return null;
  const path = withJsonExtension(picked);
  const report = await invoke<ValidationReport>("save_project_file", { path, json });
  return { path, report };
}

/** Add `.json` only when the picked name has no extension of its own. */
export function withJsonExtension(path: string): string {
  const name = fileName(path);
  return name === "" || name.includes(".") ? path : `${path}.json`;
}

export type SfxSaveResult =
  | { status: "saved"; filename: string }
  | { status: "cancelled" }
  | {
      status: "error";
      code:
        | "E_SFX_EXPORT_UNAVAILABLE"
        | "E_SFX_EXPORT_EXTENSION"
        | "E_SFX_EXPORT_EXISTS"
        | "E_SFX_EXPORT_FAILED"
        | "E_SFX_EXPORT_CLEANUP_FAILED";
      path?: string;
    };

type SfxPathProbe = "exists" | "missing" | "unknown";

async function probeSfxPath(path: string): Promise<SfxPathProbe> {
  try {
    await lstat(path);
    return "exists";
  } catch {
    try {
      return (await exists(path)) ? "exists" : "missing";
    } catch {
      return "unknown";
    }
  }
}

/** Save one WAV using the dialog-scoped path and createNew as the no-clobber guarantee. */
export async function saveSfxWav(wav: Uint8Array, filterLabel: string): Promise<SfxSaveResult> {
  if (!isTauri()) return { status: "error", code: "E_SFX_EXPORT_UNAVAILABLE" };

  let path: string | null;
  try {
    path = await save({
      defaultPath: "ui-sfx.wav",
      filters: [{ name: filterLabel, extensions: ["wav"] }],
    });
  } catch {
    return { status: "error", code: "E_SFX_EXPORT_UNAVAILABLE" };
  }
  if (path === null) return { status: "cancelled" };
  const filename = fileName(path);
  if (!filename.toLowerCase().endsWith(".wav")) {
    return { status: "error", code: "E_SFX_EXPORT_EXTENSION" };
  }

  const before = await probeSfxPath(path);
  if (before === "exists") return { status: "error", code: "E_SFX_EXPORT_EXISTS" };
  if (before === "unknown") return { status: "error", code: "E_SFX_EXPORT_UNAVAILABLE" };

  let handle: Awaited<ReturnType<typeof openFile>>;
  try {
    handle = await openFile(path, { write: true, createNew: true });
  } catch {
    const after = await probeSfxPath(path);
    return {
      status: "error",
      code: after === "exists" ? "E_SFX_EXPORT_EXISTS" : "E_SFX_EXPORT_FAILED",
    };
  }

  try {
    const written = await handle.write(wav);
    if (written !== wav.byteLength) throw new Error("Incomplete write.");
    await handle.close();
    return { status: "saved", filename };
  } catch {
    try {
      await handle.close();
    } catch {
      // Best-effort close before removing this invocation's createNew target.
    }
    try {
      await remove(path);
      return { status: "error", code: "E_SFX_EXPORT_FAILED" };
    } catch {
      return { status: "error", code: "E_SFX_EXPORT_CLEANUP_FAILED", path };
    }
  }
}

export type ExportFile = { name: string; data: Uint8Array };

// Export names come from the project id and track ids; both are contract-safe ids.
// This guard stops a hand-written project id from escaping the picked directory.
const SAFE_EXPORT_NAME = /^[A-Za-z0-9_.-]{1,200}$/;

export function isSafeExportName(name: string): boolean {
  return name !== "." && name !== ".." && SAFE_EXPORT_NAME.test(name);
}

/** Native directory picker; the chosen folder is added to the fs runtime scope. */
export async function pickExportDirectory(): Promise<string | null> {
  return open({ directory: true, multiple: false, recursive: true });
}

/** Write already-rendered export files into the picked directory, keeping their names. */
export async function writeExportFiles(dir: string, files: ExportFile[]): Promise<void> {
  for (const file of files) {
    if (!isSafeExportName(file.name)) {
      throw new Error(`Refusing to write unsafe file name "${file.name}".`);
    }
  }
  for (const file of files) {
    try {
      await writeFile(await join(dir, file.name), file.data);
    } catch (error) {
      throw new Error(
        `Could not write ${file.name} to ${dir}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** Last path segment for both `/` and `\` separators; trailing separators are ignored. */
export function fileName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
}

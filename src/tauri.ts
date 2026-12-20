import { invoke } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";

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
  commercial_use: string;
  tags: string[];
  default_preset: string;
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
    commercial_use:
      typeof value["commercial_use"] === "string" ? value["commercial_use"] : "",
    tags: normalizeTags(value["tags"]),
    default_preset: typeof value["default_preset"] === "string" ? value["default_preset"] : "",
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

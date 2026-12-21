import type { ProjectView } from "../project";
import { isSafeExportName, type ValidationIssue } from "../tauri";
import {
  exportMidi,
  exportStems,
  type AdaptiveManifest,
  type ExportOptions,
} from "./export";

const TEXT_ENCODER = new TextEncoder();

/** `fmod-package.md` §4: CR/LF fold to single spaces, everything else verbatim. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ");
}

function num(value: number): string {
  return JSON.stringify(value);
}

function trackIds(value: string[]): string {
  return oneLine(value.join(", "));
}

function loopLine(loop: AdaptiveManifest["loop"]): string {
  if (!loop) return "none (linear)";
  return `${num(loop.start_seconds)} - ${num(loop.end_seconds)} seconds, samples ${num(loop.start_sample)} - ${num(loop.end_sample)} (half-open)`;
}

function blockOrNone(title: string, underline: string, entries: string[] | undefined): string[] {
  return [title, underline, ...(entries && entries.length > 0 ? entries : ["none"])];
}

/**
 * Pure `README.txt` builder (`fmod-package.md` §4). Reads only the adaptive
 * manifest and file names: no clock, no paths, byte-identical across exports.
 */
export function buildFmodReadme(
  manifest: AdaptiveManifest,
  midiFile: string,
  creditsFile: string,
): string {
  const adaptiveFile = `${manifest.project_id}.adaptive.json`;
  const fileLines = [
    `- ${oneLine(adaptiveFile)} | adaptive manifest | format_version ${oneLine(manifest.format_version)}`,
    ...manifest.stems.map(
      (stem) =>
        `- ${oneLine(stem.file)} | role ${oneLine(stem.role)} | tracks ${trackIds(stem.track_ids)} | default_volume ${num(stem.default_volume)}`,
    ),
    `- ${oneLine(midiFile)} | MIDI (SMF format 1)`,
    `- ${oneLine(creditsFile)} | credits manifest`,
    "- README.txt | this file",
  ];
  const layersBlock = blockOrNone(
    "Layers",
    "------",
    manifest.layers?.map(
      (layer) =>
        `- ${oneLine(layer.id)} | ${oneLine(layer.name)} | tracks ${trackIds(layer.track_ids)}`,
    ),
  );
  const segmentsBlock = blockOrNone(
    "Segments",
    "--------",
    manifest.segments?.map((segment) => {
      const section =
        segment.section_id !== undefined ? ` | section ${oneLine(segment.section_id)}` : "";
      return `- ${oneLine(segment.id)} | ${oneLine(segment.name)} | ticks ${num(segment.start_tick)}-${num(segment.end_tick)} | seconds ${num(segment.start_seconds)}-${num(segment.end_seconds)}${section}`;
    }),
  );
  const parametersBlock = blockOrNone(
    "Parameters",
    "----------",
    manifest.parameters?.map(
      (parameter) =>
        `- ${oneLine(parameter.id)} | ${oneLine(parameter.name)} | min ${num(parameter.min)} | max ${num(parameter.max)} | default ${num(parameter.default)}`,
    ),
  );
  const transitionsBlock = blockOrNone(
    "Transitions",
    "-----------",
    manifest.transitions?.map(
      (transition) =>
        `- ${oneLine(transition.id)} | ${oneLine(transition.from_segment_id)} -> ${oneLine(transition.to_segment_id)} | ${oneLine(transition.kind)} | ${num(transition.duration_ticks)} ticks (${num(transition.duration_seconds)} seconds)`,
    ),
  );

  const lines = [
    "BGM Tools FMOD-ready pack",
    "=========================",
    "",
    `Project: ${oneLine(manifest.title)}`,
    `Project ID: ${oneLine(manifest.project_id)}`,
    `Project schema version: ${oneLine(manifest.project_schema_version)}`,
    `Tempo: ${num(manifest.tempo)} BPM`,
    `Time signature: ${num(manifest.time_signature.numerator)}/${num(manifest.time_signature.denominator)}`,
    `Key: ${oneLine(manifest.key.tonic)} ${oneLine(manifest.key.mode)}`,
    `Length: ${num(manifest.length_seconds)} seconds (${num(manifest.frames)} frames at ${num(manifest.sample_rate)} Hz, ${num(manifest.channels)} channels, ${num(manifest.bit_depth)}-bit)`,
    `Loop: ${loopLine(manifest.loop)}`,
    `Stems: ${num(manifest.stems.length)}`,
    "",
    "Files (same folder, no .fspro)",
    "------------------------------",
    ...fileLines,
    "",
    "Stem mix",
    "--------",
    `- Every stem starts at 0 and has the same frames/format (${num(manifest.frames)} frames, ${num(manifest.sample_rate)} Hz, ${num(manifest.channels)} channels, ${num(manifest.bit_depth)}-bit).`,
    "- Apply each stem's default_volume once. Grouped stems bake group track gains and use default_volume 1.0; do not add per-track gain again.",
    "- Session volume, mute and solo are not applied to stems.",
    "- Loop is half-open [start_sample, end_sample); the WAV smpl chunk is inclusive.",
    "",
    ...layersBlock,
    "",
    ...segmentsBlock,
    "",
    ...parametersBlock,
    "",
    ...transitionsBlock,
    "",
    "Credits",
    "-------",
    `See ${oneLine(creditsFile)} for source names, versions, licenses and commercial_use.`,
    "",
    "FMOD import notes",
    "-----------------",
    `1. Import the stem WAV files as audio assets and keep their file names; import ${oneLine(midiFile)} as MIDI if you need the score.`,
    "2. Set the loop region from the loop line above (half-open samples/seconds); the WAV smpl chunk carries the same loop inclusive.",
    "3. Start all stems together and mix them using each stem's default_volume; route tracks/layers to FMOD groups as needed.",
    "4. Drive layers from game parameters using the metadata above; segments and transitions are metadata only (no transition audio).",
    "5. No .fspro is included; build the FMOD event/instrument from these assets in FMOD Studio.",
  ];
  return `${lines.join("\n")}\n`;
}

export type FmodPackFile = { name: string; data: Uint8Array<ArrayBuffer> };
export type FmodPackExport = {
  files: FmodPackFile[];
  warnings: ValidationIssue[];
};

function validateFmodFileNames(files: FmodPackFile[]): void {
  const seen = new Set<string>();
  for (const file of files) {
    if (!isSafeExportName(file.name)) {
      throw new Error(`Refusing to export unsafe file name "${file.name}".`);
    }
    if (seen.has(file.name)) {
      throw new Error(`Duplicate export file name "${file.name}".`);
    }
    seen.add(file.name);
  }
}

/** Browser Blob type for a pack member (`fmod-package.md` §5.1). */
export function exportFileMime(name: string): string {
  if (name.endsWith(".json")) return "application/json";
  if (name.endsWith(".wav")) return "audio/wav";
  if (name.endsWith(".mid")) return "audio/midi";
  if (name.endsWith(".txt")) return "text/plain;charset=utf-8";
  return "application/octet-stream";
}

/**
 * FMOD-ready pack (`fmod-package.md` §3): adaptive manifest, stem WAVs, MIDI,
 * credits and README.txt in one folder, in that order. Reuses exportStems for
 * validation, license gate, PCM cache and warnings; anything failing throws
 * before any files are returned.
 */
export async function exportFmodPack(
  project: ProjectView,
  options: { onProgress?: (done: number, total: number) => void } & ExportOptions = {},
): Promise<FmodPackExport> {
  const stems = await exportStems(project, options);
  const midi = exportMidi(project);
  const files: FmodPackFile[] = [
    { name: stems.manifestFile, data: TEXT_ENCODER.encode(stems.manifestJson) },
    ...stems.stems.map((stem) => ({ name: stem.file, data: stem.wav })),
    { name: midi.file, data: midi.midi },
    { name: stems.creditsFile, data: TEXT_ENCODER.encode(stems.creditsJson) },
    {
      name: "README.txt",
      data: TEXT_ENCODER.encode(buildFmodReadme(stems.manifest, midi.file, stems.creditsFile)),
    },
  ];
  validateFmodFileNames(files);
  return { files, warnings: stems.warnings };
}

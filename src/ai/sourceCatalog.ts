import { translate } from "../i18n";
import type { SoundSourcePresetSummary, SoundSourceSummary } from "../tauri";
import type { AiBrief } from "./prompt";
import {
  AI_CREATE_PREFERENCE_GROUPS,
  EMPTY_AI_CREATE_PREFERENCES,
  normalizeAiCreatePreferences,
  type AiCreatePreferences,
} from "./preferences";

/** Built-in source (sound-source.md §8.2); always listed last and never filtered. */
export const BUILTIN_SOURCE: SoundSourceSummary = {
  id: "synth_8bit",
  name: "Built-in 8-bit Synth",
  version: "0.1.0",
  builtin: true,
  type: "synth",
  license_name: "Project license (TBD)",
  license_url: "",
  license_attribution: "",
  commercial_use: "allowed",
  tags: ["8-bit", "chiptune", "synth", "retro", "electronic"],
  default_preset: "square_lead",
  import_group: "",
  presets: [
    { id: "square_lead", name: "Square Lead", tags: ["lead"] },
    { id: "triangle_bass", name: "Triangle Bass", tags: ["bass"] },
    { id: "noise_perc", name: "Noise Percussion", tags: ["percussion"] },
  ],
};

export const MAX_PRESETS_PER_SOURCE = 16;
export const FALLBACK_EXTRA_PRESETS = 4;

/** Baseline synonym groups (ai-assistance.md §2.5.2); lowercase. */
export const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ["piano", "钢琴"],
  ["strings", "string", "弦乐", "弦乐器"],
  ["flute", "长笛"],
  ["guitar", "吉他"],
  ["bass", "贝斯", "低音"],
  ["drum", "drums", "percussion", "鼓", "鼓组", "打击乐"],
  ["synth", "synthesizer", "electronic", "合成器", "电子"],
  ["chiptune", "8-bit", "八位", "芯片"],
  ["orchestral", "管弦", "交响"],
  ["ambient", "氛围", "环境"],
  ["jazz", "爵士"],
  ["brass", "铜管"],
  ["trumpet", "小号"],
  ["violin", "小提琴"],
  ["cello", "大提琴"],
  ["harp", "竖琴", "豎琴"],
];

const synonymLookup = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  const terms = group.map((term) => term.toLowerCase());
  for (const term of terms) {
    const existing = synonymLookup.get(term) ?? [];
    synonymLookup.set(term, [...new Set([...existing, ...terms])]);
  }
}

const ASCII_ONLY = /^[\x00-\x7f]+$/;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function tagsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Normalized copy of an untrusted summary; missing fields never throw. */
type NormalizedSource = {
  id: string;
  name: string;
  type: string;
  tags: string[];
  defaultPreset: string;
  presets: SoundSourcePresetSummary[];
};

function normalizeSource(source: SoundSourceSummary): NormalizedSource {
  const raw = source as Partial<SoundSourceSummary> | null | undefined;
  const presets = Array.isArray(raw?.presets)
    ? raw.presets
        .filter(
          (preset): preset is SoundSourcePresetSummary =>
            typeof preset === "object" && preset !== null,
        )
        .map((preset) => ({
          id: text(preset.id),
          name: text(preset.name),
          tags: tagsOf(preset.tags),
        }))
    : [];
  return {
    id: text(raw?.id),
    name: text(raw?.name),
    type: text(raw?.type),
    tags: tagsOf(raw?.tags),
    defaultPreset: text(raw?.default_preset),
    presets,
  };
}

/** Non-built-in sources that can be offered as preferred sources (id ascending, unique). */
export function selectableSoundSources(
  sources: readonly SoundSourceSummary[],
): SoundSourceSummary[] {
  const seen = new Set<string>();
  return sources
    .filter(
      (source): source is SoundSourceSummary =>
        typeof source === "object" &&
        source !== null &&
        source.builtin !== true &&
        source.id !== BUILTIN_SOURCE.id,
    )
    .slice()
    .sort((a, b) => compareText(text(a.id), text(b.id)))
    .filter((source) => {
      if (seen.has(source.id)) return false;
      seen.add(source.id);
      return true;
    });
}

/** Drop selected ids that no longer match an available selectable source. */
export function retainSelectedSourceIds(
  selectedIds: readonly string[],
  sources: readonly SoundSourceSummary[],
): string[] {
  const available = new Set(selectableSoundSources(sources).map((source) => source.id));
  return [...new Set(selectedIds)].filter((id) => available.has(id));
}

function isAsciiAlnum(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9]/.test(char);
}

/** Manual boundary scan: older WebKit lacks regex lookbehind. */
function termMatches(term: string, briefText: string): boolean {
  if (term === "") return false;
  if (ASCII_ONLY.test(term)) {
    let index = briefText.indexOf(term);
    while (index !== -1) {
      const before = index > 0 ? briefText[index - 1] : undefined;
      const after = briefText[index + term.length];
      if (!isAsciiAlnum(before) && !isAsciiAlnum(after)) return true;
      index = briefText.indexOf(term, index + 1);
    }
    return false;
  }
  return briefText.includes(term);
}

function keywordMatches(keyword: string, briefText: string): boolean {
  const terms = synonymLookup.get(keyword) ?? [keyword];
  return terms.some((term) => termMatches(term, briefText));
}

function presetKeywords(preset: SoundSourcePresetSummary): string[] {
  const keywords = new Set<string>();
  const id = text(preset.id).trim().toLowerCase();
  if (id !== "") {
    keywords.add(id);
    for (const part of id.split(/[_\-.]/)) {
      if (part.length >= 2) keywords.add(part);
    }
  }
  const name = text(preset.name).trim().toLowerCase();
  if (name !== "") {
    keywords.add(name);
    for (const word of name.split(/[\s\p{P}]+/u)) {
      if (word.length >= 2) keywords.add(word);
    }
  }
  for (const tag of tagsOf(preset.tags)) {
    const normalized = tag.trim().toLowerCase();
    if (normalized !== "") keywords.add(normalized);
  }
  return [...keywords].sort(compareText);
}

function sourceScore(source: NormalizedSource, instrumentText: string): number {
  const keywords = new Set(presetKeywords(source));
  for (const preset of source.presets) {
    for (const keyword of presetKeywords(preset)) keywords.add(keyword);
  }
  const concepts = new Set<string>();
  for (const keyword of keywords) {
    if (!keywordMatches(keyword, instrumentText)) continue;
    concepts.add(synonymLookup.get(keyword)?.[0] ?? keyword);
  }
  return concepts.size;
}

function presetScore(preset: SoundSourcePresetSummary, briefText: string): number {
  let score = 0;
  for (const keyword of presetKeywords(preset)) {
    if (keywordMatches(keyword, briefText)) score += 1;
  }
  return score;
}

type SelectedPresets = {
  source: NormalizedSource;
  presets: SoundSourcePresetSummary[];
  /** Valid default preset (present in the summary), or "". */
  defaultPreset: string;
};

function selectSourcePresets(source: NormalizedSource, briefText: string): SelectedPresets {
  const presets = source.presets;
  const defaultIndex =
    source.defaultPreset === "" ? -1 : presets.findIndex((preset) => preset.id === source.defaultPreset);
  const defaultPreset = defaultIndex >= 0 ? presets[defaultIndex] : null;
  const scores = presets.map((preset) => presetScore(preset, briefText));
  const budget = MAX_PRESETS_PER_SOURCE - (defaultPreset ? 1 : 0);

  if (scores.some((score) => score > 0)) {
    const matched = presets
      .map((preset, index) => ({ preset, index, score: scores[index] }))
      .filter((entry) => entry.index !== defaultIndex && entry.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || compareText(a.preset.id, b.preset.id) || a.index - b.index,
      )
      .slice(0, budget)
      .map((entry) => entry.preset);
    return {
      source,
      presets: defaultPreset ? [defaultPreset, ...matched] : matched,
      defaultPreset: defaultPreset ? defaultPreset.id : "",
    };
  }

  const fallback = presets
    .map((preset, index) => ({ preset, index }))
    .filter((entry) => entry.index !== defaultIndex)
    .sort((a, b) => compareText(a.preset.id, b.preset.id) || a.index - b.index)
    .slice(0, FALLBACK_EXTRA_PRESETS)
    .map((entry) => entry.preset);
  return {
    source,
    presets: defaultPreset ? [defaultPreset, ...fallback] : fallback,
    defaultPreset: defaultPreset ? defaultPreset.id : "",
  };
}

function formatPresetEntry(preset: SoundSourcePresetSummary): string {
  const base = `${preset.id}=${preset.name}`;
  return preset.tags.length > 0 ? `${base} [tags: ${preset.tags.join(",")}]` : base;
}

function formatSourceLine(entry: SelectedPresets): string {
  const tags = entry.source.tags.length > 0 ? entry.source.tags.join(",") : "-";
  const defaultText = entry.defaultPreset !== "" ? entry.defaultPreset : "-";
  const presets =
    entry.presets.length > 0
      ? entry.presets.map(formatPresetEntry).join("; ")
      : "-";
  return `- id=${entry.source.id} | name=${entry.source.name} | type=${entry.source.type} | tags=${tags} | default=${defaultText} | presets=${presets}`;
}

export const MAX_AUTO_SOURCES = 3;

export type SourceCatalog = {
  /** One line per listed source: selected/matched sources, then synth_8bit. */
  lines: string[];
  /** True when at least one non-built-in source was included. */
  hasSelectedSources: boolean;
  selectionMode: "manual" | "automatic" | "all" | "builtin-only";
  fallbackReason?: "no-instrument-preference" | "no-local-sources" | "no-usable-presets" | "no-keyword-match";
};

export type SourceCatalogOptions = {
  preferences?: AiCreatePreferences;
  availableSources?: readonly SoundSourceSummary[];
  /** List every usable non-built-in source and all presets; ignores selections/filtering. */
  allSources?: boolean;
};

export const BRIEF_MATCH_FIELDS = [
  "scene",
  "style",
  "mood",
  "instruments",
  "timbres",
  "description",
] as const;
const PREFERENCE_GROUP_ORDER = ["instruments", "styles", "moods", "timbres"] as const;

type PreferenceGroup = (typeof PREFERENCE_GROUP_ORDER)[number];

function selectedPreferenceTerms(
  preferences: AiCreatePreferences,
  group: PreferenceGroup,
): string[] {
  const selected = new Set(preferences[group]);
  return AI_CREATE_PREFERENCE_GROUPS[group].options
    .filter((option) => selected.has(option.id))
    .flatMap((option) => [
      option.id,
      translate("en", option.labelKey),
      translate("zh-Hans", option.labelKey),
      translate("zh-Hant", option.labelKey),
    ]);
}

function instrumentMatchText(
  brief: Partial<AiBrief>,
  preferences: AiCreatePreferences,
): string {
  return [
    text(brief.instruments).trim(),
    ...selectedPreferenceTerms(preferences, "instruments"),
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

function catalogMatchText(brief: Partial<AiBrief>, preferences: AiCreatePreferences): string {
  return [
    ...BRIEF_MATCH_FIELDS.map((field) => text(brief[field])),
    ...PREFERENCE_GROUP_ORDER.flatMap((group) => selectedPreferenceTerms(preferences, group)),
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

/**
 * Deterministic filtered catalog for the AI Create prompt (ai-assistance.md §2.5).
 * Manual choices suppress automatic matching; synth_8bit is always listed last.
 * `allSources: true` lists every usable non-built-in source and all of its presets.
 */
export function buildSourceCatalog(
  brief: Partial<AiBrief>,
  selectedSources: readonly SoundSourceSummary[] = [],
  options: SourceCatalogOptions = {},
): SourceCatalog {
  const preferences = normalizeAiCreatePreferences(options.preferences ?? EMPTY_AI_CREATE_PREFERENCES);
  const catalogText = catalogMatchText(brief, preferences);
  let selectedForCatalog: SoundSourceSummary[] = [];
  let selectionMode: SourceCatalog["selectionMode"] = "builtin-only";
  let fallbackReason: SourceCatalog["fallbackReason"];
  let fullMode = false;

  if (options.allSources === true) {
    const rawAvailable = options.availableSources ?? [];
    const available = selectableSoundSources(rawAvailable);
    const usable = selectableSoundSources(
      rawAvailable.filter((raw) => normalizeSource(raw).presets.length > 0),
    );
    if (usable.length > 0) {
      selectedForCatalog = usable;
      selectionMode = "all";
      fullMode = true;
    } else {
      fallbackReason = available.length === 0 ? "no-local-sources" : "no-usable-presets";
    }
  } else {
    const chosenSources = selectableSoundSources(selectedSources);
    selectedForCatalog = chosenSources;
    selectionMode = chosenSources.length > 0 ? "manual" : "builtin-only";

    if (chosenSources.length === 0) {
      const instrumentText = instrumentMatchText(brief, preferences);
      if (instrumentText === "") {
        fallbackReason = "no-instrument-preference";
      } else {
        const available = selectableSoundSources(options.availableSources ?? []);
        if (available.length === 0) {
          fallbackReason = "no-local-sources";
        } else {
          const candidates = available
            .map((raw) => ({ raw, normalized: normalizeSource(raw) }))
            .filter((candidate) => candidate.normalized.presets.length > 0)
            .map((candidate) => ({ ...candidate, score: sourceScore(candidate.normalized, instrumentText) }))
            .filter((candidate) => candidate.score > 0)
            .sort(
              (a, b) =>
                b.score - a.score || compareText(a.normalized.id, b.normalized.id),
            )
            .slice(0, MAX_AUTO_SOURCES);
          if (candidates.length > 0) {
            selectedForCatalog = candidates.map((candidate) => candidate.raw);
            selectionMode = "automatic";
          } else {
            fallbackReason = available.some((source) => normalizeSource(source).presets.length > 0)
              ? "no-keyword-match"
              : "no-usable-presets";
          }
        }
      }
    }
  }

  const entries: SelectedPresets[] = selectedForCatalog.map((raw) => {
    const normalized = normalizeSource(raw);
    if (!fullMode) return selectSourcePresets(normalized, catalogText);
    const hasValidDefault =
      normalized.defaultPreset !== "" &&
      normalized.presets.some((preset) => preset.id === normalized.defaultPreset);
    return {
      source: normalized,
      presets: normalized.presets,
      defaultPreset: hasValidDefault ? normalized.defaultPreset : "",
    };
  });

  const builtin = normalizeSource(BUILTIN_SOURCE);
  const builtinIndex =
    builtin.defaultPreset === ""
      ? -1
      : builtin.presets.findIndex((preset) => preset.id === builtin.defaultPreset);
  entries.push({
    source: builtin,
    presets: builtin.presets.map((preset) => ({ ...preset, tags: [...preset.tags] })),
    defaultPreset: builtinIndex >= 0 ? builtin.presets[builtinIndex].id : "",
  });

  return {
    lines: entries.map(formatSourceLine),
    hasSelectedSources: selectedForCatalog.length > 0,
    selectionMode,
    ...(fallbackReason ? { fallbackReason } : {}),
  };
}

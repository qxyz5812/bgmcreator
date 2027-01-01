import type { TranslationKey } from "./i18n";

export type SfxQuickPreferenceGroup =
  | "purpose"
  | "styles"
  | "moods"
  | "timbres"
  | "duration"
  | "shapes";

export type SfxPreferenceOption = { id: string; labelKey: TranslationKey };
export type SfxPreferenceGroupDefinition = {
  id: SfxQuickPreferenceGroup;
  labelKey: TranslationKey;
  multiple: boolean;
  options: readonly SfxPreferenceOption[];
};

export const SFX_PREFERENCE_GROUPS: readonly SfxPreferenceGroupDefinition[] = [
  {
    id: "purpose",
    labelKey: "sfxPreferenceGroupPurpose",
    multiple: false,
    options: [
      { id: "hover", labelKey: "sfxPrefPurposeHover" },
      { id: "click", labelKey: "sfxPrefPurposeClick" },
      { id: "confirm", labelKey: "sfxPrefPurposeConfirm" },
      { id: "cancel", labelKey: "sfxPrefPurposeCancel" },
      { id: "error", labelKey: "sfxPrefPurposeError" },
      { id: "notification", labelKey: "sfxPrefPurposeNotification" },
      { id: "toggle", labelKey: "sfxPrefPurposeToggle" },
      { id: "success", labelKey: "sfxPrefPurposeSuccess" },
      { id: "failure", labelKey: "sfxPrefPurposeFailure" },
      { id: "reward", labelKey: "sfxPrefPurposeReward" },
    ],
  },
  {
    id: "styles",
    labelKey: "sfxPreferenceGroupStyles",
    multiple: true,
    options: [
      { id: "chiptune", labelKey: "sfxPrefStyleChiptune" },
      { id: "retro_electronic", labelKey: "sfxPrefStyleRetroElectronic" },
      { id: "modern_clean", labelKey: "sfxPrefStyleModernClean" },
      { id: "sci_fi", labelKey: "sfxPrefStyleSciFi" },
      { id: "fantasy", labelKey: "sfxPrefStyleFantasy" },
      { id: "cartoon", labelKey: "sfxPrefStyleCartoon" },
      { id: "minimal", labelKey: "sfxPrefStyleMinimal" },
    ],
  },
  {
    id: "moods",
    labelKey: "sfxPreferenceGroupMoods",
    multiple: true,
    options: [
      { id: "friendly", labelKey: "sfxPrefMoodFriendly" },
      { id: "cheerful", labelKey: "sfxPrefMoodCheerful" },
      { id: "gentle", labelKey: "sfxPrefMoodGentle" },
      { id: "calm", labelKey: "sfxPrefMoodCalm" },
      { id: "tense", labelKey: "sfxPrefMoodTense" },
      { id: "mysterious", labelKey: "sfxPrefMoodMysterious" },
      { id: "victory", labelKey: "sfxPrefMoodVictory" },
      { id: "playful", labelKey: "sfxPrefMoodPlayful" },
    ],
  },
  {
    id: "timbres",
    labelKey: "sfxPreferenceGroupTimbres",
    multiple: true,
    options: [
      { id: "warm", labelKey: "sfxPrefTimbreWarm" },
      { id: "bright", labelKey: "sfxPrefTimbreBright" },
      { id: "soft", labelKey: "sfxPrefTimbreSoft" },
      { id: "dark", labelKey: "sfxPrefTimbreDark" },
      { id: "crisp", labelKey: "sfxPrefTimbreCrisp" },
      { id: "airy", labelKey: "sfxPrefTimbreAiry" },
      { id: "metallic", labelKey: "sfxPrefTimbreMetallic" },
      { id: "noisy", labelKey: "sfxPrefTimbreNoisy" },
    ],
  },
  {
    id: "duration",
    labelKey: "sfxPreferenceGroupDuration",
    multiple: false,
    options: [
      { id: "tiny", labelKey: "sfxPrefDurationTiny" },
      { id: "short", labelKey: "sfxPrefDurationShort" },
      { id: "medium", labelKey: "sfxPrefDurationMedium" },
      { id: "long", labelKey: "sfxPrefDurationLong" },
    ],
  },
  {
    id: "shapes",
    labelKey: "sfxPreferenceGroupShapes",
    multiple: true,
    options: [
      { id: "rising", labelKey: "sfxPrefShapeRising" },
      { id: "falling", labelKey: "sfxPrefShapeFalling" },
      { id: "steady", labelKey: "sfxPrefShapeSteady" },
      { id: "punchy", labelKey: "sfxPrefShapePunchy" },
      { id: "soft_fade", labelKey: "sfxPrefShapeSoftFade" },
      { id: "tail", labelKey: "sfxPrefShapeTail" },
    ],
  },
];

export type SfxQuickPreferences = {
  purpose?: string;
  styles?: readonly string[];
  moods?: readonly string[];
  timbres?: readonly string[];
  duration?: string;
  shapes?: readonly string[];
};

export type NormalizedSfxQuickPreferences = {
  purpose: string;
  styles: string[];
  moods: string[];
  timbres: string[];
  duration: string;
  shapes: string[];
};

function groupsById(): Map<string, SfxPreferenceGroupDefinition> {
  return new Map(SFX_PREFERENCE_GROUPS.map((group) => [group.id, group]));
}

function normalizeSingle(group: SfxPreferenceGroupDefinition, value: unknown): string {
  if (typeof value !== "string") return "";
  return group.options.some((option) => option.id === value) ? value : "";
}

function normalizeMultiple(group: SfxPreferenceGroupDefinition, value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const selected = new Set(value.filter((item): item is string => typeof item === "string"));
  return group.options.filter((option) => selected.has(option.id)).map((option) => option.id);
}

export function normalizeSfxQuickPreferences(
  value?: SfxQuickPreferences | null,
): NormalizedSfxQuickPreferences {
  const groups = groupsById();
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  function groupValue(id: SfxQuickPreferenceGroup): unknown {
    return Object.hasOwn(record, id) ? record[id] : undefined;
  }
  return {
    purpose: normalizeSingle(groups.get("purpose")!, groupValue("purpose")),
    styles: normalizeMultiple(groups.get("styles")!, groupValue("styles")),
    moods: normalizeMultiple(groups.get("moods")!, groupValue("moods")),
    timbres: normalizeMultiple(groups.get("timbres")!, groupValue("timbres")),
    duration: normalizeSingle(groups.get("duration")!, groupValue("duration")),
    shapes: normalizeMultiple(groups.get("shapes")!, groupValue("shapes")),
  };
}

export function isSfxPreferenceSelected(
  preferences: SfxQuickPreferences,
  group: SfxQuickPreferenceGroup,
  id: string,
): boolean {
  const normalized = normalizeSfxQuickPreferences(preferences);
  const selected = normalized[group];
  return Array.isArray(selected) ? selected.includes(id) : selected === id;
}

export function toggleSfxPreference(
  preferences: SfxQuickPreferences,
  group: SfxQuickPreferenceGroup,
  id: string,
): NormalizedSfxQuickPreferences {
  const normalized = normalizeSfxQuickPreferences(preferences);
  const definition = groupsById().get(group)!;
  if (!definition.options.some((option) => option.id === id)) return normalized;
  if (!definition.multiple) {
    return { ...normalized, [group]: normalized[group] === id ? "" : id };
  }
  const selected = new Set(normalized[group]);
  if (selected.has(id)) selected.delete(id);
  else selected.add(id);
  return {
    ...normalized,
    [group]: definition.options
      .filter((option) => selected.has(option.id))
      .map((option) => option.id),
  };
}

const SOUND_PREFERENCES_INTRO =
  "These quick selections are soft creative guidance only. They do not add JSON fields and must not loosen any field, range, or cross-field rule in the recipe output contract.";

export function buildSfxPreferencesSection(preferences?: SfxQuickPreferences | null): string {
  const normalized = normalizeSfxQuickPreferences(preferences);
  const lines: string[] = [];
  for (const group of SFX_PREFERENCE_GROUPS) {
    const selected = normalized[group.id];
    const ids = Array.isArray(selected) ? selected : selected ? [selected] : [];
    if (ids.length === 0) continue;
    lines.push(`- ${group.id}: ${ids.join(", ")}`);
  }
  if (lines.length === 0) return "";
  return ["", "", "## Sound preferences", SOUND_PREFERENCES_INTRO, ...lines].join("\n");
}

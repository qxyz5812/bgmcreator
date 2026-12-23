import type { TranslationKey } from "../i18n";

export const AI_CREATE_PREFERENCE_GROUPS = {
  instruments: {
    labelKey: "preferenceGroupInstruments",
    options: [
      { id: "piano", labelKey: "preferencePiano" },
      { id: "strings", labelKey: "preferenceStrings" },
      { id: "flute", labelKey: "preferenceFlute" },
      { id: "guitar", labelKey: "preferenceGuitar" },
      { id: "bass", labelKey: "preferenceBass" },
      { id: "drums", labelKey: "preferenceDrums" },
      { id: "synth", labelKey: "preferenceSynth" },
      { id: "brass", labelKey: "preferenceBrass" },
      { id: "trumpet", labelKey: "preferenceTrumpet" },
      { id: "violin", labelKey: "preferenceViolin" },
      { id: "cello", labelKey: "preferenceCello" },
      { id: "harp", labelKey: "preferenceHarp" },
    ],
  },
  styles: {
    labelKey: "preferenceGroupStyles",
    options: [
      { id: "chiptune", labelKey: "preferenceChiptune" },
      { id: "jrpg", labelKey: "preferenceJrpg" },
      { id: "orchestral", labelKey: "preferenceOrchestral" },
      { id: "fantasy", labelKey: "preferenceFantasy" },
      { id: "ambient", labelKey: "preferenceAmbient" },
      { id: "jazz", labelKey: "preferenceJazz" },
      { id: "cinematic", labelKey: "preferenceCinematic" },
      { id: "electronic", labelKey: "preferenceElectronic" },
    ],
  },
  moods: {
    labelKey: "preferenceGroupMoods",
    options: [
      { id: "calm", labelKey: "preferenceCalm" },
      { id: "gentle", labelKey: "preferenceGentle" },
      { id: "cheerful", labelKey: "preferenceCheerful" },
      { id: "tense", labelKey: "preferenceTense" },
      { id: "sad", labelKey: "preferenceSad" },
      { id: "mysterious", labelKey: "preferenceMysterious" },
      { id: "heroic", labelKey: "preferenceHeroic" },
      { id: "dreamy", labelKey: "preferenceDreamy" },
    ],
  },
  timbres: {
    labelKey: "preferenceGroupTimbres",
    options: [
      { id: "warm", labelKey: "preferenceWarm" },
      { id: "bright", labelKey: "preferenceBright" },
      { id: "soft", labelKey: "preferenceSoft" },
      { id: "dark", labelKey: "preferenceDark" },
      { id: "aggressive", labelKey: "preferenceAggressive" },
      { id: "lo-fi", labelKey: "preferenceLoFi" },
      { id: "airy", labelKey: "preferenceAiry" },
      { id: "metallic", labelKey: "preferenceMetallic" },
    ],
  },
} as const satisfies Record<
  string,
  { labelKey: TranslationKey; options: readonly { id: string; labelKey: TranslationKey }[] }
>;

export type AiCreatePreferenceGroup = keyof typeof AI_CREATE_PREFERENCE_GROUPS;
export type AiCreatePreferences = Record<AiCreatePreferenceGroup, readonly string[]>;

export const EMPTY_AI_CREATE_PREFERENCES: AiCreatePreferences = {
  instruments: [],
  styles: [],
  moods: [],
  timbres: [],
};

export function normalizeAiCreatePreferences(
  value?: Partial<AiCreatePreferences>,
): AiCreatePreferences {
  function normalizeGroup(group: AiCreatePreferenceGroup): string[] {
    const selected = value?.[group];
    const ids = new Set(Array.isArray(selected) ? selected : []);
    return AI_CREATE_PREFERENCE_GROUPS[group].options
      .filter((option) => ids.has(option.id))
      .map((option) => option.id);
  }

  return {
    instruments: normalizeGroup("instruments"),
    styles: normalizeGroup("styles"),
    moods: normalizeGroup("moods"),
    timbres: normalizeGroup("timbres"),
  };
}

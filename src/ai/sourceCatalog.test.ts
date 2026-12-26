import { describe, expect, it } from "vitest";

import type { SoundSourcePresetSummary, SoundSourceSummary } from "../tauri";
import { buildPrompt, type AiCreatePreferences } from "./prompt";
import {
  BRIEF_MATCH_FIELDS,
  BUILTIN_SOURCE,
  FALLBACK_EXTRA_PRESETS,
  MAX_AUTO_SOURCES,
  MAX_PRESETS_PER_SOURCE,
  buildSourceCatalog,
  retainSelectedSourceIds,
  selectableSoundSources,
} from "./sourceCatalog";

function preset(
  id: string,
  name: string = id,
  tags: string[] = [],
): SoundSourcePresetSummary {
  return { id, name, tags };
}

function source(
  id: string,
  presets: SoundSourcePresetSummary[],
  options: {
    name?: string;
    type?: string;
    tags?: string[];
    default_preset?: string;
    builtin?: boolean;
  } = {},
): SoundSourceSummary {
  return {
    id,
    name: options.name ?? id,
    version: "1.0.0",
    builtin: options.builtin ?? false,
    type: options.type ?? "sf2",
    license_name: "CC0 1.0",
    license_url: "",
    license_attribution: "",
    commercial_use: "unknown",
    tags: options.tags ?? [],
    default_preset: options.default_preset ?? "",
    import_group: "",
    presets,
  };
}

const brief = {
  scene: "",
  style: "",
  mood: "",
  bars: 8,
  loop: true,
  tempo: 96,
  instruments: "长笛、钢琴",
  description: "",
  timbres: "",
};

const emptyPreferences: AiCreatePreferences = {
  instruments: [],
  styles: [],
  moods: [],
  timbres: [],
};

function preferences(value: Partial<AiCreatePreferences>): AiCreatePreferences {
  return { ...emptyPreferences, ...value };
}

const BUILTIN_LINE =
  "- id=synth_8bit | name=Built-in 8-bit Synth | type=synth | tags=8-bit,chiptune,synth,retro,electronic | default=square_lead | presets=square_lead=Square Lead [tags: lead]; triangle_bass=Triangle Bass [tags: bass]; noise_perc=Noise Percussion [tags: percussion]";

describe("sourceCatalog", () => {
  it("builds the built-in source constant from the sound-source contract", () => {
    expect(BUILTIN_SOURCE.id).toBe("synth_8bit");
    expect(BUILTIN_SOURCE.name).toBe("Built-in 8-bit Synth");
    expect(BUILTIN_SOURCE.type).toBe("synth");
    expect(BUILTIN_SOURCE.tags).toEqual(["8-bit", "chiptune", "synth", "retro", "electronic"]);
    expect(BUILTIN_SOURCE.default_preset).toBe("square_lead");
    expect(BUILTIN_SOURCE.presets).toEqual([
      { id: "square_lead", name: "Square Lead", tags: ["lead"] },
      { id: "triangle_bass", name: "Triangle Bass", tags: ["bass"] },
      { id: "noise_perc", name: "Noise Percussion", tags: ["percussion"] },
    ]);
    expect(MAX_PRESETS_PER_SOURCE).toBe(16);
    expect(FALLBACK_EXTRA_PRESETS).toBe(4);
  });

  it("lists only the built-in source when nothing is selected", () => {
    const catalog = buildSourceCatalog(brief);
    expect(catalog.lines).toEqual([BUILTIN_LINE]);
    expect(catalog.hasSelectedSources).toBe(false);
  });

  it("formats one line per source and sorts selected sources by id before the built-in", () => {
    const sf2 = source(
      "sf2_gm_basic",
      [preset("flute", "Flute", ["melody"]), preset("piano", "Piano", ["keys"])],
      {
        name: "Example GM SoundFont",
        type: "sf2",
        tags: ["orchestral", "warm"],
        default_preset: "flute",
      },
    );
    const wav = source("wav_pack", [preset("default", "Pack")], {
      name: "Pack",
      type: "wav-folder",
      default_preset: "default",
    });
    const catalog = buildSourceCatalog(brief, [wav, sf2]);
    expect(catalog.hasSelectedSources).toBe(true);
    expect(catalog.lines).toEqual([
      "- id=sf2_gm_basic | name=Example GM SoundFont | type=sf2 | tags=orchestral,warm | default=flute | presets=flute=Flute [tags: melody]; piano=Piano [tags: keys]",
      "- id=wav_pack | name=Pack | type=wav-folder | tags=- | default=default | presets=default=Pack",
      BUILTIN_LINE,
    ]);
  });

  it("is deterministic regardless of selected input order", () => {
    const a = source("src_a", [preset("one", "One")], { default_preset: "one" });
    const b = source("src_b", [preset("two", "Two")], { default_preset: "two" });
    const first = buildSourceCatalog(brief, [b, a]);
    const second = buildSourceCatalog(brief, [a, b]);
    expect(first).toEqual(second);
    expect(buildSourceCatalog(brief, [a, b])).toEqual(second);
  });

  it("puts the default preset first and keeps only matched presets in match mode", () => {
    const src = source(
      "sf2_gm",
      [
        preset("z_default", "Default"),
        preset("flute", "Flute"),
        preset("piano", "Piano"),
        preset("brass", "Brass"),
      ],
      { default_preset: "z_default" },
    );
    const catalog = buildSourceCatalog({ ...brief, instruments: "flute, piano" }, [src]);
    expect(catalog.lines[0]).toBe(
      "- id=sf2_gm | name=sf2_gm | type=sf2 | tags=- | default=z_default | presets=z_default=Default; flute=Flute; piano=Piano",
    );
  });

  it("includes the default even when only another preset matches and counts it toward the limit", () => {
    const presets = [preset("z_default", "Default")];
    for (let index = 0; index < 20; index += 1) {
      const id = `hit_${String(index).padStart(2, "0")}`;
      presets.push(preset(id, id, ["piano"]));
    }
    const src = source("big", presets, { default_preset: "z_default" });
    const line = buildSourceCatalog({ ...brief, instruments: "piano" }, [src]).lines[0];
    const listed = line.split("presets=")[1].split("; ");
    expect(listed).toHaveLength(MAX_PRESETS_PER_SOURCE);
    expect(listed[0]).toBe("z_default=Default");
    expect(listed[1]).toBe("hit_00=hit_00 [tags: piano]");
    expect(listed[15]).toBe("hit_14=hit_14 [tags: piano]");
  });

  it("orders matched presets by score descending then id ascending", () => {
    const src = source(
      "scores",
      [
        preset("default", "Default"),
        preset("single", "Single", ["piano"]),
        preset("double", "Double", ["piano", "flute"]),
        preset("alpha", "Alpha", ["piano"]),
        preset("miss_a", "Miss A", ["jazz"]),
      ],
      { default_preset: "default" },
    );
    const line = buildSourceCatalog(
      { ...brief, instruments: "piano flute" },
      [src],
    ).lines[0];
    const listed = line.split("presets=")[1].split("; ").map((item) => item.split("=")[0]);
    expect(listed).toEqual(["default", "double", "alpha", "single"]);
  });

  it("falls back to default plus up to four other presets sorted by id when nothing matches", () => {
    const presets = [preset("z_default", "Default")];
    for (const id of ["p9", "p1", "p5", "p3", "p2", "p4"]) presets.push(preset(id, id));
    const src = source("nohit", presets, { default_preset: "z_default" });
    const line = buildSourceCatalog({ ...brief, instruments: "nothing-matches" }, [src]).lines[0];
    const listed = line.split("presets=")[1].split("; ");
    expect(listed).toEqual(["z_default=Default", "p1=p1", "p2=p2", "p3=p3", "p4=p4"]);

    const noDefault = source("nohit2", [preset("d"), preset("b"), preset("a"), preset("c"), preset("e")]);
    const lineNoDefault = buildSourceCatalog({ ...brief, instruments: "nothing" }, [noDefault])
      .lines[0];
    expect(lineNoDefault).toContain("default=- | presets=a=a; b=b; c=c; d=d");
  });

  it("does not score source-level tags, only preset keywords", () => {
    const src = source(
      "tagged",
      [preset("z_default"), preset("p1"), preset("p2"), preset("p3"), preset("p4")],
      { tags: ["piano"], default_preset: "z_default" },
    );
    const line = buildSourceCatalog({ ...brief, instruments: "piano" }, [src]).lines[0];
    const listed = line.split("presets=")[1].split("; ");
    expect(listed).toEqual(["z_default=z_default", "p1=p1", "p2=p2", "p3=p3", "p4=p4"]);
  });

  it("matches Chinese and English synonym groups", () => {
    const cases: [string, string][] = [
      ["钢琴", "piano"],
      ["piano", "钢琴"],
      ["长笛", "flute"],
      ["弦乐", "strings"],
      ["string", "弦乐"],
      ["弦乐器", "string"],
      ["吉他", "guitar"],
      ["贝斯", "bass"],
      ["低音", "bass"],
      ["鼓组", "drum"],
      ["打击乐", "percussion"],
      ["电子", "synth"],
      ["合成器", "electronic"],
      ["八位", "chiptune"],
      ["芯片", "8-bit"],
      ["管弦", "orchestral"],
      ["交响", "orchestral"],
      ["氛围", "ambient"],
      ["环境", "ambient"],
      ["爵士", "jazz"],
      ["铜管", "brass"],
      ["小号", "trumpet"],
      ["小提琴", "violin"],
      ["大提琴", "cello"],
    ];
    for (const [briefWord, presetId] of cases) {
      const src = source(
        "syn",
        [preset("zz_default"), preset("match", presetId)],
        { default_preset: "zz_default" },
      );
      const line = buildSourceCatalog(
        { ...brief, instruments: briefWord },
        [src],
      ).lines[0];
      expect(line, `${briefWord} -> ${presetId}`).toContain(
        `presets=zz_default=zz_default; match=${presetId}`,
      );
    }
  });

  it("matches keyword variants coming from preset id, name and tags", () => {
    const src = source(
      "keywords",
      [
        preset("zz_default"),
        preset("string_ensemble", "Ensemble"),
        preset("named", "Warm Flute Pad"),
        preset("tagged", "Tagged", ["brass"]),
      ],
      { default_preset: "zz_default" },
    );
    const line = buildSourceCatalog(
      { ...brief, instruments: "strings warm brass" },
      [src],
    ).lines[0];
    const listed = line.split("presets=")[1].split("; ");
    expect(listed).toEqual([
      "zz_default=zz_default",
      "named=Warm Flute Pad",
      "string_ensemble=Ensemble",
      "tagged=Tagged [tags: brass]",
    ]);
  });

  it("uses ASCII word boundaries and substring matching for non-ASCII keywords", () => {
    const makeLine = (instruments: string) => {
      const src = source(
        "boundary",
        [
          preset("zz_default"),
          preset("p", "P", ["piano", "8-bit"]),
          preset("a1"),
          preset("a2"),
          preset("a3"),
          preset("a4"),
          preset("a5"),
        ],
        { default_preset: "zz_default" },
      );
      return buildSourceCatalog({ ...brief, instruments }, [src]).lines[0];
    };
    expect(makeLine("pianoforte")).not.toContain("p=P");
    expect(makeLine("pianos")).not.toContain("p=P");
    expect(makeLine("piano")).toContain("p=P");
    expect(makeLine("piano, warm")).toContain("p=P");
    expect(makeLine("8bit")).not.toContain("p=P");
    expect(makeLine("8-bit")).toContain("p=P");
    expect(makeLine("钢琴独奏")).toContain("p=P");
    expect(makeLine("长笛")).not.toContain("p=P");
  });

  it("matches regex metacharacters literally with ASCII word boundaries", () => {
    const cases: [string, string[], string[]][] = [
      ["c++", ["c++", "c++ synth"], ["c++x", "xc++"]],
      ["a.b", ["a.b", "a.b pad"], ["a.bc", "xa.b"]],
      ["[x]", ["[x]", "pad [x]"], ["[x]y", "a[x]"]],
      ["foo/bar", ["foo/bar", "use foo/bar now"], ["foo/barb", "afoo/bar"]],
    ];
    for (const [tag, positives, negatives] of cases) {
      const makeLine = (instruments: string) => {
        const src = source(
          "meta",
          [
            preset("zz_default"),
            preset("p", "P", [tag]),
            preset("a1"),
            preset("a2"),
            preset("a3"),
            preset("a4"),
            preset("a5"),
          ],
          { default_preset: "zz_default" },
        );
        return buildSourceCatalog({ ...brief, instruments }, [src]).lines[0];
      };
      for (const positive of positives) {
        expect(makeLine(positive), `${tag} should match ${positive}`).toContain("p=P");
      }
      for (const negative of negatives) {
        expect(makeLine(negative), `${tag} should not match ${negative}`).not.toContain("p=P");
      }
    }
  });

  it("counts a keyword once even when the brief has several synonyms", () => {
    const src = source(
      "synonyms",
      [
        preset("zz_default"),
        preset("z_piano", "Z Piano", ["piano"]),
        preset("a_flute", "A Flute", ["flute"]),
      ],
      { default_preset: "zz_default" },
    );
    const line = buildSourceCatalog(
      { ...brief, instruments: "piano 钢琴 flute 长笛" },
      [src],
    ).lines[0];
    expect(line).toContain(
      "presets=zz_default=zz_default; a_flute=A Flute [tags: flute]; z_piano=Z Piano [tags: piano]",
    );
  });

  it("caps matched presets at 16 when there is no default preset", () => {
    const presets: SoundSourcePresetSummary[] = [];
    for (let index = 0; index < 20; index += 1) {
      const id = `hit_${String(index).padStart(2, "0")}`;
      presets.push(preset(id, id, ["piano"]));
    }
    const line = buildSourceCatalog({ ...brief, instruments: "piano" }, [
      source("no_default", presets),
    ]).lines[0];
    const listed = line.split("presets=")[1].split("; ");
    expect(line).toContain("default=-");
    expect(listed).toHaveLength(MAX_PRESETS_PER_SOURCE);
    expect(listed[0]).toBe("hit_00=hit_00 [tags: piano]");
    expect(listed[15]).toBe("hit_15=hit_15 [tags: piano]");
  });

  it("shows default=- when default_preset is missing from presets", () => {
    const src = source(
      "missing_default",
      [preset("zz"), preset("flute", "Flute"), preset("piano", "Piano")],
      { default_preset: "does_not_exist" },
    );
    const matched = buildSourceCatalog({ ...brief, instruments: "flute" }, [src]).lines[0];
    expect(matched).toBe(
      "- id=missing_default | name=missing_default | type=sf2 | tags=- | default=- | presets=flute=Flute",
    );
    const unmatched = buildSourceCatalog({ ...brief, instruments: "nothing" }, [src]).lines[0];
    expect(unmatched).toBe(
      "- id=missing_default | name=missing_default | type=sf2 | tags=- | default=- | presets=flute=Flute; piano=Piano; zz=zz",
    );
  });

  it("matches uppercase brief text and tags case-insensitively", () => {
    const src = source(
      "case",
      [
        preset("zz_default"),
        preset("tagged", "Tagged", ["PIANO"]),
        preset("named", "WARM Pad"),
      ],
      { default_preset: "zz_default" },
    );
    const line = buildSourceCatalog(
      { ...brief, instruments: "PIANO, Warm" },
      [src],
    ).lines[0];
    expect(line).toContain("presets=zz_default=zz_default; named=WARM Pad; tagged=Tagged");
  });

  it("splits preset ids on hyphen and dot into keywords", () => {
    const src = source(
      "split",
      [preset("zz_default"), preset("grand-piano", "Grand"), preset("soft.pad", "Soft")],
      { default_preset: "zz_default" },
    );
    const line = buildSourceCatalog(
      { ...brief, instruments: "piano pad" },
      [src],
    ).lines[0];
    expect(line).toContain(
      "presets=zz_default=zz_default; grand-piano=Grand; soft.pad=Soft",
    );
  });

  it("deduplicates selected sources by id and keeps them sorted", () => {
    const first = source("dup", [preset("a", "A")], { default_preset: "a", name: "First" });
    const second = source("dup", [preset("b", "B")], { default_preset: "b", name: "Second" });
    const alpha = source("alpha", [preset("c", "C")], { default_preset: "c" });
    const orderA = buildSourceCatalog(brief, [first, second, alpha]);
    const orderB = buildSourceCatalog(brief, [second, first, alpha]);
    expect(orderA.lines).toHaveLength(3);
    expect(orderB.lines).toHaveLength(3);
    expect(orderA.lines.map((line) => line.split(" | ")[0])).toEqual([
      "- id=alpha",
      "- id=dup",
      "- id=synth_8bit",
    ]);
    expect(orderB.lines.map((line) => line.split(" | ")[0])).toEqual([
      "- id=alpha",
      "- id=dup",
      "- id=synth_8bit",
    ]);
    expect(orderA.lines[1]).toContain("name=First");
    expect(orderB.lines[1]).toContain("name=Second");
  });

  it("stays within about 4 KB for maximum-length manifest fields", () => {
    const longId = `src_${"x".repeat(60)}`;
    const longTags = Array.from({ length: 10 }, (_, index) => `tag${index}_${"t".repeat(35)}`);
    const presets = Array.from({ length: 16 }, (_, index) => {
      const id = `p${String(index).padStart(2, "0")}_${"p".repeat(64)}`.slice(0, 64);
      return preset(id, "P".repeat(120), ["piano"]);
    });
    const src = source(longId, presets, {
      name: "N".repeat(120),
      type: "wav-folder",
      tags: longTags,
      default_preset: presets[0].id,
    });
    const line = buildSourceCatalog({ ...brief, instruments: "piano" }, [src]).lines[0];
    expect(line).toContain(`id=${longId}`);
    expect(line.split("presets=")[1].split("; ")).toHaveLength(MAX_PRESETS_PER_SOURCE);
    expect(line.length).toBeLessThanOrEqual(4 * 1024);
  });

  it("lists an empty-preset source without crashing", () => {
    const src = source("empty", [], { default_preset: "missing" });
    const line = buildSourceCatalog(brief, [src]).lines[0];
    expect(line).toBe(
      "- id=empty | name=empty | type=sf2 | tags=- | default=- | presets=-",
    );
  });

  it("survives malformed runtime summaries", () => {
    const broken = {
      id: "broken",
      presets: [null, { id: 3, name: "N", tags: "piano" }, { id: "p", name: "P" }],
      tags: "warm",
      default_preset: 5,
    } as unknown as SoundSourceSummary;
    const line = buildSourceCatalog(brief, [broken]).lines[0];
    expect(line).toBe(
      "- id=broken | name= | type= | tags=- | default=- | presets==N; p=P",
    );
  });

  it("ignores selected built-in sources and always appends the three built-in presets last", () => {
    const selectedBuiltin = source("synth_8bit", [preset("hacked")], {
      builtin: true,
      default_preset: "hacked",
    });
    const external = source("a_ext", [preset("p")], { default_preset: "p" });
    const catalog = buildSourceCatalog(brief, [selectedBuiltin, external]);
    expect(catalog.hasSelectedSources).toBe(true);
    expect(catalog.lines).toHaveLength(2);
    expect(catalog.lines[1]).toBe(BUILTIN_LINE);
    expect(catalog.lines[1]).toContain(
      "presets=square_lead=Square Lead [tags: lead]; triangle_bass=Triangle Bass [tags: bass]; noise_perc=Noise Percussion [tags: percussion]",
    );
    expect(catalog.lines[1]).not.toContain("hacked");
  });

  it("filters selectable sources and prunes selected ids", () => {
    const good = source("good", [preset("p")]);
    const builtin = source("synth_8bit", [preset("p")], { builtin: true });
    const other = source("other", [preset("p")]);
    expect(selectableSoundSources([other, builtin, good, good])).toEqual([good, other]);
    expect(retainSelectedSourceIds(["good", "gone", "synth_8bit", "good"], [good, other])).toEqual([
      "good",
    ]);
  });

  it("produces a filtered shortlist in the prompt without touching unselected sources", () => {
    const sf2 = source(
      "sf2_gm",
      [preset("flute", "Flute"), preset("piano", "Piano"), preset("bass", "Bass")],
      { default_preset: "flute" },
    );
    const output = buildPrompt(
      {
        ...brief,
        bars: 8,
        loop: true,
        tempo: 96,
        scene: "village",
        style: "orchestral",
        mood: "gentle",
      },
      [sf2],
    );
    expect(output).toContain("- id=sf2_gm | name=sf2_gm | type=sf2 | tags=- | default=flute | presets=flute=Flute; piano=Piano");
    expect(output).not.toContain("bass=Bass");
    expect(output).toContain(BUILTIN_LINE);
    expect(output).toContain("filtered shortlist");
    expect(output).toContain("only the listed (source_id, preset) pairs");
    expect(output).toContain("never invent");
  });

  it("automatically selects matches from either instrument preference input", () => {
    const flute = source("flute_source", [preset("flute", "Flute")]);
    const byGroup = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      { preferences: preferences({ instruments: ["flute"] }), availableSources: [flute] },
    );
    const byBrief = buildSourceCatalog(
      { ...brief, instruments: "Flute" },
      [],
      { preferences: emptyPreferences, availableSources: [flute] },
    );
    expect(byGroup.selectionMode).toBe("automatic");
    expect(byBrief.selectionMode).toBe("automatic");
    expect(byGroup.lines[0]).toContain("id=flute_source");
    expect(byBrief.lines[0]).toContain("id=flute_source");
  });

  it("does not run auto matching for non-instrument brief fields or preference groups", () => {
    const piano = source("piano_source", [preset("piano", "Piano")]);
    const nonInstrumentInputs = [
      { style: "piano" },
      { mood: "piano" },
      { scene: "piano" },
      { description: "piano" },
      { preferences: preferences({ styles: ["jrpg"] }) },
      { preferences: preferences({ moods: ["calm"] }) },
      { preferences: preferences({ timbres: ["warm"] }) },
    ];
    for (const input of nonInstrumentInputs) {
      const catalog = buildSourceCatalog(
        { ...brief, instruments: "", ...input },
        [],
        { preferences: input.preferences ?? emptyPreferences, availableSources: [piano] },
      );
      expect(catalog.selectionMode).toBe("builtin-only");
      expect(catalog.lines).toEqual([BUILTIN_LINE]);
    }

    const ignoredMetadata = {
      ...source("neutral_source", [preset("generic", "Generic")], {
        name: "Neutral Source",
        type: "piano",
        default_preset: "piano",
      }),
      description: "piano",
      path: "piano",
      presets: [{ id: "generic", name: "Generic", tags: [], program: 73, bank: 1 }],
    } as unknown as SoundSourceSummary;
    const ignoredCatalog = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      {
        preferences: preferences({ instruments: ["piano"] }),
        availableSources: [ignoredMetadata],
      },
    );
    expect(ignoredCatalog.selectionMode).toBe("builtin-only");
  });

  it("uses Styles, Moods and Timbres to match presets without triggering auto sources", () => {
    const emptyBrief = { ...brief, scene: "", style: "", mood: "", instruments: "", description: "" };
    const cases = [
      { group: "styles", id: "orchestral", keyword: "orchestral" },
      { group: "moods", id: "calm", keyword: "calm" },
      { group: "timbres", id: "warm", keyword: "warm" },
    ] as const;

    for (const { group, id, keyword } of cases) {
      const fallbackPresets = Array.from({ length: 5 }, (_, index) =>
        preset(`fallback_${index}`, `Fallback ${index}`),
      );
      const target = preset("zz_target", "Target preset", [keyword]);
      const available = source(
        `source_${id}`,
        [preset("default", "Default"), ...fallbackPresets, target],
        { name: "Neutral source", default_preset: "default" },
      );
      const noPreferenceCatalog = buildSourceCatalog(emptyBrief, [available], {
        preferences: emptyPreferences,
        availableSources: [available],
      });
      expect(noPreferenceCatalog.lines[0]).toContain(
        "presets=default=Default; fallback_0=Fallback 0; fallback_1=Fallback 1; fallback_2=Fallback 2; fallback_3=Fallback 3",
      );
      expect(noPreferenceCatalog.lines[0]).not.toContain("zz_target=Target preset");

      const selectedPreference = preferences({ [group]: [id] });
      const manualCatalog = buildSourceCatalog(emptyBrief, [available], {
        preferences: selectedPreference,
        availableSources: [available],
      });
      expect(manualCatalog.lines[0]).toContain("presets=default=Default; zz_target=Target preset");

      const promptWithoutPreference = buildPrompt(emptyBrief, [available], {
        preferences: emptyPreferences,
        availableSources: [available],
      });
      const promptWithPreference = buildPrompt(emptyBrief, [available], {
        preferences: selectedPreference,
        availableSources: [available],
      });
      expect(promptWithoutPreference).not.toContain("zz_target=Target preset");
      expect(promptWithPreference).toContain("zz_target=Target preset");

      const automaticCatalog = buildSourceCatalog(emptyBrief, [], {
        preferences: selectedPreference,
        availableSources: [available],
      });
      expect(automaticCatalog.selectionMode).toBe("builtin-only");
      expect(automaticCatalog.lines).toEqual([BUILTIN_LINE]);
    }
  });

  it("manual selections suppress all automatic candidates and have no source-count cap", () => {
    const manual = Array.from({ length: 4 }, (_, index) =>
      source(`manual_${index}`, [preset("generic", "Generic")]),
    );
    const automatic = source("piano_auto", [preset("piano", "Piano")]);
    const catalog = buildSourceCatalog(
      { ...brief, instruments: "piano" },
      manual,
      { preferences: preferences({ instruments: ["piano"] }), availableSources: [automatic] },
    );
    expect(catalog.selectionMode).toBe("manual");
    expect(catalog.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual([
      "manual_0",
      "manual_1",
      "manual_2",
      "manual_3",
      "synth_8bit",
    ]);
    expect(catalog.lines.join("\n")).not.toContain("piano_auto");
  });

  it("matches empty-tag import summaries using preset names and ids", () => {
    const imports = [
      source("sf2_flute", [preset("flute", "Flute")], { tags: [], type: "sf2" }),
      source("sf2_grand", [preset("grand_piano", "Grand Piano")], { tags: [], type: "sf2" }),
      source("sf2_real", [preset("GrandPiano", "Grand Piano")], { tags: [], type: "sf2" }),
      source("sfz_real", [preset("Flute", "Flute")], { tags: [], type: "sfz" }),
      source("Flute", [preset("default", "Flute")], {
        name: "Flute",
        tags: [],
        type: "wav-folder",
        default_preset: "default",
      }),
    ];
    const byFlute = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      { preferences: preferences({ instruments: ["flute"] }), availableSources: imports },
    );
    const byPiano = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      { preferences: preferences({ instruments: ["piano"] }), availableSources: imports },
    );
    expect(byFlute.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual([
      "Flute",
      "sf2_flute",
      "sfz_real",
      "synth_8bit",
    ]);
    expect(byPiano.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual([
      "sf2_grand",
      "sf2_real",
      "synth_8bit",
    ]);
  });

  it("matches harp synonyms and deduplicates repeated concepts across a source", () => {
    const harp = source("harp_source", [preset("harp", "Harp")]);
    for (const label of ["harp", "竖琴", "豎琴"]) {
      const catalog = buildSourceCatalog(
        { ...brief, instruments: label },
        [],
        { preferences: emptyPreferences, availableSources: [harp] },
      );
      expect(catalog.lines[0]).toContain("id=harp_source");
    }

    const duplicate = source(
      "a_duplicate",
      [preset("flute", "Flute", ["长笛"]), preset("solo_flute", "Solo Flute", ["flute"])],
      { name: "Neutral Library A", tags: ["flute", "长笛"] },
    );
    const combined = source("z_multi", [preset("flute_piano", "Neutral Combo")], {
      name: "Neutral Library B",
    });
    const ranked = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      {
        preferences: preferences({ instruments: ["flute", "piano"] }),
        availableSources: [duplicate, combined],
      },
    );
    expect(ranked.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual([
      "z_multi",
      "a_duplicate",
      "synth_8bit",
    ]);
  });

  it("scores source-level id/name/tags and sorts ties by ASCII id, independent of input order", () => {
    const sourceOnly = source("a_piano_library", [preset("generic", "Generic")], {
      name: "Neutral Library",
    });
    const tieZ = source("z_flute_library", [preset("generic", "Generic")]);
    const tieB = source("b_flute_library", [preset("generic", "Generic")]);
    const first = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      {
        preferences: preferences({ instruments: ["piano", "flute"] }),
        availableSources: [tieZ, sourceOnly, tieB],
      },
    );
    const reversed = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      {
        preferences: preferences({ instruments: ["piano", "flute"] }),
        availableSources: [tieB, tieZ, sourceOnly],
      },
    );
    expect(first.lines).toEqual(reversed.lines);
    expect(first.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual([
      "a_piano_library",
      "b_flute_library",
      "z_flute_library",
      "synth_8bit",
    ]);
  });

  it("matches source-level name and tags independently of preset metadata", () => {
    const sourceName = source("name_only", [preset("generic", "Generic")], {
      name: "Piano Collection",
    });
    const sourceTag = source("tag_only", [preset("generic", "Generic")], {
      tags: ["piano"],
    });
    for (const candidate of [sourceName, sourceTag]) {
      const catalog = buildSourceCatalog(
        { ...brief, instruments: "" },
        [],
        {
          preferences: preferences({ instruments: ["piano"] }),
          availableSources: [candidate],
        },
      );
      expect(catalog.selectionMode).toBe("automatic");
      expect(catalog.lines[0]).toContain(`id=${candidate.id}`);
    }
  });

  it("caps automatic candidates at three by score then source id", () => {
    const candidates = [
      source("d_piano", [preset("piano", "Piano")]),
      source("c_flute", [preset("flute", "Flute")]),
      source("b_piano", [preset("piano", "Piano")]),
      source("a_both", [preset("Flute_Piano", "Flute Piano")]),
    ];
    const catalog = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      {
        preferences: preferences({ instruments: ["flute", "piano"] }),
        availableSources: candidates,
      },
    );
    expect(MAX_AUTO_SOURCES).toBe(3);
    expect(catalog.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual([
      "a_both",
      "b_piano",
      "c_flute",
      "synth_8bit",
    ]);
  });

  it("uses builtin only for absent query, no usable summaries, and zero matches", () => {
    const piano = source("piano_source", [preset("piano", "Piano")]);
    const noQuery = buildSourceCatalog({ ...brief, instruments: "" }, [], {
      preferences: emptyPreferences,
      availableSources: [piano],
    });
    const noSources = buildSourceCatalog({ ...brief, instruments: "piano" }, [], {
      preferences: emptyPreferences,
      availableSources: [],
    });
    const noPresets = buildSourceCatalog({ ...brief, instruments: "piano" }, [], {
      preferences: emptyPreferences,
      availableSources: [source("empty", [])],
    });
    const noMatch = buildSourceCatalog({ ...brief, instruments: "harp" }, [], {
      preferences: emptyPreferences,
      availableSources: [piano],
    });
    expect(noQuery.fallbackReason).toBe("no-instrument-preference");
    expect(noSources.fallbackReason).toBe("no-local-sources");
    expect(noPresets.fallbackReason).toBe("no-usable-presets");
    expect(noMatch.fallbackReason).toBe("no-keyword-match");
    for (const catalog of [noQuery, noSources, noPresets, noMatch]) {
      expect(catalog.selectionMode).toBe("builtin-only");
      expect(catalog.lines).toEqual([BUILTIN_LINE]);
    }
  });

  it("does not filter automatic candidates by license or leak unselected metadata", () => {
    const selected = source("unknown_license_piano", [preset("piano", "Piano")], {
      tags: ["private-source-tag"],
    });
    const notAllowed = {
      ...source("not_allowed_piano", [preset("piano_alt", "Piano")]),
      commercial_use: "not_allowed",
    };
    const unselected = source("secret_unselected_source", [preset("secret_preset", "Secret Flute")], {
      tags: ["secret-tag"],
    });
    const output = buildPrompt(
      { ...brief, instruments: "" },
      [],
      {
        preferences: preferences({ instruments: ["piano"] }),
        availableSources: [selected, notAllowed, unselected],
      },
    );
    expect(output).toContain("unknown_license_piano");
    expect(output).toContain("not_allowed_piano");
    expect(output).toContain("private-source-tag");
    expect(output).not.toContain("secret_unselected_source");
    expect(output).not.toContain("secret_preset");
    expect(output).not.toContain("secret-tag");
  });

  it("is deterministic when preset, tag and summary fields are reordered", () => {
    const first = source(
      "candidate",
      [preset("b_flute", "Flute", ["strings", "piano"]), preset("a_piano", "Piano", ["flute"])],
      { name: "Piano Strings", tags: ["flute", "piano"] },
    );
    const reordered = {
      presets: [
        { tags: ["flute"], name: "Piano", id: "a_piano" },
        { tags: ["piano", "strings"], name: "Flute", id: "b_flute" },
      ],
      tags: ["piano", "flute"],
      type: "sf2",
      id: "candidate",
      name: "Piano Strings",
    } as SoundSourceSummary;
    const preferencesForMatch = preferences({ instruments: ["piano", "flute"] });
    const before = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      { preferences: preferencesForMatch, availableSources: [first] },
    );
    const after = buildSourceCatalog(
      { ...brief, instruments: "" },
      [],
      { preferences: preferencesForMatch, availableSources: [reordered] },
    );
    expect(before.lines.map((line) => line.match(/id=([^ ]+)/)?.[1])).toEqual(
      after.lines.map((line) => line.match(/id=([^ ]+)/)?.[1]),
    );
    expect(before.lines[0].split("presets=")[1]).toBe(
      "a_piano=Piano [tags: flute]; b_flute=Flute [tags: strings,piano]",
    );
    expect(after.lines[0].split("presets=")[1]).toBe(
      "a_piano=Piano [tags: flute]; b_flute=Flute [tags: piano,strings]",
    );
  });

  it("lists every usable non-built-in source and all presets in allSources mode", () => {
    const reversePresets = Array.from({ length: 24 }, (_, index) => {
      const id = `p${String(23 - index).padStart(2, "0")}`;
      return preset(id, `Preset ${id}`, index % 2 === 0 ? ["lead", "warm"] : []);
    });
    const alpha = source(
      "alpha",
      [preset("z_last", "Z Last", ["ambient"]), preset("a_first", "A First")],
      { name: "Alpha Library", tags: ["strings", "warm"], default_preset: "missing" },
    );
    const many = source("many", reversePresets, { default_preset: "p10" });
    const beta = source("beta", [preset("b", "B", ["bass"])], { default_preset: "b" });
    const gamma = source("gamma", [preset("g", "G", ["melody"])], { default_preset: "g" });
    const delta = source("delta", [preset("d", "D")], { default_preset: "d" });
    const manualOnly = source("manual_only", [preset("m", "Manual")], { default_preset: "m" });
    const catalog = buildSourceCatalog(
      { ...brief, instruments: "nothing-matches" },
      [manualOnly, beta],
      {
        allSources: true,
        availableSources: [gamma, many, delta, alpha, beta],
        preferences: preferences({
          instruments: ["piano"],
          styles: ["orchestral"],
          moods: ["calm"],
          timbres: ["dark"],
        }),
      },
    );

    expect(catalog.selectionMode).toBe("all");
    expect(catalog.hasSelectedSources).toBe(true);
    expect(catalog.fallbackReason).toBeUndefined();
    expect(catalog.lines.map((line) => line.match(/^- id=([^ ]+)/)?.[1])).toEqual([
      "alpha",
      "beta",
      "delta",
      "gamma",
      "many",
      "synth_8bit",
    ]);
    expect(catalog.lines.filter((line) => line.includes("id=synth_8bit"))).toHaveLength(1);
    expect(catalog.lines[catalog.lines.length - 1]).toBe(BUILTIN_LINE);
    expect(catalog.lines[0]).toBe(
      "- id=alpha | name=Alpha Library | type=sf2 | tags=strings,warm | default=- | presets=z_last=Z Last [tags: ambient]; a_first=A First",
    );
    expect(catalog.lines[4]).toContain("default=p10 | presets=p23=Preset p23 [tags: lead,warm]; ");
    const manyPresets = catalog.lines[4].split("presets=")[1].split("; ");
    expect(manyPresets).toHaveLength(24);
    expect(manyPresets[0]).toBe("p23=Preset p23 [tags: lead,warm]");
    expect(manyPresets[23]).toBe("p00=Preset p00");
    expect(catalog.lines.join("\n")).not.toContain("manual_only");
  });

  it("deduplicates and sorts full catalog sources and ignores built-in or empty sources", () => {
    const first = source("dup", [preset("first", "First")], { name: "First" });
    const second = source("dup", [preset("second", "Second")], { name: "Second" });
    const a = source("a_src", [preset("a", "A")]);
    const upper = source("B_src", [preset("b", "B")]);
    const fakeBuiltin = source("synth_8bit", [preset("fake", "Fake")], { builtin: false });
    const realBuiltin = source("other_builtin", [preset("x", "X")], { builtin: true });
    const empty = source("empty", []);
    const catalog = buildSourceCatalog(brief, [], {
      allSources: true,
      availableSources: [upper, first, fakeBuiltin, realBuiltin, empty, a, second],
    });

    expect(catalog.lines.map((line) => line.match(/^- id=([^ ]+)/)?.[1])).toEqual([
      "B_src",
      "a_src",
      "dup",
      "synth_8bit",
    ]);
    expect(catalog.lines[2]).toContain("name=First");
    expect(catalog.lines.join("\n")).not.toContain("Second");
    expect(catalog.lines.join("\n")).not.toContain("other_builtin");
    expect(catalog.lines.join("\n")).not.toContain("Fake");
    expect(catalog.lines.join("\n")).not.toContain("id=empty");
  });

  it("falls back to builtin-only without an empty full catalog when no usable source exists", () => {
    const manual = source("manual", [preset("m", "Manual")]);
    const noPresets = source("empty", []);
    const builtin = source("synth_8bit", [preset("fake", "Fake")], { builtin: true });

    const empty = buildSourceCatalog(brief, [manual], {
      allSources: true,
      availableSources: [],
    });
    expect(empty.selectionMode).toBe("builtin-only");
    expect(empty.hasSelectedSources).toBe(false);
    expect(empty.fallbackReason).toBe("no-local-sources");
    expect(empty.lines).toEqual([BUILTIN_LINE]);

    const onlyBuiltin = buildSourceCatalog(brief, [manual], {
      allSources: true,
      availableSources: [builtin],
    });
    expect(onlyBuiltin.selectionMode).toBe("builtin-only");
    expect(onlyBuiltin.hasSelectedSources).toBe(false);
    expect(onlyBuiltin.fallbackReason).toBe("no-local-sources");
    expect(onlyBuiltin.lines).toEqual([BUILTIN_LINE]);

    const noUsablePresets = buildSourceCatalog(brief, [manual], {
      allSources: true,
      availableSources: [builtin, noPresets],
    });
    expect(noUsablePresets.selectionMode).toBe("builtin-only");
    expect(noUsablePresets.hasSelectedSources).toBe(false);
    expect(noUsablePresets.fallbackReason).toBe("no-usable-presets");
    expect(noUsablePresets.lines).toEqual([BUILTIN_LINE]);
    expect(noUsablePresets.lines.join("\n")).not.toContain("manual");
  });

  it("pins the catalog match field order and keeps timbres robust and out of auto source selection", () => {
    expect([...BRIEF_MATCH_FIELDS]).toEqual([
      "scene",
      "style",
      "mood",
      "instruments",
      "timbres",
      "description",
    ]);

    // brief.timbres and Timbres preferences filter shortlisted presets only.
    const src = source(
      "warm_lib",
      [preset("zz_default"), preset("target", "Target", ["warm"]), preset("a1"), preset("a2"), preset("a3"), preset("a4")],
      { default_preset: "zz_default" },
    );
    const emptyBrief = { ...brief, instruments: "" };
    const byBriefTimbres = buildSourceCatalog({ ...emptyBrief, timbres: "warm" }, [src]);
    expect(byBriefTimbres.lines[0]).toContain("zz_default=zz_default; target=Target [tags: warm]");
    const byGroupTimbres = buildSourceCatalog(emptyBrief, [src], {
      preferences: preferences({ timbres: ["warm"] }),
    });
    expect(byGroupTimbres.lines[0]).toContain("zz_default=zz_default; target=Target [tags: warm]");

    // Neither brief.timbres nor Timbres preferences trigger or affect auto source selection.
    for (const input of [
      { brief: { ...emptyBrief, timbres: "warm" }, prefs: emptyPreferences },
      { brief: emptyBrief, prefs: preferences({ timbres: ["warm"] }) },
    ]) {
      const catalog = buildSourceCatalog(input.brief, [], {
        preferences: input.prefs,
        availableSources: [src],
      });
      expect(catalog.selectionMode).toBe("builtin-only");
      expect(catalog.lines).toEqual([BUILTIN_LINE]);
    }
    const autoSrc = source("piano_lib", [preset("piano", "Piano", ["warm"])]);
    const plainAuto = buildSourceCatalog({ ...emptyBrief, instruments: "piano" }, [], {
      preferences: emptyPreferences,
      availableSources: [autoSrc],
    });
    const timbreAuto = buildSourceCatalog(
      { ...emptyBrief, instruments: "piano", timbres: "warm, airy" },
      [],
      { preferences: preferences({ timbres: ["warm", "airy"] }), availableSources: [autoSrc] },
    );
    expect(plainAuto.selectionMode).toBe("automatic");
    expect(timbreAuto).toEqual(plainAuto);

    // Missing, non-string and empty values are treated as empty and never throw.
    const malformed = [
      { ...emptyBrief, timbres: undefined },
      { ...emptyBrief, timbres: 42 },
      { ...emptyBrief, timbres: null },
    ] as unknown as Parameters<typeof buildSourceCatalog>[0][];
    for (const input of malformed) {
      expect(buildSourceCatalog(input, [src]).lines[0]).toContain("zz_default=zz_default");
    }
  });

  it("formats preset tags in both shortlist and all sources modes", () => {
    const src = source("tagged", [preset("a", "A", ["Warm", "lead"]), preset("b", "B")], {
      default_preset: "a",
      tags: ["orchestral"],
    });
    for (const allSources of [false, true]) {
      const catalog = buildSourceCatalog(brief, allSources ? [] : [src], {
        allSources,
        availableSources: [src],
      });
      expect(catalog.lines[0]).toBe(
        "- id=tagged | name=tagged | type=sf2 | tags=orchestral | default=a | presets=a=A [tags: Warm,lead]; b=B",
      );
    }
  });
});

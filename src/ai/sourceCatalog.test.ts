import { describe, expect, it } from "vitest";

import type { SoundSourcePresetSummary, SoundSourceSummary } from "../tauri";
import { buildPrompt } from "./prompt";
import {
  BUILTIN_SOURCE,
  FALLBACK_EXTRA_PRESETS,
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
    presets,
  };
}

const brief = {
  scene: "",
  style: "",
  mood: "",
  instruments: "长笛、钢琴",
  description: "",
};

const BUILTIN_LINE =
  "- id=synth_8bit | name=Built-in 8-bit Synth | type=synth | tags=8-bit,chiptune,synth,retro,electronic | default=square_lead | presets=square_lead=Square Lead; triangle_bass=Triangle Bass; noise_perc=Noise Percussion";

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
      "- id=sf2_gm_basic | name=Example GM SoundFont | type=sf2 | tags=orchestral,warm | default=flute | presets=flute=Flute; piano=Piano",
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
    expect(listed[1]).toBe("hit_00=hit_00");
    expect(listed[15]).toBe("hit_14=hit_14");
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
      "tagged=Tagged",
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
      "presets=zz_default=zz_default; a_flute=A Flute; z_piano=Z Piano",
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
    expect(listed[0]).toBe("hit_00=hit_00");
    expect(listed[15]).toBe("hit_15=hit_15");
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
      "presets=square_lead=Square Lead; triangle_bass=Triangle Bass; noise_perc=Noise Percussion",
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
});

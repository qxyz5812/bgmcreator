import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject, type ProjectView } from "../project";
import type { SoundSourceSummary } from "../tauri";
import {
  buildCreditsManifest,
  creditsFileName,
  type CreditsSource,
} from "./credits";

const demoProject = parseProject(JSON.stringify(demo)).project;
if (!demoProject) throw new Error("demo fixture must parse");

function summary(
  id: string,
  overrides: Partial<SoundSourceSummary> = {},
): SoundSourceSummary {
  return {
    id,
    name: id,
    version: "1.0.0",
    builtin: false,
    type: "sf2",
    license_name: "CC0 1.0",
    license_url: "",
    license_attribution: "",
    commercial_use: "allowed",
    tags: [],
    default_preset: "",
    import_group: "",
    presets: [],
    ...overrides,
  };
}

const projectWithSources = (
  entries: Array<{ id: string; sourceId: string }>,
): ProjectView => {
  const [track] = demoProject.tracks;
  return {
    ...demoProject,
    tracks: entries.map((entry) => ({
      ...track,
      id: entry.id,
      instrument_ref: { source_id: entry.sourceId, preset: "default" },
    })),
  };
};

function expectNoNullOrUndefined(value: unknown): void {
  expect(value).not.toBeNull();
  expect(value).not.toBeUndefined();
  if (Array.isArray(value)) {
    for (const item of value) expectNoNullOrUndefined(item);
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      expect(key.length).toBeGreaterThan(0);
      expectNoNullOrUndefined(entry);
    }
  }
}

describe("creditsFileName", () => {
  it("uses the project id", () => {
    expect(creditsFileName(demoProject)).toBe("prj_demo_001.credits.json");
  });

  it("falls back to project for an empty id", () => {
    expect(creditsFileName({ ...demoProject, id: "" })).toBe("project.credits.json");
  });
});

describe("buildCreditsManifest", () => {
  it("writes the built-in fallback for the all-synth demo", () => {
    const credits = buildCreditsManifest(demoProject, {
      createdAt: "2026-12-22T12:00:00.000Z",
    });

    expect(credits).toEqual({
      format: "bgm-tools-credits",
      format_version: "1.0",
      project_id: "prj_demo_001",
      project_schema_version: "1.0",
      title: "Village Theme (demo)",
      created_at: "2026-12-22T12:00:00.000Z",
      sources: [
        {
          source_id: "synth_8bit",
          name: "Built-in 8-bit Synth",
          version: "0.1.0",
          license_name: "Project license (TBD)",
          license_url: "",
          license_attribution: "",
          commercial_use: "allowed",
          track_ids: ["t_lead", "t_pad", "t_bass"],
        },
      ],
    });
  });

  it("dedupes sources, sorts by id and keeps track_ids in project order", () => {
    const project = projectWithSources([
      { id: "t_pad", sourceId: "zeta_src" },
      { id: "t_lead", sourceId: "synth_8bit" },
      { id: "t_bass", sourceId: "alpha_src" },
      { id: "t_sec", sourceId: "zeta_src" },
      { id: "t_lead", sourceId: "zeta_src" }, // duplicate track id is kept verbatim
    ]);
    const credits = buildCreditsManifest(project, {
      createdAt: "2026-12-22T12:00:00.000Z",
    });

    expect(credits.sources.map((source) => source.source_id)).toEqual([
      "alpha_src",
      "synth_8bit",
      "zeta_src",
    ]);
    expect(credits.sources[2].track_ids).toEqual(["t_pad", "t_sec", "t_lead"]);
  });

  it("overrides fallbacks with source summaries field by field", () => {
    const project = projectWithSources([
      { id: "t_pad", sourceId: "sf2_pad" },
      { id: "t_bass", sourceId: "missing_src" },
      { id: "t_lead", sourceId: "synth_8bit" },
      { id: "t_sec", sourceId: "sf2_pad" },
    ]);
    const credits = buildCreditsManifest(project, {
      createdAt: "2026-12-22T12:00:00.000Z",
      sources: [
        summary("sf2_pad", {
          name: "Example Pad",
          version: "1.2.0",
          license_name: "CC0 1.0",
          license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
          license_attribution: "Example Pack",
          commercial_use: "allowed",
        }),
      ],
    });

    expect(credits.sources).toEqual([
      {
        source_id: "missing_src",
        name: "missing_src",
        version: "",
        license_name: "",
        license_url: "",
        license_attribution: "",
        commercial_use: "unknown",
        track_ids: ["t_bass"],
      },
      {
        source_id: "sf2_pad",
        name: "Example Pad",
        version: "1.2.0",
        license_name: "CC0 1.0",
        license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
        license_attribution: "Example Pack",
        commercial_use: "allowed",
        track_ids: ["t_pad", "t_sec"],
      },
      {
        source_id: "synth_8bit",
        name: "Built-in 8-bit Synth",
        version: "0.1.0",
        license_name: "Project license (TBD)",
        license_url: "",
        license_attribution: "",
        commercial_use: "allowed",
        track_ids: ["t_lead"],
      },
    ]);
  });

  it("falls back to source_id for an empty summary name, unknown commercial_use and first duplicate summary", () => {
    const project = projectWithSources([{ id: "t_a", sourceId: "src_a" }]);
    const credits = buildCreditsManifest(project, {
      createdAt: "2026-12-22T12:00:00.000Z",
      sources: [
        summary("src_a", {
          name: "",
          version: "",
          license_name: "first",
          commercial_use: "bogus",
        }),
        summary("src_a", { name: "second", license_name: "second", commercial_use: "not_allowed" }),
      ],
    });

    const source: CreditsSource = credits.sources[0];
    expect(source).toEqual({
      source_id: "src_a",
      name: "src_a",
      version: "",
      license_name: "first",
      license_url: "",
      license_attribution: "",
      commercial_use: "unknown",
      track_ids: ["t_a"],
    });
    // The first summary wins even though its commercial_use degrades to unknown.
    expect(source.commercial_use).toBe("unknown");
  });

  it("maps empty and unknown commercial_use values to unknown", () => {
    const project = projectWithSources([
      { id: "t_a", sourceId: "src_a" },
      { id: "t_b", sourceId: "src_b" },
    ]);
    const credits = buildCreditsManifest(project, {
      createdAt: "2026-12-22T12:00:00.000Z",
      sources: [
        summary("src_a", { commercial_use: "" }),
        summary("src_b", { commercial_use: "not_allowed" }),
      ],
    });
    expect(credits.sources.map((source) => source.commercial_use)).toEqual([
      "unknown",
      "not_allowed",
    ]);
  });

  it("emits an empty sources array for a project without tracks", () => {
    const credits = buildCreditsManifest(
      { ...demoProject, tracks: [] },
      { createdAt: "2026-12-22T12:00:00.000Z" },
    );
    expect(credits.sources).toEqual([]);
  });

  it("falls back project_id and passes schema version and title through for an empty id", () => {
    const credits = buildCreditsManifest(
      { ...demoProject, id: "", schema_version: "1.2", title: "Custom title" },
      { createdAt: "2026-12-22T12:00:00.000Z" },
    );
    expect(credits.project_id).toBe("project");
    expect(credits.project_schema_version).toBe("1.2");
    expect(credits.title).toBe("Custom title");
  });

  it("is deterministic for the same project, summaries and createdAt", () => {
    const options = {
      createdAt: "2026-12-22T12:00:00.000Z",
      sources: [summary("synth_8bit", { name: "Custom Synth", version: "2.0" })],
    };
    expect(buildCreditsManifest(demoProject, options)).toStrictEqual(
      buildCreditsManifest(demoProject, options),
    );
  });

  it("fills every field with strings and no undefined or null", () => {
    const project = projectWithSources([
      { id: "t_a", sourceId: "missing_src" },
      { id: "t_b", sourceId: "synth_8bit" },
    ]);
    const credits = buildCreditsManifest(project, {
      createdAt: "2026-12-22T12:00:00.000Z",
    });
    expectNoNullOrUndefined(credits);
    for (const source of credits.sources) {
      expect(Object.keys(source).sort()).toEqual(
        [
          "commercial_use",
          "license_attribution",
          "license_name",
          "license_url",
          "name",
          "source_id",
          "track_ids",
          "version",
        ].sort(),
      );
      for (const value of [
        source.source_id,
        source.name,
        source.version,
        source.license_name,
        source.license_url,
        source.license_attribution,
        source.commercial_use,
      ]) {
        expect(typeof value).toBe("string");
      }
    }
  });
});

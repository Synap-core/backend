/**
 * The capability manifest's computer blocks (reconciliation f75fbb48 §3.5):
 * a catalog tool manifest (the shape of media-transcribe) parses; the kind is
 * derived (services → service, install.<os> → tool, both refused); the
 * placement check refuses a pod capability, the wrong OS or processor, and
 * passes a computer whose OS is not known yet; the applier's pick keeps every
 * computer key, recipes included.
 */
import { describe, expect, it } from "vitest";
import {
  CapabilityComputerSpecSchema,
  CAPABILITY_COMPUTER_KEYS,
  installKind,
  pickComputerSpec,
  normalizeRecipeValues,
  placementRefusal,
  recipeEffect,
  recipeSchema,
  renderRecipe,
} from "./index.js";

const TOOL = {
  placement: {
    runsOn: ["computer"],
    prefer: ["computer"],
    platforms: [
      { os: "darwin", arch: ["arm64"] },
      { os: "linux", arch: ["x64", "arm64"] },
    ],
    labels: ["gpu?"],
    requires: { runtimes: { uv: ">=0.5", python: ">=3.10" } },
  },
  install: {
    darwin: {
      steps: [{ kind: "uv", action: "tool-install", package: "mlx-whisper" }],
      bins: { mlx_whisper: "{home}/.local/bin/mlx_whisper" },
    },
    linux: {
      steps: [
        { kind: "uv", action: "tool-install", package: "whisper-ctranslate2" },
      ],
      bins: { "whisper-ctranslate2": "{home}/.local/bin/whisper-ctranslate2" },
    },
  },
  verify: {
    darwin: {
      command: ["mlx_whisper", "--help"],
      expect: { exitCode: 0, stdoutMatches: "usage: mlx_whisper" },
    },
    linux: {
      command: ["whisper-ctranslate2", "--version"],
      expect: { exitCode: 0, stdoutMatches: "(\\d+\\.\\d+\\.\\d+)" },
      captureVersion: 1,
    },
    reverifyEvery: "P7D",
  },
  uninstall: {
    darwin: {
      steps: [{ kind: "uv", action: "tool-uninstall", package: "mlx-whisper" }],
    },
    linux: {
      steps: [
        {
          kind: "uv",
          action: "tool-uninstall",
          package: "whisper-ctranslate2",
        },
      ],
    },
  },
  permissions: {
    filesystem: [{ path: "{workdir}", access: "rw" }],
    network: ["huggingface.co"],
    devices: ["gpu"],
  },
  licence: "MIT",
};

describe("capability-manifest — the one rule", () => {
  it("a catalog tool manifest parses and is a tool", () => {
    const parsed = CapabilityComputerSpecSchema.safeParse(TOOL);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(installKind(parsed.data!)).toBe("tool");
  });

  it("refuses an unknown key, a bad placeholder, and both kinds at once", () => {
    expect(
      CapabilityComputerSpecSchema.safeParse({ ...TOOL, shell: "rm -rf /" })
        .success
    ).toBe(false);
    const typo = structuredClone(TOOL);
    typo.install.darwin.bins.mlx_whisper = "{homedir}/.local/bin/mlx_whisper";
    expect(CapabilityComputerSpecSchema.safeParse(typo).success).toBe(false);
    const both = {
      ...TOOL,
      services: [
        {
          id: "render",
          image: `ghcr.io/x/render@sha256:${"a".repeat(64)}`,
        },
      ],
    };
    expect(CapabilityComputerSpecSchema.safeParse(both).success).toBe(false);
  });

  it("recipes run on a computer", () => {
    const podOnly = {
      placement: { runsOn: ["pod"] },
      recipes: [],
    };
    const out = CapabilityComputerSpecSchema.safeParse(podOnly);
    expect(out.success).toBe(false);
    expect(JSON.stringify(out.error?.issues)).toContain("recipes");
  });
});

describe("placementRefusal — can it go on this computer", () => {
  it("passes a listed OS and processor, and an OS not known yet", () => {
    expect(placementRefusal(TOOL, { os: "darwin", arch: "arm64" })).toBeNull();
    expect(placementRefusal(TOOL, { os: "linux", arch: "x64" })).toBeNull();
    expect(placementRefusal(TOOL, { os: null, arch: null })).toBeNull();
  });

  it("refuses another OS, another processor, a pod capability, an invalid spec", () => {
    expect(placementRefusal(TOOL, { os: "win32", arch: "x64" })).toMatch(
      /win32/
    );
    expect(placementRefusal(TOOL, { os: "darwin", arch: "x64" })).toMatch(
      /x64/
    );
    expect(
      placementRefusal(
        { ...TOOL, placement: { ...TOOL.placement, runsOn: ["pod"] } },
        { os: "darwin", arch: "arm64" }
      )
    ).toMatch(/pod/);
    expect(
      placementRefusal(
        { placement: { runsOn: ["computer"] }, licence: "MIT" },
        { os: "darwin", arch: "arm64" }
      )
    ).toMatch(/not valid/);
    expect(
      placementRefusal(
        { ...TOOL, install: { darwin: { steps: [] } } },
        {
          os: "darwin",
          arch: "arm64",
        }
      )
    ).toMatch(/not valid/);
  });
});

describe("pickComputerSpec — what the applier stores", () => {
  it("keeps every computer key verbatim, recipes included, and nothing else", () => {
    const def: Record<string, unknown> = { key: "media-x", name: "X" };
    for (const k of CAPABILITY_COMPUTER_KEYS) def[k] = { marker: k };
    const picked = pickComputerSpec(def)!;
    expect(Object.keys(picked).sort()).toEqual(
      [...CAPABILITY_COMPUTER_KEYS].sort()
    );
    expect(picked.recipes).toEqual({ marker: "recipes" });
    expect(picked).not.toHaveProperty("key");
    expect(pickComputerSpec({ key: "web.read", name: "Web" })).toBeNull();
  });
});

describe("renderRecipe — a time given as a number of seconds", () => {
  const recipe = recipeSchema.parse({
    name: "range-cut",
    description: "Keep one time range of a video.",
    params: {
      start: { type: "time", description: "Range start.", required: true },
      end: { type: "time", description: "Range end.", default: "9" },
    },
    steps: [{ program: "ffmpeg", args: ["-ss", "{start}", "-to", "{end}"] }],
    gotchas: ["Re-encodes the range."],
  });
  const argv = (values: Record<string, unknown>) =>
    renderRecipe(recipe, values, { workdir: "/w" })[0]!.args;

  it("fills a given number of seconds as its string", () => {
    expect(argv({ start: 2, end: 7.5 })).toEqual(["-ss", "2", "-to", "7.5"]);
    expect(argv({ start: 12 })).toEqual(["-ss", "12", "-to", "9"]);
    expect(normalizeRecipeValues(recipe, { start: 2, other: 3 })).toEqual({
      start: "2",
      other: 3,
    });
    // A negative number is refused by the TIME rule, not as "not a string".
    expect(() => argv({ start: -2 })).toThrow(/start must be a time/);
  });

  it("CONTROL: a string time fills as before; a negative or non-finite number is refused", () => {
    expect(argv({ start: "00:12", end: "41" })).toEqual([
      "-ss",
      "00:12",
      "-to",
      "41",
    ]);
    // Refused before this change and after it.
    expect(() => argv({ start: -2 })).toThrow(/start must be/);
    expect(() => argv({ start: Number.NaN })).toThrow(/start must be a string/);
  });
});

describe("recipe effect — what a recipe changes", () => {
  const SEARCH = {
    name: "sfx-search",
    description: "Search the local sound index.",
    params: {
      query: { type: "string", description: "Words.", required: true },
      out: { type: "output", description: "Matches.", required: true },
    },
    steps: [{ program: "sfx-index", args: ["search", "{query}", "{out}"] }],
    gotchas: ["Reads the index only."],
  };

  it("a recipe may declare it only reads", () => {
    const r = recipeSchema.parse({ ...SEARCH, effect: "read" });
    expect(recipeEffect(r)).toBe("read");
  });

  it("a recipe that declares nothing is a write: every recipe written before the field asks as before", () => {
    const r = recipeSchema.parse(SEARCH);
    expect(r).not.toHaveProperty("effect");
    expect(recipeEffect(r)).toBe("write");
    expect(
      recipeEffect(recipeSchema.parse({ ...SEARCH, effect: "write" }))
    ).toBe("write");
  });

  it("an effect other than read or write is refused", () => {
    expect(
      recipeSchema.safeParse({ ...SEARCH, effect: "readonly" }).success
    ).toBe(false);
    expect(recipeSchema.safeParse({ ...SEARCH, effect: true }).success).toBe(
      false
    );
  });
});

describe("recipe answer — what a run sends back", () => {
  const ADD = {
    name: "library-add",
    description: "Index one file into the library.",
    params: { path: { type: "string", description: "File.", required: true } },
    steps: [{ program: "screenlib", args: ["add", "{path}"] }],
    gotchas: ["Moves the file."],
  };

  it("a recipe may declare its printed JSON is its answer", () => {
    expect(recipeSchema.parse({ ...ADD, answer: "json" }).answer).toBe("json");
  });

  it("a recipe that declares nothing sends no answer, and only json is a value", () => {
    expect(recipeSchema.parse(ADD)).not.toHaveProperty("answer");
    expect(recipeSchema.safeParse({ ...ADD, answer: "text" }).success).toBe(
      false
    );
  });
});

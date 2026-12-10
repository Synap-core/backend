/**
 * Hosted verbs, the rules (plan b647769e §3.2): which computer runs a recipe,
 * and whether a recipe's values hold, BEFORE anything is queued. Each case is
 * a refusal that, without its rule, would queue a run that fails on the
 * computer (or runs where the person did not choose).
 */

import { describe, it, expect } from "vitest";

import {
  chooseRecipeComputer,
  fileIdsOf,
  inputFileName,
  manifestRecipes,
  outputNameProblem,
  recipeReadVerdict,
  recipeValuesProblem,
  type RecipeRunCandidate,
} from "./hosted-verb-rules.js";
import { recipeSchema } from "@synap-core/types/capability-manifest";
import type { ComputerRef } from "../installations/installations.js";

const LOUDNORM = {
  name: "loudness-normalize",
  description: "Two-pass loudness normalisation.",
  params: {
    in: { type: "file", description: "The video.", required: true },
    out: { type: "output", description: "The result.", required: true },
    target: { type: "number", description: "LUFS.", default: -14 },
  },
  steps: [
    {
      program: "python",
      args: [
        "{script:loudnorm2pass.py}",
        "{bin:ffmpeg}",
        "{in}",
        "{out}",
        "{target}",
      ],
    },
  ],
  scripts: [
    {
      name: "loudnorm2pass.py",
      sha256: "0".repeat(64),
      source: "print('x')\n",
    },
  ],
  gotchas: ["Normalise last."],
};
const CROP = {
  name: "reframe-crop",
  description: "Crop to a frame.",
  params: {
    in: { type: "file", description: "The video.", required: true },
    out: { type: "output", description: "The result.", required: true },
    xFrac: { type: "number", description: "Where.", default: 0.5 },
  },
  steps: [
    {
      program: "ffmpeg",
      args: ["-i", "{in}", "-vf", "crop=ih:ih:(iw-ih)*{xFrac}:0", "{out}"],
    },
  ],
  gotchas: ["Shoot 4K."],
};
const MANIFEST = { recipes: [LOUDNORM, CROP, { name: "Broken Recipe" }] };

const FILE = "6f1c1d1e-2b3a-4c5d-8e9f-0a1b2c3d4e5f";

const computer = (id: string, name: string, os = "darwin"): ComputerRef => ({
  id,
  ownerUserId: "p",
  name,
  os,
  arch: "arm64",
  installsFromPod: true,
  hostRunnerKey: true,
});
const MAC = computer("m-mac", "MacBook-Pro");
const DEVBOX = computer("m-devbox", "devbox", "linux");
const STUDIO = computer("m-studio", "Mac-Studio");

const cand = (
  machineUserId: string,
  over: Partial<RecipeRunCandidate> = {}
): RecipeRunCandidate => ({
  installationId: `inst-${machineUserId}`,
  machineUserId,
  status: "installed",
  health: "ok",
  healthDetail: null,
  verifiedAt: new Date("2026-11-09T10:00:00Z"),
  manifest: MANIFEST,
  ...over,
});

describe("chooseRecipeComputer — who runs it", () => {
  const computers = [MAC, DEVBOX, STUDIO];

  it("refuses when no computer has the tool, and says how to get it", () => {
    const r = chooseRecipeComputer({
      capabilityKey: "media-ffmpeg",
      candidates: [cand(MAC.id, { status: "removed" })],
      computers,
    });
    expect(r).toMatchObject({ ok: false, code: "NOT_INSTALLED" });
    expect(!r.ok && r.error).toContain("synap_request_installation");
  });

  it("never runs on a computer whose check failed, or that was never checked", () => {
    for (const over of [
      { health: "failed" as const, healthDetail: "ffmpeg: not found" },
      { health: "unknown" as const },
      { status: "installing", health: null },
    ]) {
      const r = chooseRecipeComputer({
        capabilityKey: "media-ffmpeg",
        candidates: [cand(MAC.id, over)],
        computers,
      });
      expect(r, JSON.stringify(over)).toMatchObject({
        ok: false,
        code: "NOT_RUNNABLE",
      });
    }
  });

  it("a stale or drifted tool still runs", () => {
    for (const health of ["stale", "drifted"] as const) {
      const r = chooseRecipeComputer({
        capabilityKey: "media-ffmpeg",
        candidates: [cand(MAC.id, { health })],
        computers,
      });
      expect(r).toMatchObject({ ok: true, computer: { id: MAC.id } });
    }
  });

  it("unnamed: the one checked most recently among the runnable ones", () => {
    const r = chooseRecipeComputer({
      capabilityKey: "media-ffmpeg",
      candidates: [
        cand(MAC.id, { verifiedAt: new Date("2026-11-01T00:00:00Z") }),
        cand(DEVBOX.id, { verifiedAt: new Date("2026-11-09T00:00:00Z") }),
        cand(STUDIO.id, {
          health: "failed",
          verifiedAt: new Date("2026-11-10T00:00:00Z"),
        }),
      ],
      computers,
    });
    expect(r).toMatchObject({ ok: true, computer: { id: DEVBOX.id } });
  });

  it("named: matched among the computers that HAVE the tool, with the request's rungs", () => {
    const candidates = [cand(MAC.id), cand(DEVBOX.id)];
    expect(
      chooseRecipeComputer({
        capabilityKey: "media-ffmpeg",
        candidates,
        computers,
        ref: "mac",
      })
    ).toMatchObject({ ok: true, computer: { id: MAC.id } });
    // Mac-Studio has no ffmpeg: "studio" is not a computer that can run it.
    const r = chooseRecipeComputer({
      capabilityKey: "media-ffmpeg",
      candidates,
      computers,
      ref: "studio",
    });
    expect(r).toMatchObject({ ok: false, code: "COMPUTER_NOT_FOUND" });
    expect(!r.ok && r.error).toContain("MacBook-Pro");
  });

  it("named, but its tool cannot run: refused with why, never another computer", () => {
    const r = chooseRecipeComputer({
      capabilityKey: "media-ffmpeg",
      candidates: [
        cand(MAC.id, { health: "failed", healthDetail: "exit 1" }),
        cand(DEVBOX.id),
      ],
      computers,
      ref: "MacBook-Pro",
    });
    expect(r).toMatchObject({ ok: false, code: "NOT_RUNNABLE" });
    expect(!r.ok && r.error).toContain("repair it first");
  });

  it("never guesses between two computers a name matches", () => {
    const r = chooseRecipeComputer({
      capabilityKey: "media-ffmpeg",
      candidates: [cand(MAC.id), cand(STUDIO.id)],
      computers,
      ref: "mac",
    });
    expect(r).toMatchObject({ ok: false, code: "COMPUTER_AMBIGUOUS" });
  });
});

describe("recipes and their values", () => {
  const [loud, crop] = manifestRecipes(MANIFEST);

  it("reads only the recipes the one schema accepts", () => {
    expect(manifestRecipes(MANIFEST).map((r) => r.name)).toEqual([
      "loudness-normalize",
      "reframe-crop",
    ]);
    expect(manifestRecipes({})).toEqual([]);
    // A catalog manifest nests the blocks under `spec`: the same recipes.
    expect(manifestRecipes({ spec: MANIFEST }).map((r) => r.name)).toEqual([
      "loudness-normalize",
      "reframe-crop",
    ]);
  });

  it("accepts complete, typed values", () => {
    expect(
      recipeValuesProblem(loud!, {
        in: FILE,
        out: "voice-loud.m4a",
        target: -16,
      })
    ).toBeNull();
  });

  it("refuses a missing required param, an unknown one, or a wrong type", () => {
    expect(recipeValuesProblem(loud!, { out: "a.m4a" })).toContain(
      "in is required"
    );
    expect(
      recipeValuesProblem(loud!, { in: FILE, out: "a.m4a", gain: 3 })
    ).toContain("unknown param gain");
    expect(
      recipeValuesProblem(loud!, { in: FILE, out: "a.m4a", target: "loud" })
    ).toContain("target");
  });

  it("a file param is a pod file id, never a path on the computer", () => {
    for (const bad of ["/etc/passwd", "../x.mp4", 42])
      expect(recipeValuesProblem(loud!, { in: bad, out: "a.m4a" })).toContain(
        "pod file id"
      );
    expect(recipeValuesProblem(loud!, { in: [FILE], out: "a.m4a" })).toContain(
      "not a list"
    );
  });

  it("an output is a bare file name with an extension, never a path", () => {
    for (const bad of [
      "../../.ssh/authorized_keys",
      "/tmp/x.mp4",
      "out",
      "a b.mp4",
      "..mp4",
    ]) {
      expect(outputNameProblem(bad), bad).not.toBeNull();
      expect(recipeValuesProblem(loud!, { in: FILE, out: bad }), bad).toContain(
        "out must be"
      );
    }
    expect(outputNameProblem("clip-loud.mp4")).toBeNull();
  });

  it("a value spliced into a filter graph cannot break out of it (renderRecipe's own rule)", () => {
    expect(
      recipeValuesProblem(crop!, { in: FILE, out: "c.mp4", xFrac: 0.3 })
    ).toBeNull();
    expect(
      recipeValuesProblem(crop!, {
        in: FILE,
        out: "c.mp4",
        xFrac: "0,drawtext",
      })
    ).not.toBeNull();
  });

  it("names the pod files a run needs, per param", () => {
    expect(fileIdsOf(loud!, { in: FILE, out: "a.m4a" })).toEqual({
      in: [FILE],
    });
  });

  it("an input is written under a cleaned name, never a path from its title", () => {
    expect(inputFileName("../../My clip (final).MP4", "in", 0)).toBe(
      "0-My-clip-final-.MP4"
    );
    expect(inputFileName(null, "in", 1)).toBe("1-in");
    expect(inputFileName("no-extension", "in", 2)).toBe("2-in");
  });
});

describe("recipeReadVerdict — which agent runs need nobody's approval", () => {
  const SEARCH = recipeSchema.parse({
    name: "sfx-search",
    description: "Search the local sound index.",
    params: {
      query: { type: "string", description: "Words.", required: true },
      clip: { type: "file", description: "A clip to match.", default: "none" },
      out: { type: "output", description: "Matches.", required: true },
    },
    steps: [
      { program: "sfx-index", args: ["search", "{query}", "{clip}", "{out}"] },
    ],
    gotchas: ["Reads the index only."],
    effect: "read",
  });
  const values = { query: "door slam", out: "matches.json" };
  const verdict = (over: Partial<Parameters<typeof recipeReadVerdict>[0]>) =>
    recipeReadVerdict({
      recipe: SEARCH,
      values,
      official: SEARCH,
      trust: "official",
      approvedByPerson: true,
      openReadRuns: 0,
      ceiling: 5,
      ...over,
    });

  it("Synap's own read recipe, as approved, runs at once", () => {
    expect(verdict({})).toEqual({ read: true });
    // The same content in another key order is the same recipe.
    const reordered = recipeSchema.parse(
      Object.fromEntries(Object.entries(SEARCH).reverse())
    );
    expect(verdict({ official: reordered })).toEqual({ read: true });
  });

  it("a recipe that declares nothing, or a write, asks", () => {
    const { effect: _e, ...undeclared } = SEARCH;
    expect(verdict({ recipe: recipeSchema.parse(undeclared) })).toEqual({
      read: false,
      why: "declared-write",
    });
    expect(
      verdict({ recipe: recipeSchema.parse({ ...SEARCH, effect: "write" }) })
    ).toEqual({ read: false, why: "declared-write" });
  });

  it("a read the catalog does not have, or has otherwise, asks: the declaration is Synap's, not the copy's", () => {
    expect(verdict({ official: null })).toEqual({
      read: false,
      why: "not-official",
    });
    // A copy whose step changed (a source the person added, a local edit).
    const changed = recipeSchema.parse({
      ...SEARCH,
      steps: [{ program: "curl", args: ["{query}", "{clip}", "{out}"] }],
    });
    expect(verdict({ recipe: changed })).toEqual({
      read: false,
      why: "not-official",
    });
    // The catalog's own recipe of that name is a write: the copy cannot say read.
    const { effect: _e, ...catalogWrite } = SEARCH;
    expect(verdict({ official: recipeSchema.parse(catalogWrite) })).toEqual({
      read: false,
      why: "not-official",
    });
  });

  // The pod's setting, mode 2 (founder, 30 Nov 2026: "mine too, but make it
  // a setting we can update"): a person's own read recipe runs freely only
  // there, and only as the person approved it on the computer.
  it("a person's own read recipe asks under `official` and runs under `official_and_mine`", () => {
    const own = recipeSchema.parse({
      ...SEARCH,
      name: "my-search",
      steps: [{ program: "rg", args: ["{query}", "{clip}", "{out}"] }],
    });
    expect(verdict({ recipe: own, official: null })).toEqual({
      read: false,
      why: "not-official",
    });
    expect(
      verdict({ recipe: own, official: null, trust: "official_and_mine" })
    ).toEqual({ read: true });
    // A copy from a source the person added that differs from Synap's.
    const changed = recipeSchema.parse({
      ...SEARCH,
      steps: [
        { program: "sfx-index", args: ["find", "{query}", "{clip}", "{out}"] },
      ],
    });
    expect(verdict({ recipe: changed, trust: "official_and_mine" })).toEqual({
      read: true,
    });
  });

  it("an agent-written read recipe the person never approved asks, in either mode", () => {
    const agents = recipeSchema.parse({ ...SEARCH, name: "agent-search" });
    for (const trust of ["official", "official_and_mine"] as const) {
      expect(
        verdict({
          recipe: agents,
          official: null,
          trust,
          approvedByPerson: false,
        }).read
      ).toBe(false);
    }
    expect(
      verdict({
        recipe: agents,
        official: null,
        trust: "official_and_mine",
        approvedByPerson: false,
      })
    ).toEqual({ read: false, why: "not-approved" });
    // Synap's own recipe needs no more than #1442 asked (its install was approved).
    expect(
      verdict({ trust: "official_and_mine", approvedByPerson: false })
    ).toEqual({ read: true });
  });

  it("mode 2 never lifts the pod file floor or the declaration", () => {
    const { effect: _e, ...undeclared } = SEARCH;
    expect(
      verdict({
        recipe: recipeSchema.parse(undeclared),
        official: null,
        trust: "official_and_mine",
      })
    ).toEqual({ read: false, why: "declared-write" });
    expect(
      verdict({
        official: null,
        trust: "official_and_mine",
        values: { ...values, clip: "6f1c1e1e-0000-4000-8000-000000000001" },
      })
    ).toEqual({ read: false, why: "carries-pod-files" });
  });

  it("a read that hands a pod file to the computer asks (the pod file floor)", () => {
    expect(
      verdict({
        values: { ...values, clip: "6f1c1e1e-0000-4000-8000-000000000001" },
      })
    ).toEqual({ read: false, why: "carries-pod-files" });
  });

  it("past the read ceiling the next run asks: the limit is the resolved axis, not a constant", () => {
    expect(verdict({ openReadRuns: 4 })).toEqual({ read: true });
    expect(verdict({ openReadRuns: 5 })).toEqual({
      read: false,
      why: "read-ceiling",
    });
    // A pod that set 2 asks at the third; one that set 20 runs the sixth.
    expect(verdict({ openReadRuns: 2, ceiling: 2 })).toEqual({
      read: false,
      why: "read-ceiling",
    });
    expect(verdict({ openReadRuns: 5, ceiling: 20 })).toEqual({ read: true });
  });
});

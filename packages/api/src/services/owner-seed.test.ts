/**
 * The install asks for the pod's own seed without importing it, and the
 * package's entry is what loads it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { provideOwnerSeed, runOwnerSeed } from "./owner-seed.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(here, path), "utf8");

describe("the pod's own seed, handed in", () => {
  it("not loaded: not ready, and no throw", async () => {
    await expect(runOwnerSeed()).resolves.toBe(false);
  });

  it("loaded: it runs, and its answer is given", async () => {
    const seed = vi.fn(async (_opts?: { onlyIfNever?: boolean }) => true);
    provideOwnerSeed(seed);
    await expect(runOwnerSeed()).resolves.toBe(true);
    expect(seed.mock.calls).toEqual([[{ onlyIfNever: true }]]);
  });

  // That the real one is handed in by loading its module, and that an install
  // then seeds, is driven in `seed-for-owner.pglite.test.ts`.
  it("the entry of the package loads it, statically, and it hands itself in", () => {
    expect(read("../index.ts")).toMatch(
      /^export \{ seedForOwner \} from "\.\/services\/seed-for-owner\.js";$/m
    );
    expect(read("seed-for-owner.ts")).toMatch(
      /^provideOwnerSeed\(seedForOwner\);$/m
    );
  });
});

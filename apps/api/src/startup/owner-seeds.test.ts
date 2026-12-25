/**
 * A pod that starts with no owner seeds what belongs to one as soon as it has
 * one, with no restart, and once. And the start goes through it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedForOwnerAtStart } from "./owner-seeds.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("seedForOwnerAtStart", () => {
  it("with an owner: seeds at once, and never looks", async () => {
    const owner = vi.fn(async () => "person");
    const seed = vi.fn(async () => true);
    await seedForOwnerAtStart({ owner, seed });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(seed).toHaveBeenCalledTimes(1);
    expect(owner).not.toHaveBeenCalled();
  });

  it("with none: seeds within seconds of the owner, then stops looking", async () => {
    let person: string | null = null;
    const owner = vi.fn(async () => person);
    const seed = vi.fn(async () => person !== null);
    await seedForOwnerAtStart({ owner, seed });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(owner.mock.calls.length).toBeGreaterThan(5);
    expect(seed).toHaveBeenCalledTimes(1);

    person = "person";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seed).toHaveBeenCalledTimes(2);

    const looks = owner.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(seed).toHaveBeenCalledTimes(2);
    expect(owner).toHaveBeenCalledTimes(looks);
  });

  it("tries again after a failure, less and less often", async () => {
    const seed = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("no connection"))
      .mockResolvedValue(true);
    await seedForOwnerAtStart({ owner: async () => "person", seed });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(seed).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(seed).toHaveBeenCalledTimes(4);
  });
});

describe("startup-hooks.ts seeds through it (source tripwire)", () => {
  // The whole start needs a real pod: this reads that it calls the watcher
  // with the pod's own reader and seed, and seeds none of them beside it.
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "startup-hooks.ts"),
    "utf8"
  );
  it("the start calls it with the real owner and the real seed", () => {
    expect(src).toMatch(
      /await seedForOwnerAtStart\(\{\s*owner: resolvePodOwnerUserId,\s*seed: seedForOwner,\s*\}\);/
    );
    expect(src).not.toMatch(
      /ensureSynapCoreCapability|ensureSystemSkills|ensureCaptureAgent|ensureImportPlaybook/
    );
  });
});

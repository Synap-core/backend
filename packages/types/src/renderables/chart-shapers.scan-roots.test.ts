/**
 * The scan of `chart-shapers.one-copy.test.ts` sees browser and relay-app: a
 * repo that is not checked out would be scanned as empty, and pass.
 *
 * A file of its own because CI has no browser or relay-app checkout: this file is on
 * `scripts/test-ratchet-baseline.txt`, which excuses a whole file, so no other
 * rule may live beside it.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import roots from "./__fixtures__/chart-shaper-roots.json";

const MONOREPO = join(import.meta.dirname, "..", "..", "..", "..", "..");

describe("chart shapers: the scan sees every repo", () => {
  it.each(roots.absentInCi)("%s is checked out", (root) => {
    expect(existsSync(join(MONOREPO, root)), `missing ${root}`).toBe(true);
  });
});

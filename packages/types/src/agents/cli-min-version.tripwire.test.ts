/**
 * TRIPWIRE: the minimum CLI a pod takes (`CLI_MIN_VERSION`) never exceeds
 * the CLI published at the `synap-cli` pin (plan d8d386c6 §2, decision
 * proposal 46730960).
 *
 * The minimum refuses every computer below it at once (the wake rule's
 * `cli_outdated`, HTTP 426 on the poll and the run claim). A minimum above
 * what is published would stop every computer with no update to install. So
 * the constant moves only with a pin bump to a `synap-cli` main whose
 * package.json carries that version (the CLI's release commit).
 *
 * Reads `../synap-cli/package.json` at the pin backend CI lays it out at
 * (sibling-pins.json, scripts/layout/layout.mjs). Off CI with no checkout it
 * skips with the reason; in CI an absent checkout fails.
 *
 * NOT COVERED: that the pinned version is on npm (the pin is a main commit;
 * the CLI's release workflow publishes its package.json version); a pod's
 * raise-only override `SYNAP_MIN_CLI_VERSION` (an operator's emergency act,
 * read at runtime).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  siblingCheckout,
  siblingRequired,
  siblingSkipReason,
} from "../../../../scripts/sibling-checkout.mjs";
import { CLI_MIN_VERSION, compareCliVersions } from "./cli-version.js";

/** Why `minimum` may not ship against `published`; null = it may. */
function minimumProblem(minimum: string, published: unknown): string | null {
  if (typeof published !== "string")
    return "the pinned synap-cli package.json has no version";
  const order = compareCliVersions(minimum, published);
  if (order === null)
    return `"${minimum}" or the pinned "${published}" is not a version`;
  return order > 0
    ? `CLI_MIN_VERSION ${minimum} is above the CLI published at the pin (${published}): publish it, bump the synap-cli pin, then raise the minimum`
    : null;
}

const CLI = siblingCheckout("synap-cli");
const run = CLI !== null || siblingRequired();
if (!run) console.warn(siblingSkipReason("synap-cli", "cli-min-version"));

describe("the rule refuses what it must", () => {
  it("a minimum above, below or equal to the published CLI", () => {
    expect(minimumProblem("1.13.1", "1.13.0")).toMatch(/above the CLI/);
    expect(minimumProblem("1.13.1", "1.13.1-next.20261211.c226a1d")).toMatch(
      /above the CLI/
    );
    expect(minimumProblem("1.13.0", "1.13.0")).toBeNull();
    expect(minimumProblem("1.13.0", "1.14.2")).toBeNull();
    expect(minimumProblem("1.13.0", undefined)).toMatch(/no version/);
    expect(minimumProblem("1.13.0", "next")).toMatch(/not a version/);
  });
});

describe.runIf(run)("CLI_MIN_VERSION against the synap-cli pin", () => {
  it("the minimum is at most the pinned CLI's version", () => {
    const pkg = join(CLI ?? "<no synap-cli checkout>", "package.json");
    expect(existsSync(pkg), `${pkg} must exist`).toBe(true);
    const published = (
      JSON.parse(readFileSync(pkg, "utf8")) as { version?: unknown }
    ).version;
    expect(minimumProblem(CLI_MIN_VERSION, published)).toBeNull();
  });
});

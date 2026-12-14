/**
 * TRIPWIRE: the minimum CLI a pod takes (`CLI_MIN_VERSION`) never exceeds
 * the newest RELEASED Synap CLI (plan d8d386c6 §2, decision proposal
 * 46730960).
 *
 * The minimum refuses every computer below it at once (the wake rule's
 * `cli_outdated`, HTTP 426 on the poll and the run claim). A minimum above
 * what is released would stop every computer with no update to install.
 *
 * What "released" is: npm's `latest` dist-tag of `@synap-core/cli`, the
 * number synap-cli's own publish job reads as "released last"
 * (`.github/workflows/publish-cli.yml`, `scripts/release-version.mjs`) and
 * what `synap update` installs. Not its package.json: the publish job
 * derives each version and never commits it, so package.json stays put and
 * a hand edit there would defeat this guard. Not its `v<version>` tags: a
 * `latest` dispatch pushes one, but 1.13.0 was published by hand from a
 * laptop and no release tag is on GitHub (11 Dec 2026), so a tag rule would
 * read nothing; and that release's commit is not on synap-cli main's
 * lineage, so "the newest tag reachable from the pin" would force the
 * minimum down to 1.12.0.
 *
 * It reads npm, never the checkout: a synap-cli checkout beside this one
 * (backend CI's layout at its pin in sibling-pins.json; the devbox gates)
 * only decides whether it runs, so a bump of that pin selects it again. In
 * CI (`CI` set, not an isolated checkout) it always runs, checkout or not;
 * off CI with no checkout it skips with the reason. When it runs, a
 * registry it cannot read, or a `latest` that is not a version, FAILS it:
 * it never passes on what it did not read.
 *
 * NOT COVERED: a pod's raise-only override `SYNAP_MIN_CLI_VERSION` (an
 * operator's emergency act, read at runtime).
 */
import { describe, expect, it } from "vitest";
import {
  siblingCheckout,
  siblingRequired,
  siblingSkipReason,
} from "../../../../scripts/sibling-checkout.mjs";
import { CLI_MIN_VERSION, compareCliVersions } from "./cli-version.js";

/** Where the released CLI's number is read: the package's npm dist-tags. */
const DIST_TAGS_URL =
  "https://registry.npmjs.org/-/package/@synap-core/cli/dist-tags";

/** Why `minimum` may not ship against `released` (npm `latest`); null = it may. */
function minimumProblem(minimum: string, released: unknown): string | null {
  if (typeof released !== "string")
    return "npm has no `latest` for @synap-core/cli";
  const order = compareCliVersions(minimum, released);
  if (order === null)
    return `"${minimum}" or the released "${released}" is not a version`;
  return order > 0
    ? `CLI_MIN_VERSION ${minimum} is above the newest released CLI (npm latest ${released}): release it, then raise the minimum`
    : null;
}

const CLI = siblingCheckout("synap-cli");
const run = CLI !== null || siblingRequired();
if (!run) console.warn(siblingSkipReason("synap-cli", "cli-min-version"));

describe("the rule refuses what it must", () => {
  it("a minimum above, below or equal to npm latest; nothing read is a failure", () => {
    expect(minimumProblem("1.13.1", "1.13.0")).toMatch(/above the newest/);
    // A `next` build is not a release: 1.13.1-next.* sorts below 1.13.1.
    expect(minimumProblem("1.13.1", "1.13.1-next.20261211.08a882f")).toMatch(
      /above the newest/
    );
    expect(minimumProblem("1.13.0", "1.13.0")).toBeNull();
    expect(minimumProblem("1.13.0", "1.14.2")).toBeNull();
    expect(minimumProblem("1.13.0", undefined)).toMatch(/no `latest`/);
    expect(minimumProblem("1.13.0", "soon")).toMatch(/not a version/);
  });
});

describe.runIf(run)("CLI_MIN_VERSION against the released CLI", () => {
  it("the minimum is at most npm's latest @synap-core/cli", async () => {
    // A failed read throws or reads non-ok here: the test is red, never skipped.
    const res = await fetch(DIST_TAGS_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    expect(res.ok, `${DIST_TAGS_URL} answered ${res.status}`).toBe(true);
    const tags = (await res.json()) as { latest?: unknown };
    expect(minimumProblem(CLI_MIN_VERSION, tags.latest)).toBeNull();
  }, 60_000);
});

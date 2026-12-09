import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * TRIPWIRE: an operator CLI is SHIPPED in the image.
 *
 * The backend image carries only `packages/api/dist/scripts`, built by
 * `tsup.provision.config.ts` (`deploy/Dockerfile`: `npx tsup --config
 * tsup.provision.config.ts`, then `COPY .../dist/scripts`). A `*-cli.ts` under
 * `src/scripts` that is no entry there is never built, so
 * `./synap exec backend node dist/scripts/<name>.js` is MODULE_NOT_FOUND on the
 * pod. That is exactly how the fal bookmark backfill shipped (9 Dec 2026): its
 * script sat in `apps/api/src/scripts`, which the image does not carry, and the
 * first operator to run it got "Cannot find module".
 *
 * Two rules, both derived from the tree (the scanned set is every file, never
 * a list):
 *   1. every `packages/api/src/scripts/*-cli.ts` is an `entry` value of
 *      `tsup.provision.config.ts`;
 *   2. `apps/api/src/scripts` holds no `.ts` file (a CLI there is not in the
 *      image: put it in `packages/api/src/scripts` and register it).
 *
 * WHAT IT CANNOT SEE: that the built file runs (a bad import fails at the
 * first run, not here; the Docker image job builds every entry); a script
 * placed in a third directory; an entry whose key differs from the name the
 * runbook gives. It reads source text, it does not run tsup.
 */

// cwd is packages/api (the package's own vitest).
const API = process.cwd();
const SCRIPTS = join(API, "src", "scripts");
const PROVISION = readFileSync(join(API, "tsup.provision.config.ts"), "utf8");
const WRONG_PLACE = join(API, "..", "..", "apps", "api", "src", "scripts");

/** The `src/scripts/<name>-cli.ts` values of the provision config's entries. */
function registered(source: string): string[] {
  return [...source.matchAll(/"src\/scripts\/([a-z0-9-]+-cli)\.ts"/g)].map(
    (m) => m[1]!
  );
}

const cliFiles = readdirSync(SCRIPTS)
  .filter((f) => f.endsWith("-cli.ts"))
  .map((f) => f.replace(/\.ts$/, ""));

describe("tripwire: operator CLIs are shipped in the image", () => {
  it("can still see them (self-check: the scan is not vacuous)", () => {
    expect(cliFiles.length).toBeGreaterThanOrEqual(6);
    expect(registered(PROVISION).length).toBeGreaterThanOrEqual(6);
    expect(registered('"scripts/x": "src/scripts/x-cli.ts"')).toEqual([
      "x-cli",
    ]);
  });

  it("every src/scripts/*-cli.ts is an entry of tsup.provision.config.ts", () => {
    const entries = new Set(registered(PROVISION));
    const missing = cliFiles.filter((f) => !entries.has(f));
    expect(
      missing,
      `not built into dist/scripts, so MODULE_NOT_FOUND on the pod: register each in tsup.provision.config.ts`
    ).toEqual([]);
  });

  it("no operator CLI sits in apps/api/src/scripts (the image does not carry it)", () => {
    const stray = existsSync(WRONG_PLACE)
      ? readdirSync(WRONG_PLACE).filter((f) => f.endsWith(".ts"))
      : [];
    expect(stray).toEqual([]);
  });
});

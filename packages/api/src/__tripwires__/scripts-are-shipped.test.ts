import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";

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
 * first operator to run it got "Cannot find module". The second bug of that
 * script (same day): its bundle died at load, "Dynamic require of "os" is not
 * supported", because it imports `@synap-core/core` (pino, CommonJS) and the
 * bundle is ESM. The last test builds the config and RUNS that bundle and the
 * embedding repair's (`enqueue-entity-embeddings`).
 *
 * Two rules, both derived from the tree (the scanned set is every file, never
 * a list):
 *   1. every `packages/api/src/scripts/*-cli.ts` is an `entry` value of
 *      `tsup.provision.config.ts`;
 *   2. `apps/api/src/scripts` holds no `.ts` file (a CLI there is not in the
 *      image: put it in `packages/api/src/scripts` and register it).
 *
 * WHAT IT CANNOT SEE: that the built file runs (a bad import fails at the
 * first run, not here, except the one CLI the last test runs; the Docker image
 * job builds every entry); a script
 * placed in a third directory; an entry whose key differs from the name the
 * runbook gives. Rules 1 and 2 read source text; only the last test runs tsup.
 */

// cwd is packages/api (the package's own vitest).
const API = process.cwd();
const SCRIPTS = join(API, "src", "scripts");
const PROVISION = readFileSync(join(API, "tsup.provision.config.ts"), "utf8");
const APP_API = join(API, "..", "..", "apps", "api");
const WRONG_PLACE = join(APP_API, "src", "scripts");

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

  it("the built backfill CLI loads and answers (no 'Dynamic require' at load)", () => {
    // Built inside packages/api so the bundle's externals (zod, @synap/*) resolve
    // as they do from /app/api/dist in the image. `dotenv` is a dependency of the
    // api deploy (apps/api), not of packages/api: link it beside the output.
    const out = mkdtempSync(join(API, ".provision-tripwire-"));
    try {
      mkdirSync(join(out, "node_modules"));
      symlinkSync(
        realpathSync(join(APP_API, "node_modules", "dotenv")),
        join(out, "node_modules", "dotenv")
      );
      execFileSync(
        "npx",
        ["tsup", "--config", "tsup.provision.config.ts", "--out-dir", out],
        { cwd: API, stdio: "pipe", timeout: 240_000 }
      );
      // No arguments: the script prints its usage and exits 2 BEFORE touching
      // the database, so a load-time failure is the only other outcome.
      const r = spawnSync(
        "node",
        [join(out, "scripts", "backfill-fal-bookmarks.js")],
        { encoding: "utf8", timeout: 60_000 }
      );
      expect(r.stderr).not.toMatch(/Dynamic require/);
      expect(r.stderr).toMatch(/usage: backfill-fal-bookmarks/);
      expect(r.status).toBe(2);
      // The embedding repair imports a `@synap/jobs` subpath (an external):
      // an unknown argument prints its usage and exits 2 before any work.
      const e = spawnSync(
        "node",
        [join(out, "scripts", "enqueue-entity-embeddings.js"), "--help"],
        { encoding: "utf8", timeout: 60_000 }
      );
      expect(e.stderr).toMatch(/usage: enqueue-entity-embeddings/);
      expect(e.status).toBe(2);
      // The old-run grader bundles api services: it must load too.
      const o = spawnSync(
        "node",
        [join(out, "scripts", "grade-old-runs.js"), "--help"],
        { encoding: "utf8", timeout: 60_000 }
      );
      expect(o.stderr).toMatch(/usage: grade-old-runs/);
      expect(o.status).toBe(2);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 300_000);
});

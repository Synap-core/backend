/**
 * EVERY SIBLING A BACKEND FILE READS IS PINNED (founder, 1 Dec 2026: option F
 * of the main-red options, lane M3). From 13 Nov to 30 Nov the largest cause of
 * a red backend main was a test reading app-bases at its MOVING main (4 reds,
 * 558 min): app-bases changed, backend main went red with no backend change.
 * control-plane-api had the same failure until its pin (12 Nov). CI lays each
 * backend-ci sibling out at its sibling-pins.json pin (scripts/layout/layout.mjs),
 * so a sibling is safe once it is pinned and read through that layout.
 *
 * Pins, with the reader set DERIVED by a scan of every git-tracked code file
 * (never a hand list):
 *   1. every backend-ci sibling (layout.json) that some backend file names as a
 *      string or path segment ("../synap-app/…", siblingCheckout("synap-app"),
 *      join(ROOT, "synap-app")) is pinned in sibling-pins.json;
 *   2. a bump of one sibling's pin selects every one of its readers, through
 *      the file list CI's selector scans (import-graph listFiles) and the same
 *      code path (ci-changes.mjs withSiblingPinReaders with the pins' before and
 *      after);
 *   3. no code file reads GitHub content (raw.githubusercontent.com, the
 *      contents API, a tarball, a clone) without reading the pins: such a read
 *      sits outside the layout and would see the sibling's moving main;
 *   4. check-publish-freshness.mjs, the one such read of app-bases, takes the
 *      pin (behavioural: synapAppRef on the real pins file).
 *
 * NOT COVERED, measured: the reader scan is lexical (ci-changes namesSibling):
 * a path built from pieces ("synap-" + "app") or read from an env var alone is
 * not seen; rule 3 only asks that the file NAMES the pins, not that the read
 * uses them (rule 4 checks the one real case behaviourally); a sibling read by
 * an absolute path outside `..` is not seen. The devbox gate.sh lays synap-app
 * out as a gated checkout and does not read this pin (finding filed by lane M3).
 * Named `*.tripwire.test.ts` so `pnpm tripwires` (CI) runs it.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  PINS_FILE_NAME,
  loadLayout,
  loadSiblingPins,
} from "../layout/layout.mjs";
import { stripComments } from "../strip-comments.mjs";
import {
  namesSibling,
  siblingReaderFiles,
  withSiblingPinReaders,
} from "../ci-changes.mjs";
import { listFiles } from "./import-graph.mjs";
import { synapAppRef } from "../../packages/api-types/scripts/synap-app-ref.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const read = (f: string) => readFileSync(join(REPO, f), "utf8");

const LAYOUT = loadLayout();
const SIBLINGS: string[] = LAYOUT.layouts["backend-ci"].siblings;
const PINS: Map<string, string> = loadSiblingPins(join(REPO, PINS_FILE_NAME));
const TRACKED = execFileSync("git", ["ls-files", "-z"], {
  cwd: REPO,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter((f) => CODE.test(f) && !f.endsWith(".d.ts"));
const READERS = new Map<string, string[]>(
  siblingReaderFiles(SIBLINGS, { codeFiles: TRACKED, read })
);

/** Siblings some file reads that sibling-pins.json does not pin. */
function unpinned(readers: Map<string, string[]>, pins: Map<string, string>) {
  return [...readers]
    .filter(([dir, files]) => files.length > 0 && !pins.has(dir))
    .map(
      ([dir, files]) => `${dir} (${files.length} readers, e.g. ${files[0]})`
    );
}

describe("the reader scan sees what it hunts", () => {
  it("scans the tracked code files, and finds the known readers of each form", () => {
    expect(TRACKED.length).toBeGreaterThan(3000);
    const app = READERS.get("synap-app") ?? [];
    const cp = READERS.get("synap-control-plane-api") ?? [];
    // 1 Dec 2026: 60+ files name synap-app, 10+ name control-plane-api
    expect(app.length).toBeGreaterThan(30);
    expect(cp.length).toBeGreaterThan(3);
    expect(app).toEqual(
      expect.arrayContaining([
        // siblingCheckout("synap-app")
        "packages/api/src/utils/template-references.drift.test.ts",
        // a path segment "../../../../../../synap-app/packages/…"
        "packages/api/src/services/discover/space-brief.templates.test.ts",
        // join(MONOREPO, "synap-app")
        "packages/markdown-core/src/text-tones.tripwire.test.ts",
        // "../../../synap-app/packages/design-tokens/…" (two reds, Nov 2026)
        "apps/pod-admin/__tripwires__/ochre-tokens.test.ts",
      ])
    );
    expect(cp).toContain(
      "packages/api/src/__tripwires__/cp-pod-package-schema-parity.test.ts"
    );
  });

  it("a name only in a comment, or a longer name, is not a read", () => {
    const strip = (t: string) => stripComments(t, "ts");
    expect(
      namesSibling(strip('// "../synap-app/x"\nconst a = 1;'), "synap-app")
    ).toBe(false);
    expect(namesSibling(strip('const a = "synap-app-ids";'), "synap-app")).toBe(
      false
    );
    expect(
      namesSibling(strip('const a = "../synap-app/x";'), "synap-app")
    ).toBe(true);
  });
});

describe("every sibling a backend file reads is pinned", () => {
  it("each backend-ci sibling with a reader is in sibling-pins.json", () => {
    expect(unpinned(READERS, PINS)).toEqual([]);
  });

  it("names a sibling that is read and not pinned", () => {
    const without = new Map([...PINS].filter(([d]) => d !== "synap-app"));
    expect(unpinned(READERS, without).join()).toContain("synap-app (");
  });

  it("every pin is a sibling backend CI lays out", () => {
    for (const dir of PINS.keys()) expect(SIBLINGS).toContain(dir);
  });
});

describe("a pin bump selects every reader of that sibling", () => {
  const realPins = read(PINS_FILE_NAME);
  const CI_FILES: string[] = listFiles(REPO);
  const ciSet = new Set(CI_FILES);

  for (const dir of SIBLINGS) {
    it(`${dir}: every tracked reader is in the file list CI's selector scans, and a bump of its pin selects it`, () => {
      const readers = READERS.get(dir) ?? [];
      expect(readers.filter((f) => !ciSet.has(f))).toEqual([]);
      const before = JSON.parse(realPins);
      for (const r of before.repos) if (r.dir === dir) r.ref = "f".repeat(40);
      const selected = new Set(
        withSiblingPinReaders([PINS_FILE_NAME], {
          root: REPO,
          codeFiles: CI_FILES,
          sides: (f: string) =>
            f === PINS_FILE_NAME
              ? [JSON.stringify(before), realPins]
              : [null, null],
        })
      );
      expect(readers.filter((f) => !selected.has(f))).toEqual([]);
    });
  }
});

describe("no file reads GitHub content outside the pins", () => {
  // A read of a repo's files over the network: the raw host, the contents API,
  // an archive, a clone. Comments are stripped first.
  const NETWORK =
    /raw\.githubusercontent\.com|\/contents\/|codeload\.github\.com|\/(?:tarball|zipball)\/|\bgit clone\b|["']clone["']/;
  const READS_PINS =
    /PINS_FILE_NAME|loadSiblingPins|siblingPins|synapAppRef|sibling-pins\.json/;
  // Files that match NETWORK and read no repo, each with the reason.
  const NOT_A_READ: Record<string, string> = {
    "scripts/pod-observation.tripwire.test.ts":
      "a redaction fixture: `git clone https://user:pw@…` strings it scrubs, never run",
    "packages/api/src/__tripwires__/ratchet-base.test.ts":
      "clones throwaway repositories it builds in os.tmpdir(), never a sibling or GitHub",
    "apps/api/src/middleware/security.streamed-body-limit.test.ts":
      "its \"clone\" is Request.clone(), one of the ways a handler reads a body; no repository",
    "scripts/ci/security-audit.mjs":
      "reads THIS repository (Synap-core/backend) at the event's base sha (its lockfile and audit config), never a sibling",
  };
  const network = TRACKED.filter((f) => {
    try {
      return NETWORK.test(stripComments(read(f), "ts"));
    } catch {
      return false;
    }
  });

  it("finds the known GitHub content readers (the scan is alive)", () => {
    expect(network).toEqual(
      expect.arrayContaining([
        "packages/api-types/scripts/check-publish-freshness.mjs",
        "scripts/layout/layout.mjs",
        "scripts/preflight.mjs",
      ])
    );
  });

  it("each one reads the pins, or is classified as not a read", () => {
    const bad = network.filter(
      (f) =>
        !(f in NOT_A_READ) && !READS_PINS.test(stripComments(read(f), "ts"))
    );
    expect(bad).toEqual([]);
    // a stale classification is red too
    for (const f of Object.keys(NOT_A_READ)) expect(network).toContain(f);
  });
});

describe("check-publish-freshness reads app-bases at its pin", () => {
  const APP = "Synap-core/app-bases";

  it("SYNAP_APP_REPO=app-bases with no branch: the pin of synap-app", () => {
    const r = synapAppRef({ env: { SYNAP_APP_REPO: APP } });
    expect(r.ref).toBe(PINS.get("synap-app"));
    expect(r.ref).toMatch(/^[0-9a-f]{40}$/);
    expect(r.from).toBe(PINS_FILE_NAME);
  });

  it("with no SYNAP_APP_REPO (ship.sh), app-bases at its pin too", () => {
    expect(synapAppRef({ env: {} })).toMatchObject({
      repo: APP,
      ref: PINS.get("synap-app"),
    });
  });

  it("an explicit SYNAP_APP_BRANCH wins; a repo this checkout does not pin reads main", () => {
    expect(
      synapAppRef({ env: { SYNAP_APP_REPO: APP, SYNAP_APP_BRANCH: "x" } }).ref
    ).toBe("x");
    expect(
      synapAppRef({ env: { SYNAP_APP_REPO: "Synap-core/other" } }).ref
    ).toBe("main");
  });

  it("a malformed pins file throws, never reads main", () => {
    const dir = mkdtempSync(join(tmpdir(), "pins-"));
    try {
      const pinsFile = join(dir, "pins.json");
      writeFileSync(
        pinsFile,
        JSON.stringify({
          repos: [{ dir: "synap-app", repo: APP, ref: "main" }],
        })
      );
      expect(() =>
        synapAppRef({ env: { SYNAP_APP_REPO: APP }, pinsFile })
      ).toThrow(/40-character/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the check builds its URL from synapAppRef, not from a branch of its own", () => {
    const src = stripComments(
      read("packages/api-types/scripts/check-publish-freshness.mjs"),
      "ts"
    );
    expect(src).toMatch(/\}\s*=\s*synapAppRef\(\)/);
    expect(src).not.toMatch(/process\.env\.SYNAP_APP_BRANCH/);
  });
});

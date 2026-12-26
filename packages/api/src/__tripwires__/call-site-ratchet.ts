import { describe, expect, it } from "vitest";
import { stripComments } from "../../../../scripts/strip-comments.mjs";
import {
  aboveCeiling,
  belowCeiling,
  gitIn,
  perFile,
  readBase,
  remapCeiling,
  scanCommit,
  scanDisk,
  whenBaseUnreadable,
  type Matcher,
} from "./ratchet-base.js";
import { isSourcePath, REPO } from "./source-scope.js";

/**
 * The shared body of a "this call only goes DOWN, per file" ratchet. The
 * ceiling is main's own count, read from git (`ratchet-base.ts`): nothing is
 * committed, a lowering passes by itself, a rise or a new file fails.
 *
 * Counted by name, in comment-stripped source; a `function <name>(` definition
 * is not a call. NOT counted, for every such ratchet: a call through an alias
 * or an injected function (`const f = name; f(x)`, `deps.notify(x)`) — only
 * the place that names it is.
 *
 * NOT covered: where in a file the call sits. The count is per FILE, so a call
 * moved from one function to another in the same file passes, and so does a
 * call swapped for another in a file that already makes the same number.
 */
export interface CallSiteRatchet {
  noun: string;
  /** What a failing author is told to do instead. */
  insteadDo: string;
  /** Global regexes of the call forms, each ending at `(`. */
  forms: Readonly<Record<string, RegExp>>;
  /** Fixed strings every form's first line holds (the `git grep` side). */
  prefilter: readonly string[];
  /** A literal sample and what the counter must find in it (self-check). */
  sample: readonly string[];
  expected: Readonly<Record<string, number>>;
}

/** Far below the real tree: only a broken walk fails. */
const MIN_VISITED = 1000;

export function describeCallSiteRatchet(r: CallSiteRatchet): void {
  const countForms = (code: string) => {
    const out: Record<string, number> = {};
    for (const [name, re] of Object.entries(r.forms)) {
      let n = 0;
      for (const m of code.matchAll(re)) {
        const before = code.slice(Math.max(0, m.index! - 40), m.index!);
        if (!/\bfunction\s*\*?\s*$/.test(before)) n++;
      }
      if (n > 0) out[name] = n;
    }
    return out;
  };
  const matcher: Matcher = {
    scannedPath: isSourcePath,
    countForms,
    prefilter: r.prefilter,
  };
  const git = gitIn(REPO);

  describe(`${r.noun} only go down, per file`, () => {
    const found = scanDisk(REPO, matcher);
    const BASE = readBase(git, matcher);

    it("non-vacuity: the walk visited the source, and the counter sees each form", () => {
      expect(found.visited).toBeGreaterThan(MIN_VISITED);
      expect(countForms(stripComments(r.sample.join("\n"), "ts"))).toEqual(
        r.expected
      );
      for (const name of Object.keys(r.forms)) {
        expect(r.expected[name], `${name} has no sample`).toBeGreaterThan(0);
        // The sample proves the counter works, not that the real tree has any
        // call: a changed regex or scope that counts zero would pass at ceiling 0.
        let real = 0;
        for (const forms of found.counts.values()) real += forms[name] ?? 0;
        expect(
          real,
          `the scan found no \`${name}\` in the real tree: the form regex or the scope no longer reaches the code (if the last call is truly gone, delete this ratchet)`
        ).toBeGreaterThan(0);
      }
    });

    it("the git scan of HEAD reads what the disk scan reads (clean tree)", () => {
      const dirty = git([
        "status",
        "--porcelain",
        "--untracked-files=all",
        "--",
        "apps",
        "packages",
      ])
        .toString("utf8")
        .trim();
      if (dirty !== "") return;
      expect(scanCommit(git, "HEAD", matcher)).toEqual(found);
    });

    it.skipIf("error" in BASE && whenBaseUnreadable(process.env) === "skip")(
      `no file holds more ${r.noun} than main (the merge base)`,
      () => {
        if ("error" in BASE) {
          throw new Error(
            `main's tree could not be scanned, and CI must compare with it: ${BASE.error}`
          );
        }
        expect(BASE.scan.visited).toBeGreaterThan(MIN_VISITED);
        const current = perFile(found.counts);
        const ceiling = remapCeiling(perFile(BASE.scan.counts), BASE.renames);
        const down = belowCeiling(current, ceiling);
        if (down.length > 0) {
          console.info(
            `${r.noun}: down from main (${BASE.ref}); the ceiling follows main once this lands:\n${down.join("\n")}`
          );
        }
        expect(
          aboveCeiling(current, ceiling, r.noun),
          `${r.noun} rose above main (${BASE.ref}). ${r.insteadDo}`
        ).toEqual([]);
      }
    );
  });
}

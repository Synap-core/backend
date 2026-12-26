import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * TRIPWIRE: no regex trims a run at the END of a string with a bare `X+$`.
 *
 * `s.replace(/\/+$/, "")` looks simple and is quadratic: on a long run of X
 * followed by one other character, the engine starts a match at every X of
 * the run and walks to the end each time. 64k slashes and a letter took 4.4 s
 * of event loop (security review of e2095ff57d, 24 Dec 2026: a session output
 * link). The same shape was in about a hundred places.
 *
 * The linear form starts a match only at the FIRST X of the run:
 * `(?<!\/)\/+$`. Same result, one walk per run. In an alternation
 * (`^X+|Y+$`, flag g) use two replaces instead: the lookbehind would see a
 * character the first branch already took.
 *
 * DERIVED: every source file `git ls-files` lists, so a new file joins by
 * existing. Tests are skipped (they hold fixed inputs), and so are the
 * security scanner's rule fixtures (scripts/security/rules/): their
 * `ruleid: slow-trim-regex` lines must keep the slow shape, or the scanner's
 * own fixture check fails and scan.mjs refuses to run (review of 4c2aa0ee,
 * 25 Dec 2026).
 * DOES NOT SEE: a pattern built with `new RegExp(string)`; a run behind a
 * fixed prefix (`^a\/+$`, `\.[^.]+$`), which is linear and allowed.
 */
export const SLOW_TRAILING_RUN =
  /(?:(?<!\\)\/|\|)(\\[/.sn]|\[(?:\\.|[^\]\\])+\])\+\$/;
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIP =
  /(\.test\.tsx?|\.spec\.tsx?|\/generated\.d\.ts|trailing-run-regex\.tripwire\.test\.ts)$|^scripts\/security\/rules\//;

/**
 * Files allowed to keep the slow shape for now, each with the PR that owns
 * the fix. Empty since the follow-up of backend#2657 fixed the CI tooling and
 * the pod agent. SELF-CLEANING: an entry whose file no longer holds the shape
 * fails below ("remove it").
 */
const PENDING: Record<string, string> = {};

const ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  cwd: __dirname,
  encoding: "utf8",
}).trim();

describe("tripwire: trailing runs are trimmed in linear time", () => {
  it("self-check: the pattern sees the slow shapes and passes the safe ones", () => {
    expect(SLOW_TRAILING_RUN.test('u.replace(/\\/+$/, "")')).toBe(true);
    expect(SLOW_TRAILING_RUN.test('t.replace(/[.!?]+$/, "")')).toBe(true);
    expect(SLOW_TRAILING_RUN.test('s.replace(/^\\s+|\\s+$/g, "")')).toBe(true);
    expect(SLOW_TRAILING_RUN.test("/\\n+$/")).toBe(true);
    expect(SLOW_TRAILING_RUN.test('u.replace(/(?<!\\/)\\/+$/, "")')).toBe(
      false
    );
    expect(SLOW_TRAILING_RUN.test("/^\\/d\\/[^/]+$/")).toBe(false);
    expect(SLOW_TRAILING_RUN.test("/\\.[^.]+$/")).toBe(false);
  });

  it("the linear form gives the same result and stays fast on a long run", () => {
    const slow = /\/+$/;
    const fast = /(?<!\/)\/+$/;
    for (const s of ["", "/", "///", "a", "a/", "a///", "/a/", "//a//b///"]) {
      expect(s.replace(fast, "")).toBe(s.replace(slow, ""));
    }
    const attack = `https://x/${"/".repeat(100_000)}a`;
    const t0 = performance.now();
    expect(attack.replace(fast, "")).toBe(attack);
    expect(performance.now() - t0).toBeLessThan(250);
  });

  it("no tracked source file trims a trailing run with a bare X+$", () => {
    const files = execFileSync("git", ["ls-files", "-z"], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    })
      .split("\0")
      .filter((f) => SOURCE.test(f) && !SKIP.test(f));
    const hits: string[] = [];
    const pendingSeen = new Set<string>();
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(join(ROOT, f), "utf8");
      } catch {
        continue; // listed but not on disk (sparse checkout)
      }
      text.split("\n").forEach((line, i) => {
        if (!SLOW_TRAILING_RUN.test(line)) return;
        if (f in PENDING) pendingSeen.add(f);
        else hits.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
    // An entry whose file is fixed (or gone) silences nothing: remove it.
    expect(Object.keys(PENDING).filter((f) => !pendingSeen.has(f))).toEqual([]);
  }, 60_000);
});

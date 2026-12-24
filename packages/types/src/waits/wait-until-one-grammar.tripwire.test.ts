/**
 * TRIPWIRE — ONE `until` GRAMMAR (Waits plan W1): a hold's `until`, a
 * question's `resolvesWhen` and a Wait's `until` are read by ONE classifier,
 * ONE problem rule and ONE spelling, in the grammar's home:
 * `lifecycle/hold.ts` (the hold parsers, `classifyUntilMoves`,
 * `untilProblem`, `untilMovesRef`, `UNTIL_DATE_PREFIX`) and `waits/until.ts`
 * (`parseWaitUntil`, `waitUntilProblem`, `waitUntilOf`). Two grammars drift:
 * a ref one accepts and the other refuses is a wait that never ends.
 *
 * Scans every non-test source file of every package and app folder (DERIVED
 * from the folders that exist), comments stripped, OUTSIDE the home, for the
 * three shapes a second grammar takes:
 *  1. the `date:` prefix spelled as a literal (`"date:"`, `'date:…`,
 *     `` `date:${…}` ``): the prefix is `UNTIL_DATE_PREFIX`;
 *  2. a parser or a problem rule of its own: a function (or arrow) named
 *     `parse…Until…` / `parse…ResolvesWhen…` / `…Until…Problem` /
 *     `…ResolvesWhen…Problem` (an alias of the one, `= parseWaitUntil`, is
 *     not a second one);
 *  3. a ref read by hand: `moves` / `untilRef` / `until_ref` /
 *     `resolvesWhen…` cut with `startsWith`, `split`, `indexOf`, `slice`,
 *     `match`... (`moves.startsWith("answer:")` was one, in hold-resume).
 *
 * WHAT IT DOES NOT SEE (stated): a ref read by hand under another variable
 * name (`const m = until.moves; m.startsWith("pr:")`), a prefix other than
 * `date:` spelled as a literal (`"answer:"` is also ordinary text elsewhere),
 * or a parser named otherwise. The granularity is the file.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const HOME = [
  "packages/types/src/lifecycle/hold.ts",
  "packages/types/src/waits/until.ts",
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return [
        "node_modules",
        "dist",
        ".next",
        "__tests__",
        "__tripwires__",
        "__fixtures__",
      ].includes(name)
        ? []
        : sources(path);
    }
    return /\.tsx?$/.test(name) &&
      !/\.d\.ts$/.test(name) &&
      !/\.(test|spec)\.tsx?$/.test(name) &&
      !/\.fixtures?\.ts$/.test(name)
      ? [path]
      : [];
  });
}

/** Every package and app folder, derived from the folders that exist. */
function sourceRoots(): string[] {
  return ["packages", "apps"].flatMap((top) =>
    readdirSync(join(ROOT, top))
      .map((name) => join(ROOT, top, name))
      .filter((dir) => statSync(dir).isDirectory())
  );
}

/** Not an until ref: `date:<day>` there is a dedupe key for a dated library action. */
const EXEMPT = new Set(["packages/types/src/imports/library-actions.ts"]);

const NAME =
  "(?:parse\\w*(?:Until|[Rr]esolvesWhen)\\w*|\\w*(?:Until|[Rr]esolvesWhen)\\w*Problem)";
const RULES: Array<{ id: string; re: RegExp; fix: string }> = [
  {
    id: "date-prefix",
    re: /["'`]date:/g,
    fix: "spell the prefix as UNTIL_DATE_PREFIX, and parse a `date:` ref with parseWaitUntil / parseUntilDate",
  },
  {
    id: "own-parser",
    re: new RegExp(
      `(?:\\bfunction\\s+${NAME}\\s*[(<]|\\bconst\\s+${NAME}\\s*(?::[^=;]+)?=\\s*(?:async\\s*)?(?:\\(|function\\b|<))`,
      "g"
    ),
    fix: "call parseWaitUntil / waitUntilProblem / untilProblem (@synap-core/types/waits), or alias it",
  },
  {
    id: "hand-read-ref",
    re: /\b(?:moves|untilRef|until_ref|resolvesWhen\w*)\s*(?:(?:\?\.|\.)\s*(?:trim|toLowerCase)\(\)\s*)*(?:\?\.|\.)\s*(?:startsWith|endsWith|split|indexOf|lastIndexOf|slice|substring|match|replace)\(/g,
    fix: "classify the ref with parseWaitUntil / classifyUntilMoves (or the hold parsers) instead of cutting it by hand",
  },
];

function hitsIn(src: string): Array<{ id: string; text: string }> {
  return RULES.flatMap((r) =>
    [...src.matchAll(r.re)].map((m) => ({ id: r.id, text: m[0] }))
  );
}

describe("one until grammar (Waits plan W1)", () => {
  it("SELF-CHECK: each rule sees its shape, and not ordinary code", () => {
    const ids = (s: string) => hitsIn(s).map((h) => h.id);
    expect(ids('const PREFIX = "date:";')).toEqual(["date-prefix"]);
    expect(ids("const r = `date:${day}`;")).toEqual(["date-prefix"]);
    expect(ids("export function resolvesWhenProblem(rw) {")).toEqual([
      "own-parser",
    ]);
    expect(ids("function parseResolvesWhen<T>(rw: T) {")).toEqual([
      "own-parser",
    ]);
    expect(ids("const parseHoldUntil = (u: string) => u;")).toEqual([
      "own-parser",
    ]);
    expect(ids('return moves.startsWith("answer:")')).toEqual([
      "hand-read-ref",
    ]);
    expect(ids("w.untilRef.split(':')")).toEqual(["hand-read-ref"]);
    // A `.trim()` chain in front is still a hand read.
    expect(ids('until.moves.trim().startsWith("pr:")')).toEqual([
      "hand-read-ref",
    ]);
    expect(ids("rw.resolvesWhen?.match(/x/)")).toEqual(["hand-read-ref"]);
    for (const fine of [
      "export const parseResolvesWhen = parseWaitUntil;",
      "const until = parseWaitUntil(rw);",
      "const label = 'Due date: soon';",
      "const n = moves.length;",
      "function formatUntil(d) {}",
      "x.startsWith('date')",
    ]) {
      expect(ids(fine), fine).toEqual([]);
    }
  });

  const roots = sourceRoots();
  const files = roots.flatMap(sources);

  it("NON-VACUITY: the scan reads every package and app, and sees the home's own grammar", () => {
    const rel = roots.map((r) => relative(ROOT, r));
    for (const pkg of [
      "packages/types",
      "packages/jobs",
      "packages/api",
      "apps/api",
    ]) {
      expect(rel).toContain(pkg);
    }
    expect(files.length).toBeGreaterThan(1000);
    const scanned = new Set(files.map((f) => relative(ROOT, f)));
    const seen = new Set<string>();
    for (const home of HOME) {
      expect(existsSync(join(ROOT, home)), home).toBe(true);
      expect(scanned.has(home), home).toBe(true);
      for (const h of hitsIn(
        stripComments(readFileSync(join(ROOT, home), "utf8"), "ts")
      ))
        seen.add(h.id);
    }
    // Every rule fires on the home: it can see what it hunts, in real code.
    expect([...seen].sort()).toEqual(RULES.map((r) => r.id).sort());
  });

  // A repo-wide file scan under a loaded full-suite shard exceeds the 5s default.
  it("no second grammar outside its home", () => {
    const home = new Set(HOME);
    const found = files
      .map((f) => relative(ROOT, f))
      .filter((f) => !home.has(f))
      .filter((f) => !EXEMPT.has(f))
      .flatMap((f) =>
        hitsIn(stripComments(readFileSync(join(ROOT, f), "utf8"), "ts")).map(
          (h) => `${f}: [${h.id}] ${h.text}`
        )
      );
    expect(
      found,
      `A second reading of the until grammar. ${RULES.map((r) => `${r.id}: ${r.fix}`).join("; ")}.`
    ).toEqual([]);
  }, 30_000);
});

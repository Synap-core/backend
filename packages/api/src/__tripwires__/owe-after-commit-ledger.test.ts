import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";
import { stripComments } from "../../../../scripts/strip-comments.mjs";

/**
 * TRIPWIRE — a fact is OWED in its write's transaction, never after its
 * commit (durable events E2, lead decision 14 Dec 2026 for wave W-a).
 *
 * `oweEvent(tx, …)` in the write's own transaction is the door: the fact and
 * the write commit together or not at all. Owing AFTER the commit
 * (`oweAndDispatch`, or `oweEvent(db, …)` on the pool) loses the fact when the
 * process dies between the two. It is allowed ONLY as named interim debt,
 * in this exact ledger: `tracks-service.ts`, whose goal writes do not yet
 * hand their transaction out (follow-up: thread the executor through
 * `startTrack`, `applyTrackStatus`, `applyTrackStageAdvance` and
 * `applyTrackDirection`, then delete the entry and `oweAndDispatch`).
 *
 * EXACT and SHRINK-ONLY, both enforced: a new post-commit owe fails (owe it
 * in the transaction instead); a removed one fails too, until the ledger
 * records the lower count, so it never claims debt that is gone. The ledger
 * is a HISTORY, appended to and never edited: the allowance is a file's
 * LAST line, and a line may only LOWER its file's count (0 = paid). A file
 * absent from the first day's lines can never join. So raising the debt
 * means rewriting a past line, which this file's diff shows plainly.
 *
 * Scanned by GLOB (every `packages/<pkg>/src` and `apps/<app>/src`, tests
 * excluded), comments stripped. It sees calls spelled `oweAndDispatch(` and
 * `oweEvent(` / `oweEvents(` on a pool handle: `db`, `this.db`,
 * `getDb()`, `await getDb()`. A fact owed on a pool handle under another
 * name (a local alias of `db`) is not seen.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");

/**
 * The debt's history, oldest first, APPEND ONLY: add a dated line when a
 * file's debt shrinks; never edit or delete a line.
 */
const POST_COMMIT_OWE_HISTORY: ReadonlyArray<{
  on: string;
  file: string;
  count: number;
}> = [
  // Goal create / status / stage move / loop on (W-a interim, see above).
  {
    on: "2026-12-14",
    file: "packages/api/src/services/tracks/tracks-service.ts",
    count: 4,
  },
  {
    on: "2026-12-16",
    file: "packages/api/src/services/tracks/tracks-service.ts",
    count: 4,
  },
];

/** The first day of the history: the only day a file may join it. */
const LEDGER_OPENED_ON = "2026-12-14";

/** Every post-commit owe still allowed, per file: its last history line. */
function ledger(
  history: typeof POST_COMMIT_OWE_HISTORY
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of history) out[line.file] = line.count;
  return out;
}

/** Why a history breaks the shrink-only rule, or [] when it holds. */
function historyViolations(
  history: typeof POST_COMMIT_OWE_HISTORY,
  openedOn: string = LEDGER_OPENED_ON
): string[] {
  const out: string[] = [];
  const last = new Map<string, number>();
  let prevDay = "";
  for (const { on, file, count } of history) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) out.push(`${file}: bad date ${on}`);
    if (on < prevDay) out.push(`${file}: ${on} is before ${prevDay}`);
    prevDay = on;
    if (!Number.isInteger(count) || count < 0) {
      out.push(`${file}: bad count ${count}`);
    }
    const before = last.get(file);
    if (before === undefined && on !== openedOn) {
      out.push(`${file}: joins the ledger on ${on}; new debt never does`);
    }
    if (before !== undefined && count >= before) {
      out.push(
        `${file}: ${before} -> ${count} on ${on}; a line may only lower it`
      );
    }
    last.set(file, count);
  }
  return out;
}

const POST_COMMIT_OWE_LEDGER = ledger(POST_COMMIT_OWE_HISTORY);

/** The definition of the post-commit door itself (not a call site). */
const DEFINITION = "packages/events/src/owed-events.ts";

/**
 * `oweAndDispatch(`, or `oweEvent(` / `oweEvents(` whose executor is a pool
 * handle: `db`, `this.db`, `getDb()`, `await getDb()`.
 */
const POST_COMMIT_OWE = /\boweAndDispatch\s*\(|\boweEvents?\s*\(\s*db\b/g;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) {
      continue;
    }
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "__tripwires__") continue;
      sourceFiles(full, out);
    } else if (
      /\.(ts|tsx|mts)$/.test(name) &&
      !/\.(test|spec)\.(ts|tsx|mts)$/.test(name) &&
      !name.endsWith(".d.ts")
    ) {
      out.push(full);
    }
  }
  return out;
}

function scanRoots(): string[] {
  const roots: string[] = [];
  for (const top of ["packages", "apps"]) {
    const base = join(REPO, top);
    if (!existsSync(base)) continue;
    for (const pkg of readdirSync(base)) {
      const src = join(base, pkg, "src");
      if (existsSync(src) && statSync(src).isDirectory()) roots.push(src);
    }
  }
  return roots;
}

function postCommitOwes(): Map<string, number> {
  const found = new Map<string, number>();
  for (const root of scanRoots()) {
    for (const file of sourceFiles(root)) {
      const rel = relative(REPO, file).split("\\").join("/");
      if (rel === DEFINITION) continue;
      const code = stripComments(readFileSync(file, "utf8"), "ts");
      const n = code.match(POST_COMMIT_OWE)?.length ?? 0;
      if (n > 0) found.set(rel, n);
    }
  }
  return found;
}

describe("a fact is owed in its write's transaction, never after commit", () => {
  const found = postCommitOwes();

  it("the scan reaches the sources (non-vacuous)", () => {
    // The definition is skipped as a call site, but it must exist where the
    // ledger says, and the scan must have read the ledger's own files.
    expect(existsSync(join(REPO, DEFINITION))).toBe(true);
    expect(
      readFileSync(join(REPO, DEFINITION), "utf8"),
      "oweAndDispatch is defined in owed-events.ts"
    ).toMatch(/export async function oweAndDispatch\(/);
    for (const [file, allowed] of Object.entries(POST_COMMIT_OWE_LEDGER)) {
      if (allowed > 0) expect(existsSync(join(REPO, file)), file).toBe(true);
    }
    expect(scanRoots().length).toBeGreaterThan(5);
  });

  it("the ledger only shrinks: its history is appended to, never raised", () => {
    expect(
      historyViolations(POST_COMMIT_OWE_HISTORY),
      "never raise a count or add a file: owe the fact in the write's transaction instead"
    ).toEqual([]);
  });

  it("the shrink-only rule refuses a raise and a late file, allows a lowering (non-vacuous)", () => {
    const file = "packages/api/src/x.ts";
    const seed = { on: LEDGER_OPENED_ON, file, count: 2 };
    expect(
      historyViolations([seed, { on: "2026-12-20", file, count: 1 }])
    ).toEqual([]);
    expect(
      historyViolations([seed, { on: "2026-12-20", file, count: 3 }])
    ).toHaveLength(1);
    expect(
      historyViolations([seed, { on: "2026-12-20", file, count: 2 }])
    ).toHaveLength(1);
    expect(
      historyViolations([
        seed,
        { on: "2026-12-20", file: "packages/api/src/y.ts", count: 1 },
      ])
    ).toHaveLength(1);
  });

  it("the scan sees every pool-handle spelling, never a transaction (non-vacuous)", () => {
    const seen = (code: string) => code.match(POST_COMMIT_OWE)?.length ?? 0;
    for (const call of [
      "await oweAndDispatch({",
      "await oweEvent(db, {",
      "await oweEvents(db, [",
      "await oweEvent(this.db, {",
      "await oweEvent(await getDb(), {",
      "await oweEvents(getDb(), [",
    ]) {
      expect(seen(call), call).toBe(1);
    }
    for (const call of [
      "await oweEvent(tx, {",
      "await oweEvent(dbTx, {",
      "await oweEvent(this.tx, {",
    ]) {
      expect(seen(call), call).toBe(0);
    }
  });

  it("every post-commit owe is in the ledger, at its exact count", () => {
    const unlisted = [...found.entries()]
      .filter(([file]) => !(file in POST_COMMIT_OWE_LEDGER))
      .map(([file, n]) => `${file}: ${n}`);
    expect(
      unlisted,
      "a fact owed after its write committed: owe it in the write's transaction (oweEvent(tx, …)) and deliver after commit (dispatchOwed)"
    ).toEqual([]);
    for (const [file, allowed] of Object.entries(POST_COMMIT_OWE_LEDGER)) {
      expect(
        found.get(file) ?? 0,
        `${file}: the ledger is exact and shrink-only: when debt is paid, append a dated line with the lower count (0 = paid); never raise it`
      ).toBe(allowed);
    }
  });
});

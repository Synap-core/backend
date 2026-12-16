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
 * EXACT and SHRINK-ONLY: a new post-commit owe fails (owe it in the
 * transaction instead); a removed one fails too, until its entry is lowered
 * or deleted here, so the ledger never claims debt that is gone. Never raise
 * a count.
 *
 * Scanned by GLOB (every `packages/<pkg>/src` and `apps/<app>/src`, tests
 * excluded), comments stripped. It sees calls spelled `oweAndDispatch(` and
 * `oweEvent(db` / `oweEvents(db`; a fact owed on a pool handle under another
 * name is not seen.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");

/** Every post-commit owe still allowed, per file: the debt, exact. */
const POST_COMMIT_OWE_LEDGER: Record<string, number> = {
  // Goal create / status / stage move / loop on (W-a interim, see above).
  "packages/api/src/services/tracks/tracks-service.ts": 4,
};

/** The definition of the post-commit door itself (not a call site). */
const DEFINITION = "packages/events/src/owed-events.ts";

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
    for (const file of Object.keys(POST_COMMIT_OWE_LEDGER)) {
      expect(existsSync(join(REPO, file)), file).toBe(true);
    }
    expect(scanRoots().length).toBeGreaterThan(5);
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
        `${file}: the ledger is exact and shrink-only — lower or delete its entry when the debt is paid, never raise it`
      ).toBe(allowed);
    }
  });
});

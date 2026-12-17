/**
 * Tripwire: every write that moves an agent event onto a session keeps the
 * clock floor true (`SESSION_CLOCK_FLOOR_SLACK_MS`).
 *
 * The agent clocks that SHOW a session's last activity read its events only
 * from the session's `least(created_at, started_at)` minus the slack
 * (`SessionClockPage`). An event written later ONTO an older session could
 * lie under the floor and drop out of the clock. Inserts stamp the moment
 * they are built (`createSynapEvent`: `new Date()`), so only a move can: an
 * `.update(events)` whose `.set(...)` names `sessionId`, or a raw
 * `UPDATE events SET ... session_id`. Each must carry
 * `eventWithinSessionClockFloorSql` (today: the playbook run's back-stamp).
 *
 * Scanned: every non-test `.ts` file under `packages/<pkg>/src` and
 * `apps/<app>/src` (derived from the tree, never hand-listed).
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name.startsWith("."))
        continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (
        name.endsWith(".ts") &&
        !name.endsWith(".d.ts") &&
        !/\.test\.ts$/.test(name) &&
        !path.includes("__tests__")
      )
        out.push(path);
    }
  };
  for (const top of ["packages", "apps"]) {
    for (const pkg of readdirSync(join(ROOT, top))) {
      const src = join(ROOT, top, pkg, "src");
      try {
        if (statSync(src).isDirectory()) walk(src);
      } catch {
        // A package without src/ holds no writer.
      }
    }
  }
  return out;
}

/**
 * Each `.update(<table>)` statement of the tree: what its `.set(...)` writes
 * (up to the `.where(` or the statement's end) and the whole statement, with
 * its file. A raw `UPDATE <table> SET` gives its SET list, up to `WHERE`.
 */
function updates(table: string) {
  const hits: Array<{ file: string; sets: string; text: string }> = [];
  const re = new RegExp(String.raw`\.update\(\s*${table}\s*\)`, "g");
  const raw = new RegExp(
    String.raw`UPDATE\s+${table}\s+SET\s([\s\S]*?)(?:\bWHERE\b|;|\`)`,
    "gi"
  );
  for (const path of FILES) {
    const src = readFileSync(path, "utf8");
    const file = relative(ROOT, path);
    for (const m of src.matchAll(re)) {
      const end = src.indexOf(";", m.index);
      const text = src.slice(m.index, end < 0 ? undefined : end);
      const set = text.indexOf(".set(");
      const where = text.indexOf(".where(", set);
      const sets =
        set < 0 ? "" : text.slice(set, where < 0 ? undefined : where);
      hits.push({ file, sets, text });
    }
    for (const m of src.matchAll(raw))
      hits.push({ file, sets: m[1] ?? "", text: m[0] });
  }
  return hits;
}

const FILES = sourceFiles();

describe("clock floor writers", () => {
  it("scans the tree (non-vacuity)", () => {
    expect(FILES.length).toBeGreaterThan(500);
    expect(
      FILES.some((f) => f.endsWith("jobs/src/workers/steps/playbook-run.ts"))
    ).toBe(true);
  });

  it("every write that moves an event onto a session is floored", () => {
    const moves = updates("events").filter(({ sets }) =>
      /\bsessionId\b|\bsession_id\b/.test(sets)
    );
    // The back-stamp is one: the scan must still see it.
    expect(moves.map((m) => m.file)).toContain(
      "packages/jobs/src/workers/steps/playbook-run.ts"
    );
    const unfloored = moves
      .filter(({ text }) => !text.includes("eventWithinSessionClockFloorSql"))
      .map(
        ({ file, text }) =>
          `${file}: ${text.replace(/\s+/g, " ").slice(0, 160)}`
      );
    expect(unfloored).toEqual([]);
  });
});

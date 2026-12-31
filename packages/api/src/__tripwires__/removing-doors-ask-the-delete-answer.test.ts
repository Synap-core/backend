import { describe, it, expect } from "vitest";
import { expectNoneFound, offBy } from "../__tests__/scan-count.js";
import { readFileSync, readdirSync, existsSync } from "fs";
import { join, relative } from "path";

/**
 * TRIPWIRE — every door that removes a record asks what the person's team
 * role answers for deleting it (`utils/record-delete-answer.ts`). A role that
 * says "Delete: never" while a merge or an undo still removes the record would
 * mislead the person (plan "one permission model": one answer covers every
 * door with the same effect). Brought over from the role settings of PR #2968.
 *
 * THE SET IS DERIVED: every non-test file of packages/api, jobs and database
 * that removes a row of `entities`, hard (`.delete(entities)`) or soft
 * (`update(entities)…set({ deletedAt: <a value> })`). Each must be classified
 * below; a new one fails until it is:
 *   - "self":    the file asks (`assertRoleMayRemove(` or `recordDeleteAnswer(`);
 *   - "gate":    the file's write sits behind `checkPermissionOrPropose` (or
 *                `previewPermissionDecision`, the many-records removal) with
 *                the action "delete", which asks (the deletion door);
 *   - callers:   a data-plane function; every file that calls it asks;
 *   - exempt:    no role in a space answers for it, and why.
 *
 * What it does NOT see, measured: a removal written through a variable table
 * (`.delete(table)`), and a soft delete whose `.set` is built elsewhere and
 * spread in. "gate" and "self" are per file, not per call site: a second,
 * unchecked removal in a classified file is not seen.
 */
type Door =
  | { kind: "self" }
  | { kind: "gate" }
  | { kind: "callers"; fn: string }
  | { kind: "exempt"; why: string };

const DOORS: Record<string, Door> = {
  "api/src/routers/entities/mutate.ts": { kind: "gate" },
  "api/src/routers/entities/admin.ts": { kind: "self" },
  "api/src/services/entities/purge-entity.ts": { kind: "self" },
  "api/src/services/entities/delete-pack.ts": { kind: "gate" },
  "api/src/services/reversibility/safe-revert.ts": { kind: "self" },
  "database/src/services/entity-merge-service.ts": {
    kind: "callers",
    fn: "mergeEntities",
  },
  "api/src/routers/workspaces/definition-engine.ts": {
    kind: "exempt",
    why: "clearing a space's records is its owner's alone, and an owner is never limited",
  },
  "api/src/routers/hub-protocol/rest/projects.ts": {
    kind: "exempt",
    why: "deleting a project removes only the records kept in no space that it alone held; no role in a space answers for those",
  },
  "api/src/services/libraries/add.ts": {
    kind: "exempt",
    why: "a file sent from the phone, removed once its owner confirmed it was kept or when it expired",
  },
  "database/src/utils/sync-materializer.ts": {
    kind: "exempt",
    why: "mirrors a deletion already made in the connected service",
  },
  "database/src/repositories/workspace-repository.ts": {
    kind: "exempt",
    why: "removing a whole space with what it keeps",
  },
  "database/src/repositories/entity-repository.ts": {
    kind: "exempt",
    why: "the repository's own delete removes only its owner's rows (userId filter); no door was found calling it for a record",
  },
};

const HARD = /\.delete\(\s*entities\s*\)/;
const SOFT =
  /update\(\s*entities\s*\)\s*\.set\(\s*\{[^}]*?\bdeletedAt:\s*(?!null\b|undefined\b)[^\s,}]/s;
const ASKS = /\b(assertRoleMayRemove|recordDeleteAnswer)\(/;
const GATE_DELETE =
  /(?:checkPermissionOrPropose|previewPermissionDecision)\(\s*\{[^}]*?action:\s*"delete"/s;

function tsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["node_modules", "dist", "__tests__"].includes(entry.name))
        tsFiles(path, acc);
    } else if (
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".d.ts") &&
      !/\.test\.ts$/.test(entry.name)
    )
      acc.push(path);
  }
  return acc;
}

// Run from packages/api, as every tripwire here.
const packages = join(process.cwd(), "..");
const files = ["api/src", "jobs/src", "database/src"].flatMap((dir) =>
  tsFiles(join(packages, dir))
);
const text = new Map(
  files.map((f) => [relative(packages, f), readFileSync(f, "utf8")])
);
const removing = [...text]
  .filter(([, src]) => HARD.test(src) || SOFT.test(src))
  .map(([file]) => file)
  .sort();

describe("every door that removes a record asks the delete answer", () => {
  it("the scan sees the code and can still see a removal", () => {
    expect(files.length).toBeGreaterThan(800);
    expect(HARD.test("await tx.delete(entities).where(x)")).toBe(true);
    expect(
      SOFT.test(
        "db.update(entities)\n  .set({ deletedAt: now, updatedAt: now })"
      )
    ).toBe(true);
    expect(SOFT.test("db.update(entities).set({ deletedAt: null })")).toBe(
      false
    );
    expect(removing.length).toBeGreaterThanOrEqual(5);
  });

  it("every file that removes a record is classified, and none is listed that does not", () => {
    expectNoneFound(
      removing.filter((file) => !(file in DOORS)),
      "file(s) that remove a record and are not classified"
    );
    expectNoneFound(
      Object.keys(DOORS).filter((file) => !removing.includes(file)),
      "classified file(s) that no longer remove a record"
    );
  });

  it("each classified door asks as it says", () => {
    const wrong: string[] = [];
    for (const [file, door] of Object.entries(DOORS)) {
      const src = text.get(file) ?? "";
      if (door.kind === "self" && !ASKS.test(src))
        wrong.push(`${file}: does not ask`);
      if (door.kind === "gate" && !GATE_DELETE.test(src))
        wrong.push(`${file}: no deletion gate`);
      if (door.kind === "callers") {
        const call = new RegExp(`\\b${door.fn}\\(`);
        // Every other file that calls it (its own file defines it).
        const callers = [...text].filter(
          ([other, src2]) => other !== file && call.test(src2)
        );
        if (callers.length === 0)
          wrong.push(`${file}: ${door.fn} has no caller`);
        for (const [caller, src2] of callers)
          if (!ASKS.test(src2))
            wrong.push(`${caller}: calls ${door.fn} and does not ask`);
      }
      if (door.kind === "exempt" && door.why.trim().length < 20)
        wrong.push(`${file}: an exemption needs its reason`);
    }
    expectNoneFound(wrong, "classified door(s) that do not ask as they say");
  });
});
